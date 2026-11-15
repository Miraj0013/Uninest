# Deploying UniNest on a server (pilot)

This guide puts UniNest on one Linux server (Ubuntu 24.04) for a small pilot: one department, a few
hundred students. Everything runs on that server, including the model; no external AI APIs are used.
For local development and demos, see `running-uninest.md`.

**Status:** these steps have not been run on a real server yet. They use only the settings and commands
the project already has, but expect to adjust paths and names. Do a test install before inviting students.

## 1. Server size

| Part | Needs |
|---|---|
| llama-server (Qwen2.5-1.5B Q4_K_M) | 4–8 CPU cores and ~2 GB RAM; answers take ~10–40 s and run **one at a time** |
| AI service (MiniLM + FAISS) | ~1 GB RAM; indexing a 25-page PDF takes ~30 s |
| Laravel + queue worker + nginx | ~1 GB RAM |

Use a server with 8 vCPUs and 8 GB RAM, with good cooling (a cloud VM is fine). A small NVIDIA GPU
makes answers much faster, but it needs a CUDA build of llama.cpp, which this project has not tested.

## 2. One domain, everything behind nginx

Serve the React build and the Laravel API from the **same domain**, for example
`https://uninest.example.edu`. Sanctum cookie login then works without cross-site cookie problems.

```
https://uninest.example.edu/            → frontend/dist (static files, index.html fallback)
https://uninest.example.edu/api/...     → Laravel (php-fpm)
https://uninest.example.edu/sanctum/... → Laravel (php-fpm)
127.0.0.1:8001                          → AI service (never exposed)
127.0.0.1:8091                          → llama-server (never exposed)
```

Build the frontend with the public URL:

```bash
cd frontend && npm ci && VITE_API_URL=https://uninest.example.edu npm run build
```

Sketch of the nginx site; get the certificate with `certbot --nginx`:

```nginx
server {
    server_name uninest.example.edu;
    client_max_body_size 25m;                 # PDFs up to 20 MB
    root /srv/uninest/frontend/dist;

    location / { try_files $uri /index.html; }
    location ~ ^/(api|sanctum)/ {
        root /srv/uninest/backend/public;
        try_files $uri /index.php?$query_string;
    }
    location = /index.php {
        root /srv/uninest/backend/public;
        include fastcgi_params;
        fastcgi_param SCRIPT_FILENAME $document_root/index.php;
        fastcgi_pass unix:/run/php/php8.3-fpm.sock;
        fastcgi_read_timeout 60;
    }
}
```

In php-fpm, set `upload_max_filesize = 20M` and `post_max_size = 25M`. The same values are in
`backend/php/uploads.ini`.

## 3. Production `backend/.env` (only the lines that differ from development)

```dotenv
APP_ENV=production
APP_DEBUG=false                       # never true on a server: errors would show stack traces
APP_URL=https://uninest.example.edu
FRONTEND_URL=https://uninest.example.edu
SANCTUM_STATEFUL_DOMAINS=uninest.example.edu
SESSION_DOMAIN=uninest.example.edu
SESSION_SECURE_COOKIE=true
LOG_LEVEL=warning
UNINEST_AI_URL=http://127.0.0.1:8001

# Real email, so "Forgot your password?" works (any SMTP provider)
MAIL_MAILER=smtp
MAIL_HOST=smtp.example.edu
MAIL_PORT=587
MAIL_USERNAME=...
MAIL_PASSWORD=...
MAIL_FROM_ADDRESS="uninest@example.edu"
```

Then run:

```bash
cd backend && composer install --no-dev --optimize-autoloader
php artisan key:generate          # first install only
php artisan migrate --force && php artisan db:seed --class=CatalogSeeder --force
php artisan config:cache && php artisan route:cache
```

**Database:** keep SQLite for the pilot. It is what every test uses, and a 5 s busy timeout is
already configured. Moving to MySQL or PostgreSQL needs a test run of all
migrations first. The 10a migration rebuilds the `documents` table with SQLite-specific steps, and
it has not been run on MySQL or PostgreSQL.

## 4. Long-running services (systemd)

Create one unit per process, all running as a non-root user (e.g. `uninest`), with `Restart=always`:

| Unit | Command (working directory) |
|---|---|
| `uninest-llm` | `/srv/uninest/tools/llama.cpp/b11960/llama-server -m /srv/uninest/models/finetuned/UniNest-Qwen2.5-1.5B-Q4_K_M.gguf -c 2048 -t 6 -np 1 --host 127.0.0.1 --port 8091`, with `Environment=LD_LIBRARY_PATH=/srv/uninest/tools/llama.cpp/b11960` |
| `uninest-ai` | `/srv/uninest/ai-service/.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8001` (`/srv/uninest/ai-service`), with `Environment=AI_LLM_URL=http://127.0.0.1:8091`. **Exactly one process**: never add `--workers`, the service refuses to start twice. |
| `uninest-queue` | `php artisan queue:work --queue=default,questions --timeout=330` (`/srv/uninest/backend`). Run `php artisan queue:restart` after every deploy or `.env` change. |

Laravel itself runs under php-fpm, so it needs no unit of its own.

## 5. Backups and housekeeping

Back up every night. These four items belong together:

- `backend/database/database.sqlite` (use `sqlite3 database.sqlite ".backup /backups/uninest-$(date +%F).sqlite"`, not `cp`);
- `backend/storage/app/private/documents/` (the uploaded PDFs);
- `data/indexes/` (it can be rebuilt with re-index, but that takes time);
- `backend/.env`.

Rotate `backend/storage/logs/laravel.log` with logrotate.

## 6. Before inviting students

- [ ] `https://uninest.example.edu/api/health` shows `"database":"ok","ai_service":"ok"`.
- [ ] Register, upload, ask, refuse and check permissions with the checklist in `running-uninest.md`.
- [ ] "Forgot your password?" delivers a real email, and its link opens the reset page.
- [ ] An error page shows **no** stack trace (`APP_DEBUG=false`).
- [ ] Ports 8001 and 8091 are not reachable from outside (`ss -ltnp` shows `127.0.0.1` only).
- [ ] Publish a privacy notice and terms (uploaded notes are student data; shared files may be copyrighted)
      and name a contact for take-down requests. UniNest has no admin panel yet, so removing a shared file
      means deleting it on the server.
