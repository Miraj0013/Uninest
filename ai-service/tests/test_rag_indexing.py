"""Document indexing tests: fake embeddings, temporary index folders, no real model or LLM."""

import json
import os
import shutil
import threading

import numpy as np
import pytest

from app import config
from app.documents.pdf_extractor import CorruptedPDFError, NoExtractableTextError
from app.embeddings.embedder import EmbeddingError, embed_texts
from app.rag import indexing
from app.rag.indexing import (
    CorruptIndexError,
    DocumentNotIndexedError,
    InvalidDocumentIdError,
    index_document,
    load_document_index,
    validate_document_id,
)
from app.search.vector_store import VectorStore
from tests.pdf_factory import make_pdf
from tests.test_embedder import FakeModel

BIO_PDF = make_pdf(["Mitosis produces two identical cells.", None, "Meiosis produces four gametes."])
CHEM_PDF = make_pdf(["Covalent bonds share electrons.", "Ionic bonds transfer electrons."])


@pytest.fixture
def model():
    return FakeModel()


def build(tmp_path, model, document_id="doc-42", filename="lecture.pdf", pdf=BIO_PDF):
    return index_document(document_id, filename, pdf, model=model, index_root=tmp_path)


def chunk_view(store):
    return [(c.chunk_id, c.filename, c.page_number, c.chunk_index, c.text) for c in store.chunks]


def leftovers(tmp_path):
    return sorted(p.name for p in tmp_path.iterdir() if p.name.startswith("."))


# --- document IDs ---------------------------------------------------------------

@pytest.mark.parametrize("document_id", ["42", "doc-42", "Course_101", "a", "A" * 64, "x-Y_9"])
def test_valid_document_ids(document_id):
    assert validate_document_id(document_id) == document_id


@pytest.mark.parametrize("document_id", [
    "", "a/b", "../etc", "..", ".", "a.b", "a b", "doc 1", "A" * 65, "naïve", "a\n", "a\\b", "~home", None, 42, ["x"],
])
def test_invalid_document_ids_are_rejected(document_id):
    with pytest.raises(InvalidDocumentIdError):
        validate_document_id(document_id)


def test_invalid_id_writes_nothing(tmp_path, model):
    with pytest.raises(InvalidDocumentIdError):
        index_document("../escape", "x.pdf", BIO_PDF, model=model, index_root=tmp_path)

    assert list(tmp_path.iterdir()) == []
    assert not (tmp_path.parent / "escape").exists()


# --- indexing and metadata ----------------------------------------------------------

def test_index_document_writes_one_folder_with_three_files(tmp_path, model):
    result = build(tmp_path, model)

    assert result.index_dir == tmp_path / "doc-42"
    assert sorted(p.name for p in result.index_dir.iterdir()) == ["document.json", "index.faiss", "metadata.json"]
    assert (result.document_id, result.filename, result.total_pages, result.chunk_count) == ("doc-42", "lecture.pdf", 3, 2)
    assert result.pages_without_text == [2]
    assert result.replaced_previous is False
    assert leftovers(tmp_path) == []


def test_chunk_ids_are_prefixed_and_metadata_preserved(tmp_path, model):
    build(tmp_path, model)

    store = load_document_index("doc-42", index_root=tmp_path).store
    assert chunk_view(store) == [
        ("doc-42:lecture.pdf#p1-c0", "lecture.pdf", 1, 0, "Mitosis produces two identical cells."),
        ("doc-42:lecture.pdf#p3-c0", "lecture.pdf", 3, 0, "Meiosis produces four gametes."),
    ]


def test_document_json_records_document_metadata(tmp_path, model):
    build(tmp_path, model)

    info = json.loads((tmp_path / "doc-42" / "document.json").read_text(encoding="utf-8"))
    assert info["document_id"] == "doc-42"
    assert info["filename"] == "lecture.pdf"
    assert (info["total_pages"], info["pages_without_text"], info["chunk_count"]) == (3, [2], 2)
    assert info["embedding_model"] == config.EMBEDDING_MODEL_NAME
    assert (info["chunk_size"], info["chunk_overlap"]) == (config.CHUNK_SIZE, config.CHUNK_OVERLAP)
    assert info["format_version"] == 1 and info["indexed_at"]


def test_filename_is_reduced_to_its_base_name(tmp_path, model):
    result = build(tmp_path, model, filename="/home/user/Uploads/  week 3\nnotes.pdf")

    assert result.filename == "week 3 notes.pdf"
    assert load_document_index("doc-42", tmp_path).store.chunks[0].chunk_id == "doc-42:week 3 notes.pdf#p1-c0"


def test_missing_filename_gets_a_default(tmp_path, model):
    assert build(tmp_path, model, filename="").filename == "document.pdf"


def test_default_index_root_comes_from_config(tmp_path, model, monkeypatch):
    monkeypatch.setattr(config, "INDEX_DIR", tmp_path / "indexes")

    result = index_document("doc-1", "a.pdf", BIO_PDF, model=model)

    assert result.index_dir == tmp_path / "indexes" / "doc-1"
    assert len(load_document_index("doc-1").store) == 2


def test_default_index_dir_is_inside_git_ignored_data_folder():
    assert config.INDEX_DIR.parts[-2:] == ("data", "indexes")


def test_loaded_index_finds_the_right_chunk_and_page(tmp_path, model):
    build(tmp_path, model)

    store = load_document_index("doc-42", tmp_path).store
    # FakeModel maps identical text to identical vectors, so a chunk's own text must rank first.
    top = store.search(embed_texts(["Meiosis produces four gametes."], model=model)[0], top_k=1)[0]
    assert (top.chunk.chunk_id, top.chunk.page_number, top.score) == ("doc-42:lecture.pdf#p3-c0", 3, pytest.approx(1.0))


def test_pdf_errors_pass_through_unchanged(tmp_path, model):
    with pytest.raises(CorruptedPDFError):
        build(tmp_path, model, pdf=b"%PDF-1.7 broken")
    with pytest.raises(NoExtractableTextError):
        build(tmp_path, model, pdf=make_pdf([None, None]))
    assert list(tmp_path.iterdir()) == []


# --- several documents / duplicate IDs -------------------------------------------------

def test_two_documents_with_the_same_filename_stay_separate(tmp_path, model):
    build(tmp_path, model, document_id="doc-1", filename="notes.pdf", pdf=BIO_PDF)
    build(tmp_path, model, document_id="doc-2", filename="notes.pdf", pdf=CHEM_PDF)

    one, two = load_document_index("doc-1", tmp_path).store, load_document_index("doc-2", tmp_path).store
    assert {c.chunk_id for c in one.chunks}.isdisjoint({c.chunk_id for c in two.chunks})
    assert all(c.chunk_id.startswith("doc-1:") for c in one.chunks)
    assert all(c.chunk_id.startswith("doc-2:") for c in two.chunks)
    assert "Covalent" not in " ".join(c.text for c in one.chunks)


def test_prefixed_ids_can_be_combined_without_duplicate_errors(tmp_path, model):
    for doc in ("doc-1", "doc-2"):
        build(tmp_path, model, document_id=doc, filename="notes.pdf", pdf=BIO_PDF)  # identical content
    stores = [load_document_index(d, tmp_path).store for d in ("doc-1", "doc-2")]

    combined = VectorStore()
    for s in stores:
        combined.add(s.chunks, np.vstack([s.index.reconstruct(i) for i in range(len(s))]))
    assert len(combined) == 4  # unprefixed IDs would have raised DuplicateChunkIdError


def test_chunk_ids_are_unique_within_a_document(tmp_path, model):
    # One sentence per line: make_pdf writes text unwrapped, so long single lines would be clipped.
    page = "\n".join(f"Sentence {i} about photosynthesis." for i in range(40))  # ~1,400 characters
    build(tmp_path, model, pdf=make_pdf([page, page]))

    store = load_document_index("doc-42", tmp_path).store
    ids = [c.chunk_id for c in store.chunks]
    assert len(ids) == len(set(ids)) >= 4  # at least 2 chunks per page
    assert [c.chunk_index for c in store.chunks if c.page_number == 1] == list(range(len(ids) // 2))


# --- re-indexing ----------------------------------------------------------------------

def test_reindexing_the_same_document_replaces_it(tmp_path, model):
    build(tmp_path, model, pdf=BIO_PDF)

    result = build(tmp_path, model, pdf=CHEM_PDF, filename="chem.pdf")

    assert result.replaced_previous is True
    loaded = load_document_index("doc-42", tmp_path)
    assert [c.text for c in loaded.store.chunks] == ["Covalent bonds share electrons.", "Ionic bonds transfer electrons."]
    assert loaded.info["filename"] == "chem.pdf"
    assert leftovers(tmp_path) == []  # no temp or backup folders left behind


def previous_index_is_intact(tmp_path):
    loaded = load_document_index("doc-42", tmp_path)
    assert [c.text for c in loaded.store.chunks] == ["Mitosis produces two identical cells.",
                                                     "Meiosis produces four gametes."]
    assert loaded.info["filename"] == "lecture.pdf"
    assert leftovers(tmp_path) == []


def test_failed_extraction_keeps_previous_index(tmp_path, model):
    build(tmp_path, model)

    with pytest.raises(CorruptedPDFError):
        build(tmp_path, model, pdf=b"%PDF-1.7 broken")

    previous_index_is_intact(tmp_path)


def test_failed_embedding_keeps_previous_index(tmp_path, model):
    build(tmp_path, model)

    with pytest.raises(EmbeddingError):
        build(tmp_path, FakeModel(dimension=12), pdf=CHEM_PDF)  # wrong vector size

    previous_index_is_intact(tmp_path)


def test_failed_save_keeps_previous_index(tmp_path, model, monkeypatch):
    build(tmp_path, model)
    real_save = VectorStore.save

    def save_then_crash(self, directory):
        real_save(self, directory)
        raise OSError("disk full")

    monkeypatch.setattr(VectorStore, "save", save_then_crash)
    with pytest.raises(OSError, match="disk full"):
        build(tmp_path, model, pdf=CHEM_PDF)

    previous_index_is_intact(tmp_path)


def test_new_index_failing_its_check_is_never_swapped_in(tmp_path, model, monkeypatch):
    build(tmp_path, model)
    real_check = indexing._check_index

    def failing_check(directory, document_id):
        if ".tmp-" in directory.name:
            raise CorruptIndexError("simulated bad new index")
        return real_check(directory, document_id)

    monkeypatch.setattr(indexing, "_check_index", failing_check)
    with pytest.raises(CorruptIndexError, match="simulated"):
        build(tmp_path, model, pdf=CHEM_PDF)

    previous_index_is_intact(tmp_path)


def test_failed_swap_rolls_back_to_previous_index(tmp_path, model, monkeypatch):
    build(tmp_path, model)
    real_replace = os.replace

    def replace_failing_on_new_index(src, dst):
        if ".tmp-" in str(src):
            raise OSError("rename failed")
        return real_replace(src, dst)

    monkeypatch.setattr(indexing.os, "replace", replace_failing_on_new_index)
    with pytest.raises(OSError, match="rename failed"):
        build(tmp_path, model, pdf=CHEM_PDF)
    monkeypatch.setattr(indexing.os, "replace", real_replace)

    previous_index_is_intact(tmp_path)


def test_crash_between_swap_renames_is_recovered_on_load(tmp_path, model):
    build(tmp_path, model)
    # Simulate a power cut after "final -> backup" but before "new -> final".
    os.replace(tmp_path / "doc-42", tmp_path / ".doc-42.old-deadbeef")

    previous_index_is_intact_after_recovery = load_document_index("doc-42", tmp_path)

    assert len(previous_index_is_intact_after_recovery.store) == 2
    assert (tmp_path / "doc-42").is_dir() and leftovers(tmp_path) == []


def test_crash_leftovers_are_cleaned_before_reindexing(tmp_path, model):
    build(tmp_path, model)
    os.replace(tmp_path / "doc-42", tmp_path / ".doc-42.old-deadbeef")
    (tmp_path / ".doc-42.tmp-cafe").mkdir()  # half-written new index from the crash

    result = build(tmp_path, model, pdf=CHEM_PDF)

    assert result.replaced_previous is True
    assert len(load_document_index("doc-42", tmp_path).store) == 2
    assert leftovers(tmp_path) == []


def test_first_index_failure_leaves_no_folder(tmp_path, model):
    with pytest.raises(EmbeddingError):
        build(tmp_path, FakeModel(dimension=12))

    assert list(tmp_path.iterdir()) == []
    with pytest.raises(DocumentNotIndexedError):
        load_document_index("doc-42", tmp_path)


def test_concurrent_reindexing_of_one_document_is_serialized(tmp_path, model):
    errors = []

    def worker(pdf):
        try:
            build(tmp_path, model, pdf=pdf)
        except Exception as exc:  # pragma: no cover - reported below
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(BIO_PDF if i % 2 else CHEM_PDF,)) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert errors == []
    assert len(load_document_index("doc-42", tmp_path).store) == 2
    assert leftovers(tmp_path) == []


# --- loading ------------------------------------------------------------------------

def test_loading_unknown_document_fails_clearly(tmp_path):
    with pytest.raises(DocumentNotIndexedError, match="has not been indexed"):
        load_document_index("never-indexed", tmp_path)


def test_loading_with_invalid_id_is_rejected(tmp_path):
    with pytest.raises(InvalidDocumentIdError):
        load_document_index("../doc-42", tmp_path)


def test_index_folder_belonging_to_another_document_is_rejected(tmp_path, model):
    build(tmp_path, model, document_id="doc-1")
    shutil.copytree(tmp_path / "doc-1", tmp_path / "doc-2")

    with pytest.raises(CorruptIndexError, match="contains document 'doc-1'"):
        load_document_index("doc-2", tmp_path)


def test_chunks_from_another_document_are_detected(tmp_path, model):
    build(tmp_path, model, document_id="doc-1")
    shutil.copytree(tmp_path / "doc-1", tmp_path / "doc-2")
    info_path = tmp_path / "doc-2" / "document.json"
    info = json.loads(info_path.read_text(encoding="utf-8"))
    info["document_id"] = "doc-2"
    info_path.write_text(json.dumps(info), encoding="utf-8")

    with pytest.raises(CorruptIndexError, match="chunks from another document"):
        load_document_index("doc-2", tmp_path)


@pytest.mark.parametrize("damage", ["delete", "garbage", "count"])
def test_damaged_document_json_is_detected(tmp_path, model, damage):
    build(tmp_path, model)
    info_path = tmp_path / "doc-42" / "document.json"
    if damage == "delete":
        info_path.unlink()
    elif damage == "garbage":
        info_path.write_text("{not json", encoding="utf-8")
    else:
        info = json.loads(info_path.read_text(encoding="utf-8"))
        info["chunk_count"] = 99
        info_path.write_text(json.dumps(info), encoding="utf-8")

    with pytest.raises(CorruptIndexError):
        load_document_index("doc-42", tmp_path)
