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
- `ai-service/app/config.py`: settings from env vars (`AI_SERVICE_HOST`, `AI_SERVICE_PORT`, `AI_MAX_UPLOAD_MB`, `AI_CHUNK_SIZE`, `AI_CHUNK_OVERLAP`). Read them as `config.X` at call time so tests can monkeypatch.
- `ai-service/app/api/`: one module per router (`health.py`, `documents.py`). Routers do HTTP validation only.
- `ai-service/app/documents/`: document processing, no FastAPI imports (reusable by the RAG pipeline).
  - `pdf_extractor.py`: `extract_pdf_text(bytes) -> ExtractedPDF`; raises `PDFExtractionError` subclasses, each with a `code`.
  - `chunker.py`: `chunk_pages(pages, filename, chunk_size=None, chunk_overlap=None) -> list[TextChunk]`. Takes `ExtractedPDF.pages` directly. Character-based, per page (never crosses pages), word-boundary aware, deterministic, never emits empty chunks, defaults from `config.CHUNK_SIZE`/`CHUNK_OVERLAP` (1000/150). Bad settings raise `ChunkingConfigError` (a `ValueError`). Chunk IDs are `"{filename}#p{page}-c{index}"`.
  - `schemas.py`: Pydantic response models.
- `ai-service/tests/`: pytest, using `fastapi.testclient.TestClient`. `tests/pdf_factory.py` builds PDFs in memory; don't commit binary fixtures.
- `backend/`, `frontend/`, `notebooks/`: not started yet.

## API conventions

- Errors: `HTTPException(detail={"error": "<snake_case_code>", "message": "<text>"})`.
- Uploads are processed in memory and never stored by the AI service (Laravel owns file storage).
- Page numbers are 1-based; pages without text stay in the output with `text: ""`.

## Commands (run from `ai-service/`)

```bash
uv sync                                            # install deps
uv run uvicorn app.main:app --reload --port 8001   # run dev server
uv run pytest -v                                   # run tests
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
- Chunking is not exposed over HTTP yet; `/documents/upload` still returns pages only.
- pytest shows a `StarletteDeprecationWarning` about `httpx` in TestClient. It is harmless. Don't swap in `httpx2` until that package has been checked.
