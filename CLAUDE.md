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
- Python 3.12 + uv; Node 20; PHP 8.3.6 (Ubuntu packages: cli, mbstring, xml, curl, sqlite3, zip, bcmath, intl) and Composer 2.11.1 in `~/.local/bin/composer` (checksum-verified). System PHP CLI limits stay at `upload_max_filesize=2M`/`post_max_size=8M` (don't change them without approval); the backend gets 20M/25M from `backend/php/uploads.ini` via `backend/serve.sh`.

## Layout

- `ai-service/app/main.py`: FastAPI app; register routers here.
- `ai-service/app/config.py`: settings from env vars (`AI_SERVICE_HOST`, `AI_SERVICE_PORT`, `AI_MAX_UPLOAD_MB`, `AI_CHUNK_SIZE`, `AI_CHUNK_OVERLAP`, `AI_EMBEDDING_MODEL`, `AI_EMBEDDING_DIMENSION`, `AI_EMBEDDING_BATCH_SIZE`, `AI_EMBEDDING_DEVICE`, `AI_SEARCH_TOP_K`, `AI_LLM_URL`, `AI_LLM_TIMEOUT_S`, `AI_LLM_MAX_TOKENS`, `AI_LLM_TEMPERATURE`, `AI_RAG_TOP_K`, `AI_RAG_MIN_SCORE`, `AI_RAG_MAX_CONTEXT_CHARS`, `AI_RAG_MAX_QUESTION_CHARS`, `AI_INDEX_DIR`, `AI_RAG_MAX_TOP_K`, `AI_RAG_MAX_DOCUMENTS`). `RAG_MIN_SCORE` (0.30) is an experimental starting value, not a proven threshold. Read them as `config.X` at call time so tests can monkeypatch.
- `ai-service/app/api/`: one module per router (`health.py`, `documents.py`, `rag.py`). Routers do HTTP validation only.
- `ai-service/app/documents/`: document processing, no FastAPI imports (reusable by the RAG pipeline).
  - `pdf_extractor.py`: `extract_pdf_text(bytes) -> ExtractedPDF`; raises `PDFExtractionError` subclasses, each with a `code`.
  - `chunker.py`: `chunk_pages(pages, filename, chunk_size=None, chunk_overlap=None) -> list[TextChunk]`. Takes `ExtractedPDF.pages` directly. Character-based, per page (never crosses pages), word-boundary aware, deterministic, never emits empty chunks, defaults from `config.CHUNK_SIZE`/`CHUNK_OVERLAP` (1000/150). Bad settings raise `ChunkingConfigError` (a `ValueError`). Chunk IDs are `"{filename}#p{page}-c{index}"`.
  - `schemas.py`: Pydantic response models.
- `ai-service/app/embeddings/embedder.py`: `embed_chunks(chunks, model=None) -> EmbeddedChunks` and `embed_texts(texts, model=None) -> np.ndarray`.
  - Output: `float32`, shape `(n, 384)`, L2-normalized (use FAISS `IndexFlatIP` for cosine). `EmbeddedChunks.chunks[i]` ↔ `vectors[i]`; empty chunks are skipped.
  - Validates shape, finiteness and non-zero norm; raises `EmbeddingError`. Norms are computed in float64 (float32 overflows for huge values), output cast back to float32.
  - `get_model()` loads once per process (thread-safe dict cache, `clear_model_cache()` for tests). `_load_model` tries `local_files_only=True` first, downloads only if not cached. `sentence_transformers` is imported lazily inside `_load_model` (PyTorch import is slow).
- `ai-service/app/search/vector_store.py`: `VectorStore` (FAISS `IndexFlatIP`, no FastAPI imports).
  - `VectorStore.from_embeddings(EmbeddedChunks)`, `add(chunks, vectors)`, `search(query_vector, top_k=None) -> list[SearchResult(rank, score, chunk)]`, `save(dir)`, `VectorStore.load(dir)`.
  - Mapping: FAISS ID `i` ↔ `store.chunks[i]` (insertion order). Keep that invariant; never remove vectors without rebuilding.
  - Validates float dtype, shape `(n, dim)`, finite, unit length (±1e-3), `top_k` int ≥ 1 (bool rejected). `add` also checks every chunk is a `TextChunk` with correct field types (shared `_check_field_types` with `load`, so whatever is added can be reloaded). Errors: `VectorStoreError` (`ValueError`), `DuplicateChunkIdError`. `add` is all-or-nothing.
  - Save format: `index.faiss` + `metadata.json` (`format_version` 1, `embedding_model`, `dimension`, `count`, `chunks`). JSON only, never pickle. Atomic via temp file + `os.replace`. `load` rejects a different `embedding_model`, count/dimension mismatch, bad field types, duplicates.
- `ai-service/app/rag/` (Milestone 7, complete; used by the `/rag` endpoints):
  - `prompt.py`: `build_prompt(question, results, max_context_chars=None) -> BuiltPrompt(messages, sources, dropped)`. Labels `S1..Sn` by score (ties by `chunk_id`); `sources[i].label` ↔ `sources[i].result`. `REFUSAL_TEXT` is the exact refusal sentence. PDF text is untrusted data: only inside `<<<SOURCE …>>>` blocks, `<<<`/`>>>` neutralized in passages, filenames and the question. Raises `PromptError` (empty/too-long question, no sources).
  - `llm_client.py`: `LLMClient` Protocol (`generate(messages, max_tokens, temperature) -> LLMReply`), `LlamaServerClient` (urllib, local-only URLs, shared lock = one request at a time, errors `LLMUnavailableError`/`LLMTimeoutError`/`LLMResponseError`/`LLMConfigError` with API `code`s), `FakeLLM` for tests. Network goes through module-level `_urlopen` so tests can stub it.
  - `indexing.py`: `index_document(document_id, filename, pdf_bytes, model=None, index_root=None) -> IndexResult`, `load_document_index(document_id, index_root=None) -> DocumentIndex(document_id, info, store)`, `validate_document_id`. IDs `[A-Za-z0-9_-]{1,64}` (no dots, so `.<id>.tmp-*` / `.<id>.old-*` work folders can't collide). Chunk IDs `"{document_id}:{original}"` via `dataclasses.replace` (TextChunk/VectorStore unchanged). Folder = `index.faiss` + `metadata.json` (VectorStore) + `document.json` (document_id, filename, pages, chunk_count, embedding model, chunk settings). Atomic re-index: build in `.tmp-*`, verify with `_check_index`, swap via two `os.replace` with rollback; an interrupted swap is restored from `.old-*` on the next load/index. Per-document lock. Errors: `InvalidDocumentIdError`, `DocumentNotIndexedError`, `CorruptIndexError` (plus PDF/embedding/vector-store errors passed through).
  - `citations.py`: `check_citations(answer, prompt_sources) -> CitationCheck(citations, invalid_labels, marker_count)`. Counts `[S1]`, `[s1]`, `[S1, S2]`, `[S1; S2]`; other styles don't count. A valid citation = the label was in the prompt. **Never describe it as factual support.** `document_id_of(chunk_id)` = prefix before `:`.
  - `answering.py`: `answer_question(document_ids, question, llm, top_k=None, model=None, index_root=None) -> RAGAnswer`. Order: `clean_question` → validate/dedupe IDs → `load_document_index` each → `embed_texts` once → `search` each with `top_k` → merge sorted by `(-score, chunk_id)` → top_k overall → evidence = score ≥ `config.RAG_MIN_SCORE` (none → refuse `no_relevant_sources`, no LLM call) → `build_prompt(evidence)` → `llm.generate` → refusal check (normalized exact `REFUSAL_TEXT` → `model_refused`) → citation check (none → `no_citations`; only invalid → `only_invalid_citations`; mixed → keep answer, report invalid). `RAGAnswer.support_verified` is always False; `raw_llm_text` keeps the unedited output; `truncated` = finish_reason "length". LLM errors propagate.
  - Tests: `tests/test_rag_answering.py` uses a bag-of-words fake embedder (`WordModel`) so shared words give meaningful cosine scores; compute expected scores with its `cosine()` helper rather than hardcoding.
  - `schemas.py`: Pydantic `IndexDocumentResponse`, `AskRequest`, `AskResponse` (+ `CitationOut`, `RetrievedSourceOut`, `CITATION_NOTE`).
- `ai-service/app/api/rag.py` (7d): `POST /rag/documents/{document_id}`, `POST /rag/ask`, and (8e) `DELETE /rag/documents/{document_id}` (204; 404 `document_not_indexed`; 500 `delete_failed`). `indexing.delete_document_index` takes the same per-document lock as indexing (a delete waits for a running index), first records the ID in `INDEX_DIR/.deleted/<id>` (`_mark_deleted`, fsyncs file + folder, even if nothing is indexed), recovers an interrupted swap, renames the folder to `.<id>.deleting-*` atomically, then removes it; `_remove_leftovers` also cleans `.deleting-*`. **Deleted IDs are retired forever:** `index_document` raises `DocumentDeletedError` (API `410 document_deleted`) and `load_document_index` raises not-indexed, both checked *after* taking the lock. This is what makes delete-vs-index races safe regardless of queue order; don't remove it.
  - Dependencies to override in tests: `get_llm_client` (default `LlamaServerClient()`), `get_embedding_model` (default None = real MiniLM), `get_index_root` (default None = `config.INDEX_DIR`). Blocking work runs in `run_in_threadpool`.
  - Upload checks mirror `/documents/upload` using its imported `ALLOWED_CONTENT_TYPES`, `PDF_SIGNATURE`, `_error` (user chose not to refactor `documents.py`); `tests/test_rag_api.py` has parity tests that require identical responses. If the Milestone 2 checks change, update `_read_pdf_upload` too.
  - Error map: 400/413/415 upload, 422 PDF content / `invalid_document_id` / `invalid_question` / `invalid_request`, 404 `document_not_indexed`, 500 `indexing_failed` / `corrupt_index` / `search_failed` / `llm_config_error`, 502 `llm_bad_response`, 503 `llm_unavailable`, 504 `llm_timeout`. 500s use fixed generic messages; details only via `logger`. Refusals are 200.
  - FastAPI never starts llama-server (no subprocess anywhere in the app; tested).
  - 7e integration fixes: `LlamaServerClient` waits for the one-request lock at most `timeout_s`, then raises `LLMUnavailableError("busy")` (503), so queued asks can't hang forever. `AskRequest.document_ids` accepts whole numbers (Laravel IDs) and converts them to strings; bools/floats are still rejected.
- `scripts/rag_mock_server.py`: runs the real app on 127.0.0.1:8011 with a bag-of-words fake embedder and `EchoLLM` (quotes the top source with `[S1]`); `--real-llm` keeps the real `LlamaServerClient`; `--index-dir` (default: temp folder). For HTTP checks and Laravel/React development; answers are not real AI. Run from `ai-service/`: `uv run python ../scripts/rag_mock_server.py`.
- `docs/api-integration.md`: Laravel/React integration guide (flow, curl and JSON examples captured from the mock server, error and retry table, timeouts). Keep it in sync with `app/rag/schemas.py` and `app/api/rag.py`.
- Still pending: real-model end-to-end check (only after the cooling repair, under the thermal guard rules) and tuning `AI_RAG_MIN_SCORE` with real embeddings.
- `ai-service/tests/`: pytest, using `fastapi.testclient.TestClient`. `tests/conftest.py` also blocks real LLM calls (`block_real_llm_calls` replaces `llm_client._urlopen`) in every test not marked `integration`. `tests/pdf_factory.py` builds PDFs in memory; don't commit binary fixtures.
  - `tests/test_vector_store.py` uses tiny 4-dim hand-made vectors (`VectorStore(dimension=4)`) so expected cosine scores are exact; use `tmp_path` for save/load.
  - `tests/conftest.py` (autouse) makes `embedder._load_model` raise in every test not marked `integration`. Use a fake model (see `FakeModel` in `test_embedder.py`) or pass `model=`.
  - Real-model tests live in `test_embedder_integration.py`, marked `integration`, skipped unless `UNINEST_RUN_MODEL_TESTS=1`.
- `backend/`: Laravel 13.39 REST API (Milestones 8c–8e). Commands from `backend/`: `./serve.sh` (localhost:8000; **always use it, not plain `php artisan serve`**, which rejects PDFs over 8 MB), `php artisan test`, `php artisan migrate`.
  - SQLite (`database/database.sqlite`, git-ignored); tests use in-memory SQLite (`phpunit.xml`). Session, cache and queue use the `database` driver.
  - Sanctum 4.3.3 for the separate React SPA: `statefulApi()` in `bootstrap/app.php`, `config/cors.php` allows only `FRONTEND_URL` with `supports_credentials: true`, `SANCTUM_STATEFUL_DOMAINS=localhost:5173,localhost:8000`. Use `localhost`, not `127.0.0.1`. `User` has `HasApiTokens`.
  - Routes (`routes/api.php`, prefix `/api`): `GET /api/health` (`HealthController`, DB check, 503 on DB failure, plus `ai_service: ok|unavailable|misconfigured` that never changes the status code); `POST /api/auth/register|login|logout` (`AuthController`; needs a Sanctum session, so non-SPA callers get 400; login throttled 5/min per email+IP, generic error); `auth:sanctum` group: `GET /api/user`, `GET|POST /api/documents`, `GET /api/documents/{document}`, `GET /api/documents/{document}/file`, `POST /api/documents/{document}/reindex`, `DELETE /api/documents/{document}` (`DocumentController`).
  - Documents: `documents` table (see `backend/README.md`), `App\Models\Document` (`stored_path`, `ai_document_id` hidden), `App\Enums\DocumentStatus` (`uploaded|queued|indexing|ready|failed`), `DocumentPolicy` (owner only, others `denyAsNotFound` → 404), `DocumentResource` (never exposes `stored_path`/`sha256`), `App\Rules\PdfSignature` (`%PDF-` in first 1024 bytes), `config/uninest.php` (`max_upload_kb` 20480, `documents_per_page` 20).
  - **Always create/delete documents through `App\Services\DocumentStorage`** (private `local` disk, `documents/{user_id}/{uuid}.pdf`): store removes the file if the row insert fails; delete moves the file to `trash/` first and restores it if the row delete fails. `User` `deleting`/`deleted` events remove a deleted user's PDFs via `DB::afterCommit` (never on rollback). Don't bypass these with raw queries, and don't call `DocumentStorage::delete()` inside an outer transaction. `bootstrap/app.php` renders every `/api` 404 as `{"message":"Not found."}` (no ID probing, no model names). CORS exposes `Content-Disposition`. Login lowercases the email.
  - Tests: send `Origin: http://localhost:5173` for session (cookie-auth) requests; use `Storage::fake('local')`; real PDFs via `DocumentTest::pdf()` (content sniffing needs real PDF bytes). Laravel skips CSRF in tests, so CSRF is verified over real HTTP. Failure tests inject failures with model-event listeners and an overridden `DocumentStorage::disk()`.
  - `.env` is never committed; keep `.env.example` with the same keys (no secrets).
  - AI integration (8e): `App\Services\AiServiceClient` is the only code calling the AI service (`config/services.php` `uninest_ai`: `UNINEST_AI_URL` default mock `http://127.0.0.1:8011`, `UNINEST_AI_CONNECT_TIMEOUT` 5, `UNINEST_AI_INDEX_TIMEOUT` 300). URL must be http on 127.0.0.1/localhost/[::1] (else `AiServiceException` `ai_config_error`, before any request); `withoutRedirecting()` and `proxy => ''` are required (real-HTTP tests in `AiServiceClientRealHttpTest` fail without them). `AiServiceException` has `errorCode`, `retryable`, `status`, `reason`.
  - Each document has a random `ai_document_id` UUID (the AI service's `document_id`; never in API responses). `UNIQUE(user_id, sha256)`: duplicate upload → `DuplicateDocumentException` → 409 with `existing_document_id` (pre-check + constraint for races).
  - Jobs: `App\Jobs\IndexDocument(documentId, aiDocumentId)` (ShouldBeUnique per document, uniqueFor 400, tries 3, timeout 330, backoff 30/120; writes only via conditional updates on `(id, ai_document_id)`; a ready document stays `ready` during/after a failed re-index and uses `reindex_state`; whenever the row is gone after a request may have reached the AI service — any HTTP outcome, a retry with attempts > 1, or `failed()` — it dispatches `DeleteDocumentIndex` and never retries). `App\Jobs\DeleteDocumentIndex(aiDocumentId)` (tries 5, 404 = success, skips IDs still owned by a row). Dispatch only through `DB::afterCommit` (`DocumentStorage::queueIndexDeletion`, `DocumentController::queueIndexing`); QueueFake ignores `->afterCommit()`, so keep the explicit closures. `config/uninest.php` `stale_indexing_seconds` 600 lets `/reindex` restart stuck states.
  - **Timeouts: HTTP 300 < job 330 < `DB_QUEUE_RETRY_AFTER` 400.** Run the worker as `php artisan queue:work --timeout=330`. Tests: `Http::preventStrayRequests()` in `tests/TestCase.php`; `QUEUE_CONNECTION=sync` (jobs run inside the request unless `Queue::fake()`); `DocumentTest::pdfBytes()` is random per call unless given text (duplicates are rejected); opt-in `UNINEST_AI_INTEGRATION=1` runs `AiServiceIntegrationTest` against the mock server.
- `frontend/`, `notebooks/`: not started yet.
- Local LLM (Milestone 6, benchmark only, not integrated): `models/qwen2.5-1.5b-instruct-q4_k_m.gguf` + prebuilt llama.cpp CPU binary in `tools/llama.cpp/b11960/` (both git-ignored; run binaries with `LD_LIBRARY_PATH` set to that folder). Results and exact sources/checksums: `docs/llm-benchmark.md`. Benchmark script: `scripts/llm_benchmark.py` (stdlib only, llama-server on 127.0.0.1:8090; `--model`, `--threads`, `--json-out`). Thermal guard: `scripts/llm_thermal_guard.py` (start < 65 °C, abort at 95 °C or 15 s continuous throttling). **Never modify the guard**; verify its SHA-256 (listed in `docs/llm-benchmark.md`). `scripts/llm_guarded_0_5b.py` reuses `guarded_run` unchanged and records turbo/temperature/throttle before and after each phase. Results go to git-ignored `models/benchmark-results/`.
- Provisional LLM: Qwen2.5-1.5B-Instruct Q4_K_M (only model with completed instruction tests). The 0.5B comparison was aborted by the guard every time; don't retry or bypass it.

## API conventions

- Errors: `HTTPException(detail={"error": "<snake_case_code>", "message": "<text>"})`.
- Uploads are processed in memory and never stored by the AI service (Laravel owns file storage).
- Page numbers are 1-based; pages without text stay in the output with `text: ""`.

## Commands (run from `ai-service/`)

```bash
uv sync                                            # install deps
uv run uvicorn app.main:app --reload --port 8001   # run dev server: exactly ONE process, never --workers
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
- **The AI service must run as exactly one process.** Never add `--workers`, `WEB_CONCURRENCY>1`, gunicorn workers, or a second copy on the same `AI_INDEX_DIR`: the per-document locks in `app/rag/indexing.py` are in-process only, and delete/index race safety depends on them. `app/single_process.py` enforces it at startup (lifespan in `app/main.py`: `check_worker_setting()` + exclusive non-blocking `flock` on `AI_INDEX_DIR/.service.lock`, `SingleProcessError`); don't remove or bypass it. Tests in `tests/test_single_process.py` (some start real subprocesses). `scripts/rag_mock_server.py` sets `config.INDEX_DIR` to its `--index-dir` so the lock guards the folder it really uses.

## Known notes

- **PyMuPDF is pinned `>=1.28,<2`.** PyMuPDF 2.0 pulls in onnxruntime, numpy, networkx and layout packages (~240 MB) that we don't need for text extraction. Don't upgrade past 1.x without asking.
- OCR for scanned PDFs is not implemented yet; such files return `422 no_extractable_text`.
- Chunk IDs are only unique within one document (they're built from the filename). When documents are stored/indexed, prefix them with a real document ID from Laravel.
- `/documents/upload` still returns pages only; indexing and answering are exposed through `/rag` (Milestone 7d).
- Saved indexes belong under `data/indexes/` (git-ignored, as is `*.faiss`). `faiss.read_index` trusts its input: only load indexes this service wrote.
- `VectorStore` is safe for concurrent `search` calls but not for `add` while searching; guard writes with a lock when an endpoint needs them.
- `faiss-cpu` 1.15.1 (abi3 wheel, ~63 MB installed, depends only on numpy + packaging).
- **PyTorch comes from the CPU-only index** (`[tool.uv.index] pytorch-cpu` + `[tool.uv.sources] torch` in `pyproject.toml`). Keep it that way; PyPI torch adds 3–5 GB of CUDA libraries. `.venv` is ~1.3 GB.
- The MiniLM model (~90 MB) is cached in `~/.cache/huggingface` (outside the repo) and loads offline after the first download. First load in a process takes ~11 s on this laptop (mostly the PyTorch import); embedding runs at ~20 chunks/s; ~720 MB RSS.
- The agent sandbox sets `PYTHONDONTWRITEBYTECODE=1`, which makes torch imports recompile every time (~30 s loads). This doesn't apply in the user's own terminal; don't "optimize" for it.
- LLM speed on this laptop (Qwen2.5-1.5B Q4_K_M, 6 threads): prompt ~50–70 tok/s, generation ~5–8 tok/s (drops when the CPU hits 90+ °C and throttles). RAM may be single-channel (unconfirmed). Keep RAG prompts short.
- **Thermals:** under any sustained LLM load the CPU reaches 95 °C within 1–19 s (likely thermal paste). Real inference can't currently be validated locally; use mocked LLM tests. Turbo resets to on at boot and thermald may toggle it; record, don't change it. Never change fan, BIOS, power, turbo or driver settings without explicit approval.
- pytest shows a `StarletteDeprecationWarning` about `httpx` in TestClient. It is harmless. Don't swap in `httpx2` until that package has been checked.
