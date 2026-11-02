"""Local vector search over embedded chunks with FAISS.

How it works:
- Every chunk has a 384-number vector of length 1 (from the embedder).
- FAISS `IndexFlatIP` stores those vectors and, for a query vector, computes
  the inner (dot) product with every stored vector. For length-1 vectors the
  dot product *is* cosine similarity: 1.0 = same direction (same meaning),
  0 = unrelated. The highest scores are returned first.
- "Flat" means exact brute-force search. That is fast enough for tens of
  thousands of chunks on a laptop CPU and needs no training step.

How vectors map back to chunks:
- FAISS only stores numbers and gives each vector a position ID 0, 1, 2, ...
  in the order they were added. `self.chunks[i]` is the chunk for FAISS ID i,
  so a search hit with ID i is looked up as `self.chunks[i]`.
- Chunk IDs must be unique; duplicates are rejected before anything is added.

Saving: a directory with `index.faiss` (FAISS's own binary format) and
`metadata.json` (plain JSON with chunk text and metadata; no pickle).
"""

import json
import os
from collections import Counter
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import faiss
import numpy as np

from app import config
from app.documents.chunker import TextChunk
from app.embeddings.embedder import EmbeddedChunks

INDEX_FILENAME = "index.faiss"
METADATA_FILENAME = "metadata.json"
FORMAT_VERSION = 1

# Vectors must have length 1 for inner product == cosine similarity.
# float32 rounding leaves tiny errors, so allow a small tolerance.
NORM_TOLERANCE = 1e-3

CHUNK_FIELDS = {"chunk_id": str, "filename": str, "page_number": int, "chunk_index": int, "text": str}


class VectorStoreError(ValueError):
    """Invalid vectors, settings or saved files."""


class DuplicateChunkIdError(VectorStoreError):
    """A chunk ID appears twice, which would make search results ambiguous."""


@dataclass
class SearchResult:
    rank: int  # 1 = most similar
    score: float  # cosine similarity, from -1.0 to 1.0
    chunk: TextChunk


def _validate_vectors(vectors: Any, dimension: int, what: str = "vectors") -> np.ndarray:
    """Check shape, type, finiteness and length; return a contiguous float32 copy."""
    array = np.asarray(vectors)
    if not np.issubdtype(array.dtype, np.floating):
        raise VectorStoreError(f"{what} must contain floating-point numbers, got dtype {array.dtype}.")
    if array.ndim != 2 or array.shape[1] != dimension:
        raise VectorStoreError(f"{what} must have shape (n, {dimension}), got {array.shape}.")
    if not np.isfinite(array).all():
        raise VectorStoreError(f"{what} contain NaN or infinite values.")

    array = np.ascontiguousarray(array, dtype=np.float32)
    norms = np.linalg.norm(array.astype(np.float64), axis=1)
    if len(norms) and np.abs(norms - 1.0).max() > NORM_TOLERANCE:
        raise VectorStoreError(
            f"{what} must be normalized to length 1 (use the embedder's output); "
            f"found lengths between {norms.min():.4f} and {norms.max():.4f}."
        )
    return array


def _validate_top_k(top_k: Any) -> int:
    # bool is a subclass of int in Python, so reject it explicitly.
    if isinstance(top_k, bool) or not isinstance(top_k, (int, np.integer)):
        raise VectorStoreError(f"top_k must be a whole number, got {top_k!r}.")
    if top_k < 1:
        raise VectorStoreError(f"top_k must be at least 1, got {top_k}.")
    return int(top_k)


class VectorStore:
    """A FAISS index plus the chunk metadata for every stored vector."""

    def __init__(self, dimension: int | None = None):
        self.dimension = config.EMBEDDING_DIMENSION if dimension is None else dimension
        self.index = faiss.IndexFlatIP(self.dimension)
        self.chunks: list[TextChunk] = []  # chunks[i] belongs to FAISS ID i
        self._chunk_ids: set[str] = set()

    def __len__(self) -> int:
        return self.index.ntotal

    @classmethod
    def from_embeddings(cls, embedded: EmbeddedChunks) -> "VectorStore":
        """Build a store from the embedder's output (Milestone 4)."""
        store = cls()
        store.add(embedded.chunks, embedded.vectors)
        return store

    def add(self, chunks: list[TextChunk], vectors: Any) -> None:
        """Add chunks and their vectors. Nothing is added if any check fails."""
        if len(chunks) == 0 and np.asarray(vectors).size == 0:
            return
        array = _validate_vectors(vectors, self.dimension)
        if len(chunks) != array.shape[0]:
            raise VectorStoreError(f"Got {len(chunks)} chunks but {array.shape[0]} vectors.")
        for chunk in chunks:  # same rules as load(), so every saved index can be loaded again
            _validate_chunk(chunk)

        new_ids = [chunk.chunk_id for chunk in chunks]
        repeated = {cid for cid, count in Counter(new_ids).items() if count > 1}
        already_stored = self._chunk_ids.intersection(new_ids)
        if repeated or already_stored:
            duplicates = sorted(repeated | already_stored)
            raise DuplicateChunkIdError(f"Duplicate chunk IDs: {duplicates[:5]}.")

        self.index.add(array)
        self.chunks.extend(chunks)
        self._chunk_ids.update(new_ids)

    def search(self, query_vector: Any, top_k: int | None = None) -> list[SearchResult]:
        """Return up to top_k most similar chunks, highest score first.

        query_vector is one normalized embedding, shape (dimension,) or (1, dimension),
        e.g. `embed_texts([question])[0]`. An empty store returns [].
        """
        k = _validate_top_k(config.SEARCH_TOP_K if top_k is None else top_k)
        query = np.asarray(query_vector)
        if query.ndim == 1:
            query = query.reshape(1, -1)
        query = _validate_vectors(query, self.dimension, what="query vector")
        if query.shape[0] != 1:
            raise VectorStoreError(f"Search takes exactly one query vector, got {query.shape[0]}.")

        if len(self) == 0:
            return []

        scores, ids = self.index.search(query, min(k, len(self)))
        results = []
        for score, faiss_id in zip(scores[0], ids[0]):
            if faiss_id < 0:  # FAISS pads with -1 when it has fewer results
                continue
            similarity = float(np.clip(score, -1.0, 1.0))  # remove float rounding above 1.0
            results.append(SearchResult(rank=len(results) + 1, score=similarity, chunk=self.chunks[faiss_id]))
        return results

    def save(self, directory: str | Path) -> None:
        """Write index.faiss and metadata.json into `directory` (created if missing)."""
        directory = Path(directory)
        directory.mkdir(parents=True, exist_ok=True)
        metadata = {
            "format_version": FORMAT_VERSION,
            "embedding_model": config.EMBEDDING_MODEL_NAME,
            "dimension": self.dimension,
            "count": len(self),
            "chunks": [asdict(chunk) for chunk in self.chunks],  # in FAISS ID order
        }

        # Write to temporary names first, then rename, so a crash mid-save
        # never leaves a half-written index next to valid metadata.
        index_tmp = directory / (INDEX_FILENAME + ".tmp")
        metadata_tmp = directory / (METADATA_FILENAME + ".tmp")
        faiss.write_index(self.index, str(index_tmp))
        metadata_tmp.write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(index_tmp, directory / INDEX_FILENAME)
        os.replace(metadata_tmp, directory / METADATA_FILENAME)

    @classmethod
    def load(cls, directory: str | Path) -> "VectorStore":
        """Load a store saved with save(). Raises VectorStoreError if files are missing or inconsistent."""
        directory = Path(directory)
        index_path, metadata_path = directory / INDEX_FILENAME, directory / METADATA_FILENAME
        for path in (index_path, metadata_path):
            if not path.is_file():
                raise VectorStoreError(f"Missing file: {path}")

        try:
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise VectorStoreError(f"{metadata_path.name} is not valid JSON.") from exc
        if not isinstance(metadata, dict) or metadata.get("format_version") != FORMAT_VERSION:
            raise VectorStoreError(f"Unsupported metadata format in {metadata_path.name}.")
        if metadata.get("embedding_model") != config.EMBEDDING_MODEL_NAME:
            raise VectorStoreError(
                f"Index was built with {metadata.get('embedding_model')!r}, but the configured model is "
                f"{config.EMBEDDING_MODEL_NAME!r}. Rebuild the index with the current model."
            )

        try:
            index = faiss.read_index(str(index_path))
        except RuntimeError as exc:
            raise VectorStoreError(f"{index_path.name} is not a valid FAISS index.") from exc
        if not isinstance(index, faiss.IndexFlatIP):
            raise VectorStoreError(f"{index_path.name} is not an IndexFlatIP index.")

        if not isinstance(metadata.get("chunks"), list):
            raise VectorStoreError(f"{metadata_path.name} has no valid 'chunks' list.")
        chunks = [_chunk_from_dict(item) for item in metadata["chunks"]]
        if index.d != metadata.get("dimension"):
            raise VectorStoreError(f"Index dimension {index.d} does not match metadata {metadata.get('dimension')}.")
        if not (index.ntotal == metadata.get("count") == len(chunks)):
            raise VectorStoreError(
                f"Index has {index.ntotal} vectors but metadata lists {len(chunks)} chunks."
            )

        store = cls(dimension=index.d)
        ids = [chunk.chunk_id for chunk in chunks]
        if len(set(ids)) != len(ids):
            raise DuplicateChunkIdError(f"{metadata_path.name} contains duplicate chunk IDs.")
        store.index, store.chunks, store._chunk_ids = index, chunks, set(ids)
        return store


def _check_field_types(values: dict) -> None:
    for field, expected_type in CHUNK_FIELDS.items():
        value = values[field]
        if isinstance(value, bool) or not isinstance(value, expected_type):
            raise VectorStoreError(f"Chunk field {field!r} has the wrong type: {value!r:.50}")


def _validate_chunk(chunk: Any) -> None:
    if not isinstance(chunk, TextChunk):
        raise VectorStoreError(f"Expected a TextChunk, got {type(chunk).__name__}.")
    _check_field_types(asdict(chunk))


def _chunk_from_dict(item: Any) -> TextChunk:
    if not isinstance(item, dict) or set(item) != set(CHUNK_FIELDS):
        raise VectorStoreError(f"Invalid chunk entry in metadata: {item!r:.100}")
    _check_field_types(item)
    return TextChunk(**item)
