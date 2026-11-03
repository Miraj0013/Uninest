# UniNest Backend (Laravel 13 REST API)

The REST API between the React SPA (`../frontend`, not started yet) and the UniNest AI service (`../ai-service`).

```
React SPA (localhost:5173) ──▶ Laravel API (localhost:8000) ──▶ AI service (127.0.0.1:8001, or mock on :8011)
```

Status: **Milestone 8c**: project setup, SQLite, Sanctum for SPA auth, `GET /api/health`.
Documents, indexing and question answering come in later milestones.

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

## Run

```bash
cd backend
php artisan serve            # http://localhost:8000
```

```bash
curl http://localhost:8000/api/health
# {"status":"ok","service":"uninest-backend","database":"ok"}
```

## Test

```bash
cd backend
php artisan test
```

Tests use an in-memory SQLite database (`phpunit.xml`), so they never touch `database/database.sqlite`.

## API (so far)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | none | `200 {"status":"ok","service":"uninest-backend","database":"ok"}`, or `503` with `"database":"unavailable"` |
| GET | `/api/user` | Sanctum | the logged-in user (`401 {"message":"Unauthenticated."}` otherwise) |
| GET | `/sanctum/csrf-cookie` | none | sets the `XSRF-TOKEN` cookie the SPA needs before logging in |
| GET | `/up` | none | Laravel's built-in liveness check |

Login/registration endpoints are not implemented yet.

## Authentication setup for the React SPA (Sanctum)

- `bootstrap/app.php`: `$middleware->statefulApi()`, so `/api` routes accept Sanctum's session cookie from trusted SPA domains.
- `.env`: `FRONTEND_URL=http://localhost:5173` and `SANCTUM_STATEFUL_DOMAINS=localhost:5173,localhost:8000`.
- `config/cors.php`: only `FRONTEND_URL` is allowed, with `supports_credentials: true` (browsers refuse cookies when the origin is `*`).
- Use **`localhost`** for both the SPA and the API (not `127.0.0.1`), or the browser won't send the session cookie.
- API tokens (`Authorization: Bearer …`, `personal_access_tokens` table) also work, which is useful for tests and tools.

The SPA flow will be: `GET /sanctum/csrf-cookie` → `POST /login` (to be added) → requests with `withCredentials: true`.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `APP_NAME` | `UniNest` | also names the session cookie (`uninest-session`) |
| `APP_URL` | `http://localhost:8000` | API address |
| `DB_CONNECTION` | `sqlite` | database file `database/database.sqlite` (git-ignored) |
| `SESSION_DRIVER`, `CACHE_STORE`, `QUEUE_CONNECTION` | `database` | no Redis or other services needed |
| `FRONTEND_URL` | `http://localhost:5173` | the only origin CORS allows |
| `SANCTUM_STATEFUL_DOMAINS` | `localhost:5173,localhost:8000` | domains that get cookie-based auth |
| `UNINEST_AI_URL` | *(commented out)* | AI service address, used from Milestone 8e (`http://127.0.0.1:8011` = mock) |

## Known limitations

- PHP's CLI `upload_max_filesize` is 2 MB (`/etc/php/8.3/cli/php.ini`), which `php artisan serve` uses. It must be raised before PDF uploads (Milestone 8d).
- The Laravel skeleton's frontend files (`resources/`, `vite.config.js`, `package.json`) are unused; the React app will live in `../frontend`.
