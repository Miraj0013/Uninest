import pytest

from app.embeddings import embedder
from app.rag import llm_client


@pytest.fixture(autouse=True)
def block_real_model_loading(request, monkeypatch):
    """Make sure ordinary tests never load or download the real embedding model.

    Tests marked `integration` are allowed to load it (they are skipped unless
    UNINEST_RUN_MODEL_TESTS=1 is set).
    """
    embedder.clear_model_cache()
    if request.node.get_closest_marker("integration") is None:

        def refuse(model_name):
            raise AssertionError(f"Test tried to load the real model {model_name!r}; use a fake model.")

        monkeypatch.setattr(embedder, "_load_model", refuse)
    yield
    embedder.clear_model_cache()


@pytest.fixture(autouse=True)
def block_real_llm_calls(request, monkeypatch):
    """Make sure ordinary tests never send a request to a real LLM server.

    Tests that check HTTP handling replace `llm_client._urlopen` with a stub
    themselves. Tests marked `integration` keep the real network call.
    """
    if request.node.get_closest_marker("integration") is None:

        def refuse(*args, **kwargs):
            raise AssertionError("Test tried to call the real LLM server; use FakeLLM or stub _urlopen.")

        monkeypatch.setattr(llm_client, "_urlopen", refuse)
