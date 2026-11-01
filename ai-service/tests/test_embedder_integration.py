"""Optional checks against the real all-MiniLM-L6-v2 model.

Skipped by default. The first run downloads the model (~90 MB) to
~/.cache/huggingface. Run with:

    UNINEST_RUN_MODEL_TESTS=1 uv run pytest -v -m integration
"""

import os

import numpy as np
import pytest

from app import config
from app.documents.chunker import TextChunk
from app.embeddings.embedder import embed_chunks, embed_texts, get_model

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("UNINEST_RUN_MODEL_TESTS") != "1",
        reason="Real-model test; set UNINEST_RUN_MODEL_TESTS=1 to run (downloads ~90 MB once).",
    ),
]


def test_real_model_produces_384_dim_unit_vectors():
    chunks = [
        TextChunk("l.pdf#p1-c0", "l.pdf", 1, 0, "Photosynthesis converts light energy into chemical energy."),
        TextChunk("l.pdf#p2-c0", "l.pdf", 2, 0, "Plants use sunlight to make glucose from carbon dioxide and water."),
        TextChunk("l.pdf#p3-c0", "l.pdf", 3, 0, "The French Revolution began in 1789."),
    ]

    result = embed_chunks(chunks)

    assert result.vectors.shape == (3, 384)
    assert result.vectors.dtype == np.float32
    assert np.allclose(np.linalg.norm(result.vectors, axis=1), 1.0, atol=1e-5)
    assert [c.chunk_id for c in result.chunks] == ["l.pdf#p1-c0", "l.pdf#p2-c0", "l.pdf#p3-c0"]


def test_real_model_ranks_related_text_higher():
    question, related, unrelated = embed_texts([
        "How do plants make food?",
        "Plants use sunlight to make glucose from carbon dioxide and water.",
        "The French Revolution began in 1789.",
    ])

    assert question @ related > question @ unrelated  # dot product == cosine similarity


def test_real_model_is_loaded_once_on_cpu():
    model = get_model()

    assert get_model() is model
    assert str(model.device) == "cpu"
    assert model.get_embedding_dimension() == config.EMBEDDING_DIMENSION
