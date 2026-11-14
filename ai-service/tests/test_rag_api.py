"""/rag endpoint tests: fake embeddings + FakeLLM injected via dependency overrides. No real model or LLM."""

import json
import urllib.error

import pytest
from fastapi.testclient import TestClient

from app import config
from app.api import rag as rag_api
from app.main import app
from app.rag import indexing, llm_client
from app.rag.llm_client import FakeLLM, LLMConfigError, LLMResponseError, LLMTimeoutError, LLMUnavailableError
from app.rag.prompt import REFUSAL_TEXT
from app.rag.schemas import CITATION_NOTE
from tests.pdf_factory import make_pdf
from tests.test_rag_answering import BIO, CHEM, WordModel

client = TestClient(app)


@pytest.fixture
def llm():
    return FakeLLM(replies=["Meiosis produces four genetically different gametes [S1]."])


@pytest.fixture(autouse=True)
def overrides(tmp_path, llm):
    """Inject a fake embedder, FakeLLM and a temporary index folder into every /rag request."""
    model = WordModel()
    app.dependency_overrides[rag_api.get_embedding_model] = lambda: model
    app.dependency_overrides[rag_api.get_index_root] = lambda: tmp_path
    app.dependency_overrides[rag_api.get_llm_client] = lambda: llm
    yield
    app.dependency_overrides.clear()


def upload(document_id="bio", pdf=None, filename="biology.pdf", content_type="application/pdf"):
    data = make_pdf(BIO) if pdf is None else pdf
    return client.post(f"/rag/documents/{document_id}", files={"file": (filename, data, content_type)})


def ask(**body):
    payload = {"document_ids": ["bio"], "question": "What does meiosis produce in gametes?"} | body
    return client.post("/rag/ask", json=payload)


def error(response):
    return response.json()["detail"]


# --- indexing -------------------------------------------------------------------------

def test_index_document_success(tmp_path):
    response = upload(pdf=make_pdf([BIO[0], None, BIO[1]]))

    assert response.status_code == 200
    assert response.json() == {
        "document_id": "bio", "filename": "biology.pdf", "total_pages": 3, "pages_without_text": [2],
        "chunk_count": 2, "replaced_previous": False,
        "warnings": ["No text found on page(s) 2. They may be scanned images; OCR is not supported yet."],
    }
    assert sorted(p.name for p in (tmp_path / "bio").iterdir()) == ["document.json", "index.faiss", "metadata.json"]


def test_reindexing_reports_replacement():
    upload()

    response = upload(pdf=make_pdf(CHEM), filename="chem.pdf")

    assert response.status_code == 200 and response.json()["replaced_previous"] is True
    assert response.json()["filename"] == "chem.pdf"


@pytest.mark.parametrize("document_id", ["a.b", "bad id", "x" * 65, "na%C3%AFve"])
def test_index_rejects_invalid_document_id(document_id, tmp_path):
    response = upload(document_id=document_id)

    assert response.status_code == 422 and error(response)["error"] == "invalid_document_id"
    assert list(tmp_path.iterdir()) == []


def test_path_traversal_document_id_never_reaches_the_index_folder(tmp_path):
    response = client.post("/rag/documents/..%2F..%2Fescape", files={"file": ("a.pdf", make_pdf(BIO), "application/pdf")})

    assert response.status_code in (404, 422)  # rejected by routing or by ID validation
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize(("pdf", "status", "code"), [
    (b"%PDF-1.7 broken", 422, "corrupted_pdf"),
    (make_pdf([None, None]), 422, "no_extractable_text"),
    (make_pdf(["secret"], password="pw"), 422, "encrypted_pdf"),
])
def test_index_rejects_bad_pdf_content(pdf, status, code):
    response = upload(pdf=pdf)

    assert response.status_code == status and error(response)["error"] == code


BAD_UPLOADS = [
    ({"filename": "notes.txt", "content_type": "text/plain", "pdf": b"hello"}, 415, "unsupported_file_type"),
    ({"content_type": "image/png"}, 415, "unsupported_file_type"),
    ({"pdf": b"just text pretending to be a pdf"}, 415, "unsupported_file_type"),
    ({"pdf": b""}, 400, "empty_file"),
]


@pytest.mark.parametrize(("kwargs", "status", "code"), BAD_UPLOADS)
def test_index_upload_validation_matches_milestone_2_exactly(kwargs, status, code):
    rag = upload(**kwargs)
    data = make_pdf(BIO) if kwargs.get("pdf") is None else kwargs["pdf"]
    milestone2 = client.post("/documents/upload", files={"file": (kwargs.get("filename", "biology.pdf"), data,
                                                                  kwargs.get("content_type", "application/pdf"))})

    assert rag.status_code == milestone2.status_code == status
    assert rag.json() == milestone2.json()  # identical error body: no drift between the two copies
    assert error(rag)["error"] == code


def test_index_upload_size_limit_matches_milestone_2(monkeypatch):
    monkeypatch.setattr(config, "MAX_UPLOAD_BYTES", 100)
    monkeypatch.setattr(config, "MAX_UPLOAD_MB", 0)

    rag = upload()
    milestone2 = client.post("/documents/upload", files={"file": ("biology.pdf", make_pdf(BIO), "application/pdf")})

    assert rag.status_code == milestone2.status_code == 413 and rag.json() == milestone2.json()


def test_index_missing_file_is_rejected():
    assert client.post("/rag/documents/bio").status_code == 422


def test_failed_reindex_keeps_previous_index_and_hides_details(monkeypatch):
    upload()

    def broken(*args, **kwargs):
        raise OSError("disk full at /home/faysal/secret/path")

    monkeypatch.setattr(rag_api, "index_document", broken)
    response = upload(pdf=make_pdf(CHEM))
    monkeypatch.undo()

    assert response.status_code == 500 and error(response)["error"] == "indexing_failed"
    assert "/home" not in response.text and "Traceback" not in response.text
    assert ask().json()["refused"] is False  # previous index still answers


# --- answering ------------------------------------------------------------------------

def test_ask_success_returns_structured_answer(llm):
    upload()

    response = ask()

    assert response.status_code == 200
    body = response.json()
    assert body["answer"] == "Meiosis produces four genetically different gametes [S1]."
    assert (body["refused"], body["refusal_reason"], body["llm_called"], body["truncated"]) == (False, None, True, False)
    assert body["citations"] == [{"label": "S1", "document_id": "bio", "chunk_id": "bio:biology.pdf#p2-c0",
                                  "filename": "biology.pdf", "page_number": 2, "chunk_index": 0,
                                  "score": body["citations"][0]["score"]}]
    assert body["invalid_citations"] == []
    assert body["support_verified"] is False and body["citation_note"] == CITATION_NOTE
    top = body["retrieved"][0]
    assert (top["rank"], top["document_id"], top["page_number"], top["label"], top["above_min_score"]) == (
        1, "bio", 2, "S1", True)
    assert len(llm.calls) == 1


def test_ask_across_two_documents(llm, monkeypatch):
    upload("bio")
    upload("chem", pdf=make_pdf(CHEM), filename="chemistry.pdf")
    monkeypatch.setattr(config, "RAG_MIN_SCORE", 0.2)
    llm.replies = ["Covalent bonds share electron pairs [S1]; meiosis makes gametes [S2]."]

    body = ask(document_ids=["bio", "chem"], top_k=3,
               question="Which bonds share electron pairs and how does meiosis produce gametes?").json()

    assert [s["document_id"] for s in body["retrieved"]] == ["chem", "bio", "chem"]
    assert {(c["label"], c["document_id"], c["filename"]) for c in body["citations"]} == {
        ("S1", "chem", "chemistry.pdf"), ("S2", "bio", "biology.pdf")}


def test_insufficient_evidence_refuses_without_llm_call(llm):
    upload()

    response = ask(question="Who won the football world cup in 1998?")

    assert response.status_code == 200
    body = response.json()
    assert (body["refused"], body["refusal_reason"], body["answer"], body["llm_called"]) == (
        True, "no_relevant_sources", REFUSAL_TEXT, False)
    assert llm.calls == []


@pytest.mark.parametrize(("reply", "reason", "invalid"), [
    ("Meiosis produces gametes [S7].", "only_invalid_citations", ["S7"]),
    ("Meiosis produces gametes.", "no_citations", []),
    (REFUSAL_TEXT, "model_refused", []),
    # 9g: a reply that starts with the refusal sentence is a refusal even with a citation after it.
    (f"{REFUSAL_TEXT} However, meiosis produces gametes [S1].", "model_refused", []),
    ("I don’t know based on the provided documents. Meiosis produces gametes [S1].", "model_refused", []),
    ("", "no_citations", []),
])
def test_refusals_are_200_with_reason(llm, reply, reason, invalid):
    upload()
    llm.replies = [reply]

    body = ask().json()

    assert (body["refused"], body["refusal_reason"], body["answer"]) == (True, reason, REFUSAL_TEXT)
    assert body["invalid_citations"] == invalid and body["raw_llm_text"] == reply
    assert body["citations"] == []  # nothing from a refused reply is presented as cited


def test_mixed_citations_are_reported(llm):
    upload()
    llm.replies = ["Gametes [S1]. Mars [S9]."]

    body = ask().json()

    assert body["refused"] is False and body["invalid_citations"] == ["S9"]


# --- validation -----------------------------------------------------------------------

@pytest.mark.parametrize(("body", "code"), [
    ({"question": ""}, "invalid_question"),
    ({"question": "   "}, "invalid_question"),
    ({"question": "x" * 1001}, "invalid_question"),
    ({"document_ids": []}, "invalid_request"),
    ({"document_ids": ["bio"] * 21}, "invalid_request"),
    ({"top_k": 0}, "invalid_request"),
    ({"top_k": 11}, "invalid_request"),
    ({"document_ids": ["../bio"]}, "invalid_document_id"),
])
def test_ask_validation_errors_are_422_with_codes(body, code, llm):
    upload()

    response = ask(**body)

    assert response.status_code == 422 and error(response)["error"] == code
    assert llm.calls == []


@pytest.mark.parametrize("payload", [{}, {"question": "q"}, {"document_ids": "bio", "question": "q"},
                                     {"document_ids": ["bio"], "question": 5}, {"document_ids": ["bio"],
                                                                                "question": "q", "top_k": "x"}])
def test_malformed_ask_body_is_422(payload):
    assert client.post("/rag/ask", json=payload).status_code == 422


def test_non_json_body_is_422():
    response = client.post("/rag/ask", content=b"not json", headers={"Content-Type": "application/json"})

    assert response.status_code == 422


def test_missing_document_is_404(llm):
    upload()

    response = ask(document_ids=["bio", "never-indexed"])

    assert response.status_code == 404 and error(response)["error"] == "document_not_indexed"
    assert "never-indexed" in error(response)["message"] and llm.calls == []


# --- LLM and index errors ----------------------------------------------------------------

@pytest.mark.parametrize(("exc", "status", "code"), [
    (LLMUnavailableError("Cannot reach http://127.0.0.1:8090 (refused)"), 503, "llm_unavailable"),
    (LLMTimeoutError("did not answer within 180 s"), 504, "llm_timeout"),
    (LLMResponseError("HTTP 500 from server"), 502, "llm_bad_response"),
    (LLMConfigError("bad url"), 500, "llm_config_error"),
])
def test_llm_errors_map_to_http_status(llm, exc, status, code):
    upload()
    llm.error = exc

    response = ask()

    assert response.status_code == status and error(response)["error"] == code
    assert "127.0.0.1" not in response.text and "Traceback" not in response.text


def test_default_llm_client_reports_503_when_server_is_down(monkeypatch):
    # Use the real LlamaServerClient dependency; only its network call is stubbed (no server is started).
    upload()
    app.dependency_overrides.pop(rag_api.get_llm_client)

    def refused(request, timeout):
        raise urllib.error.URLError(ConnectionRefusedError(111, "Connection refused"))

    monkeypatch.setattr(llm_client, "_urlopen", refused)
    response = ask()

    assert response.status_code == 503 and error(response)["error"] == "llm_unavailable"
    assert "Start llama-server" in error(response)["message"]


def test_misconfigured_llm_url_is_500_without_details(monkeypatch):
    upload()
    app.dependency_overrides.pop(rag_api.get_llm_client)
    monkeypatch.setattr(config, "LLM_URL", "https://api.example.com/v1")

    response = ask()

    assert response.status_code == 500 and error(response)["error"] == "llm_config_error"
    assert "example.com" not in response.text


def test_corrupt_index_is_500_without_details(tmp_path):
    upload()
    info = tmp_path / "bio" / "document.json"
    info.write_text(json.dumps({"format_version": 1, "document_id": "other"}), encoding="utf-8")

    response = ask()

    assert response.status_code == 500 and error(response)["error"] == "corrupt_index"
    assert str(tmp_path) not in response.text and "other" not in response.text


def test_damaged_faiss_file_is_500_without_paths(tmp_path):
    upload()
    (tmp_path / "bio" / "index.faiss").write_bytes(b"garbage")

    response = ask()

    assert response.status_code == 500 and error(response)["error"] == "search_failed"
    assert str(tmp_path) not in response.text


# --- separation of the LLM server --------------------------------------------------------

def test_app_never_starts_a_process():
    import app.main as main_module

    for module in (rag_api, indexing, llm_client, main_module):
        source = open(module.__file__, encoding="utf-8").read()
        assert "subprocess" not in source and "Popen" not in source, module.__name__


def test_routes_are_published_in_openapi():
    paths = client.get("/openapi.json").json()["paths"]

    assert set(paths["/rag/documents/{document_id}"]) == {"post", "delete"}  # delete added in Milestone 8e
    assert set(paths["/rag/ask"]) == {"post"}
    assert "/documents/upload" in paths and "/health" in paths  # Milestone 1-2 endpoints still there


def test_numeric_document_ids_from_laravel_are_accepted(llm):
    upload("42")

    response = client.post("/rag/ask", json={"document_ids": [42], "question": "What does meiosis produce in gametes?"})

    assert response.status_code == 200
    assert response.json()["citations"][0]["document_id"] == "42"


@pytest.mark.parametrize("bad_id", [True, 4.2, None, {"id": 1}])
def test_non_integer_non_string_document_ids_are_still_rejected(bad_id):
    assert client.post("/rag/ask", json={"document_ids": [bad_id], "question": "q?"}).status_code == 422


def test_busy_llm_is_reported_as_503(llm):
    upload()
    llm.error = LLMUnavailableError("The local LLM is busy with another request.")

    response = ask()

    assert response.status_code == 503 and error(response)["error"] == "llm_unavailable"


# --- DELETE /rag/documents/{document_id} (Milestone 8e) --------------------------------

def test_delete_index_endpoint(tmp_path):
    upload()

    assert client.delete("/rag/documents/bio").status_code == 204
    assert not (tmp_path / "bio").exists()
    response = ask()
    assert response.status_code == 404 and error(response)["error"] == "document_not_indexed"


def test_delete_index_that_does_not_exist_is_404():
    response = client.delete("/rag/documents/never-indexed")

    assert response.status_code == 404 and error(response)["error"] == "document_not_indexed"


@pytest.mark.parametrize("document_id", ["a.b", "bad id", "x" * 65])
def test_delete_index_rejects_invalid_ids(document_id):
    response = client.delete(f"/rag/documents/{document_id}")

    assert response.status_code == 422 and error(response)["error"] == "invalid_document_id"


def test_delete_index_disk_error_is_500_without_details(monkeypatch):
    upload()

    def broken(*args, **kwargs):
        raise OSError("permission denied: /home/faysal/secret/indexes/bio")

    monkeypatch.setattr(rag_api, "delete_document_index", broken)
    response = client.delete("/rag/documents/bio")

    assert response.status_code == 500 and error(response)["error"] == "delete_failed"
    assert "/home" not in response.text


def test_delete_index_is_published_in_openapi():
    assert "delete" in client.get("/openapi.json").json()["paths"]["/rag/documents/{document_id}"]


def test_index_after_delete_is_410_and_creates_nothing(tmp_path):
    """8e race review: DELETE (even a 404 one) retires the ID, so a late POST can't recreate it."""
    assert client.delete("/rag/documents/bio").status_code == 404  # nothing indexed yet

    response = upload()

    assert response.status_code == 410 and error(response)["error"] == "document_deleted"
    assert not (tmp_path / "bio").exists()
    assert client.delete("/rag/documents/bio").status_code == 404  # repeated deletes stay harmless
    response = ask()
    assert response.status_code == 404 and error(response)["error"] == "document_not_indexed"
