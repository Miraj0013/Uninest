"""Service settings, read from environment variables with safe defaults."""

import os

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
