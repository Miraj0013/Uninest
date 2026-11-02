"""FAISS vector store tests with small synthetic vectors (no model download)."""

import json
import math

import numpy as np
import pytest

from app import config
from app.documents.chunker import TextChunk, chunk_pages
from app.documents.pdf_extractor import extract_pdf_text
from app.embeddings.embedder import EmbeddedChunks, embed_chunks, embed_texts
from app.search.vector_store import (
    DuplicateChunkIdError,
    VectorStore,
    VectorStoreError,
)
from tests.pdf_factory import make_pdf
from tests.test_embedder import FakeModel

R2 = 1 / math.sqrt(2)

# Four 4-dimensional unit vectors with easy-to-check cosine similarities to [1, 0, 0, 0]:
#   arrays 1.0, linked 0.707, mixed 0.5, graphs 0.0
VECTORS = np.array(
    [
        [1.0, 0.0, 0.0, 0.0],  # arrays
        [0.0, 1.0, 0.0, 0.0],  # graphs
        [R2, R2, 0.0, 0.0],  # linked lists
        [0.5, 0.5, 0.5, 0.5],  # mixed
    ],
    dtype=np.float32,
)
QUERY = np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32)


def make_chunk(chunk_id: str, page: int = 1, index: int = 0, text: str | None = None) -> TextChunk:
    return TextChunk(chunk_id=chunk_id, filename="lecture.pdf", page_number=page, chunk_index=index,
                     text=text or f"text of {chunk_id}")


CHUNKS = [
    make_chunk("lecture.pdf#p1-c0", 1, 0, "Arrays store elements contiguously."),
    make_chunk("lecture.pdf#p2-c0", 2, 0, "Graphs have vertices and edges."),
    make_chunk("lecture.pdf#p2-c1", 2, 1, "Linked lists use pointers."),
    make_chunk("lecture.pdf#p3-c0", 3, 0, "Mixed review questions."),
]


@pytest.fixture
def store() -> VectorStore:
    s = VectorStore(dimension=4)
    s.add(CHUNKS, VECTORS)
    return s


def random_unit_vectors(n: int, dimension: int = 384, seed: int = 0) -> np.ndarray:
    v = np.random.default_rng(seed).normal(size=(n, dimension))
    return (v / np.linalg.norm(v, axis=1, keepdims=True)).astype(np.float32)


# --- building -----------------------------------------------------------------

def test_build_from_embedder_output():
    vectors = random_unit_vectors(3)
    chunks = [make_chunk(f"doc.pdf#p{i}-c0", page=i) for i in range(1, 4)]

    store = VectorStore.from_embeddings(EmbeddedChunks(chunks=chunks, vectors=vectors))

    assert len(store) == 3
    assert store.dimension == 384
    assert store.chunks == chunks  # FAISS ID i -> chunks[i]


def test_float64_vectors_are_accepted_and_stored_as_float32():
    store = VectorStore(dimension=4)
    store.add(CHUNKS, VECTORS.astype(np.float64))

    assert len(store) == 4
    assert store.search(QUERY, top_k=1)[0].chunk.chunk_id == "lecture.pdf#p1-c0"


# --- searching ------------------------------------------------------------------

def test_search_ranks_by_cosine_similarity(store):
    results = store.search(QUERY, top_k=4)

    assert [r.chunk.chunk_id for r in results] == [
        "lecture.pdf#p1-c0",  # arrays   1.0
        "lecture.pdf#p2-c1",  # linked   0.707
        "lecture.pdf#p3-c0",  # mixed    0.5
        "lecture.pdf#p2-c0",  # graphs   0.0
    ]
    assert [r.rank for r in results] == [1, 2, 3, 4]


def test_similarity_scores_are_cosine_values(store):
    scores = [r.score for r in store.search(QUERY, top_k=4)]

    assert scores == pytest.approx([1.0, R2, 0.5, 0.0], abs=1e-6)
    assert scores == sorted(scores, reverse=True)
    assert all(isinstance(s, float) for s in scores)


def test_search_returns_full_original_metadata(store):
    top = store.search(np.array([0.0, 1.0, 0.0, 0.0]), top_k=1)[0]

    assert top.chunk == TextChunk(
        chunk_id="lecture.pdf#p2-c0", filename="lecture.pdf", page_number=2, chunk_index=0,
        text="Graphs have vertices and edges.",
    )


def test_query_can_be_1d_or_2d(store):
    one_d = store.search(QUERY, top_k=2)
    two_d = store.search(QUERY.reshape(1, 4), top_k=2)

    assert [(r.chunk.chunk_id, r.score) for r in one_d] == [(r.chunk.chunk_id, r.score) for r in two_d]


def test_scores_never_exceed_one(store):
    almost_one = np.array([1.0000001, 0.0, 0.0, 0.0], dtype=np.float32)

    assert store.search(almost_one, top_k=1)[0].score <= 1.0


# --- top_k ----------------------------------------------------------------------

def test_top_k_limits_number_of_results(store):
    assert [r.chunk.chunk_id for r in store.search(QUERY, top_k=2)] == ["lecture.pdf#p1-c0", "lecture.pdf#p2-c1"]
    assert len(store.search(QUERY, top_k=1)) == 1


def test_top_k_larger_than_store_returns_everything(store):
    results = store.search(QUERY, top_k=100)

    assert len(results) == 4  # no padding / -1 placeholders


def test_top_k_defaults_to_config(store, monkeypatch):
    monkeypatch.setattr(config, "SEARCH_TOP_K", 3)

    assert len(store.search(QUERY)) == 3


def test_numpy_integer_top_k_is_accepted(store):
    assert len(store.search(QUERY, top_k=np.int64(2))) == 2


@pytest.mark.parametrize("bad_top_k", [0, -1, 2.5, "3", True, False])
def test_invalid_top_k_is_rejected(store, bad_top_k):
    with pytest.raises(VectorStoreError, match="top_k"):
        store.search(QUERY, top_k=bad_top_k)


# --- empty cases ----------------------------------------------------------------

def test_empty_store_returns_no_results():
    store = VectorStore(dimension=4)

    assert len(store) == 0
    assert store.search(QUERY, top_k=5) == []


def test_empty_store_still_validates_query_and_top_k():
    store = VectorStore(dimension=4)

    with pytest.raises(VectorStoreError, match="shape"):
        store.search(np.ones(3), top_k=1)
    with pytest.raises(VectorStoreError, match="top_k"):
        store.search(QUERY, top_k=0)


def test_adding_nothing_is_a_no_op(store):
    store.add([], np.empty((0, 4), dtype=np.float32))

    assert len(store) == 4


def test_empty_embedder_output_builds_empty_store():
    store = VectorStore.from_embeddings(EmbeddedChunks(chunks=[], vectors=np.empty((0, 384), dtype=np.float32)))

    assert len(store) == 0
    assert store.search(random_unit_vectors(1)[0]) == []


# --- validation -----------------------------------------------------------------

@pytest.mark.parametrize("shape", [(4, 3), (4, 5), (4,), (2, 2, 4)])
def test_wrong_vector_shape_is_rejected(shape):
    with pytest.raises(VectorStoreError, match="shape"):
        VectorStore(dimension=4).add(CHUNKS, np.ones(shape, dtype=np.float32) / 2)


@pytest.mark.parametrize("bad_query", [np.ones(3) / math.sqrt(3), np.ones(384) / math.sqrt(384), np.ones((1, 1, 4)) / 2])
def test_wrong_query_shape_is_rejected(store, bad_query):
    with pytest.raises(VectorStoreError, match="shape"):
        store.search(bad_query)


def test_more_than_one_query_vector_is_rejected(store):
    with pytest.raises(VectorStoreError, match="exactly one"):
        store.search(VECTORS[:2], top_k=1)


@pytest.mark.parametrize("bad_value", [np.nan, np.inf, -np.inf])
def test_non_finite_vectors_are_rejected(bad_value):
    vectors = VECTORS.copy()
    vectors[2, 1] = bad_value

    with pytest.raises(VectorStoreError, match="NaN or infinite"):
        VectorStore(dimension=4).add(CHUNKS, vectors)


@pytest.mark.parametrize("bad_value", [np.nan, np.inf])
def test_non_finite_query_is_rejected(store, bad_value):
    with pytest.raises(VectorStoreError, match="NaN or infinite"):
        store.search(np.array([bad_value, 0, 0, 0], dtype=np.float32))


def test_integer_vectors_are_rejected():
    with pytest.raises(VectorStoreError, match="floating-point"):
        VectorStore(dimension=4).add(CHUNKS[:1], np.array([[1, 0, 0, 0]]))


def test_unnormalized_vectors_are_rejected():
    with pytest.raises(VectorStoreError, match="normalized"):
        VectorStore(dimension=4).add(CHUNKS[:1], np.array([[3.0, 0, 0, 0]], dtype=np.float32))


@pytest.mark.parametrize("bad_query", [np.array([2.0, 0, 0, 0]), np.zeros(4)])
def test_unnormalized_or_zero_query_is_rejected(store, bad_query):
    with pytest.raises(VectorStoreError, match="normalized"):
        store.search(bad_query.astype(np.float32))


def test_chunk_and_vector_counts_must_match():
    with pytest.raises(VectorStoreError, match="3 chunks but 4 vectors"):
        VectorStore(dimension=4).add(CHUNKS[:3], VECTORS)


@pytest.mark.parametrize(
    "bad_chunk",
    [
        TextChunk(chunk_id=123, filename="a.pdf", page_number=1, chunk_index=0, text="t"),
        TextChunk(chunk_id="x#1", filename="a.pdf", page_number="1", chunk_index=0, text="t"),
        TextChunk(chunk_id="x#2", filename="a.pdf", page_number=1, chunk_index=True, text="t"),
        TextChunk(chunk_id="x#3", filename="a.pdf", page_number=1, chunk_index=0, text=None),
    ],
)
def test_chunks_with_bad_metadata_are_rejected(store, bad_chunk):
    # Regression: these used to be accepted and saved, producing an index load() refused.
    with pytest.raises(VectorStoreError, match="wrong type"):
        store.add([make_chunk("fine#1"), bad_chunk], np.array([[0, 0, 1.0, 0], [0, 0, 0, 1.0]], dtype=np.float32))

    assert len(store) == 4
    assert [c.chunk_id for c in store.chunks] == [c.chunk_id for c in CHUNKS]


def test_non_chunk_objects_are_rejected():
    with pytest.raises(VectorStoreError, match="Expected a TextChunk"):
        VectorStore(dimension=4).add([{"chunk_id": "a"}], VECTORS[:1])


def test_failed_add_leaves_store_unchanged(store):
    with pytest.raises(VectorStoreError):
        store.add([make_chunk("new#1")], np.array([[np.nan, 0, 0, 0]], dtype=np.float32))

    assert len(store) == 4
    assert len(store.chunks) == 4


# --- duplicate chunk IDs --------------------------------------------------------

def test_duplicate_ids_in_one_batch_are_rejected():
    chunks = [make_chunk("same#id"), make_chunk("other#id"), make_chunk("same#id")]

    store = VectorStore(dimension=4)
    with pytest.raises(DuplicateChunkIdError, match="same#id"):
        store.add(chunks, VECTORS[:3])
    assert len(store) == 0 and store.chunks == []


def test_ids_already_in_store_are_rejected_and_nothing_is_added(store):
    new_batch = [make_chunk("brand-new#1"), make_chunk("lecture.pdf#p2-c0")]  # second one exists

    with pytest.raises(DuplicateChunkIdError, match="lecture.pdf#p2-c0"):
        store.add(new_batch, VECTORS[:2])
    assert len(store) == 4
    assert [c.chunk_id for c in store.chunks] == [c.chunk_id for c in CHUNKS]


def test_adding_in_several_batches_keeps_mapping(store):
    store.add([make_chunk("extra#1", page=9)], np.array([[0, 0, 1.0, 0]], dtype=np.float32))

    top = store.search(np.array([0, 0, 1.0, 0], dtype=np.float32), top_k=1)[0]
    assert (top.chunk.chunk_id, top.chunk.page_number, top.score) == ("extra#1", 9, pytest.approx(1.0))


# --- saving and loading ---------------------------------------------------------

def test_save_writes_index_and_readable_json(store, tmp_path):
    store.save(tmp_path / "lecture-index")

    files = sorted(p.name for p in (tmp_path / "lecture-index").iterdir())
    assert files == ["index.faiss", "metadata.json"]  # no leftover .tmp files

    metadata = json.loads((tmp_path / "lecture-index" / "metadata.json").read_text(encoding="utf-8"))
    assert metadata["format_version"] == 1
    assert metadata["embedding_model"] == config.EMBEDDING_MODEL_NAME
    assert metadata["dimension"] == 4
    assert metadata["count"] == 4
    assert metadata["chunks"][2] == {
        "chunk_id": "lecture.pdf#p2-c1", "filename": "lecture.pdf", "page_number": 2,
        "chunk_index": 1, "text": "Linked lists use pointers.",
    }


def test_loaded_store_returns_identical_results(store, tmp_path):
    store.save(tmp_path / "idx")
    loaded = VectorStore.load(tmp_path / "idx")

    assert len(loaded) == len(store)
    assert loaded.chunks == store.chunks
    for query in [QUERY, VECTORS[1], VECTORS[3]]:
        before = store.search(query, top_k=4)
        after = loaded.search(query, top_k=4)
        assert [(r.rank, r.score, r.chunk) for r in before] == [(r.rank, r.score, r.chunk) for r in after]


def test_large_store_roundtrip_is_identical(tmp_path):
    vectors = random_unit_vectors(500, seed=1)
    chunks = [make_chunk(f"big.pdf#p{i // 5 + 1}-c{i % 5}", page=i // 5 + 1, index=i % 5) for i in range(500)]
    store = VectorStore()
    store.add(chunks, vectors)
    queries = random_unit_vectors(20, seed=2)

    store.save(tmp_path / "big")
    loaded = VectorStore.load(tmp_path / "big")

    for q in queries:
        before = [(r.chunk.chunk_id, r.score) for r in store.search(q, top_k=10)]
        after = [(r.chunk.chunk_id, r.score) for r in loaded.search(q, top_k=10)]
        assert before == after


def test_mapping_survives_many_additions_and_reload(tmp_path):
    """Add 120 chunks in 7 uneven batches; each chunk's own vector must find exactly that chunk."""
    vectors = random_unit_vectors(120, seed=3)
    chunks = [make_chunk(f"doc{i % 3}.pdf#p{i}-c0", page=i, text=f"chunk {i}") for i in range(120)]
    store = VectorStore()
    start = 0
    for size in [1, 10, 33, 2, 50, 4, 20]:
        store.add(chunks[start:start + size], vectors[start:start + size])
        start += size
    store.save(tmp_path / "multi")
    loaded = VectorStore.load(tmp_path / "multi")

    for s in (store, loaded):
        assert [c.chunk_id for c in s.chunks] == [c.chunk_id for c in chunks]
        for i in (0, 1, 11, 43, 44, 95, 119):  # first/last chunk of several batches
            top = s.search(vectors[i], top_k=1)[0]
            assert top.chunk == chunks[i]
            assert top.score == pytest.approx(1.0, abs=1e-5)


def test_loaded_store_keeps_duplicate_protection(store, tmp_path):
    store.save(tmp_path / "idx")
    loaded = VectorStore.load(tmp_path / "idx")

    with pytest.raises(DuplicateChunkIdError):
        loaded.add([make_chunk("lecture.pdf#p1-c0")], VECTORS[:1])


def test_unicode_text_survives_roundtrip(tmp_path):
    store = VectorStore(dimension=4)
    store.add([make_chunk("u#1", text="Schrödinger's equation: iħ∂ψ/∂t = Ĥψ — 量子")], VECTORS[:1])

    store.save(tmp_path / "u")

    assert VectorStore.load(tmp_path / "u").chunks[0].text == "Schrödinger's equation: iħ∂ψ/∂t = Ĥψ — 量子"


def test_empty_store_roundtrip(tmp_path):
    VectorStore(dimension=4).save(tmp_path / "empty")
    loaded = VectorStore.load(tmp_path / "empty")

    assert len(loaded) == 0
    assert loaded.search(QUERY) == []


def test_save_overwrites_previous_index(store, tmp_path):
    store.save(tmp_path / "idx")
    smaller = VectorStore(dimension=4)
    smaller.add(CHUNKS[:1], VECTORS[:1])
    smaller.save(tmp_path / "idx")

    assert len(VectorStore.load(tmp_path / "idx")) == 1


# --- loading broken or mismatched files ----------------------------------------

def edit_metadata(directory, change):
    path = directory / "metadata.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    change(data)
    path.write_text(json.dumps(data), encoding="utf-8")


def test_load_missing_directory_fails_clearly(tmp_path):
    with pytest.raises(VectorStoreError, match="Missing file"):
        VectorStore.load(tmp_path / "does-not-exist")


def test_load_rejects_invalid_json(store, tmp_path):
    store.save(tmp_path / "idx")
    (tmp_path / "idx" / "metadata.json").write_text("{not json", encoding="utf-8")

    with pytest.raises(VectorStoreError, match="not valid JSON"):
        VectorStore.load(tmp_path / "idx")


def test_load_rejects_corrupted_index_file(store, tmp_path):
    store.save(tmp_path / "idx")
    (tmp_path / "idx" / "index.faiss").write_bytes(b"garbage, not a faiss index")

    with pytest.raises(VectorStoreError, match="not a valid FAISS index"):
        VectorStore.load(tmp_path / "idx")


def test_load_rejects_count_mismatch(store, tmp_path):
    store.save(tmp_path / "idx")
    edit_metadata(tmp_path / "idx", lambda d: d["chunks"].pop())

    with pytest.raises(VectorStoreError, match="4 vectors but metadata lists 3"):
        VectorStore.load(tmp_path / "idx")


def test_load_rejects_duplicate_ids_in_metadata(store, tmp_path):
    store.save(tmp_path / "idx")
    edit_metadata(tmp_path / "idx", lambda d: d["chunks"][3].update(chunk_id=d["chunks"][0]["chunk_id"]))

    with pytest.raises(DuplicateChunkIdError):
        VectorStore.load(tmp_path / "idx")


@pytest.mark.parametrize(("field", "bad_value"), [("page_number", "2"), ("chunk_index", True), ("text", None)])
def test_load_rejects_wrong_field_types(store, tmp_path, field, bad_value):
    store.save(tmp_path / "idx")
    edit_metadata(tmp_path / "idx", lambda d: d["chunks"][0].update({field: bad_value}))

    with pytest.raises(VectorStoreError, match=field):
        VectorStore.load(tmp_path / "idx")


def test_load_rejects_index_built_with_another_model(store, tmp_path, monkeypatch):
    store.save(tmp_path / "idx")
    monkeypatch.setattr(config, "EMBEDDING_MODEL_NAME", "some/other-model")

    with pytest.raises(VectorStoreError, match="Rebuild the index"):
        VectorStore.load(tmp_path / "idx")


def test_load_rejects_dimension_mismatch(store, tmp_path):
    store.save(tmp_path / "idx")
    edit_metadata(tmp_path / "idx", lambda d: d.update(dimension=384))

    with pytest.raises(VectorStoreError, match="dimension 4 does not match metadata 384"):
        VectorStore.load(tmp_path / "idx")


@pytest.mark.parametrize("bad_chunks", [None, "text", {"a": 1}])
def test_load_rejects_missing_or_invalid_chunks_list(store, tmp_path, bad_chunks):
    store.save(tmp_path / "idx")
    edit_metadata(tmp_path / "idx", lambda d: d.update(chunks=bad_chunks))

    with pytest.raises(VectorStoreError, match="'chunks' list"):
        VectorStore.load(tmp_path / "idx")


def test_load_rejects_unknown_format_version(store, tmp_path):
    store.save(tmp_path / "idx")
    edit_metadata(tmp_path / "idx", lambda d: d.update(format_version=99))

    with pytest.raises(VectorStoreError, match="Unsupported metadata format"):
        VectorStore.load(tmp_path / "idx")


# --- full pipeline (fake embedding model) ---------------------------------------

def test_pdf_to_search_pipeline_with_fake_model(tmp_path):
    model = FakeModel()
    pages = extract_pdf_text(make_pdf(["Binary search halves the range.", None, "Hash tables give O(1) lookups."])).pages
    embedded = embed_chunks(chunk_pages(pages, filename="algorithms.pdf"), model=model)
    store = VectorStore.from_embeddings(embedded)

    # The fake model maps identical text to identical vectors, so searching with a
    # chunk's own text must return that chunk first with similarity 1.0.
    query = embed_texts(["Hash tables give O(1) lookups."], model=model)[0]
    store.save(tmp_path / "algorithms")
    for s in (store, VectorStore.load(tmp_path / "algorithms")):
        top = s.search(query, top_k=2)
        assert top[0].chunk.chunk_id == "algorithms.pdf#p3-c0"
        assert top[0].chunk.page_number == 3
        assert top[0].score == pytest.approx(1.0, abs=1e-5)
        assert len(top) == 2
