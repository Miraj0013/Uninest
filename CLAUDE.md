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
- `ai-service/app/config.py`: settings from env vars (`AI_SERVICE_HOST`, `AI_SERVICE_PORT`).
- `ai-service/app/api/`: one module per router (e.g. `health.py`).
- `ai-service/tests/`: pytest, using `fastapi.testclient.TestClient`.
- `backend/`, `frontend/`, `notebooks/`: not started yet.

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

- pytest shows a `StarletteDeprecationWarning` about `httpx` in TestClient. It is harmless. Don't swap in `httpx2` until that package has been checked.
