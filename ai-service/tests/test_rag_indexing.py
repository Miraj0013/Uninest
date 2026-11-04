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
    """Temporary/backup folders left in the index root (the deleted-ID registry doesn't count)."""
    return sorted(p.name for p in tmp_path.iterdir() if p.name.startswith(".") and p.name != ".deleted")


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


# --- deleting an index (Milestone 8e) ---------------------------------------------------

def test_delete_removes_the_index_and_leaves_nothing_behind(tmp_path, model):
    build(tmp_path, model)

    indexing.delete_document_index("doc-42", tmp_path)

    assert not (tmp_path / "doc-42").exists()
    assert leftovers(tmp_path) == []
    with pytest.raises(DocumentNotIndexedError):
        load_document_index("doc-42", tmp_path)


def test_delete_twice_or_unknown_raises_not_indexed(tmp_path, model):
    build(tmp_path, model)
    indexing.delete_document_index("doc-42", tmp_path)

    with pytest.raises(DocumentNotIndexedError):
        indexing.delete_document_index("doc-42", tmp_path)
    with pytest.raises(DocumentNotIndexedError):
        indexing.delete_document_index("never-indexed", tmp_path)
    with pytest.raises(DocumentNotIndexedError):
        indexing.delete_document_index("doc-42", tmp_path / "no-such-root")


def test_delete_rejects_invalid_ids_without_touching_disk(tmp_path, model):
    build(tmp_path, model)

    with pytest.raises(InvalidDocumentIdError):
        indexing.delete_document_index("../doc-42", tmp_path)
    assert (tmp_path / "doc-42").is_dir()


def test_delete_only_affects_its_own_document(tmp_path, model):
    build(tmp_path, model, document_id="doc-1")
    build(tmp_path, model, document_id="doc-2", pdf=CHEM_PDF)

    indexing.delete_document_index("doc-1", tmp_path)

    assert len(load_document_index("doc-2", tmp_path).store) == 2


def test_deleted_document_id_can_never_be_indexed_again(tmp_path, model):
    """Changed in the 8e race review: a deleted ID is retired for good (Laravel never reuses its UUIDs)."""
    build(tmp_path, model)
    indexing.delete_document_index("doc-42", tmp_path)

    with pytest.raises(indexing.DocumentDeletedError):
        build(tmp_path, model, pdf=CHEM_PDF)
    assert not (tmp_path / "doc-42").exists()
    assert leftovers(tmp_path) == []


def test_delete_waits_for_a_running_index_of_the_same_document(tmp_path, model, monkeypatch):
    """A delete that arrives mid-indexing must wait for the per-document lock, then remove the new index."""
    started, release = threading.Event(), threading.Event()
    real_embed = indexing.embed_chunks

    def slow_embed(chunks, model=None):
        started.set()
        release.wait(5)
        return real_embed(chunks, model=model)

    monkeypatch.setattr(indexing, "embed_chunks", slow_embed)
    indexer = threading.Thread(target=build, args=(tmp_path, model))
    indexer.start()
    assert started.wait(5)

    outcome = {}

    def delete():
        try:
            indexing.delete_document_index("doc-42", tmp_path)
            outcome["result"] = "deleted"
        except DocumentNotIndexedError:
            outcome["result"] = "not indexed"

    deleter = threading.Thread(target=delete)
    deleter.start()
    deleter.join(0.3)
    assert deleter.is_alive(), "delete must wait while the same document is being indexed"

    release.set()
    indexer.join(5)
    deleter.join(5)

    assert outcome["result"] == "deleted"  # it ran after indexing finished...
    assert not (tmp_path / "doc-42").exists()  # ...and removed the freshly built index
    assert leftovers(tmp_path) == []


def test_crash_between_rename_and_removal_never_leaves_a_loadable_index(tmp_path, model, monkeypatch):
    build(tmp_path, model)
    real_rmtree = shutil.rmtree

    def crash_rmtree(path, *args, **kwargs):
        if ".deleting-" in str(path):
            return  # simulate the process stopping before the folder is removed
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(indexing.shutil, "rmtree", crash_rmtree)
    indexing.delete_document_index("doc-42", tmp_path)
    monkeypatch.setattr(indexing.shutil, "rmtree", real_rmtree)

    assert any(".deleting-" in name for name in leftovers(tmp_path))  # leftover is there...
    with pytest.raises(DocumentNotIndexedError):
        load_document_index("doc-42", tmp_path)  # ...but can never be loaded

    with pytest.raises(DocumentNotIndexedError):
        indexing.delete_document_index("doc-42", tmp_path)  # a retried delete cleans it up
    assert leftovers(tmp_path) == []


def test_delete_also_removes_an_index_restored_from_an_interrupted_swap(tmp_path, model):
    build(tmp_path, model)
    os.replace(tmp_path / "doc-42", tmp_path / ".doc-42.old-deadbeef")  # crash mid-swap

    indexing.delete_document_index("doc-42", tmp_path)

    assert not (tmp_path / "doc-42").exists()
    assert leftovers(tmp_path) == []


# --- deleted IDs stay deleted (8e race review) ----------------------------------------
# Laravel can send DELETE before a queued/in-flight POST of the same document reaches us
# (several queue workers, retries, timeouts). Whatever the order, a deleted ID must never
# get an index again. Queue order is not relied on: the registry is checked under the lock.

def test_delete_before_the_first_index_still_blocks_that_index(tmp_path, model):
    """Exact race: DELETE runs (404, nothing indexed yet), then the queued POST arrives."""
    with pytest.raises(DocumentNotIndexedError):
        indexing.delete_document_index("doc-42", tmp_path)

    with pytest.raises(indexing.DocumentDeletedError):
        build(tmp_path, model)

    assert not (tmp_path / "doc-42").exists()
    assert leftovers(tmp_path) == []
    with pytest.raises(DocumentNotIndexedError):
        load_document_index("doc-42", tmp_path)


def test_index_waiting_for_the_lock_while_a_delete_finishes_is_refused(tmp_path, model):
    """The deleted-check happens after the lock is taken, not before waiting for it."""
    lock = indexing._document_lock("doc-42")
    lock.acquire()
    outcome = {}

    def index():
        try:
            build(tmp_path, model)
            outcome["result"] = "indexed"
        except indexing.DocumentDeletedError:
            outcome["result"] = "refused"

    indexer = threading.Thread(target=index)
    try:
        indexer.start()
        indexer.join(0.3)
        assert indexer.is_alive(), "index must wait for the lock"
        indexing._mark_deleted("doc-42", tmp_path)  # a delete completes while the index waits
    finally:
        lock.release()
    indexer.join(5)

    assert outcome["result"] == "refused"
    assert not (tmp_path / "doc-42").exists()


def test_delete_arriving_mid_index_removes_it_and_later_indexes_are_refused(tmp_path, model, monkeypatch):
    started, release = threading.Event(), threading.Event()
    real_embed = indexing.embed_chunks

    def slow_embed(chunks, model=None):
        started.set()
        release.wait(5)
        return real_embed(chunks, model=model)

    monkeypatch.setattr(indexing, "embed_chunks", slow_embed)
    indexer = threading.Thread(target=build, args=(tmp_path, model))
    indexer.start()
    assert started.wait(5)
    deleter = threading.Thread(target=indexing.delete_document_index, args=("doc-42", tmp_path))
    deleter.start()
    release.set()
    indexer.join(5)
    deleter.join(5)
    monkeypatch.setattr(indexing, "embed_chunks", real_embed)

    assert not (tmp_path / "doc-42").exists()
    with pytest.raises(indexing.DocumentDeletedError):
        build(tmp_path, model)  # e.g. a retried or second queued index job


def test_concurrent_index_and_delete_threads_never_leave_an_index(tmp_path, model):
    """Many workers at once, in no particular order: once any delete has run, nothing survives."""
    barrier = threading.Barrier(6)
    errors = []

    def index():
        barrier.wait()
        try:
            build(tmp_path, model)
        except indexing.DocumentDeletedError:
            pass
        except Exception as exc:  # anything else is a bug
            errors.append(exc)

    def delete():
        barrier.wait()
        try:
            indexing.delete_document_index("doc-42", tmp_path)
        except DocumentNotIndexedError:
            pass

    threads = [threading.Thread(target=f) for f in (index, delete, index, delete, index, index)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)

    assert errors == []
    assert not (tmp_path / "doc-42").exists()
    assert leftovers(tmp_path) == []
    with pytest.raises(indexing.DocumentDeletedError):
        build(tmp_path, model)


def test_retried_delete_after_a_partial_failure_finishes_the_job(tmp_path, model, monkeypatch):
    build(tmp_path, model)
    real_replace = os.replace

    def failing_replace(src, dst):
        if ".deleting-" in str(dst):
            raise OSError("disk hiccup")
        return real_replace(src, dst)

    monkeypatch.setattr(indexing.os, "replace", failing_replace)
    with pytest.raises(OSError):
        indexing.delete_document_index("doc-42", tmp_path)  # first try fails halfway
    monkeypatch.setattr(indexing.os, "replace", real_replace)

    # Already retired: no questions, no re-index, even before the retry.
    with pytest.raises(DocumentNotIndexedError):
        load_document_index("doc-42", tmp_path)
    with pytest.raises(indexing.DocumentDeletedError):
        build(tmp_path, model, pdf=CHEM_PDF)

    indexing.delete_document_index("doc-42", tmp_path)  # the retry removes the folder
    assert not (tmp_path / "doc-42").exists()
    assert leftovers(tmp_path) == []


def test_delete_that_cannot_record_the_id_changes_nothing(tmp_path, model, monkeypatch):
    build(tmp_path, model)

    def broken(*args, **kwargs):
        raise OSError("read-only file system")

    monkeypatch.setattr(indexing, "_mark_deleted", broken)
    with pytest.raises(OSError):
        indexing.delete_document_index("doc-42", tmp_path)

    assert len(load_document_index("doc-42", tmp_path).store) == 2  # untouched; the caller retries


def test_deleting_one_id_never_blocks_another(tmp_path, model):
    with pytest.raises(DocumentNotIndexedError):
        indexing.delete_document_index("doc-1", tmp_path)

    build(tmp_path, model, document_id="doc-10")
    build(tmp_path, model, document_id="doc-1x")
    assert len(load_document_index("doc-10", tmp_path).store) == 2


def test_the_deleted_id_is_flushed_to_disk_before_the_index_is_removed(tmp_path, model, monkeypatch):
    """Crash safety: the registry entry must be durable before anything is deleted."""
    build(tmp_path, model)
    events = []
    real_fsync, real_replace = os.fsync, os.replace
    monkeypatch.setattr(indexing.os, "fsync", lambda fd: (events.append("fsync"), real_fsync(fd))[1])
    monkeypatch.setattr(indexing.os, "replace", lambda a, b: (events.append("rename"), real_replace(a, b))[1])

    indexing.delete_document_index("doc-42", tmp_path)

    assert events[:3] == ["fsync", "fsync", "rename"]  # marker file + .deleted folder, then the index
    assert (tmp_path / indexing.DELETED_DIRNAME / "doc-42").exists()
