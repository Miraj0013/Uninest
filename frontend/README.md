# UniNest frontend (React + Vite)

The single-page app for UniNest. It talks only to the Laravel API (`../backend`), never to the AI service.

Status: **Milestone 9a**: project setup, API client, register / log in / log out, protected pages, health banner.
Documents (9b) and questions (9c) come next.

## Requirements

Node 20.19 or newer (`node --version`). Packages are pinned to exact versions in `package.json`.

## Setup and run

```bash
cd frontend
npm install                 # first time only (~92 MB in node_modules, git-ignored)
cp .env.example .env        # optional: only needed to change the API address
npm run dev                 # http://localhost:5173
```

Also start the backend (`backend/serve.sh`), its queue worker and an AI service; see `backend/README.md`.

**Open the app at `http://localhost:5173`, not `127.0.0.1`.** Laravel only accepts cookie logins from
`FRONTEND_URL` / `SANCTUM_STATEFUL_DOMAINS` (`localhost:5173`), and browsers keep cookies per host name.
Vite refuses to start on another port (`strictPort`), so free port 5173 if it is taken.

## Test

```bash
npm test                    # Vitest + Testing Library in jsdom; no server needed
```

## How login works (Laravel Sanctum, cookies)

- `src/api/client.js` sends every request with `credentials: 'include'` (cookies) and `Accept: application/json`.
- Before register and login it calls `GET /sanctum/csrf-cookie`. For every POST/PUT/PATCH/DELETE it copies the
  `XSRF-TOKEN` cookie into the `X-XSRF-TOKEN` header.
- `419` (stale CSRF token): it fetches a new cookie and retries the request once.
- `401` (session expired): the app forgets the user and shows the login page.
- The session cookie is HttpOnly; no token or password is ever stored in `localStorage`.

## Structure

```
src/
  api/client.js        fetch wrapper: cookies, CSRF, 419 retry, 401 handling, error parsing (ApiError)
  api/auth.js          register, login, logout, current user
  api/health.js        GET /api/health
  auth/AuthContext.jsx current user (useAuth), logs out on any 401
  auth/RouteGuards.jsx RequireAuth (protected pages), GuestOnly (login/register)
  components/          Layout (header + logout), HealthBanner, FormField, ErrorMessage
  pages/               LoginPage, RegisterPage, HomePage (placeholder)
```
