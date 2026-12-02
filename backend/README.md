# UniNest Backend (Laravel 13 REST API)

The REST API between the React SPA (`../frontend`, not started yet) and the UniNest AI service (`../ai-service`).

```
React SPA (localhost:5173) ──▶ Laravel API (localhost:8000) ──▶ AI service (127.0.0.1:8001, or mock on :8011)
```

Status: **Milestone 10a**: accounts (Sanctum cookies), PDF study materials with an academic catalog (course,
section, teacher, topic, material type) and shared/private visibility, indexing of every uploaded PDF in the AI
service, and questions about your own documents and other students' shared ones (10b), all through a queue worker.

## Requirements

- PHP 8.3 with extensions: `mbstring`, `xml`, `curl`, `sqlite3` (pdo_sqlite), `zip`, plus `bcmath`, `intl`
- Composer 2 (installed in `~/.local/bin/composer`)

## Setup (first time)

```bash
cd backend
composer install
cp .env.example .env
php artisan key:generate
touch database/database.sqlite
php artisan migrate
```

`.env` holds the app key and is never committed. `.env.example` lists every setting without secrets.

## Run: always through `serve.sh`

```bash
backend/serve.sh             # http://localhost:8000  (extra options go to `php artisan serve`)
```

**Use `serve.sh`, not plain `php artisan serve`.** The system PHP only allows 2 MB uploads (`/etc/php/8.3/cli/php.ini`).
`serve.sh` makes the server also load the project file `php/uploads.ini` (`upload_max_filesize = 20M`, `post_max_size = 25M`)
through `PHP_INI_SCAN_DIR`, with an absolute path. The system `php.ini` is not changed.
With plain `php artisan serve`, a 19 MiB PDF is rejected with `413 The POST data is too large.`

```bash
curl http://localhost:8000/api/health
# {"status":"ok","service":"uninest-backend","database":"ok","ai_service":"ok"}
```

### Also run the queue worker and the AI service

Indexing and answering run in the background, so three processes are needed (each in its own terminal):

```bash
# 1. AI service: the mock (fake embeddings, fake echo LLM, port 8011) ...
cd ai-service && uv run python ../scripts/rag_mock_server.py
#    ... or the real one (port 8001; then set UNINEST_AI_URL=http://127.0.0.1:8001).
#    With the real LLM, cap its wait+answer time so questions fit in 300 s:
cd ai-service && AI_LLM_TIMEOUT_S=120 uv run uvicorn app.main:app --port 8001

# 2. Laravel API
backend/serve.sh

# 3. Queue worker: ALWAYS with both queues and --timeout=330
cd backend && php artisan queue:work --queue=default,questions --timeout=330
```

**Why `--timeout=330`:** one indexing or question request may take up to 300 s (`UNINEST_AI_INDEX_TIMEOUT`,
`UNINEST_AI_ASK_TIMEOUT`). The job stops at 330 s, and the database queue hands a job to another worker only
after 400 s (`DB_QUEUE_RETRY_AFTER`). Keep this order (300 < 330 < 400), or a slow job could run twice.
**Why `--queue=default,questions`:** indexing jobs use `default`, questions use `questions`. A worker started
without `--queue` only takes `default`, and questions would stay `queued`. (A second worker just for
`--queue=questions` is optional; the local LLM answers one question at a time anyway.)
Without a worker, uploads and questions stay `queued`. After changing code or `.env`, restart the worker
(`php artisan queue:restart`) and the server.

## Test

```bash
cd backend
php artisan test
```

Tests use an in-memory SQLite database and a fake disk, so they never touch `database/database.sqlite` or `storage/`.
Every HTTP call to the AI service is faked (`Http::preventStrayRequests()` in `tests/TestCase.php` makes an unfaked call fail).
Exceptions: `AiServiceClientRealHttpTest` starts its own throwaway `php -S` stub on 127.0.0.1 to prove that redirects and
proxy settings are ignored, and the opt-in `AiServiceIntegrationTest` talks to a running mock server:

```bash
cd ai-service && uv run python ../scripts/rag_mock_server.py      # in another terminal
cd backend && UNINEST_AI_INTEGRATION=1 php artisan test --filter=AiServiceIntegrationTest
```

## API

All routes are under `/api` and answer JSON. Validation errors are `422 {"message": "...", "errors": {"field": ["..."]}}`.
Every "not found" (unknown ID, another user's document, unknown route) is the same `404 {"message": "Not found."}`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | none | `200 {"status":"ok",…,"database":"ok","ai_service":"ok"}` or `503` with `"database":"unavailable"`. `ai_service` is `ok`, `unavailable` or `misconfigured` and does not change the status code |
| GET | `/sanctum/csrf-cookie` | none | sets the `XSRF-TOKEN` cookie; call it before register/login |
| POST | `/api/auth/register` | none | `{name, email, password, password_confirmation}` → `201` user, logged in |
| POST | `/api/auth/login` | none | `{email, password, remember?}` (email is case-insensitive) → `200` user · `422` "The provided credentials are incorrect." · `429` after 5 failed tries per minute (per email + IP) |
| POST | `/api/auth/logout` | logged in | `204`, session ended |
| POST | `/api/auth/forgot-password` | none | `{email}` → `200` with the same message whether or not the account exists; emails a link to `FRONTEND_URL/reset-password?token=…&email=…` (60 min; dev mail goes to `storage/logs/laravel.log`) · `429` after 5 requests per minute per IP |
| POST | `/api/auth/reset-password` | none | `{token, email, password, password_confirmation}` → `200`, signs the account out everywhere · `422` invalid/expired link or weak password |
| GET | `/api/user` | logged in | the current user (`401` otherwise) |
| GET | `/api/courses` | logged in | every course with its sections and their teachers (catalog, read-only) |
| GET | `/api/teachers` | logged in | every teacher (`id`, `name`, `initials`) |
| GET | `/api/documents` | logged in | `?scope=mine` (default: your uploads, shared or private) or `?scope=shared` (all shared materials); filters `course_id`, `section_id`, `teacher_id`, `material_type`, `search` (title, file name, topic; `%`/`_` are literal); newest first, 20 per page, filters kept in `links` |
| POST | `/api/documents` | logged in | multipart `file` (PDF) + optional `title`, `course_id`, `section_id` (must belong to the course), `teacher_id` (defaults to the section's teacher; must match it), `topic`, `material_type` (`slides`, `lecture_notes`, `handout`, `study_guide`, `other`), `visibility` (`shared` default, or `private`) → `201` document (`status: "queued"`) + `meta.duplicates_in_course` (IDs of other students' **shared** copies of the same file in that course) · `409 {"message":"You have already uploaded this file.","existing_document_id":N}` for your own duplicate |
| GET | `/api/documents/{id}` | uploader, or anyone if shared | one document · `404` if it is someone else's private document |
| GET | `/api/documents/{id}/file` | uploader, or anyone if shared | download the PDF (`Content-Disposition: attachment`) · `404` as above |
| POST | `/api/documents/{id}/reindex` | uploader | `403` for someone else's shared document · `202` document, indexing queued again · `409 "Indexing is already in progress."` (a queued/indexing state unchanged for 10 minutes counts as stuck and may be restarted) · `503` if the queue is unavailable |
| DELETE | `/api/documents/{id}` | uploader | `204`, row and file removed, AI index removal queued, its passages removed from question history · `403` for someone else's shared document · `404` for someone else's private one |
| POST | `/api/questions` | logged in | `{document_ids: [1, 2], question, top_k?}` → `202` question (`status: "queued"`) · `404` if any document is missing or someone else's private one · `409` documents not ready / 2 questions already waiting · `429` more than 10 per minute · `503` busy or queue unavailable |
| GET | `/api/questions` | logged in | your questions, newest first, 20 per page |
| GET | `/api/questions/{id}` | owner | one question (poll this until `status` is `answered`, `refused` or `failed`) |
| DELETE | `/api/questions/{id}` | owner | `204`, question, answer and stored passages removed |

Register/login/logout need a session, which Sanctum only gives to requests from the SPA (`Origin`/`Referer` in
`SANCTUM_STATEFUL_DOMAINS`). Other callers get `400 "Cookie login is only available to the UniNest frontend…"`.
State-changing requests from the SPA must send the `X-XSRF-TOKEN` header (from the `XSRF-TOKEN` cookie), or they get `419`.

Document response (`data` for one document, a list for `GET /api/documents`):

```json
{
  "data": {
    "id": 1,
    "title": "Big lecture",
    "original_name": "pdf19.pdf",
    "mime_type": "application/pdf",
    "size_bytes": 19922944,
    "status": "ready",
    "reindex_state": null,
    "page_count": 42,
    "chunk_count": 118,
    "pages_without_text": [1],
    "index_error_code": null,
    "index_error_message": null,
    "index_error_at": null,
    "indexed_at": "2026-11-03T14:05:40+00:00",
    "created_at": "2026-11-03T14:05:12+00:00",
    "updated_at": "2026-11-03T14:05:12+00:00"
  }
}
```

### Indexing status

| `status` | `reindex_state` | Meaning | What the SPA can do |
|---|---|---|---|
| `queued` | `null` | waiting for the worker | poll `GET /api/documents/{id}` |
| `indexing` | `null` | the AI service is processing it | poll |
| `ready` | `null` | indexed; questions can be asked (8f) | `reindex` |
| `ready` | `queued` / `indexing` | being re-indexed; the **previous index still answers** | poll |
| `failed` | `null` | never indexed successfully; see `index_error_code` / `index_error_message` | `reindex` (or delete) |
| `uploaded` | `null` | stored, but the job could not be queued | `reindex` |

`index_error_*` always describe the **latest** failed attempt, with `index_error_at`. A ready document whose re-index
failed stays `ready` (its old index works) but shows the error. During temporary problems (AI service down, busy,
timeout) the error is shown while the job waits to retry (30 s, then 120 s; 3 attempts). Permanent problems (scanned or
encrypted PDF, invalid PDF, bad configuration) fail at once with the AI service's code and message, e.g.
`no_extractable_text`. Laravel's own codes: `ai_unavailable`, `ai_timeout`, `ai_error`, `ai_bad_response`,
`ai_config_error`, `file_missing`, `indexing_failed`.

### Questions (Milestone 8f)

`POST /api/questions` answers `202` at once; the `AskQuestion` job asks the AI service (`POST /rag/ask`) and the
SPA polls `GET /api/questions/{id}`. Asking synchronously isn't possible here: `serve.sh` handles one request at
a time, and an answer can take minutes on this CPU.

- **Rules:** 1–20 documents you may use (your own, shared or private, and other students' shared ones; `document_ids`, distinct whole numbers), all `ready` (a ready document
  that is being re-indexed counts; it answers from its previous index). `question` 1–1000 characters, optional
  `top_k` 1–10. At most **2 pending** (`queued`/`answering`) questions per user, enforced under a per-user cache
  lock so simultaneous requests can't exceed it; 10 questions per minute per user.
- **Access (10b):** one missing ID, or another student's **private** document → the usual `404 {"message":"Not found."}`;
  nothing is stored or sent. The `AskQuestion` job checks again before asking the AI service and once more inside the
  transaction that saves the answer: a document deleted **or made private** in the meantime fails the question with the
  same `document_deleted` code and message either way (nothing about the private document is revealed), and no answer is
  saved. Only the documents' random AI UUIDs are sent to the AI service; responses never contain them.
- **History:** sources and citations always name the original document (its ID, title, file name, page). If a document
  stops being shared with you after you asked, your history shows it exactly like a deleted one (no name, passages or
  pages); the stored rows stay, so it reappears if it is shared again. The uploader always sees their own documents.
- **Status:** `queued` → `answering` → `answered` (answer with valid citations), `refused` (the documents don't
  support an answer: `refusal_reason` is `no_relevant_sources`, `model_refused`, `no_citations` or
  `only_invalid_citations`; a normal result) or `failed` (`error_code` + `error_message`; ask again). No automatic retries.
- **Answer fields:** `answer`, `citations` (`label` like `S1`, `document_id`, `title`, `original_name`,
  `page_number`, `chunk_index`, `score`), `invalid_citations` (labels the model made up), `sources` (all retrieved
  passages with their `text`, `score`, `above_min_score`), `truncated`, `support_verified: false`, `citation_note`.
  Citations are source references only: they point to passages the model was shown, they don't prove the statement.
- **Error codes:** `document_not_indexed`, `document_deleted`, `document_unavailable`, `index_problem` (re-index),
  `llm_unavailable`, `llm_timeout`, `llm_bad_response`, `invalid_question`, `ai_unavailable`, `ai_timeout`,
  `ai_bad_response`, `ai_bad_request`, `ai_config_error`, `ai_error`, `answer_failed`, `queue_unavailable`.
  Messages are written by Laravel; AI-service messages are never passed on (some contain internal IDs).
- **The AI answer is checked before it is stored** (`App\Services\AnswerTranslator`): every passage and citation
  must belong to one of this question's documents, each citation must match a passage shown under the same label
  and page, and refusal fields must be consistent. Anything else → `failed` / `ai_bad_response`, nothing stored.
- **Deleting a document** keeps the questions that used it, but its passages and citation details are removed by
  the database itself (foreign keys) in the same delete: the document shows `deleted: true`, its citations show
  `source_deleted: true`, `sources_redacted` is `true`. **Privacy trade-off:** the question and the answer text
  are kept and may quote or paraphrase the deleted PDF. Delete the question (`DELETE /api/questions/{id}`) to
  remove that too; deleting the account removes all questions.
- **A document deleted while its question is being answered:** the whole answer is discarded (even if that
  document wasn't cited) and the question becomes `failed` / `document_deleted`. The job re-checks every
  selected document inside the same database transaction that would save the answer.

### Community, Exam Studio and notifications (Milestone 11)

All routes need a login. Text is stored and returned as plain text, and authors appear only as `{id, name}`.
Things you can't see answer 404; things you can see but don't own answer 403.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/posts` | `?sort=new\|top&search=&author=me&page=` → `{data, meta}`; bodies cut to 400 chars (`truncated`) |
| POST / PUT / DELETE | `/api/posts`, `/api/posts/{post}` | `{title ≤200, body ≤20000, course_id?}`; edit/delete: author only (403) |
| GET | `/api/posts/{post}` | full post + flat `comments` (`parent_id` for threads) |
| POST | `/api/posts/{post}/vote` | `{value: 1\|-1\|0}` → `{score, my_vote}`; 422 on your own post |
| POST | `/api/posts/{post}/comments` | `{body ≤5000, parent_id?}` (parent must be in the same post); notifies the post author / replied-to student |
| DELETE | `/api/comments/{comment}` | author only; a comment with replies becomes `[deleted]` instead |
| GET | `/api/exams` | `?scope=public\|mine\|taken&format=&course_id=&search=` |
| POST / PUT | `/api/exams`, `/api/exams/{exam}` | exam + all questions in one body (see `ExamController::validated`); MCQ needs 2–6 options and `correct_option`; question types must fit `format`; once another student started it, PUT may change only title/description/settings (409 otherwise) |
| GET / DELETE | `/api/exams/{exam}` | author also gets `questions` with answers; private exams are 404 to others |
| GET | `/api/exams/{exam}/leaderboard` | finished attempts: score desc, then time asc; submits expired attempts first |
| POST | `/api/exams/{exam}/attempts` | start (201) or resume (200) your one attempt; 409 + `attempt_id` once finished |
| GET | `/api/attempts`, `/api/attempts/{attempt}` | open attempts hide answers; finished ones include correct options, model answers, explanations, marks |
| PUT | `/api/attempts/{attempt}/answers` | `{answers: [{question_id, selected_option?, text_answer?}]}` (autosave) |
| POST | `/api/attempts/{attempt}/submit` | marks MCQ at once; non-empty CQ answers wait for AI marking (`status: submitted`); 409 after the deadline (+30 s grace), which submits the saved answers |
| GET | `/api/notifications` | latest 30 + `unread_count`; `POST /api/notifications/{id}/read`, `POST /api/notifications/read-all` |

New posts, comments and exams share the `posting` rate limit (10 per minute per user). Demo data:
`php artisan db:seed --class=DemoSeeder` (see `docs/running-uninest.md`).

### Upload rules

- Course: an existing `course_id`, **or** a new course typed as `new_course_code` (e.g. `CSE 4101`; letters + digits, normalized to "CSE 4101"; an existing code is reused) + `new_course_title`. Not both.
- Section: an existing `section_id`, **or** just `section_number` (1–99), which finds or creates "Section n" for the course (sections are numbered per intake). A section needs a course.

- `file`: required, content-type detected as `application/pdf` (from the file's content, not its name), `%PDF-` within the first 1024 bytes, at most **20 MiB** (`UNINEST_MAX_UPLOAD_KB`, default 20480). `title`: optional, ≤ 255 characters.
- Over 20 MiB but under 25 MiB: `422 "The file failed to upload."` (PHP stops it). Over 25 MiB: `413 "The POST data is too large."`
- The same file content (SHA-256) twice for the same user: `409` with `existing_document_id`. The database enforces this
  with `UNIQUE(user_id, sha256)`, so two simultaneous uploads can't both succeed. Different users may upload the same file.

## Data model

Catalog (migration `2026_11_11_000001_create_academic_catalog_tables.php`, filled by `Database\Seeders\CatalogSeeder`, admin-managed,
no API to change it): `courses` (`code` unique, `title`), `teachers` (`name`, `initials` unique), `sections` (`course_id` cascade,
`teacher_id` nullable set-null, `name`, `UNIQUE(course_id, name)`). Run `php artisan db:seed --class=CatalogSeeder` (safe to repeat).

`documents` (migrations `2026_11_03_134153_create_documents_table.php`, `2026_11_04_053601_add_ai_indexing_to_documents_table.php`,
`2026_11_11_000002_add_catalog_and_sharing_to_documents_table.php`):

| Column | Type | Notes |
|---|---|---|
| `id` | bigint PK | |
| `user_id` | FK → users, nullable, **set null on delete** | uploader; `NULL` = their account was deleted (only shared documents remain) |
| `course_id`, `section_id`, `teacher_id` | FK, nullable, set null on delete | catalog links (10a); documents from before 10a have none |
| `topic`, `material_type` | string, nullable | `App\Enums\MaterialType` |
| `visibility` | string, default `private` | `App\Enums\DocumentVisibility`; documents from before 10a became `private`; new uploads default to `shared` in `DocumentStorage` |
| `ai_document_id` | uuid, unique | the AI service's `document_id` (random, never reused, **never returned by the API**) |
| `original_name` | string | cleaned display name (no folders, no control characters); never used as a path |
| `title` | string, nullable | |
| `stored_path` | string, unique | `documents/{user_id}/{uuid}.pdf` on the private disk; **never returned by the API** |
| `mime_type`, `size_bytes`, `sha256` | | `UNIQUE(user_id, sha256)` blocks duplicate uploads; `sha256` is not returned by the API |
| `status` | string | `App\Enums\DocumentStatus`: `uploaded`, `queued`, `indexing`, `ready`, `failed` (see "Indexing status") |
| `reindex_state` | string, nullable | `queued` / `indexing` while a ready document is re-indexed |
| `page_count`, `chunk_count`, `pages_without_text`, `indexed_at` | nullable | from the latest successful indexing |
| `index_error_code`, `index_error_message`, `index_error_at` | nullable | the latest failed attempt; cleared on success |
| `created_at`, `updated_at` | | index on `(user_id, created_at)` |

## How files and rows stay consistent (`App\Services\DocumentStorage`)

- **Upload:** the PDF is saved under a new UUID name first; if the database row can't be created, the file is deleted again.
- **Delete:** the file is moved to `storage/app/private/trash/`, then the row is deleted. If deleting the row fails, the
  file is moved back. If the file can't be moved, the row isn't touched. Only after the row is gone is the trashed file deleted.
  A failed delete answers `500 "The document could not be deleted. Nothing was removed."`
- **Deleting a user:** their **shared** documents stay for other students, with `user_id` set to `NULL` (shown as no
  uploader; nobody can delete or re-index them through the API). Their **private** documents are deleted: the `User` model
  remembers them before the delete, removes the rows after it, and removes their PDF files and AI indexes only *after* the
  delete is committed (`DB::afterCommit`). If the delete fails, is cancelled, or an enclosing transaction rolls back, everything
  stays. Deleting users with raw queries (`User::where(...)->delete()`) skips this cleanup: delete models instead.
- Downloading a document whose file is missing answers a clean `404`.
- **AI indexes:** after a document row is deleted (and committed), a `DeleteDocumentIndex` job removes its index by
  `ai_document_id` (not indexed = success; up to 5 tries). Deleting a user queues this for each of their documents, also
  only after commit. If the document is deleted while it is being indexed, the indexing job removes the new index itself.
  The AI service makes a delete wait for a running index of the same document, so the two never overlap.

## Indexing jobs (`app/Jobs`)

- `IndexDocument(documentId, aiDocumentId)`: queued after upload and reindex (only after the row is committed). At most
  one per document (`ShouldBeUnique`, lock ≤ 400 s). 3 tries, 330 s timeout. It carries IDs only, re-reads the row, and
  writes with conditional updates on `(id, ai_document_id)`, so a deleted document is never re-created or overwritten.
- **Once one `DELETE` for a document has succeeded, it never gets an index back, in any job order or with several queue
  workers.** The AI service retires an ID on its first successful `DELETE` (even a `404` one: the ID is flushed to disk
  first) and answers `410 document_deleted` to any later index request, also after a restart. On top of that,
  `IndexDocument` queues another `DeleteDocumentIndex` whenever it finds its row gone after a request may have reached
  the AI service: after any answer or error (including timeouts, where the AI service may still finish), at the start
  of a retry, and in `failed()`. It never retries for a deleted document.
- `DeleteDocumentIndex(aiDocumentId)`: 5 tries with waits of 1, 5, 15 and 60 minutes. Never deletes an index that still belongs to a row.
- `App\Services\AiServiceClient` is the only code that talks to the AI service.

## Security

- Every document route checks `DocumentPolicy`: view/download for the uploader or for shared documents; re-index/delete for
  the uploader only (`403` on someone else's shared document). Someone else's **private** document always answers **404**, so its
  ID can't be probed. Responses show the uploader's name only (never e-mail or user ID); duplicate warnings list only shared copies.
- Files are stored on the private disk (`storage/app/private`, not web-accessible) under generated names; the client filename is display-only.
- `user_id` always comes from the logged-in user (mass-assignment safe).
- Passwords: hashed, at least 8 characters, confirmed. Emails must be lowercase and unique.
- Sessions are regenerated on login and invalidated on logout; login is rate-limited; the wrong-password message is generic.
- CORS allows only `FRONTEND_URL`, with credentials, and exposes `Content-Disposition` so the SPA can read download filenames. CSRF is enforced for SPA requests (`419` without the token).
- The AI service URL must be plain `http` on `127.0.0.1`, `localhost` or `[::1]` (no path, user, query); anything else is
  refused before a request is made (`ai_config_error`, health `misconfigured`). Redirects are never followed and proxy
  environment variables (`HTTP_PROXY` …) are ignored, so a local URL can't send a PDF to another host.
- The AI service's document ID is a random UUID that the API never shows.
- Keep `APP_DEBUG=false` anywhere except your own machine: with `true`, error responses include exception details and file paths.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `APP_NAME` | `UniNest` | also names the session cookie (`uninest-session`) |
| `APP_URL` | `http://localhost:8000` | API address |
| `DB_CONNECTION` | `sqlite` | database file `database/database.sqlite` (git-ignored) |
| `SESSION_DRIVER`, `QUEUE_CONNECTION` | `database` | no Redis or other services needed |
| `CACHE_STORE` | `file` | rate limits and the pending-question lock (atomic file locks). **Not** `database`: under parallel requests the database cache's counters failed with `database is locked` (PHP 8.3 starts SQLite transactions DEFERRED) |
| `DB_BUSY_TIMEOUT` | `5000` (in `config/database.php`) | ms SQLite waits for another writer (web request, worker) before failing |
| `UNINEST_AI_ASK_TIMEOUT` | `300` | seconds one question may take; keep it < 330. Run the real AI service with `AI_LLM_TIMEOUT_S=120` |
| `FRONTEND_URL` | `http://localhost:5173` | the only origin CORS allows |
| `SANCTUM_STATEFUL_DOMAINS` | `localhost:5173,localhost:8000` | domains that get cookie-based auth |
| `UNINEST_MAX_UPLOAD_KB` | `20480` (commented out) | largest PDF in KB; keep it ≤ `upload_max_filesize` in `php/uploads.ini` |
| `UNINEST_AI_URL` | `http://127.0.0.1:8011` | AI service (8011 = mock, 8001 = real); local http only |
| `UNINEST_AI_CONNECT_TIMEOUT` | `5` | seconds to connect to the AI service |
| `UNINEST_AI_INDEX_TIMEOUT` | `300` | seconds one indexing (or index delete) request may take; keep it < 330 |
| `DB_QUEUE_RETRY_AFTER` | `400` | seconds before the database queue retries a job it thinks is stuck; keep it > 330 |

## Known limitations

- **Sharing (10a):** new uploads are shared by default. The 9b web interface does not send `visibility` or catalog fields yet,
  so uploads made through it are shared without a course until 10c adds those fields. Metadata can't be edited after upload,
  the catalog has no admin interface, and search is a simple text match (no ranking).
- Shared documents of deleted accounts have no uploader and can't be removed through the API (an admin would delete them).
- Use `localhost` (not `127.0.0.1`) for both the SPA and the API, or the browser won't send the session cookie.
- No email verification or password reset yet. Registration reveals whether an email is already taken.
- Sanctum API tokens never expire (Laravel default); only session cookies are used by the SPA.
- Question answers from the real LLM haven't been checked on this laptop (cooling problem); all tests use fakes
  or the mock server's echo LLM.
- Asking about a document that is being re-indexed waits for that indexing in the AI service (same per-document
  lock), which can end in `ai_timeout`. Questions also wait behind indexing jobs when one worker runs both queues.
- The rate limit (10/min) is approximate under bursts: the file cache's counter isn't atomic, so a few
  simultaneous requests may be counted as one. The 2-pending limit is exact (it uses a lock).
- Answers aren't streamed; the SPA shows a "thinking…" state while polling.
- If the queue worker dies mid-job, the document stays `indexing` until the job is retried (after
  `DB_QUEUE_RETRY_AFTER`). A re-index requested in the instant between a job finishing and releasing its
  `ShouldBeUnique` lock is dropped, leaving `queued`. In both cases `POST /reindex` works again once the state is
  10 minutes old (`stale_indexing_seconds` in `config/uninest.php`); nothing restarts it automatically.
- **AI index cleanup after a delete is not guaranteed; it depends on one `DeleteDocumentIndex` succeeding.** What *is*
  guaranteed: a deleted document's row is gone, so Laravel never sends questions for it and it never becomes `ready`
  again; and from the moment one AI `DELETE` succeeds, no index exists or can be created for its ID (with the AI service
  running as one process, as required). Cases where an orphaned index can stay on disk (unreachable, but taking space):
  - The AI service is unreachable for all 5 delete tries (~81 minutes) and the document had an index. The job then lands
    in `failed_jobs` (logged). Fix: `php artisan queue:failed` and `php artisan queue:retry all` once the service is back.
  - Laravel crashes, or the queue database fails, in the moment after the row delete commits and before the job is
    queued. Nothing records the pending cleanup (only a log line if PHP is still alive). No automatic recovery yet; a
    reconciliation command comparing AI index folders with `ai_document_id`s would be needed.
  - No queue worker runs again after a hard crash: queued and reserved jobs (including cleanups) wait in the `jobs`
    table until a worker starts. They are not lost.
  - An indexing request that was already sent when the document was deleted, if the delete never succeeds (as above).
- Crash behaviour that *is* covered: a worker killed during `IndexDocument` is retried after `DB_QUEUE_RETRY_AFTER`
  (400 s), and the retry (or `failed()` on the last attempt) queues the cleanup if the row is gone. An AI service that
  crashes during a delete has already recorded the ID, so the index can't be loaded or rebuilt; the retried delete
  removes the leftover folder.
- `DocumentStorage::delete()` must not run inside an outer database transaction: if that transaction rolled back, the row would
  come back while the file sits in `trash/` (not lost, but not at `stored_path`). The API never does this.
- Logging out with an API token (instead of the SPA cookie) answers `400`; token users revoke tokens instead.
- The Laravel skeleton's frontend files (`resources/`, `vite.config.js`, `package.json`) are unused; the React app will live in `../frontend`.
