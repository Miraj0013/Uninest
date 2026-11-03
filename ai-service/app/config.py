"""Service settings, read from environment variables with safe defaults."""

import os
from pathlib import Path

SERVICE_NAME = "uninest-ai"
VERSION = "0.1.0"

HOST = os.getenv("AI_SERVICE_HOST", "127.0.0.1")
PORT = int(os.getenv("AI_SERVICE_PORT", "8001"))

# Uploads larger than this are rejected with HTTP 413.
MAX_UPLOAD_MB = int(os.getenv("AI_MAX_UPLOAD_MB", "20"))
MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024

# Text chunking (in characters). Overlap must be smaller than the chunk size.
CHUNK_SIZE = int(os.getenv("AI_CHUNK_SIZE", "1000"))
CHUNK_OVERLAP = int(os.getenv("AI_CHUNK_OVERLAP", "150"))

# Embeddings. The model runs locally on the CPU; it is downloaded once to
# ~/.cache/huggingface the first time it is loaded.
EMBEDDING_MODEL_NAME = os.getenv("AI_EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
EMBEDDING_DIMENSION = int(os.getenv("AI_EMBEDDING_DIMENSION", "384"))  # must match the model
EMBEDDING_BATCH_SIZE = int(os.getenv("AI_EMBEDDING_BATCH_SIZE", "32"))
EMBEDDING_DEVICE = os.getenv("AI_EMBEDDING_DEVICE", "cpu")

# Vector search: how many chunks to return when top_k isn't given.
SEARCH_TOP_K = int(os.getenv("AI_SEARCH_TOP_K", "5"))

# Local LLM: llama.cpp `llama-server` started separately, reached only on this machine.
LLM_URL = os.getenv("AI_LLM_URL", "http://127.0.0.1:8090")
LLM_TIMEOUT_S = float(os.getenv("AI_LLM_TIMEOUT_S", "180"))  # CPU answers can take ~1 minute
LLM_MAX_TOKENS = int(os.getenv("AI_LLM_MAX_TOKENS", "256"))
LLM_TEMPERATURE = float(os.getenv("AI_LLM_TEMPERATURE", "0"))

# RAG. RAG_MIN_SCORE is an initial experimental threshold (cosine similarity),
# not a proven value; tune it on real lecture PDFs.
RAG_TOP_K = int(os.getenv("AI_RAG_TOP_K", "3"))
RAG_MIN_SCORE = float(os.getenv("AI_RAG_MIN_SCORE", "0.30"))
RAG_MAX_CONTEXT_CHARS = int(os.getenv("AI_RAG_MAX_CONTEXT_CHARS", "3000"))
RAG_MAX_QUESTION_CHARS = int(os.getenv("AI_RAG_MAX_QUESTION_CHARS", "1000"))
RAG_MAX_TOP_K = int(os.getenv("AI_RAG_MAX_TOP_K", "10"))  # upper limit for top_k in /rag/ask
RAG_MAX_DOCUMENTS = int(os.getenv("AI_RAG_MAX_DOCUMENTS", "20"))  # documents per /rag/ask request

# One FAISS index per document is stored in INDEX_DIR/<document_id>/ (git-ignored data/ folder).
INDEX_DIR = Path(os.getenv("AI_INDEX_DIR", str(Path(__file__).resolve().parents[2] / "data" / "indexes")))
