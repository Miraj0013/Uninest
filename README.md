# UniNest

A study platform for university students: share and read course materials with an AI study assistant (local RAG with page citations), discuss in a community feed, and practise with timed exams and leaderboards.

**All AI inference runs locally** using open-weight models. No external AI APIs (OpenAI, Claude, etc.) are used by the application.

**Moving to another PC / continuing the project:** read [`HANDOVER.md`](HANDOVER.md) first.

**Start here:** [`docs/running-uninest.md`](docs/running-uninest.md): setup, starting all services, a student guide, a demo checklist and known limitations. Server installation: [`docs/deployment.md`](docs/deployment.md).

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
│   ├── app/        application code (main.py, config.py, api/, documents/, embeddings/, search/, rag/)
│   └── tests/      pytest tests
├── backend/        Laravel 13 REST API (auth, PDF documents; start with backend/serve.sh; see backend/README.md)
├── frontend/       React + Vite SPA (start with npm run dev; see frontend/README.md)
├── notebooks/      Colab training notebooks (not started)
├── docs/           running-uninest.md (start + demo), deployment.md (server), api-integration.md, rag-evaluation.md, llm-benchmark.md
├── scripts/        LLM benchmark + thermal guard, rag_mock_server.py (fake-AI server for development)
├── models/         local model files (git-ignored)
├── tools/          prebuilt llama.cpp binaries (git-ignored)
└── data/           FAISS indexes per document (git-ignored)
```

## Status

| Milestone | State |
|---|---|
| 1. Project structure + AI service `/health` | ✅ done, tested |
| 2. PDF upload + page-by-page text extraction | ✅ done, tested |
| 3. Text chunking (page-aware, with overlap) | ✅ done, tested |
| 4. Text embeddings (local MiniLM, CPU) | ✅ done, tested |
| 5. FAISS vector search (save/load) | ✅ done, tested |
| 6. Local LLM selection + CPU benchmark (Qwen2.5-1.5B, llama.cpp) | ✅ done; 0.5B comparison blocked by laptop thermals (see `docs/llm-benchmark.md`) |
| 7. RAG pipeline: indexing, grounded answers with page citations, `/rag` endpoints | ✅ done; verified end to end with the fine-tuned model (thermally limited, see `docs/running-uninest.md`) |
| 8. Laravel REST API + AI-service integration | ✅ 8c–8f done: Laravel 13, SQLite, Sanctum SPA auth (register/login/logout), private PDF documents (upload ≤ 20 MiB, list, view, download, delete, duplicate check), queued AI indexing / re-indexing / index deletion, queued questions with citations and history (`php artisan queue:work --queue=default,questions --timeout=330`) |
| 9. React UI (separate Vite app in `frontend/`) | ✅ 9a–9c done: Vite + React 19, Sanctum cookie login (register/login/logout, CSRF, 419 retry, 401 handling), protected pages, health banner; documents: upload with progress, paginated list with live status polling, re-index, download, delete; AI assistant: select ready materials (own and shared), ask, polled answers with page citations, history |
| 10. Material sharing | ✅ 10a–10c done: academic catalog (courses, sections, teachers; seeded), material metadata, shared/private visibility, browse and filter API, uploader anonymised on account deletion, questions about shared materials (10b), sharing UI with My materials / Explore, filters and catalog upload fields (10c) |
| 11. LoRA fine-tuning on Colab | ✅ done outside this repo; fine-tuned GGUF in `models/finetuned/` (git-ignored) |
| 13. Study platform redesign | ✅ community feed (posts, votes, threaded comments), Library by course + PDF reader with a study assistant on selected text, Exam Studio (MCQ/CQ/mixed, timer, autosave, auto-marked MCQ, review, leaderboards), notifications, light/dark theme, demo data. AI exam generation and CQ marking come with the AI update |
| 14. Professional redesign | ✅ new design system (Inter + Noto Sans Bengali, light/dark), **English/Bangla switch**, dashboard with activity calendar, problem-set style Exam Studio with split-screen exam taking, forum-style Discuss, table-based Library, a full PDF reader (thumbnails, find, zoom, selection popover, chat assistant), profile page |
| 12. Integration, evaluation, docs | ✅ end-to-end verified in a real browser; run and demo guide: [`docs/running-uninest.md`](docs/running-uninest.md); evaluation: `docs/rag-evaluation.md` |

## Prerequisites

- Python 3.12
- [uv](https://docs.astral.sh/uv/) (Python package/environment manager). Check with `uv --version`.
- Backend: PHP 8.3 (`cli`, `mbstring`, `xml`, `curl`, `sqlite3`, `zip`, `bcmath`, `intl`) and Composer 2. Setup and commands: [`backend/README.md`](backend/README.md).
- Frontend: Node.js 20+.

## AI service: install

```bash
cd ai-service
uv sync
```

`uv sync` creates `ai-service/.venv` and installs the exact versions from `uv.lock`.

- **Size:** about 1.3 GB, mostly PyTorch (needed by Sentence Transformers). `faiss-cpu` adds ~63 MB.
- **CPU-only PyTorch:** `pyproject.toml` tells uv to install `torch` from PyTorch's official CPU-only index (`download.pytorch.org/whl/cpu`). The default PyPI build adds 3–5 GB of NVIDIA/CUDA libraries this project doesn't use.
- **Model:** the embedding model (`all-MiniLM-L6-v2`, ~90 MB) is **not** downloaded by `uv sync`. It is downloaded once to `~/.cache/huggingface` the first time it is loaded, and loaded from that cache without network access afterwards.

<details>
<summary>Alternative without uv (plain pip)</summary>

```bash
cd ai-service
python3 -m venv .venv
source .venv/bin/activate
pip install torch --index-url https://download.pytorch.org/whl/cpu
pip install fastapi "uvicorn[standard]" python-multipart "pymupdf>=1.28,<2" sentence-transformers numpy faiss-cpu pytest httpx
```
Then drop the `uv run` prefix from the commands below.
</details>

## AI service: run

```bash
cd ai-service
uv run uvicorn app.main:app --reload --port 8001
```

**Run exactly one AI-service process.** Never add `--workers N` and never set `WEB_CONCURRENCY` above 1.
The per-document locks that keep a delete and an index of the same document from racing only exist inside one
process. At startup the service locks its index folder (`AI_INDEX_DIR/.service.lock`, an OS `flock` that is released
automatically when the process ends, even after a crash), so a second worker or a second copy on the same folder
fails with `SingleProcessError` and `Application startup failed`. With `--workers 2`, uvicorn then stops entirely.
`--reload` is fine: it adds a file-watcher process, but only one process runs the app.

Then open:
- http://127.0.0.1:8001/health → `{"status":"ok","service":"uninest-ai","version":"0.1.0"}`
- http://127.0.0.1:8001/docs → interactive API docs (Swagger UI)

Stop the server with `Ctrl+C`.

The first `/rag` request loads the MiniLM embedding model (downloaded once, ~90 MB). `/rag/ask` also needs the local LLM server (see "RAG endpoints" below).

**Mock server for Laravel/React development** (same endpoints and errors, fake embeddings and a fake "echo" LLM, no model needed; answers are not real AI):

```bash
cd ai-service
uv run python ../scripts/rag_mock_server.py --port 8011
```

Integration guide for Laravel and React: [`docs/api-integration.md`](docs/api-integration.md).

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

### RAG endpoints (`/rag`)

The answers come from the local LLM (Qwen2.5-1.5B via llama.cpp `llama-server`), which runs as a **separate process**. FastAPI never starts it. Start it yourself (CPU only; see the thermal warning in `docs/llm-benchmark.md`):

```bash
# from the repo root
LD_LIBRARY_PATH=tools/llama.cpp/b11960 tools/llama.cpp/b11960/llama-server \
  -m models/qwen2.5-1.5b-instruct-q4_k_m.gguf -c 4096 -t 6 -np 1 --host 127.0.0.1 --port 8090
```

Indexing and searching don't need the LLM. Only `/rag/ask` calls it, and only when relevant passages are found.

#### `POST /rag/documents/{document_id}`: index a PDF

`document_id` is chosen by Laravel: 1–64 letters, digits, `_` or `-`. The upload checks are the same as `POST /documents/upload` (same codes and messages). Re-indexing replaces the old index; if it fails, the old index stays.

```bash
curl -F "file=@biology.pdf;type=application/pdf" http://127.0.0.1:8001/rag/documents/42
```
```json
{
  "document_id": "42",
  "filename": "biology.pdf",
  "total_pages": 3,
  "pages_without_text": [3],
  "chunk_count": 2,
  "replaced_previous": false,
  "warnings": ["No text found on page(s) 3. They may be scanned images; OCR is not supported yet."]
}
```

#### `POST /rag/ask`: answer a question from indexed documents

```bash
curl -H "Content-Type: application/json" http://127.0.0.1:8001/rag/ask \
  -d '{"document_ids": ["42"], "question": "What does meiosis produce in gametes?", "top_k": 2}'
```
Response (example produced with the test fake model, so scores are illustrative; `text` shortened):
```json
{
  "question": "What does meiosis produce in gametes?",
  "answer": "Meiosis produces four genetically different gametes [S1].",
  "refused": false,
  "refusal_reason": null,
  "citations": [
    {"label": "S1", "document_id": "42", "chunk_id": "42:biology.pdf#p2-c0", "filename": "biology.pdf",
     "page_number": 2, "chunk_index": 0, "score": 0.333}
  ],
  "invalid_citations": [],
  "retrieved": [
    {"rank": 1, "score": 0.333, "document_id": "42", "chunk_id": "42:biology.pdf#p2-c0", "filename": "biology.pdf",
     "page_number": 2, "chunk_index": 0, "text": "Meiosis produces four genetically differ…", "above_min_score": true, "label": "S1"},
    {"rank": 2, "score": 0.0, "document_id": "42", "chunk_id": "42:biology.pdf#p1-c0", "filename": "biology.pdf",
     "page_number": 1, "chunk_index": 0, "text": "Mitosis produces two identical daughter …", "above_min_score": false, "label": null}
  ],
  "llm_called": true,
  "truncated": false,
  "support_verified": false,
  "citation_note": "Citations are checked as source references only: each one refers to a passage that was retrieved and shown to the model. They do not prove that the passage supports the statement.",
  "raw_llm_text": "Meiosis produces four genetically different gametes [S1].",
  "prompt_tokens": 0,
  "completion_tokens": 7,
  "llm_seconds": 0.0
}
```

A **refusal is a normal 200 answer** with `"refused": true`, `"answer": "I don't know based on the provided documents."`, and a `refusal_reason`:

| `refusal_reason` | Meaning | LLM called? |
|---|---|---|
| `no_relevant_sources` | no retrieved passage reached `AI_RAG_MIN_SCORE` | no |
| `model_refused` | the model answered with the refusal sentence | yes |
| `no_citations` | the answer had no `[S…]` markers | yes |
| `only_invalid_citations` | every marker referred to a source that wasn't shown (listed in `invalid_citations`) | yes |

Answers with both valid and invented markers are returned unchanged, with the invented labels in `invalid_citations`. `support_verified` is always `false`: citations prove which passage was referenced, not that it supports the statement.

#### `/rag` errors

All errors use `{"detail": {"error": "<code>", "message": "<text>"}}`. Messages never include stack traces, file paths or server addresses; details go to the server log only.

| HTTP | `error` | When |
|---|---|---|
| 400 | `empty_file` | zero-byte upload (same as `/documents/upload`) |
| 413 | `file_too_large` | upload larger than `AI_MAX_UPLOAD_MB` |
| 415 | `unsupported_file_type` | not `.pdf`, wrong content type, or no PDF signature |
| 422 | `corrupted_pdf`, `encrypted_pdf`, `empty_pdf`, `no_extractable_text` | PDF content can't be used |
| 422 | `invalid_document_id` | ID not 1–64 of `A-Z a-z 0-9 _ -` |
| 422 | `invalid_question` | empty question, or longer than `AI_RAG_MAX_QUESTION_CHARS` |
| 422 | `invalid_request` | no document IDs, more than `AI_RAG_MAX_DOCUMENTS`, or `top_k` outside 1–`AI_RAG_MAX_TOP_K` |
| 422 | *(FastAPI format)* | malformed JSON or wrong field types: FastAPI's standard `{"detail": [...]}` list, as for `/documents/upload` |
| 404 | `document_not_indexed` | a requested document has no index |
| 500 | `indexing_failed` | indexing failed after the upload checks; the previous index is unchanged |
| 500 | `corrupt_index` | a saved index is damaged; re-index the document |
| 500 | `search_failed` | an index can't be loaded or searched (for example a damaged FAISS file) |
| 500 | `llm_config_error` | `AI_LLM_URL` is not a local `http` address |
| 502 | `llm_bad_response` | llama-server returned an error or an unreadable reply |
| 503 | `llm_unavailable` | llama-server isn't running or is still loading |
| 504 | `llm_timeout` | no answer within `AI_LLM_TIMEOUT_S` |

## AI service: text chunking

`app/documents/chunker.py` splits extracted pages into smaller chunks for retrieval. It is used by `POST /rag/documents/{document_id}`.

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

## AI service: text embeddings

`app/embeddings/embedder.py` turns chunks into vectors with the local model
[`sentence-transformers/all-MiniLM-L6-v2`](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) on the CPU.
It is used by the `/rag` endpoints. No external API is called.

```python
from app.embeddings.embedder import embed_chunks

result = embed_chunks(chunks)      # chunks from chunk_pages(...)
result.vectors                     # numpy float32 array, shape (len(result.chunks), 384)
result.chunks[i]                   # TextChunk (chunk_id, filename, page_number, chunk_index, text) for row i
```

**How text becomes an embedding:** the model splits a chunk into word pieces (tokens), runs them through a small neural network (6 transformer layers), and averages the result into 384 numbers. Texts with similar meaning get vectors pointing in similar directions, so "How do plants make food?" lands close to a chunk about photosynthesis and far from one about the French Revolution.

Behavior:
- **One vector per non-empty chunk.** Empty/whitespace chunks are skipped; `result.chunks` lists exactly the chunks that were embedded, in row order.
- **Format:** `float32`, C-contiguous, shape `(n, 384)`, ready for `faiss.Index.add()`. Empty input returns shape `(0, 384)` without loading the model.
- **Normalization:** every vector is L2-normalized to length 1, so dot product = cosine similarity. A FAISS `IndexFlatIP` (inner product) index will therefore do cosine-similarity search.
- **Validation:** raises `EmbeddingError` if the model returns the wrong shape (not `n × 384`), NaN/infinite values, or an all-zero vector.
- **Batching:** all chunks go to the model in one `encode` call, which processes `AI_EMBEDDING_BATCH_SIZE` (default 32) at a time.
- **Model loaded once per process** and reused by every later call (thread-safe). Loading uses the local cache only; it downloads only if the model isn't cached yet.

Performance measured on this laptop (CPU only):

| | |
|---|---|
| First model load in a new process | ~11 s (most of it is importing PyTorch); the very first run after install is slower (~40 s) while Python builds its bytecode cache |
| Embedding speed | ~20 chunks/s (1,000-character chunks), so a 60-chunk / ~20-page PDF takes ~3 s |
| Memory | ~720 MB peak for the process with the model loaded |
| Token length | a 1,000-character chunk is ~120–190 tokens, below the model's 256-token limit (no truncation) |

## AI service: vector search (FAISS)

`app/search/vector_store.py` stores chunk embeddings in a local FAISS index and finds the chunks most similar to a query.
It is used by the `/rag` endpoints. No external service or cloud database is used.

```python
from app.embeddings.embedder import embed_chunks, embed_texts
from app.search.vector_store import VectorStore

store = VectorStore.from_embeddings(embed_chunks(chunks))
results = store.search(embed_texts(["How do plants make food?"])[0], top_k=3)
for r in results:
    print(r.rank, round(r.score, 3), r.chunk.page_number, r.chunk.text[:60])

store.save("../data/indexes/lecture")          # index.faiss + metadata.json
store = VectorStore.load("../data/indexes/lecture")
```

**How search works:** each chunk is a 384-number vector of length 1. For vectors of length 1, the dot product equals cosine similarity: 1.0 means the same meaning, around 0 means unrelated. FAISS `IndexFlatIP` computes the dot product between the question's vector and every stored vector, then returns the highest scores first. "Flat" means exact brute-force comparison: no approximation, and no training step.

Real example (5-page PDF, real MiniLM model):

| Question | Top result | Score | Runner-up score |
|---|---|---|---|
| When did the French Revolution start? | page 2: "The French Revolution began in 1789…" | 0.776 | 0.067 |
| What happens to price if demand goes up? | page 4: "In economics, when demand rises…" | 0.778 | 0.097 |
| How do plants turn sunlight into food? | page 1: "Photosynthesis takes place in chloroplasts…" | 0.629 | 0.302 |

**How results map back to PDF chunks:** FAISS stores only numbers and numbers each vector 0, 1, 2… in the order added. The store keeps `chunks[i]` for FAISS ID `i`, so every hit comes back with its full `TextChunk` (`chunk_id`, `filename`, `page_number`, `chunk_index`, `text`). Each result is a `SearchResult(rank, score, chunk)`.

Behavior:
- **Validation** (`VectorStoreError`, a `ValueError`): vectors must be floating-point, shape `(n, 384)`, finite, and length 1 (±0.001). The query must be one such vector, shape `(384,)` or `(1, 384)`. `top_k` must be a whole number ≥ 1; it defaults to `AI_SEARCH_TOP_K` (5).
- **Fewer results than `top_k`:** if the store holds fewer chunks, all of them are returned (no placeholders). An empty store returns `[]`.
- **Chunk metadata** is checked on `add` with the same rules `load` uses: each item must be a `TextChunk` with string `chunk_id`/`filename`/`text` and integer `page_number`/`chunk_index`. So anything that can be added can also be saved and loaded again.
- **Duplicate chunk IDs** raise `DuplicateChunkIdError`, within one batch or against chunks already stored. A failed `add` changes nothing.
- **Saving** writes a directory with two files:
  - `index.faiss`: FAISS's own binary format with the vectors.
  - `metadata.json`: readable JSON with `format_version`, `embedding_model`, `dimension`, `count`, and the chunks in FAISS ID order. Pickle is not used.
  Files are written under temporary names, then renamed, so an interrupted save can't leave a half-written index.
- **Loading** checks everything before returning: both files exist, the JSON is valid, format version, same embedding model as `AI_EMBEDDING_MODEL` (vectors from different models can't be compared), index type, dimension, vector count = chunk count, field types, and unique IDs. A loaded store returns exactly the same results (same IDs and scores) as the original.

Search speed on this laptop (exact search, one query, top 5): 1,000 chunks ≈ 0.2 ms, 10,000 ≈ 2 ms, 50,000 ≈ 21 ms. Memory is about 1.5 KB per chunk for vectors, plus the chunk text.

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `AI_SERVICE_HOST` | `127.0.0.1` | bind host |
| `AI_SERVICE_PORT` | `8001` | bind port |
| `AI_MAX_UPLOAD_MB` | `20` | maximum upload size in MB |
| `AI_CHUNK_SIZE` | `1000` | maximum characters per chunk |
| `AI_CHUNK_OVERLAP` | `150` | maximum characters shared between neighbouring chunks (must be < chunk size) |
| `AI_EMBEDDING_MODEL` | `sentence-transformers/all-MiniLM-L6-v2` | Sentence Transformers model name |
| `AI_EMBEDDING_DIMENSION` | `384` | expected vector size; must match the model |
| `AI_EMBEDDING_BATCH_SIZE` | `32` | chunks encoded per batch (lower it to save memory) |
| `AI_EMBEDDING_DEVICE` | `cpu` | PyTorch device |
| `AI_SEARCH_TOP_K` | `5` | number of chunks returned by search when `top_k` isn't given |
| `AI_LLM_URL` | `http://127.0.0.1:8090` | local llama-server; must be `http` on this machine (other hosts are refused) |
| `AI_LLM_TIMEOUT_S` | `180` | seconds to wait for an answer (CPU answers can take ~1 minute) |
| `AI_LLM_MAX_TOKENS` | `256` | maximum answer length in tokens |
| `AI_LLM_TEMPERATURE` | `0` | 0 = deterministic answers |
| `AI_RAG_TOP_K` | `3` | chunks sent to the LLM per question |
| `AI_RAG_MIN_SCORE` | `0.30` | minimum similarity for a chunk to count as evidence. **Initial experimental value**, to be tuned on real PDFs |
| `AI_RAG_MAX_CONTEXT_CHARS` | `3000` | maximum characters of passages in one prompt (lowest-scoring chunks are dropped first) |
| `AI_RAG_MAX_QUESTION_CHARS` | `1000` | maximum question length |
| `AI_INDEX_DIR` | `<repo>/data/indexes` | where per-document indexes are saved (git-ignored) |
| `AI_RAG_MAX_TOP_K` | `10` | largest `top_k` accepted by `/rag/ask` |
| `AI_RAG_MAX_DOCUMENTS` | `20` | most document IDs per `/rag/ask` request |

## AI service: RAG building blocks (Milestone 7, used by the `/rag` endpoints)

- `app/rag/prompt.py`: `build_prompt(question, search_results)` creates the chat messages. Sources are labelled `[S1]`, `[S2]`… with file and page; the rules require answers only from the sources, citations by label, and the exact refusal sentence `I don't know based on the provided documents.` when the sources don't contain the answer. Retrieved PDF text is treated as **untrusted data**: it only appears inside delimited source blocks, and delimiter text inside it is neutralized. This reduces prompt injection but cannot fully prevent it.
- `app/rag/llm_client.py`: `LlamaServerClient` calls the local llama-server (`POST /v1/chat/completions`) with the standard library, one request at a time, with clear errors (`llm_unavailable`, `llm_timeout`, `llm_bad_response`). `FakeLLM` returns scripted replies for tests.
- `app/rag/indexing.py` (7b): `index_document(document_id, filename, pdf_bytes)` turns a PDF into a saved index at `data/indexes/<document_id>/` (`index.faiss`, `metadata.json`, `document.json`). Document IDs must be 1–64 letters, digits, `_` or `-`. Chunk IDs are prefixed with the document ID (`42:lecture.pdf#p3-c0`), so they are unique across documents. Re-indexing builds and checks the new index in a temporary folder and only then swaps it in; if anything fails, the previous index stays in place. `load_document_index(document_id)` loads and verifies it.
- `app/rag/answering.py` (7c): `answer_question(document_ids, question, llm)` loads each document's index, embeds the question once, searches every document, merges results by score, and keeps only chunks scoring at least `AI_RAG_MIN_SCORE`. If none qualify it **refuses without calling the LLM**. Otherwise it builds the prompt, calls the given `llm` (any `LLMClient`), and checks the answer. Result: `RAGAnswer` with `answer`, `refused`, `refusal_reason`, `citations`, `invalid_citations` and `retrieved` (all with document ID, filename, page and chunk).
  - Refusal reasons: `no_relevant_sources` (LLM not called), `model_refused`, `no_citations`, `only_invalid_citations`. An answer with some valid and some invented markers is kept, and the invented labels are reported.
  - **Citations are source references, not proof.** `app/rag/citations.py` confirms that `[S1]` refers to a passage that was retrieved and shown to the model. It does not prove that passage supports the sentence, so `support_verified` is always `false`.
  - LLM errors (unavailable, timeout, bad response) are raised, never turned into refusals.
- Tests never call a real LLM: `tests/conftest.py` blocks the network call unless a test stubs it.

## AI service: test

```bash
cd ai-service
uv run pytest -v
```

The regular suite uses a fake embedding model and never downloads or loads the real one
(`tests/conftest.py` makes any attempt fail). The 3 real-model tests are skipped by default.
To run them (downloads ~90 MB the first time):

```bash
cd ai-service
UNINEST_RUN_MODEL_TESTS=1 uv run pytest -v -m integration
```

## Adding a dependency

```bash
cd ai-service
uv add <package>          # runtime dependency
uv add --dev <package>    # test/dev-only dependency
```
Commit both `pyproject.toml` and `uv.lock`.
