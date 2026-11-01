"""Turn text chunks into embedding vectors with a local Sentence Transformers model.

An embedding is a list of numbers (384 for all-MiniLM-L6-v2) that captures
the meaning of a piece of text: texts with similar meaning get vectors that
point in a similar direction. Later, FAISS will compare a question's vector
with these chunk vectors to find the most relevant chunks.

Output format (ready for FAISS):
- `vectors` is a NumPy float32 array of shape (number_of_chunks, 384).
- Row i of `vectors` belongs to `chunks[i]`, which keeps all chunk metadata.
- Every vector is L2-normalized (length 1). For unit vectors, the dot product
  equals cosine similarity, so FAISS `IndexFlatIP` gives cosine search.

The model is loaded once per process and reused (see `get_model`).
"""

import threading
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np

from app import config
from app.documents.chunker import TextChunk


class EmbeddingError(Exception):
    """The model returned vectors we cannot safely use."""


@dataclass
class EmbeddedChunks:
    chunks: list[TextChunk]  # metadata + text, in the same order as `vectors`
    vectors: np.ndarray  # float32, shape (len(chunks), dimension), unit length

    @property
    def dimension(self) -> int:
        return self.vectors.shape[1]

    def __len__(self) -> int:
        return len(self.chunks)


_models: dict[str, Any] = {}
_models_lock = threading.Lock()


def _load_model(model_name: str) -> Any:
    """Load a model from the local cache, downloading it only the first time."""
    # Imported here, not at the top, because importing sentence_transformers
    # also imports PyTorch, which is slow. Modules that never embed stay fast.
    from sentence_transformers import SentenceTransformer

    try:
        # Use the cached copy without contacting Hugging Face at all.
        return SentenceTransformer(model_name, device=config.EMBEDDING_DEVICE, local_files_only=True)
    except OSError:
        # Not cached yet: download once (~90 MB for all-MiniLM-L6-v2).
        return SentenceTransformer(model_name, device=config.EMBEDDING_DEVICE)


def get_model(model_name: str | None = None) -> Any:
    """Return the shared model instance, loading it on first use only."""
    name = model_name or config.EMBEDDING_MODEL_NAME
    with _models_lock:  # FastAPI may call this from several threads at once
        if name not in _models:
            _models[name] = _load_model(name)
        return _models[name]


def clear_model_cache() -> None:
    """Forget loaded models (used by tests; frees memory if ever needed)."""
    with _models_lock:
        _models.clear()


def _normalize_and_validate(vectors: Any, expected_rows: int) -> np.ndarray:
    array = np.asarray(vectors, dtype=np.float32)
    dimension = config.EMBEDDING_DIMENSION

    if array.shape != (expected_rows, dimension):
        raise EmbeddingError(
            f"Expected embeddings of shape ({expected_rows}, {dimension}), got {array.shape}."
        )
    if not np.isfinite(array).all():
        raise EmbeddingError("The model returned NaN or infinite values.")

    # Compute lengths in float64: squaring large float32 values could overflow to inf.
    as_float64 = array.astype(np.float64)
    norms = np.linalg.norm(as_float64, axis=1, keepdims=True)
    if (norms == 0).any():
        raise EmbeddingError("The model returned an all-zero vector, which cannot be normalized.")
    return (as_float64 / norms).astype(np.float32)


def embed_texts(texts: Sequence[str], model: Any | None = None) -> np.ndarray:
    """Embed a list of strings. Returns float32 array of shape (len(texts), dimension).

    Texts are encoded in batches (config.EMBEDDING_BATCH_SIZE) for speed.
    An empty list returns an empty (0, dimension) array without loading the model.
    """
    if not texts:
        return np.empty((0, config.EMBEDDING_DIMENSION), dtype=np.float32)

    if model is None:
        model = get_model()
    vectors = model.encode(
        list(texts),
        batch_size=config.EMBEDDING_BATCH_SIZE,
        convert_to_numpy=True,
        normalize_embeddings=False,  # we normalize ourselves after validating
        show_progress_bar=False,
    )
    return _normalize_and_validate(vectors, expected_rows=len(texts))


def embed_chunks(chunks: Sequence[TextChunk], model: Any | None = None) -> EmbeddedChunks:
    """Embed every non-empty chunk, keeping each chunk's metadata next to its vector."""
    kept = [chunk for chunk in chunks if chunk.text.strip()]
    vectors = embed_texts([chunk.text for chunk in kept], model=model)
    return EmbeddedChunks(chunks=kept, vectors=vectors)
