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
| 3. Text chunking (page-aware, with overlap) | ✅ done, tested |
| 4. MiniLM embeddings + FAISS retrieval | planned |
| 5. Local LLM answers + summaries | planned |
| 6. LoRA fine-tuning on Colab | planned |
| 7. Laravel API | planned |
| 8. React UI | planned |
| 9. Integration, evaluation, docs | planned |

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

## AI service: text chunking

`app/documents/chunker.py` splits extracted pages into smaller chunks for retrieval. It is a Python module (no HTTP endpoint yet).

```python
from app.documents.pdf_extractor import extract_pdf_text
from app.documents.chunker import chunk_pages

pages = extract_pdf_text(pdf_bytes).pages
chunks = chunk_pages(pages, filename="lecture.pdf")            # defaults: 1000 / 150
chunks = chunk_pages(pages, "lecture.pdf", chunk_size=500, chunk_overlap=50)
```

Each chunk is a `TextChunk` with `chunk_id`, `filename`, `page_number`, `chunk_index`, `text`:

```
chunk_id="lecture.pdf#p1-c0"  page_number=1  chunk_index=0  text="A binary search tree keeps keys ..."
chunk_id="lecture.pdf#p1-c1"  page_number=1  chunk_index=1  text="logarithmic height. A binary ..."
chunk_id="lecture.pdf#p3-c0"  page_number=3  chunk_index=0  text="Hash tables map keys ..."
```

Rules:
- Each page is chunked separately, so a chunk never mixes text from two pages.
- Whitespace is collapsed to single spaces.
- A chunk is at most `chunk_size` characters. It ends at the last space so words aren't cut. A word is only cut when there is no space after the first `chunk_overlap` characters of the window (for example a very long "word" such as a URL); this guarantees every chunk moves forward.
- The next chunk starts `chunk_overlap` characters before the previous one ended, moved forward to the next whole word, so the shared overlap is at most `chunk_overlap`.
- No text is skipped, and chunks are never empty.
- Empty pages produce no chunks (page numbers of other chunks are unaffected).
- Output is deterministic: the same pages and settings always give the same chunks and IDs.
- Invalid settings raise `ChunkingConfigError`: `chunk_size <= 0`, `chunk_overlap < 0`, or `chunk_overlap >= chunk_size`.

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `AI_SERVICE_HOST` | `127.0.0.1` | bind host |
| `AI_SERVICE_PORT` | `8001` | bind port |
| `AI_MAX_UPLOAD_MB` | `20` | maximum upload size in MB |
| `AI_CHUNK_SIZE` | `1000` | maximum characters per chunk |
| `AI_CHUNK_OVERLAP` | `150` | maximum characters shared between neighbouring chunks (must be < chunk size) |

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
