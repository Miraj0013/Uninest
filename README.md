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
│   ├── app/        application code (main.py, config.py, api/, documents/, embeddings/, search/)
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
| 4. Text embeddings (local MiniLM, CPU) | ✅ done, tested |
| 5. FAISS vector search (save/load) | ✅ done, tested |
| 6. Local LLM answers + summaries | planned |
| 7. LoRA fine-tuning on Colab | planned |
| 8. Laravel API | planned |
| 9. React UI | planned |
| 10. Integration, evaluation, docs | planned |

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

## AI service: text embeddings

`app/embeddings/embedder.py` turns chunks into vectors with the local model
[`sentence-transformers/all-MiniLM-L6-v2`](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) on the CPU.
It is a Python module (no HTTP endpoint yet). No external API is called.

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
It is a Python module (no HTTP endpoint yet). No external service or cloud database is used.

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
