# CLAUDE.md — UniNest

AI academic assistant: students upload documents, ask questions (RAG), get summaries.
React frontend → Laravel API → Python FastAPI AI service. One-month deadline; the developer is a beginner in practical AI, so keep things simple and explain non-obvious choices.

## Hard constraints

- **No external inference APIs** in the application (no OpenAI, Claude/Anthropic, Gemini, Groq, HF Inference API, etc.). All inference runs locally.
- Use pretrained **open-weight** models only.
- RAG uses **MiniLM embeddings** (`sentence-transformers/all-MiniLM-L6-v2`) and **FAISS** (`faiss-cpu`).
- Fine-tuning uses **LoRA/PEFT**. Training runs on **Google Colab** (GPU); notebooks go in `notebooks/`.
- **Do not download models or install large packages** (torch, transformers, llama-cpp, etc.) without asking first and stating the approximate size.
- Never commit model weights, uploads, indexes or `.env` files (`models/`, `data/` are git-ignored).

## Environment

- Linux Mint 22.3, 15 GiB RAM, 12 CPU cores.
- GPU: GTX 1050 3 GB with no NVIDIA driver installed → treat local inference as **CPU-only**.
- Python 3.12 + uv; Node 20; PHP/Composer **not installed yet** (needed for Laravel).

## Layout

- `ai-service/app/main.py`: FastAPI app; register routers here.
- `ai-service/app/config.py`: settings from env vars (`AI_SERVICE_HOST`, `AI_SERVICE_PORT`, `AI_MAX_UPLOAD_MB`, `AI_CHUNK_SIZE`, `AI_CHUNK_OVERLAP`, `AI_EMBEDDING_MODEL`, `AI_EMBEDDING_DIMENSION`, `AI_EMBEDDING_BATCH_SIZE`, `AI_EMBEDDING_DEVICE`). Read them as `config.X` at call time so tests can monkeypatch.
- `ai-service/app/api/`: one module per router (`health.py`, `documents.py`). Routers do HTTP validation only.
- `ai-service/app/documents/`: document processing, no FastAPI imports (reusable by the RAG pipeline).
  - `pdf_extractor.py`: `extract_pdf_text(bytes) -> ExtractedPDF`; raises `PDFExtractionError` subclasses, each with a `code`.
  - `chunker.py`: `chunk_pages(pages, filename, chunk_size=None, chunk_overlap=None) -> list[TextChunk]`. Takes `ExtractedPDF.pages` directly. Character-based, per page (never crosses pages), word-boundary aware, deterministic, never emits empty chunks, defaults from `config.CHUNK_SIZE`/`CHUNK_OVERLAP` (1000/150). Bad settings raise `ChunkingConfigError` (a `ValueError`). Chunk IDs are `"{filename}#p{page}-c{index}"`.
  - `schemas.py`: Pydantic response models.
- `ai-service/app/embeddings/embedder.py`: `embed_chunks(chunks, model=None) -> EmbeddedChunks` and `embed_texts(texts, model=None) -> np.ndarray`.
  - Output: `float32`, shape `(n, 384)`, L2-normalized (use FAISS `IndexFlatIP` for cosine). `EmbeddedChunks.chunks[i]` ↔ `vectors[i]`; empty chunks are skipped.
  - Validates shape, finiteness and non-zero norm; raises `EmbeddingError`. Norms are computed in float64 (float32 overflows for huge values), output cast back to float32.
  - `get_model()` loads once per process (thread-safe dict cache, `clear_model_cache()` for tests). `_load_model` tries `local_files_only=True` first, downloads only if not cached. `sentence_transformers` is imported lazily inside `_load_model` (PyTorch import is slow).
- `ai-service/tests/`: pytest, using `fastapi.testclient.TestClient`. `tests/pdf_factory.py` builds PDFs in memory; don't commit binary fixtures.
  - `tests/conftest.py` (autouse) makes `embedder._load_model` raise in every test not marked `integration`. Use a fake model (see `FakeModel` in `test_embedder.py`) or pass `model=`.
  - Real-model tests live in `test_embedder_integration.py`, marked `integration`, skipped unless `UNINEST_RUN_MODEL_TESTS=1`.
- `backend/`, `frontend/`, `notebooks/`: not started yet.

## API conventions

- Errors: `HTTPException(detail={"error": "<snake_case_code>", "message": "<text>"})`.
- Uploads are processed in memory and never stored by the AI service (Laravel owns file storage).
- Page numbers are 1-based; pages without text stay in the output with `text: ""`.

## Commands (run from `ai-service/`)

```bash
uv sync                                            # install deps
uv run uvicorn app.main:app --reload --port 8001   # run dev server
uv run pytest -v                                   # run tests (no model download)
UNINEST_RUN_MODEL_TESTS=1 uv run pytest -v -m integration   # real-model tests
uv add <pkg> / uv add --dev <pkg>                  # add dependency
```

## Working rules

- Work in small milestones. Don't implement the whole project at once.
- Every new endpoint gets a test. Run `uv run pytest -v` and report real results. Never claim something works without testing it.
- Explain unfamiliar or destructive commands before running them.
- Keep code simple and readable: plain functions, type hints, short docstrings where they help a beginner.
- The AI service listens on 127.0.0.1:8001 and is called only by Laravel.

## Known notes

- **PyMuPDF is pinned `>=1.28,<2`.** PyMuPDF 2.0 pulls in onnxruntime, numpy, networkx and layout packages (~240 MB) that we don't need for text extraction. Don't upgrade past 1.x without asking.
- OCR for scanned PDFs is not implemented yet; such files return `422 no_extractable_text`.
- Chunk IDs are only unique within one document (they're built from the filename). When documents are stored/indexed, prefix them with a real document ID from Laravel.
- Chunking and embeddings are not exposed over HTTP yet; `/documents/upload` still returns pages only.
- **PyTorch comes from the CPU-only index** (`[tool.uv.index] pytorch-cpu` + `[tool.uv.sources] torch` in `pyproject.toml`). Keep it that way; PyPI torch adds 3–5 GB of CUDA libraries. `.venv` is ~1.2 GB.
- The MiniLM model (~90 MB) is cached in `~/.cache/huggingface` (outside the repo) and loads offline after the first download. First load in a process takes ~11 s on this laptop (mostly the PyTorch import); embedding runs at ~20 chunks/s; ~720 MB RSS.
- The agent sandbox sets `PYTHONDONTWRITEBYTECODE=1`, which makes torch imports recompile every time (~30 s loads). This doesn't apply in the user's own terminal; don't "optimize" for it.
- pytest shows a `StarletteDeprecationWarning` about `httpx` in TestClient. It is harmless. Don't swap in `httpx2` until that package has been checked.
