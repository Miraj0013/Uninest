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
│   ├── app/        application code (main.py, config.py, api/, documents/)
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
| 2. PDF upload + page-by-page text extraction | ✅ done, tested |
| 3. Chunking, MiniLM embeddings + FAISS retrieval | planned |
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
pip install fastapi "uvicorn[standard]" python-multipart "pymupdf>=1.28,<2" pytest httpx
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

## AI service: API

### `GET /health`
Returns `{"status":"ok","service":"uninest-ai","version":"0.1.0"}`.

### `POST /documents/upload`
Upload a PDF as multipart form field `file`. Its text is extracted page by page with PyMuPDF.
The file is processed in memory and **not stored**.

```bash
curl -F "file=@lecture.pdf;type=application/pdf" http://127.0.0.1:8001/documents/upload
```

Success (`200`):
```json
{
  "filename": "lecture.pdf",
  "total_pages": 3,
  "pages": [
    {"page_number": 1, "text": "Lecture 1: Data Structures ..."},
    {"page_number": 2, "text": "Linked lists use nodes and pointers."},
    {"page_number": 3, "text": ""}
  ],
  "pages_without_text": [3],
  "warnings": ["No text found on page(s) 3. They may be scanned images; OCR is not supported yet."]
}
```
Pages without text are kept with `"text": ""` so page numbers always match the PDF.

Errors return `{"detail": {"error": "<code>", "message": "<human-readable text>"}}`:

| HTTP | `error` | When |
|---|---|---|
| 400 | `empty_file` | zero-byte upload |
| 413 | `file_too_large` | larger than `AI_MAX_UPLOAD_MB` (default 20 MB) |
| 415 | `unsupported_file_type` | not `.pdf`, wrong content type, or missing PDF signature |
| 422 | `corrupted_pdf` | file cannot be parsed as a PDF |
| 422 | `encrypted_pdf` | password-protected PDF |
| 422 | `empty_pdf` | PDF has zero pages |
| 422 | `no_extractable_text` | no page has text (blank or scanned/image-only; OCR not supported yet) |

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `AI_SERVICE_HOST` | `127.0.0.1` | bind host |
| `AI_SERVICE_PORT` | `8001` | bind port |
| `AI_MAX_UPLOAD_MB` | `20` | maximum upload size in MB |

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
