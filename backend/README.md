# UniNest Backend (Laravel 13 REST API)

The REST API between the React SPA (`../frontend`, not started yet) and the UniNest AI service (`../ai-service`).

```
React SPA (localhost:5173) ──▶ Laravel API (localhost:8000) ──▶ AI service (127.0.0.1:8001, or mock on :8011)
```

Status: **Milestone 8e**: accounts (Sanctum cookies), private PDF document management, and indexing of every
uploaded PDF in the AI service through a queue worker. Asking questions from Laravel comes in 8f.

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

Indexing runs in the background, so three processes are needed (each in its own terminal):

```bash
# 1. AI service: the mock (fake embeddings, no LLM, port 8011) ...
cd ai-service && uv run python ../scripts/rag_mock_server.py
#    ... or the real one (port 8001; then set UNINEST_AI_URL=http://127.0.0.1:8001)
cd ai-service && uv run uvicorn app.main:app --port 8001

# 2. Laravel API
backend/serve.sh

# 3. Queue worker: ALWAYS with --timeout=330
cd backend && php artisan queue:work --timeout=330
```

**Why `--timeout=330`:** one indexing request may take up to 300 s (`UNINEST_AI_INDEX_TIMEOUT`). The job stops at
330 s, and the database queue hands a job to another worker only after 400 s (`DB_QUEUE_RETRY_AFTER`).
Keep this order (300 < 330 < 400), or a slow job could run twice at the same time.
Without a worker, uploads stay `queued`. After changing code, restart the worker (`php artisan queue:restart`).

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
| GET | `/api/user` | logged in | the current user (`401` otherwise) |
| GET | `/api/documents` | logged in | your documents, newest first, 20 per page (`data`, `links`, `meta`) |
| POST | `/api/documents` | logged in | multipart `file` (PDF) + optional `title` → `201` document (`status: "queued"`) · `409 {"message":"You have already uploaded this file.","existing_document_id":N}` for the same content twice |
| GET | `/api/documents/{id}` | owner | one document · `404` if it isn't yours |
| GET | `/api/documents/{id}/file` | owner | download the PDF (`Content-Disposition: attachment`) · `404` if it isn't yours |
| POST | `/api/documents/{id}/reindex` | owner | `202` document, indexing queued again · `409 "Indexing is already in progress."` (a queued/indexing state unchanged for 10 minutes counts as stuck and may be restarted) · `503` if the queue is unavailable |
| DELETE | `/api/documents/{id}` | owner | `204`, row and file removed, AI index removal queued · `404` if it isn't yours |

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

### Upload rules

- `file`: required, content-type detected as `application/pdf` (from the file's content, not its name), `%PDF-` within the first 1024 bytes, at most **20 MiB** (`UNINEST_MAX_UPLOAD_KB`, default 20480). `title`: optional, ≤ 255 characters.
- Over 20 MiB but under 25 MiB: `422 "The file failed to upload."` (PHP stops it). Over 25 MiB: `413 "The POST data is too large."`
- The same file content (SHA-256) twice for the same user: `409` with `existing_document_id`. The database enforces this
  with `UNIQUE(user_id, sha256)`, so two simultaneous uploads can't both succeed. Different users may upload the same file.

## Data model

`documents` (migrations `2026_11_03_134153_create_documents_table.php` and `2026_11_04_053601_add_ai_indexing_to_documents_table.php`):

| Column | Type | Notes |
|---|---|---|
| `id` | bigint PK | |
| `user_id` | FK → users, cascade on delete | owner |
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
- **Deleting a user:** the database removes their document rows (cascade), and the `User` model removes their PDF files
  only *after* the delete is committed (`DB::afterCommit`). If the delete fails, is cancelled, or an enclosing transaction
  rolls back, the files stay. Deleting users with raw queries (`User::where(...)->delete()`) skips this cleanup: delete models instead.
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

- Ownership is checked on every document route (`DocumentPolicy`); other users' documents answer **404**, so IDs can't be probed.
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
| `SESSION_DRIVER`, `CACHE_STORE`, `QUEUE_CONNECTION` | `database` | no Redis or other services needed |
| `FRONTEND_URL` | `http://localhost:5173` | the only origin CORS allows |
| `SANCTUM_STATEFUL_DOMAINS` | `localhost:5173,localhost:8000` | domains that get cookie-based auth |
| `UNINEST_MAX_UPLOAD_KB` | `20480` (commented out) | largest PDF in KB; keep it ≤ `upload_max_filesize` in `php/uploads.ini` |
| `UNINEST_AI_URL` | `http://127.0.0.1:8011` | AI service (8011 = mock, 8001 = real); local http only |
| `UNINEST_AI_CONNECT_TIMEOUT` | `5` | seconds to connect to the AI service |
| `UNINEST_AI_INDEX_TIMEOUT` | `300` | seconds one indexing (or index delete) request may take; keep it < 330 |
| `DB_QUEUE_RETRY_AFTER` | `400` | seconds before the database queue retries a job it thinks is stuck; keep it > 330 |

## Known limitations

- Use `localhost` (not `127.0.0.1`) for both the SPA and the API, or the browser won't send the session cookie.
- No email verification or password reset yet. Registration reveals whether an email is already taken.
- Sanctum API tokens never expire (Laravel default); only session cookies are used by the SPA.
- Asking questions through Laravel (`/rag/ask`) is not wired up yet (Milestone 8f).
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
