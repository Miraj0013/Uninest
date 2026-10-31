from fastapi.testclient import TestClient

from app import config
from app.main import app
from tests.pdf_factory import make_pdf

client = TestClient(app)


def upload(data: bytes, filename: str = "lecture.pdf", content_type: str = "application/pdf"):
    return client.post("/documents/upload", files={"file": (filename, data, content_type)})


def error_code(response) -> str:
    return response.json()["detail"]["error"]


def test_upload_extracts_pages():
    response = upload(make_pdf(["Intro to algorithms", "Big-O notation", "Sorting"]))

    assert response.status_code == 200
    body = response.json()
    assert body["filename"] == "lecture.pdf"
    assert body["total_pages"] == 3
    assert body["pages"] == [
        {"page_number": 1, "text": "Intro to algorithms"},
        {"page_number": 2, "text": "Big-O notation"},
        {"page_number": 3, "text": "Sorting"},
    ]
    assert body["pages_without_text"] == []
    assert body["warnings"] == []


def test_upload_warns_about_pages_without_text():
    response = upload(make_pdf(["Typed page", None], image_pages=(2,)))

    assert response.status_code == 200
    body = response.json()
    assert body["pages_without_text"] == [2]
    assert "page(s) 2" in body["warnings"][0]


def test_rejects_non_pdf_extension():
    response = upload(b"hello", filename="notes.txt", content_type="text/plain")

    assert response.status_code == 415
    assert error_code(response) == "unsupported_file_type"


def test_rejects_pdf_extension_with_non_pdf_content():
    response = upload(b"just some text pretending to be a pdf")

    assert response.status_code == 415
    assert error_code(response) == "unsupported_file_type"


def test_rejects_wrong_content_type():
    response = upload(make_pdf(["x"]), content_type="image/png")

    assert response.status_code == 415


def test_rejects_corrupted_pdf():
    response = upload(b"%PDF-1.7\n\x00\x01garbage that is not a valid pdf")

    assert response.status_code == 422
    assert error_code(response) == "corrupted_pdf"


def test_rejects_zero_byte_file():
    response = upload(b"")

    assert response.status_code == 400
    assert error_code(response) == "empty_file"


def test_rejects_pdf_with_only_blank_pages():
    response = upload(make_pdf([None, None]))

    assert response.status_code == 422
    assert error_code(response) == "no_extractable_text"


def test_rejects_scanned_image_only_pdf():
    response = upload(make_pdf([None], image_pages=(1,)))

    assert response.status_code == 422
    assert error_code(response) == "no_extractable_text"
    assert "OCR" in response.json()["detail"]["message"]


def test_rejects_encrypted_pdf():
    response = upload(make_pdf(["Secret"], password="pw"))

    assert response.status_code == 422
    assert error_code(response) == "encrypted_pdf"


def test_rejects_file_over_size_limit(monkeypatch):
    monkeypatch.setattr(config, "MAX_UPLOAD_BYTES", 100)
    monkeypatch.setattr(config, "MAX_UPLOAD_MB", 0)

    response = upload(make_pdf(["This PDF is bigger than 100 bytes"]))

    assert response.status_code == 413
    assert error_code(response) == "file_too_large"


def test_missing_file_field_is_rejected():
    response = client.post("/documents/upload")

    assert response.status_code == 422
