# UniNest

AI-powered academic assistant for university students: upload academic documents, ask questions answered from those documents (RAG), and get document summaries.

**All AI inference runs locally** using open-weight models. No external AI APIs (OpenAI, Claude, etc.) are used by the application.

## Architecture

```
React (Vite)  ──HTTP──▶  Laravel API  ──HTTP──▶  Python AI service (FastAPI)
 upload, chat,           auth, users, document     text extraction → chunking
 summaries UI            metadata, file storage,   MiniLM embeddings (all-MiniLM-L6-v2)
                         proxies AI requests       FAISS vector index
                                                   small local LLM (quantized, CPU)
```

- The frontend talks only to Laravel. The AI service is internal (`127.0.0.1:8001`).
- Fine-tuning uses LoRA/PEFT on Google Colab (GPU). The resulting model runs locally.

## Project layout

```
Uninest/
├── ai-service/     Python FastAPI AI service (active)
│   ├── app/        application code (main.py, config.py, api/)
│   └── tests/      pytest tests
├── backend/        Laravel API (not started)
├── frontend/       React app (not started)
├── notebooks/      Colab training notebooks (not started)
├── models/         local model files (git-ignored)
└── data/           uploads and FAISS indexes (git-ignored)
```

## Status

| Milestone | State |
|---|---|
| 1. Project structure + AI service `/health` | ✅ done, tested |
| 2. Document ingestion + chunking | planned |
| 3. MiniLM embeddings + FAISS retrieval | planned |
| 4. Local LLM answers + summaries | planned |
| 5. LoRA fine-tuning on Colab | planned |
| 6. Laravel API | planned |
| 7. React UI | planned |
| 8. Integration, evaluation, docs | planned |

## Prerequisites

- Python 3.12
- [uv](https://docs.astral.sh/uv/) (Python package/environment manager). Check with `uv --version`.
- Later milestones: PHP 8.2+ and Composer (Laravel), Node.js 20+ (React).

## AI service: install

```bash
cd ai-service
uv sync
```

`uv sync` creates `ai-service/.venv` and installs the exact versions from `uv.lock`.

<details>
<summary>Alternative without uv (plain pip)</summary>

```bash
cd ai-service
python3 -m venv .venv
source .venv/bin/activate
pip install fastapi "uvicorn[standard]" pytest httpx
```
Then drop the `uv run` prefix from the commands below.
</details>

## AI service: run

```bash
cd ai-service
uv run uvicorn app.main:app --reload --port 8001
```

Then open:
- http://127.0.0.1:8001/health → `{"status":"ok","service":"uninest-ai","version":"0.1.0"}`
- http://127.0.0.1:8001/docs → interactive API docs (Swagger UI)

Stop the server with `Ctrl+C`.

## AI service: test

```bash
cd ai-service
uv run pytest -v
```

## Adding a dependency

```bash
cd ai-service
uv add <package>          # runtime dependency
uv add --dev <package>    # test/dev-only dependency
```
Commit both `pyproject.toml` and `uv.lock`.
