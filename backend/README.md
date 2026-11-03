# UniNest Backend (Laravel 13 REST API)

The REST API between the React SPA (`../frontend`, not started yet) and the UniNest AI service (`../ai-service`).

```
React SPA (localhost:5173) ──▶ Laravel API (localhost:8000) ──▶ AI service (127.0.0.1:8001, or mock on :8011)
```

Status: **Milestone 8d**: accounts (register/login/logout with Sanctum cookies) and private PDF document management.
The AI service is not called yet (indexing comes in 8e/8f).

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
# {"status":"ok","service":"uninest-backend","database":"ok"}
```

## Test

```bash
cd backend
php artisan test
```

Tests use an in-memory SQLite database and a fake disk, so they never touch `database/database.sqlite` or `storage/`.

## API

All routes are under `/api` and answer JSON. Validation errors are `422 {"message": "...", "errors": {"field": ["..."]}}`.
Every "not found" (unknown ID, another user's document, unknown route) is the same `404 {"message": "Not found."}`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | none | `200 {"status":"ok",…,"database":"ok"}` or `503` with `"database":"unavailable"` |
| GET | `/sanctum/csrf-cookie` | none | sets the `XSRF-TOKEN` cookie; call it before register/login |
| POST | `/api/auth/register` | none | `{name, email, password, password_confirmation}` → `201` user, logged in |
| POST | `/api/auth/login` | none | `{email, password, remember?}` (email is case-insensitive) → `200` user · `422` "The provided credentials are incorrect." · `429` after 5 failed tries per minute (per email + IP) |
| POST | `/api/auth/logout` | logged in | `204`, session ended |
| GET | `/api/user` | logged in | the current user (`401` otherwise) |
| GET | `/api/documents` | logged in | your documents, newest first, 20 per page (`data`, `links`, `meta`) |
| POST | `/api/documents` | logged in | multipart `file` (PDF) + optional `title` → `201` document |
| GET | `/api/documents/{id}` | owner | one document · `404` if it isn't yours |
| GET | `/api/documents/{id}/file` | owner | download the PDF (`Content-Disposition: attachment`) · `404` if it isn't yours |
| DELETE | `/api/documents/{id}` | owner | `204`, row and file removed · `404` if it isn't yours |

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
    "status": "uploaded",
    "page_count": null,
    "chunk_count": null,
    "pages_without_text": null,
    "index_error_code": null,
    "index_error_message": null,
    "indexed_at": null,
    "created_at": "2026-11-03T14:05:12+00:00",
    "updated_at": "2026-11-03T14:05:12+00:00"
  }
}
```

### Upload rules

- `file`: required, content-type detected as `application/pdf` (from the file's content, not its name), `%PDF-` within the first 1024 bytes, at most **20 MiB** (`UNINEST_MAX_UPLOAD_KB`, default 20480). `title`: optional, ≤ 255 characters.
- Over 20 MiB but under 25 MiB: `422 "The file failed to upload."` (PHP stops it). Over 25 MiB: `413 "The POST data is too large."`

## Data model

`documents` (migration `2026_11_03_134153_create_documents_table.php`):

| Column | Type | Notes |
|---|---|---|
| `id` | bigint PK | will be the AI service `document_id` |
| `user_id` | FK → users, cascade on delete | owner |
| `original_name` | string | cleaned display name (no folders, no control characters); never used as a path |
| `title` | string, nullable | |
| `stored_path` | string, unique | `documents/{user_id}/{uuid}.pdf` on the private disk; **never returned by the API** |
| `mime_type`, `size_bytes`, `sha256` | | `sha256` is indexed (integrity / future duplicate detection), not returned by the API |
| `status` | string, default `uploaded` | `App\Enums\DocumentStatus`: `uploaded`, `queued`, `indexing`, `ready`, `failed` (only `uploaded` is used so far) |
| `page_count`, `chunk_count`, `pages_without_text`, `index_error_code`, `index_error_message`, `indexed_at` | nullable | filled by AI indexing later |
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

## Security

- Ownership is checked on every document route (`DocumentPolicy`); other users' documents answer **404**, so IDs can't be probed.
- Files are stored on the private disk (`storage/app/private`, not web-accessible) under generated names; the client filename is display-only.
- `user_id` always comes from the logged-in user (mass-assignment safe).
- Passwords: hashed, at least 8 characters, confirmed. Emails must be lowercase and unique.
- Sessions are regenerated on login and invalidated on logout; login is rate-limited; the wrong-password message is generic.
- CORS allows only `FRONTEND_URL`, with credentials, and exposes `Content-Disposition` so the SPA can read download filenames. CSRF is enforced for SPA requests (`419` without the token).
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
| `UNINEST_AI_URL` | *(commented out)* | AI service address, used from Milestone 8e (`http://127.0.0.1:8011` = mock) |

## Known limitations

- Use `localhost` (not `127.0.0.1`) for both the SPA and the API, or the browser won't send the session cookie.
- No email verification or password reset yet. Registration reveals whether an email is already taken.
- Sanctum API tokens never expire (Laravel default); only session cookies are used by the SPA.
- No duplicate-upload detection yet (`sha256` is stored for it).
- Deleting a document doesn't remove its AI-service index yet (that endpoint doesn't exist; 8e+).
- `DocumentStorage::delete()` must not run inside an outer database transaction: if that transaction rolled back, the row would
  come back while the file sits in `trash/` (not lost, but not at `stored_path`). The API never does this.
- Logging out with an API token (instead of the SPA cookie) answers `400`; token users revoke tokens instead.
- The Laravel skeleton's frontend files (`resources/`, `vite.config.js`, `package.json`) are unused; the React app will live in `../frontend`.
