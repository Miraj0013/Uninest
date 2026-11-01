"""Embedding tests with a fake model, so no real model is downloaded or loaded."""

import hashlib

import numpy as np
import pytest

from app import config
from app.documents.chunker import TextChunk, chunk_pages
from app.documents.pdf_extractor import extract_pdf_text
from app.embeddings import embedder
from app.embeddings.embedder import EmbeddingError, embed_chunks, embed_texts, get_model
from tests.pdf_factory import make_pdf


class FakeModel:
    """Mimics SentenceTransformer.encode: same text -> same (unnormalized) vector."""

    def __init__(self, dimension: int = 384, output=None):
        self.dimension = dimension
        self.output = output  # if set, returned as-is to simulate a broken model
        self.calls: list[dict] = []

    def encode(self, sentences, batch_size, convert_to_numpy, normalize_embeddings, show_progress_bar):
        self.calls.append({"sentences": list(sentences), "batch_size": batch_size})
        if self.output is not None:
            return self.output
        rows = []
        for text in sentences:
            seed = int.from_bytes(hashlib.sha256(text.encode()).digest()[:4], "little")
            rows.append(np.random.default_rng(seed).normal(size=self.dimension) * 5)
        return np.array(rows)


def make_chunk(text: str, page: int = 1, index: int = 0, filename: str = "lecture.pdf") -> TextChunk:
    return TextChunk(
        chunk_id=f"{filename}#p{page}-c{index}", filename=filename, page_number=page, chunk_index=index, text=text
    )


@pytest.fixture
def fake_model(monkeypatch):
    """Install a FakeModel as the 'real' loader and count how often it is loaded."""
    model = FakeModel()
    loads = []

    def fake_loader(model_name):
        loads.append(model_name)
        return model

    monkeypatch.setattr(embedder, "_load_model", fake_loader)
    model.loads = loads
    return model


def test_every_non_empty_chunk_gets_one_vector(fake_model):
    chunks = [make_chunk("Arrays", 1, 0), make_chunk("Linked lists", 1, 1), make_chunk("Stacks", 2, 0)]

    result = embed_chunks(chunks)

    assert len(result) == 3
    assert result.vectors.shape == (3, 384)
    assert result.dimension == 384


def test_metadata_is_preserved_in_order(fake_model):
    chunks = [make_chunk("Arrays", 1, 0), make_chunk("Linked lists", 1, 1), make_chunk("Stacks", 3, 0, "dsa.pdf")]

    result = embed_chunks(chunks)

    assert [(c.chunk_id, c.filename, c.page_number, c.chunk_index, c.text) for c in result.chunks] == [
        ("lecture.pdf#p1-c0", "lecture.pdf", 1, 0, "Arrays"),
        ("lecture.pdf#p1-c1", "lecture.pdf", 1, 1, "Linked lists"),
        ("dsa.pdf#p3-c0", "dsa.pdf", 3, 0, "Stacks"),
    ]
    # Row i belongs to chunk i: re-embedding a single chunk gives the same row.
    assert np.allclose(result.vectors[2], embed_texts(["Stacks"])[0])


def test_empty_and_whitespace_chunks_are_skipped(fake_model):
    chunks = [make_chunk("Real text", 1, 0), make_chunk("", 1, 1), make_chunk("   \n", 2, 0)]

    result = embed_chunks(chunks)

    assert [c.chunk_id for c in result.chunks] == ["lecture.pdf#p1-c0"]
    assert result.vectors.shape == (1, 384)
    assert fake_model.calls[0]["sentences"] == ["Real text"]


def test_empty_input_returns_empty_result_without_loading_model(fake_model):
    result = embed_chunks([])

    assert len(result) == 0
    assert result.chunks == []
    assert result.vectors.shape == (0, 384)
    assert result.vectors.dtype == np.float32
    assert fake_model.loads == []  # model was never loaded

    assert embed_chunks([make_chunk("  ")]).vectors.shape == (0, 384)
    assert embed_texts([]).shape == (0, 384)


def test_vectors_are_float32_and_unit_length(fake_model):
    result = embed_chunks([make_chunk("Arrays"), make_chunk("Graphs", 2)])

    assert result.vectors.dtype == np.float32
    assert result.vectors.flags["C_CONTIGUOUS"]  # FAISS needs contiguous float32
    assert np.allclose(np.linalg.norm(result.vectors, axis=1), 1.0, atol=1e-5)
    assert np.isfinite(result.vectors).all()


def test_same_text_gives_same_vector(fake_model):
    first = embed_texts(["Binary search"])
    second = embed_texts(["Binary search"])

    assert np.array_equal(first, second)


def test_model_is_loaded_once_and_reused(fake_model):
    embed_chunks([make_chunk("one")])
    embed_chunks([make_chunk("two")])
    embed_texts(["three", "four"])

    assert fake_model.loads == [config.EMBEDDING_MODEL_NAME]  # loaded exactly once
    assert len(fake_model.calls) == 3
    assert get_model() is get_model()


def test_model_name_comes_from_config(fake_model, monkeypatch):
    monkeypatch.setattr(config, "EMBEDDING_MODEL_NAME", "some/other-model")

    embed_texts(["hello"])

    assert fake_model.loads == ["some/other-model"]


def test_chunks_are_sent_in_one_batched_call(fake_model, monkeypatch):
    monkeypatch.setattr(config, "EMBEDDING_BATCH_SIZE", 8)
    chunks = [make_chunk(f"chunk number {i}", 1, i) for i in range(50)]

    result = embed_chunks(chunks)

    assert len(fake_model.calls) == 1  # one encode call; the model batches internally
    assert fake_model.calls[0]["batch_size"] == 8
    assert len(fake_model.calls[0]["sentences"]) == 50
    assert result.vectors.shape == (50, 384)


def test_explicit_model_argument_is_used_without_loading():
    model = FakeModel()

    result = embed_texts(["hello"], model=model)  # conftest makes loading fail if attempted

    assert result.shape == (1, 384)
    assert len(model.calls) == 1


def test_wrong_dimension_is_rejected():
    with pytest.raises(EmbeddingError, match=r"shape \(1, 384\)"):
        embed_texts(["hello"], model=FakeModel(dimension=768))


def test_wrong_number_of_rows_is_rejected():
    with pytest.raises(EmbeddingError, match="shape"):
        embed_texts(["a", "b"], model=FakeModel(output=np.ones((1, 384))))


def test_one_dimensional_output_is_rejected():
    with pytest.raises(EmbeddingError, match="shape"):
        embed_texts(["a"], model=FakeModel(output=np.ones(384)))


@pytest.mark.parametrize("bad_value", [np.nan, np.inf, -np.inf])
def test_non_finite_values_are_rejected(bad_value):
    output = np.ones((2, 384))
    output[1, 10] = bad_value

    with pytest.raises(EmbeddingError, match="NaN or infinite"):
        embed_texts(["a", "b"], model=FakeModel(output=output))


def test_all_zero_vector_is_rejected():
    output = np.ones((2, 384))
    output[0] = 0.0

    with pytest.raises(EmbeddingError, match="all-zero"):
        embed_texts(["a", "b"], model=FakeModel(output=output))


@pytest.mark.parametrize("scale", [1e30, 1e-30])
def test_very_large_or_small_values_still_normalize(scale):
    # Regression: float32 norm of 1e30 values overflowed to inf, giving silent all-zero vectors.
    output = np.full((2, 384), scale, dtype=np.float32)
    output[1, ::2] = -scale

    vectors = embed_texts(["a", "b"], model=FakeModel(output=output))

    assert vectors.dtype == np.float32
    assert np.allclose(np.linalg.norm(vectors, axis=1), 1.0, atol=1e-5)


def test_pipeline_from_pdf_to_embeddings(fake_model):
    pages = extract_pdf_text(make_pdf(["Binary search halves the range.", None, "Hash tables give O(1) lookups."])).pages

    result = embed_chunks(chunk_pages(pages, filename="algorithms.pdf"))

    assert [(c.chunk_id, c.page_number) for c in result.chunks] == [
        ("algorithms.pdf#p1-c0", 1),
        ("algorithms.pdf#p3-c0", 3),
    ]
    assert result.vectors.shape == (2, 384)
