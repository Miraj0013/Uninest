# UniNest — backup and transfer checklist

Everything below is **not in Git** and must be copied by hand. Checked on the old PC on
30 Nov 2026 (sizes, file counts and checksums from that day). See `HANDOVER.md` for installation.

Paths are relative to the repository root `Uninest/` unless they start with `~`.

## 1. Assets to back up

| ☐ | Asset | Path (old and new PC) | Size / count | How to verify |
|---|---|---|---|---|
| ☐ | **Fine-tuned model** (essential) | `models/finetuned/UniNest-Qwen2.5-1.5B-Q4_K_M.gguf` | 986,048,288 bytes | `sha256sum` = `04206da16720ad77d31675343c09f4b5da7699046bd074220e6e0b36e5065fb0` |
| ☐ | **llama.cpp CPU build b11960** (essential) | `tools/llama.cpp/b11960/` (61 files: `llama-server` + `lib*.so`) | 57,379,800 bytes | `llama-server` `sha256sum` = `005c789a278eff50500a864ee4736e7f4a7edf657acfba13e7a5cf19992927fa`; `LD_LIBRARY_PATH=tools/llama.cpp/b11960 tools/llama.cpp/b11960/llama-server --version` → build 11960 |
| ☐ | **Laravel settings** (secret) | `backend/.env` | small | contains `APP_KEY`: copy privately (USB / scp), never by chat, e-mail or Git |
| ☐ | **SQLite database** | `backend/database/database.sqlite` | ~316 KB; 9 users, 6 documents, 3 exams, 4 posts (30 Nov) | `sqlite3 … "PRAGMA integrity_check;"` → `ok` |
| ☐ | **Uploaded PDFs** | `backend/storage/app/private/documents/` (and empty `trash/`) | 6 PDFs, ~3.4 MB | file count = number of documents in the database |
| ☐ | **FAISS indexes** | `data/indexes/` **including the hidden `.deleted/` folder**; skip `.service.lock` | 6 document folders + `pert-test-001` (old test, unused) | each document's `ai_document_id` folder has `index.faiss` |
| ☐ | Base model (optional) | `models/qwen2.5-1.5b-instruct-q4_k_m.gguf` | 1.1 GB | `sha256sum` = `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e` |
| ☐ | 0.5B model (optional, benchmark only) | `models/qwen2.5-0.5b-instruct-q4_k_m.gguf` | 491 MB | — |
| ☐ | Benchmark results (optional) | `models/benchmark-results/` | small | — |
| ☐ | MiniLM cache (optional) | `~/.cache/huggingface/` | 88 MB | re-downloads by itself on first indexing |
| ☐ | Frontend settings (only if created) | `frontend/.env` | — | does not exist on the old PC (defaults are used) |
| ☐ | Your own files (not in Git) | `1. Abstract.pdf`, `docs/ai-service-summary-for-ai-examiner.txt` (and `docs/chatgpt-project-brief.md` if you don't commit it) | — | — |
| ☐ | LoRA fine-tuning work | notebooks, datasets, checkpoints — **outside this repo** | — | copy from where you keep them |

**Do not copy** (recreated by `uv sync`, `composer install`, `npm ci`, `npm run build`): `ai-service/.venv`,
`backend/vendor`, `frontend/node_modules`, `frontend/dist`, `backend/storage/framework/*`, `backend/storage/logs/*`.

**The database, the PDFs and `data/indexes/` belong together.** Copy them in one go, with the services
stopped. On 30 Nov all 6 documents had both their PDF and their index, and no PDF was unreferenced.

## 2. Transfer procedure

### A. On the old PC

1. **Commit the Git changes** (after review) and push or copy the repository.
2. **Stop every service**, in this order, with **Ctrl-C** in each terminal:
   1. queue worker (`php artisan queue:work …`), so no job writes while you copy;
   2. Laravel (`backend/serve.sh`);
   3. frontend (`npm run dev`);
   4. AI service (`uvicorn app.main:app …`);
   5. llama-server.

   Check that nothing is left running:
   ```bash
   ss -ltn | grep -E ':(8000|5173|8001|8091)\b' || echo "all stopped"
   pgrep -af 'queue:work|uvicorn app.main|llama-server' || echo "no processes"
   ```
3. **Make the backup** into a new, dated folder. Never write over an older backup.
   ```bash
   cd "/path/to/Uninest"
   B=~/uninest-backup-$(date +%Y%m%d-%H%M); mkdir "$B"        # fails if it already exists: good
   sqlite3 backend/database/database.sqlite ".backup '$B/database.sqlite'"
   cp backend/.env "$B/backend.env"
   tar -czf "$B/pdfs.tar.gz"     -C backend/storage/app private
   tar -czf "$B/indexes.tar.gz"  --exclude=.service.lock -C data indexes
   tar -czf "$B/llama.cpp.tar.gz" -C tools llama.cpp
   cp models/finetuned/UniNest-Qwen2.5-1.5B-Q4_K_M.gguf "$B/"
   (cd "$B" && sha256sum * > SHA256SUMS)
   ```
4. **Check the backup** before going further:
   ```bash
   sqlite3 "$B/database.sqlite" "PRAGMA integrity_check;"     # → ok
   tar -tzf "$B/pdfs.tar.gz" | grep -c '\.pdf$'                  # → number of documents
   tar -tzf "$B/indexes.tar.gz" | grep -c 'index.faiss'          # → documents (+1 for pert-test-001)
   grep UniNest-Qwen "$B/SHA256SUMS"                              # → 04206da1…5fb0
   ```
5. Copy the backup folder to the new PC (USB drive, external disk or `scp -r`). Keep the original
   until the new PC works.

### B. On the new PC

1. Install the system packages and the project (`HANDOVER.md` section 5), but **don't run `php artisan
   key:generate`**: you're bringing the old `.env`.
2. **Restore** (from the repository root, with no UniNest service running):
   ```bash
   cd "/path/to/Uninest"; B=/path/to/uninest-backup-YYYYMMDD-HHMM
   (cd "$B" && sha256sum -c SHA256SUMS)                            # every line must say OK
   cp "$B/backend.env" backend/.env
   cp "$B/database.sqlite" backend/database/database.sqlite
   tar -xzf "$B/pdfs.tar.gz" -C backend/storage/app                # → backend/storage/app/private/documents/
   mkdir -p data && tar -xzf "$B/indexes.tar.gz" -C data           # → data/indexes/ (with .deleted/)
   mkdir -p tools && tar -xzf "$B/llama.cpp.tar.gz" -C tools       # → tools/llama.cpp/b11960/
   mkdir -p models/finetuned && cp "$B/UniNest-Qwen2.5-1.5B-Q4_K_M.gguf" models/finetuned/
   sha256sum models/finetuned/UniNest-Qwen2.5-1.5B-Q4_K_M.gguf    # → 04206da1…5fb0
   chmod +x tools/llama.cpp/b11960/llama-server
   ```
   **Destination paths**, which the start commands expect exactly:
   - model: `Uninest/models/finetuned/UniNest-Qwen2.5-1.5B-Q4_K_M.gguf`
   - llama.cpp: `Uninest/tools/llama.cpp/b11960/llama-server`, with its `lib*.so` files in the same folder
     (started with `LD_LIBRARY_PATH=tools/llama.cpp/b11960`)
   - indexes: `Uninest/data/indexes/` (or set `AI_INDEX_DIR`)
   - PDFs: `Uninest/backend/storage/app/private/documents/`
   - database: `Uninest/backend/database/database.sqlite`
3. **Update the database schema:** `cd backend && php artisan migrate` should say "Nothing to migrate".
4. **Check `backend/.env`:** `UNINEST_AI_URL=http://127.0.0.1:8001`. If the new PC uses another host or
   port for the web app, also update `APP_URL`, `FRONTEND_URL` and `SANCTUM_STATEFUL_DOMAINS`.
5. **Start** in the order of `HANDOVER.md` section 7: llama-server (with `AI_LLM_URL=…8091` and
   `AI_LLM_TIMEOUT_S=120` on the AI service), AI service, Laravel, queue worker, frontend.
6. **Verify:**
   - `curl -s http://localhost:8000/api/health` → `"database":"ok","ai_service":"ok"`;
   - run the three test suites;
   - log in, open a material in the Library (the PDF shows, so PDFs and the database match);
   - ask one question about it (an answer or a refusal, not "failed", means the index and model work).
7. Keep the old PC's data until all of this passes.
