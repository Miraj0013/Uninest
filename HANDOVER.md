# UniNest — Handover (30 Nov 2026)

This file is for whoever continues UniNest on another PC. It describes the project as it is today and
what was tested in the final audit (section 8). It separates what **must** be done before or while
moving (section 12) from optional improvements (section 14).

More detail: `docs/running-uninest.md` (student guide and demo), `docs/deployment.md` (server pilot),
`docs/api-integration.md` (Laravel ↔ AI service), `docs/rag-evaluation.md`, `docs/llm-benchmark.md`,
`backend/README.md`, `frontend/README.md`. `CLAUDE.md` holds detailed engineering notes per module.

---

## 1. What UniNest is

A study platform for university students:

- **Library:** share PDF materials by course, section and type, shared or private.
- **Reader:** read materials in the browser with a study assistant. It explains selected text, makes
  page notes and answers questions with page citations, using local RAG and a local fine-tuned LLM.
- **Exam Studio:** timed MCQ / CQ / mixed practice exams, automatic MCQ marking and leaderboards.
- **Discuss:** a forum with votes and threaded comments.
- **Also:** notifications, a profile with an activity calendar, light and dark themes, and
  **English / Bangla** interface switching.

**Hard rule:** no external AI APIs. All inference runs locally with open-weight models.

## 2. Architecture

```
Browser ──▶ React SPA (Vite)  ──HTTP+cookies──▶ Laravel 13 API ──HTTP (127.0.0.1 only)──▶ FastAPI AI service ──▶ llama-server
            :5173 (dev)                          :8000                                     :8001                    :8091
                                                 │ SQLite DB, private PDF storage          │ PDF text, chunks,       │ fine-tuned Qwen2.5-1.5B
                                                 └ queue worker (indexing + questions)     │ MiniLM, FAISS indexes   │ (GGUF, CPU)
                                                                                           └ data/indexes/<id>/
```

- The browser talks only to Laravel. It uses Sanctum cookie login with CSRF, and only the address in
  `FRONTEND_URL` is allowed.
- **Indexing and answering run as queued jobs.** Laravel sends the PDF bytes to the AI service, which
  builds a FAISS index per document under `data/indexes/<ai_document_id>/`. Questions are queued, and the
  SPA polls for the answer.
- **The AI service must run as one process** (no `--workers`). Its index locks are in-process, and a
  startup check enforces this.
- **Refusals:** the refusal sentence is fixed: `I don't know based on the provided documents.`
  Answers without valid `[S#]` citations are withheld.

## 3. Folder structure

```
Uninest/
├── HANDOVER.md, README.md, CLAUDE.md
├── ai-service/          FastAPI AI service (Python 3.12, uv)
│   ├── app/             main.py, config.py (AI_* env vars), single_process.py,
│   │                    api/ (health, documents, rag), documents/ (PDF text, chunking),
│   │                    embeddings/ (MiniLM), search/ (FAISS store), rag/ (prompt, LLM client, indexing, answering)
│   ├── evaluation/      RAG evaluation set + script (never use the set for training)
│   ├── tests/           pytest
│   └── .env.example     AI_* settings (new in this handover)
├── backend/             Laravel 13 REST API
│   ├── app/             Http/Controllers, Models, Policies, Services (AiServiceClient, DocumentStorage,
│   │                    ExamGrader, AnswerTranslator), Jobs (IndexDocument, DeleteDocumentIndex, AskQuestion),
│   │                    Enums, Notifications
│   ├── database/        migrations, seeders (CatalogSeeder, DemoSeeder), factories, database.sqlite (git-ignored)
│   ├── routes/api.php   every /api route
│   ├── storage/app/private/documents/   uploaded PDFs (git-ignored)
│   ├── php/uploads.ini + serve.sh       20 MB upload limits for the dev server
│   └── tests/Feature/   PHPUnit
├── frontend/            React 19 SPA (Vite 7, plain JS)
│   └── src/             api/, pages/, reader/ (PDF.js), assistant/, feed/, documents/, dashboard/,
│                        i18n/ (en.js, bn.js), theme/, notifications/, components/, test/
├── scripts/             llm_thermal_guard.py (never modify), llm_benchmark.py, rag_eval_guarded.py, rag_mock_server.py
├── docs/                guides (see top)
├── models/              GGUF models (git-ignored) — see section 10
├── tools/llama.cpp/b11960/   prebuilt llama.cpp CPU binaries (git-ignored)
└── data/indexes/        FAISS indexes, one folder per document (git-ignored)
```

## 4. Technologies and versions (as installed on the old PC)

| Part | Version |
|---|---|
| OS | Linux Mint 22.3 (Ubuntu 24.04 base), x86-64 |
| PHP | 8.3.6, with extensions bcmath, curl, dom, fileinfo, intl, mbstring, openssl, pdo_sqlite, sqlite3, tokenizer, xml, zip |
| Composer | 2.11.1 |
| Laravel / Sanctum | 13.39.0 / 4.3.x |
| SQLite | 3.45.1 |
| Node / npm | 20.20.2 / 10.8.2 (`engines` needs ≥ 20.19; **don't upgrade Vitest/jsdom**, their next majors need Node 22) |
| React / Router / Vite | 19.3.1 / 7.18.4 / 7.3.7 |
| PDF.js | pdfjs-dist 4.10.38 (loaded only by the reader) |
| Fonts | @fontsource-variable/inter 5.2.8, @fontsource/noto-sans-bengali 5.2.9 |
| Tests (frontend) | Vitest 4.1.12, Testing Library, jsdom 27.4.0 |
| Python / uv | 3.12.3 / 0.11.19 |
| AI libs | FastAPI, uvicorn, PyMuPDF ≥1.28 <2 (**don't upgrade to 2.x**), sentence-transformers (MiniLM all-MiniLM-L6-v2), PyTorch **CPU-only index**, faiss-cpu 1.15.1, numpy |
| LLM runtime | llama.cpp build 11960 (`llama-server --version` → 0.8.0-dev, commit 8642541b2) |
| LLM | fine-tuned Qwen2.5-1.5B-Instruct, Q4_K_M GGUF (LoRA trained on Colab, outside this repo) |

Exact JS versions are pinned in `frontend/package.json` and `package-lock.json`, PHP versions in
`backend/composer.lock`, and Python versions in `ai-service/uv.lock`.

## 5. Installation on a fresh Linux PC (Ubuntu 24.04 / Mint 22)

```bash
# System packages
sudo apt install git sqlite3 unzip curl lm-sensors \
  php8.3-cli php8.3-mbstring php8.3-xml php8.3-curl php8.3-sqlite3 php8.3-zip php8.3-bcmath php8.3-intl
# Composer 2: https://getcomposer.org/download/ (verify the installer checksum)
# Node 20.19+ (e.g. from nodesource or nvm), Python 3.12, uv: https://docs.astral.sh/uv/

# Code: clone the repository, or copy the whole folder (see section 10)
git clone <your-repo-url> Uninest && cd Uninest

# AI service (installs CPU-only PyTorch; the .venv is about 1.4 GB)
cd ai-service && uv sync && cd ..

# Backend
cd backend
composer install
cp .env.example .env            # or copy your old backend/.env (see section 10)
php artisan key:generate        # only for a NEW .env (it replaces APP_KEY)
touch database/database.sqlite  # or copy the old database (section 10)
php artisan migrate
php artisan db:seed --class=CatalogSeeder   # courses/sections/teachers (safe to repeat)
# optional demo content (never on a public server):
# php artisan db:seed --class=DemoSeeder
cd ..

# Frontend
cd frontend && npm ci && cd ..    # npm ci = exactly the locked versions

# Model files (git-ignored): copy models/ and tools/ from the old PC (section 10)
```

The MiniLM embedding model (~90 MB) downloads into `~/.cache/huggingface` the first time something is
indexed. Copy that folder from the old PC to avoid the download.

Storage: uploaded PDFs go to `backend/storage/app/private/documents/` and indexes to `data/indexes/`.
Both folders are created automatically. The user running Laravel and the AI service must be able to
write to them.

## 6. Environment variables

**backend/.env** (template: `backend/.env.example`; never commit `.env`):

| Variable | Value / meaning |
|---|---|
| `APP_KEY` | secret. Generate on a new install; keep the old one when moving the old database |
| `APP_ENV`, `APP_DEBUG` | `local`, `true` for development; **`production`, `false` on a server** (otherwise errors show stack traces) |
| `APP_URL` | `http://localhost:8000` |
| `FRONTEND_URL` | `http://localhost:5173`, the only address allowed by CORS; also used in password-reset links |
| `SANCTUM_STATEFUL_DOMAINS` | `localhost:5173,localhost:8000` (use `localhost`, not 127.0.0.1) |
| `UNINEST_AI_URL` | `http://127.0.0.1:8001` for the real AI service (`:8011` = mock). **Only 127.0.0.1 / localhost / [::1] are accepted** |
| `UNINEST_AI_CONNECT_TIMEOUT` | 5 |
| `UNINEST_AI_INDEX_TIMEOUT`, `UNINEST_AI_ASK_TIMEOUT` | 300 (rule: 300 < job timeout 330 < `DB_QUEUE_RETRY_AFTER` 400) |
| `DB_QUEUE_RETRY_AFTER` | 400 |
| `UNINEST_MAX_UPLOAD_KB` | 20480 (optional) |
| `DB_CONNECTION` | `sqlite` (DB file `database/database.sqlite`); `DB_BUSY_TIMEOUT` 5000 optional |
| `SESSION_DRIVER`, `QUEUE_CONNECTION`, `CACHE_STORE` | `database`, `database`, **`file`** (the database cache causes "database is locked" on SQLite) |
| `MAIL_MAILER` | `log` in development (reset links appear in `storage/logs/laravel.log`); SMTP settings on a server |

**frontend/.env** (optional; template `frontend/.env.example`): `VITE_API_URL=http://localhost:8000`.
It's read at **build** time.

**AI service** (template `ai-service/.env.example`; these are environment variables, not a file the
service loads itself):

| Variable | Value |
|---|---|
| `AI_LLM_URL` | **`http://127.0.0.1:8091`**. The code default is 8090 (the old benchmark port), so it must be set for the fine-tuned model. Local addresses only |
| `AI_LLM_TIMEOUT_S` | **120**, so one question fits in Laravel's 300 s limit (default 180 could exceed it) |
| `AI_RAG_MIN_SCORE` | 0.30 (experimental threshold) |
| `AI_INDEX_DIR` | default `<repo>/data/indexes` |
| others | chunking, embedding, top-k limits: see the template |

## 7. Starting and stopping

Five processes, each in its own terminal, started from the repository root:

```bash
# 1. LLM (llama-server + fine-tuned model). Check the CPU temperature first (sensors | grep Package).
LD_LIBRARY_PATH=tools/llama.cpp/b11960 ./tools/llama.cpp/b11960/llama-server \
  -m models/finetuned/UniNest-Qwen2.5-1.5B-Q4_K_M.gguf -c 2048 -t 2 -np 1 --host 127.0.0.1 --port 8091

# 2. AI service (exactly ONE process)
cd ai-service && AI_LLM_URL=http://127.0.0.1:8091 AI_LLM_TIMEOUT_S=120 \
  uv run uvicorn app.main:app --host 127.0.0.1 --port 8001

# 3. Laravel API (always serve.sh in development: it enables 20 MB uploads)
backend/serve.sh

# 4. Queue worker (both queues, --timeout=330); restart it after changing code or .env
cd backend && php artisan queue:work --queue=default,questions --timeout=330

# 5. Frontend (development) → open http://localhost:5173 (not 127.0.0.1)
cd frontend && npm run dev
```

**Starting and stopping the AI parts separately:**
- **llama-server** (step 1) and the **AI service** (step 2) are independent: start them in either
  order, and stop either with **Ctrl-C** in its terminal.
- **If only llama-server is stopped:** reading, uploads and indexing keep working. Questions fail with
  "The AI service is not reachable" (`llm_unavailable`), and questions with no relevant passage are
  still refused normally.
- **If the AI service is stopped:** uploads are saved but wait in "Waiting to be indexed"; the queue
  job retries 3 times, after 30 s and then 120 s. Questions fail. The header banner says the AI service
  isn't running.
- **Check the parts:**
  - `curl -s http://127.0.0.1:8091/health` → `{"status":"ok"}`
  - `curl -s http://127.0.0.1:8001/health`
  - `curl -s http://localhost:8000/api/health` → `"ai_service":"ok"`
- **Without the model** (UI work, or a hot CPU): use the mock instead of steps 1–2,
  `cd ai-service && uv run python ../scripts/rag_mock_server.py` (port 8011), with
  `UNINEST_AI_URL=http://127.0.0.1:8011`. Its answers are fake.
- **Real-model evaluation:** only through `scripts/rag_eval_guarded.py` (it runs everything under the
  thermal guard). Never start llama-server by hand for an evaluation.

Production build of the frontend: `cd frontend && VITE_API_URL=<api-url> npm run build` produces `frontend/dist/`.

## 8. Testing results (final audit, 30 Nov 2026, on the old PC)

### Automated suites (all run in this audit)

| Suite | Command | Result |
|---|---|---|
| AI service | `cd ai-service && uv run pytest -q` | **444 passed, 3 skipped** (skipped: opt-in real-model tests) |
| Laravel | `cd backend && php artisan test` | **345 tests: 341 passed, 4 skipped, 0 failed** |
| Frontend | `cd frontend && npm test` | **169 passed**. One run in four failed a logout test; I fixed the cause (section 13) and it then passed 3/3 runs under load |
| Frontend production build | `cd frontend && npm run build` | **OK** (main bundle 456 kB, 135 kB gzipped; PDF.js 335 kB in its own chunk) |
| `composer validate` | | valid |

### Live end-to-end checks

These were run against the running servers over real HTTP, with real cookies and CSRF, as two demo
students. **33 of 33 meaningful checks passed.** The script lives outside the repository; all its test
data was deleted afterwards.

- **Authentication:**
  - anonymous `/api/user` and `/api/documents` → 401;
  - login works;
  - a wrong password → 422;
  - health reports database and AI service ok.
- **Uploads and indexing:**
  - a private PDF and a shared PDF uploaded (the shared one with a newly typed course "AUD 9999" and
    section 1) → 201;
  - the same file again → 409;
  - a non-PDF → 422;
  - **both indexed to `ready` by the real AI service** (MiniLM + FAISS).
- **Permissions:** another student gets **404** on someone's private document (view, download, ask), can
  view a shared one (200), and gets **403** on deleting or re-indexing it.
- **Questions:**
  - an unrelated question is **refused without the model** (`no_relevant_sources`);
  - an on-topic question reached the model step and failed with `llm_unavailable`, **because
    llama-server was not running** (see "Not verified").
- **Exams:**
  - creating a mixed exam works;
  - the taker never receives correct answers before submitting;
  - submitting marks the MCQ (2/2) while the CQ waits (`submitted`);
  - a second attempt → 409;
  - another student can't read the attempt (404);
  - the leaderboard is correct;
  - questions lock once someone has taken the exam (409);
  - a non-author can't delete it (403);
  - the author gets a notification.
- **Deletion:**
  - deleting the exam and both documents → 204;
  - the two FAISS index folders were removed from `data/indexes/`, and their IDs were recorded in
    `data/indexes/.deleted/`;
  - no pending or failed queue jobs.

### Not verified in this audit (honest list)

- **Real answers from the fine-tuned model were not re-tested**: the CPU was at 85 °C, far above the
  project's 65 °C start rule. Checked without inference: the `llama-server` binary runs (build 11960),
  the model file has a valid GGUF header and SHA-256 `04206da16720ad77d31675343c09f4b5da7699046bd074220e6e0b36e5065fb0`,
  and the AI service is configured for `http://127.0.0.1:8091`. The last real end-to-end answer was on
  14 Nov 2026 (a PERT question answered with an `[S2]` citation to page 3). The user also ran it on
  15–16 Nov.
- **Nothing has been installed on another PC yet**, so section 5 is untested there.
- **The production deployment guide** (`docs/deployment.md`) has never been run on a server.
- **The real-model RAG evaluation** (`scripts/rag_eval_guarded.py`) has never been run (laptop heat).

## 9. Database

- SQLite file `backend/database/database.sqlite`.
- Create it with `php artisan migrate`, then `php artisan db:seed --class=CatalogSeeder`.
- Migrations include: users/sessions/cache/jobs, personal access tokens, documents (plus AI indexing,
  catalog and sharing columns), questions, the catalog (courses/teachers/sections), the feed
  (posts/votes/comments), exams (exams/questions/attempts/answers), notifications, and
  `2026_11_30_000001_number_course_sections` (renames sections A/B/C → 1/2/3).
- **Back up SQLite with** `sqlite3 database.sqlite ".backup backup.sqlite"`, not with `cp` while the
  app is running.
- The current dev database contains demo accounts (`*@uninest.test`, whose password is in
  `DemoSeeder::PASSWORD`) and test uploads. **Never use this database for a public site.**

## 10. Files and model assets to transfer

**In git:** all source code, docs and examples. **Commit the current changes first** (section 12).

**Not in git — copy these yourself:**

| What | Where | Size | Notes |
|---|---|---|---|
| Fine-tuned model | `models/finetuned/UniNest-Qwen2.5-1.5B-Q4_K_M.gguf` | 986 MB | **Essential.** SHA-256 `04206da16720ad77d31675343c09f4b5da7699046bd074220e6e0b36e5065fb0`. Keep a second copy |
| Base model (optional) | `models/qwen2.5-1.5b-instruct-q4_k_m.gguf` (1.1 GB), `models/qwen2.5-0.5b-instruct-q4_k_m.gguf` (491 MB) | | Benchmarks only; downloadable (`docs/llm-benchmark.md`) |
| llama.cpp binaries | `tools/llama.cpp/b11960/` | 77 MB | Or download build 11960 again (`docs/llm-benchmark.md` has source and SHA-256) |
| Laravel settings | `backend/.env` | small | **Contains APP_KEY (secret)**: transfer privately, never by chat, email or git |
| Database | `backend/database/database.sqlite` | 316 KB | users, documents, exams, posts… |
| Uploaded PDFs | `backend/storage/app/private/documents/` (and `trash/`) | 3.4 MB | must match the database |
| FAISS indexes | `data/indexes/` **including the hidden `.deleted/` folder** (skip `.service.lock`) | 400 KB | must match the database; otherwise re-index |
| MiniLM cache (optional) | `~/.cache/huggingface/` | 88 MB | re-downloads automatically |
| Your own files | `docs/chatgpt-project-brief.md`, `docs/ai-service-summary-for-ai-examiner.txt`, `1. Abstract.pdf` | | untracked |
| Fine-tuning work | LoRA notebooks, datasets and checkpoints | | **kept outside this repo**; copy them from wherever you stored them |

**Recreate, don't copy:** `ai-service/.venv`, `frontend/node_modules`, `backend/vendor`, `frontend/dist`.

**Rule:** the **database, the PDFs and `data/indexes/` belong together**. Copy all three from the same
moment, ideally with every service stopped.

## 11. Remote AI server: what the code supports today

Question: can Laravel use an AI service running on another PC, and do the indexes stay reachable?

- **Laravel → AI service:** **not supported.** `AiServiceClient` refuses any `UNINEST_AI_URL` that isn't
  `http://127.0.0.1`, `http://localhost` or `http://[::1]` (`AiServiceClient::LOCAL_HOSTS`). It throws
  `ai_config_error` before sending anything. This is deliberate, so no external AI API can be configured.
  Plain `http` only; no HTTPS.
- **AI service security:**
  - it has **no authentication** (no API key or token);
  - it is started on 127.0.0.1;
  - exposing it on a network would let anyone index, delete or query documents.
- **AI service → llama-server:** **local only.** `LlamaServerClient` accepts only 127.0.0.1 /
  localhost / ::1, so the model must run on the **same machine as the AI service**.
- **Indexes:**
  - FAISS indexes live **on the AI machine** in `AI_INDEX_DIR` (default `data/indexes/`);
  - Laravel stores only each document's `ai_document_id` and the original PDF;
  - if the AI service moves to another PC, **copy `data/indexes/` (with `.deleted/`) to it**, or every
    document has to be re-indexed;
  - re-indexing is possible because Laravel keeps every PDF and sends it again, but today that is one
    document at a time (`POST /api/documents/{id}/reindex`, uploader only). There is **no bulk re-index
    command**.
- **Workable without code changes (not tested):** run the AI service and llama-server on the GPU/AI PC
  bound to 127.0.0.1, and open an **SSH tunnel** from the Laravel machine:
  `ssh -N -L 8001:127.0.0.1:8001 user@ai-pc`. Laravel still talks to `http://127.0.0.1:8001`, and the
  traffic is encrypted by SSH. The indexes then live on the AI PC.
- **For a proper remote AI service (code changes needed):**
  - allow a configured host;
  - support HTTPS;
  - add a shared-secret header that the AI service checks;
  - keep the AI service bound privately, behind a firewall or VPN;
  - add an artisan command to re-index all documents.

## 12. MUST do before or during the transfer

1. **Commit the uncommitted work.** About 75 files are changed or new but not committed: the
   English/Bangla switch, the redesigned pages, the PDF reader, the dashboard and profile, typed
   courses and numbered sections, the `/api/me/summary` endpoint, the env examples and this handover.
   A plain `git clone` on the new PC would **not** contain them.
2. **Copy the files in section 10:** the fine-tuned model, `tools/`, `backend/.env` (privately), the
   database together with the PDFs and `data/indexes/`.
3. **On the new PC, check the model file** with `sha256sum` against the value above.
4. **Set the two AI settings** `AI_LLM_URL=http://127.0.0.1:8091` and `AI_LLM_TIMEOUT_S=120` when
   starting the AI service (section 7). Without the first, every question fails.
5. **Set `UNINEST_AI_URL=http://127.0.0.1:8001`** in `backend/.env`. The old default 8011 is the mock
   with fake answers.
6. **Re-run all three test suites** on the new PC, then do one real question with the model while the
   CPU is cool.

## 13. Known bugs and limitations

**Fixed in this audit:**
- **Logout test flakiness:** an occasional failure came from a real race in the account menu (it could
  close itself right after opening, on first render). Fixed in `components/Layout.jsx`.

**Open limitations:**
- **Answer quality (1.5B model):** it often answers without `[S#]` citations. UniNest then withholds the
  answer and shows the passages it found. Vague requests ("explain it", "make a mock test") are refused,
  because retrieval needs topic words.
- **Answers come in English** even in Bangla mode (the model and MiniLM are English-centric).
- **CQ answers are never marked:** AI marking isn't built. They stay "awaiting marking" and count 0 on
  the leaderboard until then.
- **AI exam generation** is shown as "coming soon" and not built.
- **Heat:** on the old laptop the CPU reaches 90–95 °C per answer, and one question is answered at a
  time.
- **No OCR:** scanned pages can't be searched.
- **Typed new course:** if an upload with a new course is then rejected (for example as a duplicate),
  the course and section stay in the catalog anyway.
- **Course codes** must look like `CSE 4101` (letters, then digits). Other formats are rejected.
- **Untranslated server messages:** notifications created before 30 Nov don't carry the names they need
  for translation, so they stay in English. Laravel's validation messages are English too.
- **Sharing and moderation:** there's no admin or moderation panel. Courses and teachers come from
  `CatalogSeeder`; new courses are added by students while uploading.
- **Orphan index:** `data/indexes/pert-test-001` is left over from a manual test and belongs to no
  document. It's safe to delete once you're sure.
- **Test logging:** the test suite writes its expected errors into the developer log
  `storage/logs/laravel.log` (about 1,400 lines so far). Harmless.
- **Reader memory:** the reader loads the whole PDF in the browser (fine up to 20 MB).

## 14. Deployment blockers

**For a public website:**
- **No production setup has been tried yet:**
  - `APP_ENV=production`, `APP_DEBUG=false`;
  - HTTPS with a real domain, with `FRONTEND_URL`, `SANCTUM_STATEFUL_DOMAINS`, `SESSION_DOMAIN` and
    `SESSION_SECURE_COOKIE` set;
  - php-fpm and nginx instead of `artisan serve`;
  - systemd services for the worker, the AI service and llama-server;
  - log rotation and backups.

  The steps are in `docs/deployment.md`; they're untested.
- **Real email (SMTP)** is needed for password reset.
- **Database:** SQLite is fine for a small pilot. MySQL/PostgreSQL is untested, and one migration is
  SQLite-specific.
- **Demo data:** do not seed demo accounts on a public server.
- **Legal and moderation:** a privacy notice and terms (uploads are student data, and shared files may
  be copyrighted), a take-down process, and moderation tools.
- **Capacity:** one LLM request at a time, at 20–50 s each on a laptop CPU. A public site needs a
  stronger CPU or a GPU server, and probably a queue limit per user (2 pending exists).

**For a remotely hosted AI service:** see section 11. In short: Laravel only accepts local AI
addresses, the AI service has no authentication, llama-server must sit next to the AI service, and the
indexes must move with it (there is no bulk re-index). An SSH tunnel is the only option without code
changes.

## 15. Recommended next steps (optional improvements)

1. Commit, transfer and verify (section 12). Run one real question per document type on the new PC.
2. Run the guarded real-model evaluation on a cool machine (`docs/rag-evaluation.md`), and use the
   result to decide whether the fine-tuning should improve citation compliance.
3. Implement AI marking of CQ answers and AI exam generation (local model). The database columns are
   already there (`exam_answers.awarded_marks/feedback`, `exams.source = 'bot'`).
4. If the AI must run on another PC:
   - add a configurable AI host with HTTPS and a shared secret;
   - add a bulk re-index artisan command;
   - in the meantime, use an SSH tunnel.
5. Add an admin/moderation panel (catalog, reported posts/materials).
6. Set `LOG_CHANNEL=null` in `backend/phpunit.xml` so tests stop filling the developer log.
7. Delete the orphan index `data/indexes/pert-test-001` and the demo content before any real use.
