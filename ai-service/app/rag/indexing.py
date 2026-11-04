"""Turn an uploaded PDF into a saved, searchable FAISS index for one document.

    PDF bytes
      -> extract_pdf_text   (text per page, page numbers kept)
      -> chunk_pages        (chunks never cross pages)
      -> prefix chunk IDs   ("42:lecture.pdf#p3-c0", unique across documents)
      -> embed_chunks       (384-number unit vectors, local MiniLM)
      -> VectorStore        (FAISS IndexFlatIP + chunk metadata)
      -> INDEX_DIR/<document_id>/  index.faiss + metadata.json + document.json

All existing modules are reused unchanged. Re-indexing is safe: the new index
is built and checked in a temporary folder first and only then swapped in, so a
failure at any step leaves the previous working index in place.

Deleting retires a document ID for good: it is recorded in INDEX_DIR/.deleted/
before the index is removed, and indexing or loading a recorded ID is refused.
Laravel never reuses an ID (random UUIDs), so a late or retried index request
can't bring a deleted document's index back, whatever order requests arrive in.
"""

import json
import os
import re
import shutil
import threading
import time
import uuid
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from app import config
from app.documents.chunker import chunk_pages
from app.documents.pdf_extractor import extract_pdf_text
from app.embeddings.embedder import embed_chunks
from app.search.vector_store import VectorStore

DOCUMENT_ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{1,64}")
DOCUMENT_INFO_FILENAME = "document.json"
DOCUMENT_INFO_VERSION = 1
DELETED_DIRNAME = ".deleted"  # registry of deleted IDs; can't collide with an ID (IDs have no dots)


class IndexingError(Exception):
    """Base class; `code` matches the API error codes."""

    code = "indexing_error"


class InvalidDocumentIdError(IndexingError):
    code = "invalid_document_id"


class DocumentNotIndexedError(IndexingError):
    code = "document_not_indexed"


class CorruptIndexError(IndexingError):
    code = "corrupt_index"


class DocumentDeletedError(IndexingError):
    """The ID was deleted earlier; it can never be indexed again."""

    code = "document_deleted"


@dataclass
class IndexResult:
    document_id: str
    filename: str
    index_dir: Path
    total_pages: int
    pages_without_text: list[int]
    chunk_count: int
    replaced_previous: bool  # True if an older index for this document was replaced


@dataclass
class DocumentIndex:
    document_id: str
    info: dict  # contents of document.json
    store: VectorStore


_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def _document_lock(document_id: str) -> threading.Lock:
    """One lock per document, so two re-indexes of the same document never overlap."""
    with _locks_guard:
        return _locks.setdefault(document_id, threading.Lock())


def validate_document_id(document_id: Any) -> str:
    """Allow 1–64 letters, digits, '_' or '-'. This also makes IDs safe as folder names."""
    if not isinstance(document_id, str) or not DOCUMENT_ID_PATTERN.fullmatch(document_id):
        raise InvalidDocumentIdError(
            f"Invalid document ID {document_id!r:.80}: use 1-64 letters, digits, '_' or '-'."
        )
    return document_id


def index_dir_for(document_id: str, index_root: str | Path | None = None) -> Path:
    root = Path(config.INDEX_DIR if index_root is None else index_root)
    return root / validate_document_id(document_id)


def _clean_filename(filename: str | None) -> str:
    name = " ".join(os.path.basename(filename or "").split())
    return name or "document.pdf"


def _recover_interrupted_swap(final_dir: Path) -> None:
    """If a crash happened between the two renames of a swap, put the old index back."""
    if final_dir.exists():
        return
    backups = sorted(final_dir.parent.glob(f".{final_dir.name}.old-*"))
    if backups:
        os.replace(backups[-1], final_dir)


def _deleted_marker(final_dir: Path) -> Path:
    return final_dir.parent / DELETED_DIRNAME / final_dir.name


def _is_deleted(final_dir: Path) -> bool:
    return _deleted_marker(final_dir).exists()


def _mark_deleted(document_id: str, index_root: str | Path | None = None) -> None:
    """Record that `document_id` was deleted (an empty file). Call with the document's lock held.

    The file and its folder are flushed to disk (fsync) before the delete goes on,
    so a power cut after DELETE answered can't make the service forget the ID.
    """
    marker = _deleted_marker(index_dir_for(document_id, index_root))
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.touch(exist_ok=True)
    for path, flags in ((marker, os.O_RDONLY), (marker.parent, os.O_RDONLY | os.O_DIRECTORY)):
        fd = os.open(path, flags)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def _remove_leftovers(final_dir: Path) -> None:
    for pattern in (f".{final_dir.name}.tmp-*", f".{final_dir.name}.old-*", f".{final_dir.name}.deleting-*"):
        for path in final_dir.parent.glob(pattern):
            shutil.rmtree(path, ignore_errors=True)


def index_document(document_id: str, filename: str, pdf_bytes: bytes, model: Any | None = None,
                   index_root: str | Path | None = None) -> IndexResult:
    """Build and save the index for one document, replacing any previous index atomically.

    Raises InvalidDocumentIdError, DocumentDeletedError (the ID was deleted before),
    the PDF extractor's PDFExtractionError subclasses, ChunkingConfigError,
    EmbeddingError or VectorStoreError. In every failure case the previous index
    (if any) is still there and still loads.
    """
    final_dir = index_dir_for(document_id, index_root)
    filename = _clean_filename(filename)

    with _document_lock(document_id):
        # Checked only after the lock is held: a delete that finished while this
        # request waited for the lock still wins.
        if _is_deleted(final_dir):
            raise DocumentDeletedError(f"Document {document_id!r} was deleted and can't be indexed again.")
        final_dir.parent.mkdir(parents=True, exist_ok=True)
        _recover_interrupted_swap(final_dir)
        _remove_leftovers(final_dir)
        tmp_dir = final_dir.parent / f".{document_id}.tmp-{uuid.uuid4().hex}"
        try:
            extracted = extract_pdf_text(pdf_bytes)
            chunks = [replace(chunk, chunk_id=f"{document_id}:{chunk.chunk_id}")
                      for chunk in chunk_pages(extracted.pages, filename)]
            store = VectorStore.from_embeddings(embed_chunks(chunks, model=model))

            info = {
                "format_version": DOCUMENT_INFO_VERSION,
                "document_id": document_id,
                "filename": filename,
                "total_pages": extracted.total_pages,
                "pages_without_text": extracted.pages_without_text,
                "chunk_count": len(store),
                "embedding_model": config.EMBEDDING_MODEL_NAME,
                "chunk_size": config.CHUNK_SIZE,
                "chunk_overlap": config.CHUNK_OVERLAP,
                "indexed_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            }
            store.save(tmp_dir)
            (tmp_dir / DOCUMENT_INFO_FILENAME).write_text(json.dumps(info, indent=2, ensure_ascii=False),
                                                          encoding="utf-8")
            _check_index(tmp_dir, document_id)  # never swap in an index that doesn't load
            replaced = _swap_in(tmp_dir, final_dir)
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)  # no-op after a successful swap

    return IndexResult(
        document_id=document_id, filename=filename, index_dir=final_dir, total_pages=extracted.total_pages,
        pages_without_text=extracted.pages_without_text, chunk_count=info["chunk_count"],
        replaced_previous=replaced,
    )


def _swap_in(tmp_dir: Path, final_dir: Path) -> bool:
    """Move the new index into place. If that fails, the old index is restored."""
    if not final_dir.exists():
        os.replace(tmp_dir, final_dir)
        return False
    backup = final_dir.parent / f".{final_dir.name}.old-{uuid.uuid4().hex}"
    os.replace(final_dir, backup)
    try:
        os.replace(tmp_dir, final_dir)
    except BaseException:
        os.replace(backup, final_dir)  # roll back to the previous working index
        raise
    shutil.rmtree(backup, ignore_errors=True)
    return True


def _check_index(directory: Path, document_id: str) -> DocumentIndex:
    """Load an index folder and make sure it belongs to `document_id` and is consistent."""
    store = VectorStore.load(directory)  # validates FAISS file, metadata and embedding model
    info_path = directory / DOCUMENT_INFO_FILENAME
    try:
        info = json.loads(info_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise CorruptIndexError(f"{DOCUMENT_INFO_FILENAME} for {document_id!r} is missing or unreadable.") from exc
    if not isinstance(info, dict) or info.get("format_version") != DOCUMENT_INFO_VERSION:
        raise CorruptIndexError(f"Unsupported {DOCUMENT_INFO_FILENAME} format for {document_id!r}.")
    if info.get("document_id") != document_id:
        raise CorruptIndexError(f"Index folder {document_id!r} contains document {info.get('document_id')!r}.")
    if info.get("chunk_count") != len(store):
        raise CorruptIndexError(f"Index for {document_id!r} has {len(store)} chunks, document.json says "
                                f"{info.get('chunk_count')}.")
    prefix = f"{document_id}:"
    if any(not chunk.chunk_id.startswith(prefix) for chunk in store.chunks):
        raise CorruptIndexError(f"Index for {document_id!r} contains chunks from another document.")
    return DocumentIndex(document_id=document_id, info=info, store=store)


def load_document_index(document_id: str, index_root: str | Path | None = None) -> DocumentIndex:
    """Load a document's saved index. Raises DocumentNotIndexedError if it was never indexed."""
    final_dir = index_dir_for(document_id, index_root)
    with _document_lock(document_id):
        if _is_deleted(final_dir):  # e.g. a delete that failed halfway and is waiting for its retry
            raise DocumentNotIndexedError(f"Document {document_id!r} has not been indexed.")
        if final_dir.parent.exists():
            _recover_interrupted_swap(final_dir)
        if not final_dir.is_dir():
            raise DocumentNotIndexedError(f"Document {document_id!r} has not been indexed.")
        return _check_index(final_dir, document_id)


def delete_document_index(document_id: str, index_root: str | Path | None = None) -> None:
    """Remove a document's saved index and retire its ID. Raises DocumentNotIndexedError if there was no index.

    The ID is recorded as deleted first, even when nothing is indexed yet, so an
    index request that arrives later (queued job, retry, slow upload) is refused.
    If recording fails, nothing is changed and the caller can retry.

    Takes the same per-document lock as indexing and loading, so a delete that
    arrives while the document is being indexed waits for that run to finish and
    then removes its result. The folder is first renamed in one step to a
    `.<id>.deleting-*` name that load_document_index never reads, then removed;
    if the process stops halfway, a retried delete cleans up the leftover.
    """
    final_dir = index_dir_for(document_id, index_root)
    with _document_lock(document_id):
        _mark_deleted(document_id, index_root)
        _recover_interrupted_swap(final_dir)
        if not final_dir.is_dir():
            _remove_leftovers(final_dir)
            raise DocumentNotIndexedError(f"Document {document_id!r} has not been indexed.")

        deleting_dir = final_dir.parent / f".{document_id}.deleting-{uuid.uuid4().hex}"
        os.replace(final_dir, deleting_dir)  # atomic: the index stops being loadable here
        shutil.rmtree(deleting_dir, ignore_errors=True)
        _remove_leftovers(final_dir)
