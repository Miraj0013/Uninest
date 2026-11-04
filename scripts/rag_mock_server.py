"""Run the real FastAPI app with fake AI parts, for HTTP testing and Laravel/React development.

What is real: every endpoint, the PDF checks, chunking, FAISS indexing/search,
the evidence threshold, prompt building, citation checks and error handling.
What is fake (NOT real AI, no model is loaded):
- embeddings: a bag-of-words hash (texts sharing words score higher);
- the LLM: it answers by quoting the first sentence of the top source with [S1].

Usage (from the repo root):
    cd ai-service && uv run python ../scripts/rag_mock_server.py --port 8011
    cd ai-service && uv run python ../scripts/rag_mock_server.py --real-llm   # real llama-server client
"""

import argparse
import re
import sys
import tempfile
import zlib
from pathlib import Path

import numpy as np

AI_SERVICE = Path(__file__).resolve().parent.parent / "ai-service"
sys.path.insert(0, str(AI_SERVICE))

import uvicorn  # noqa: E402

from app import config  # noqa: E402
from app.api import rag as rag_api  # noqa: E402
from app.main import app  # noqa: E402
from app.rag.llm_client import LLMReply  # noqa: E402

SOURCE = re.compile(r"<<<SOURCE (S\d+) \|[^\n]*>>>\n(.*?)\n<<<END SOURCE \1>>>", re.DOTALL)


class BagOfWordsModel:
    """Fake embedder with the SentenceTransformer.encode signature."""

    def encode(self, sentences, batch_size, convert_to_numpy, normalize_embeddings, show_progress_bar):
        rows = np.zeros((len(sentences), 384))
        for i, text in enumerate(sentences):
            for word in re.findall(r"[a-z]+", text.lower()):
                rows[i, zlib.crc32(word.encode()) % 384] += 1.0
            if not rows[i].any():
                rows[i, 0] = 1.0
        return rows


class EchoLLM:
    """Fake LLM: quotes the first sentence of the best source and cites it."""

    def generate(self, messages, max_tokens=None, temperature=None):
        match = SOURCE.search(messages[-1]["content"])
        if not match:
            return LLMReply(text="I don't know based on the provided documents.", finish_reason="stop")
        label, text = match.groups()
        sentence = re.split(r"(?<=[.!?])\s", text.strip(), maxsplit=1)[0]
        return LLMReply(text=f"{sentence} [{label}]", prompt_tokens=0, completion_tokens=len(sentence.split()),
                        finish_reason="stop", seconds=0.0)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=8011)
    parser.add_argument("--index-dir", type=Path, help="default: a new temporary folder")
    parser.add_argument("--real-llm", action="store_true", help="use the real LlamaServerClient (AI_LLM_URL)")
    args = parser.parse_args()

    index_dir = args.index_dir or Path(tempfile.mkdtemp(prefix="uninest-mock-indexes-"))
    model = BagOfWordsModel()
    app.dependency_overrides[rag_api.get_embedding_model] = lambda: model
    app.dependency_overrides[rag_api.get_index_root] = lambda: index_dir
    config.INDEX_DIR = index_dir  # the single-process lock (app/single_process.py) guards this folder
    if not args.real_llm:
        llm = EchoLLM()
        app.dependency_overrides[rag_api.get_llm_client] = lambda: llm

    print(f"MOCK UniNest AI service (fake embeddings, {'real LLM client' if args.real_llm else 'fake echo LLM'})")
    print(f"indexes: {index_dir}")
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
