# UniNest frontend (React + Vite)

The single-page app for UniNest. It talks only to the Laravel API (`../backend`), never to the AI service.

Status: **Milestone 9b**: register / log in / log out, protected pages, health banner (9a), and document
management (9b): upload with progress, list with pagination and live status, re-index, download, delete.
Questions (9c) come next.

## Requirements

Node 20.19 or newer (`node --version`). Packages are pinned to exact versions in `package.json`.

## Setup and run

```bash
cd frontend
npm install                 # first time only (~92 MB in node_modules, git-ignored)
cp .env.example .env        # optional: only needed to change the API address
npm run dev                 # http://localhost:5173
```

Also start the backend and an AI service (see `backend/README.md`). For document indexing you need all three:

```bash
cd ai-service && uv run python ../scripts/rag_mock_server.py              # mock AI service (no model, no LLM)
backend/serve.sh                                                          # Laravel API on localhost:8000
cd backend && php artisan queue:work --queue=default,questions --timeout=330
```

Without the queue worker, uploads stay "Waiting to be indexed".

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

## Documents page (`/`, Milestone 9b)

Laravel endpoints used (all through `src/api/documents.js`):

| Action | Request | Handled responses |
|---|---|---|
| List | `GET /api/documents?page=N` (20 per page, newest first) | `200 {data, links, meta}`; `meta.current_page` / `last_page` drive the pager |
| Upload | `POST /api/documents`, multipart `file` + optional `title` | `201` · `409 {existing_document_id}` · `422` field errors · `413` · `500` |
| Duplicate details | `GET /api/documents/{id}` | `200 {data}` · `404` |
| Re-index | `POST /api/documents/{id}/reindex` | `202` · `409` already in progress · `503` could not be queued · `404` |
| Download | `GET /api/documents/{id}/file` | the PDF (`Content-Disposition` gives the file name) · `404` (also "file is missing") |
| Delete | `DELETE /api/documents/{id}` | `204` · `404` (treated as already deleted) · `500` |

- **Upload:** `XMLHttpRequest` (in `apiUpload`) so a progress bar can be shown; after 100% it shows "Processing…"
  while Laravel checks and saves the file. The upload can be cancelled. Quick checks before sending (a file,
  not empty, `.pdf` name *or* `application/pdf` type, at most 20 MB, title ≤ 255 characters) only save a pointless
  upload: **Laravel decides** (detected type, `%PDF-` signature, size) and its messages appear under the fields.
  A duplicate (same content) shows "You have already uploaded this file" with the existing document's name.
  After an upload the list jumps to page 1 and highlights the new document.
- **Status:** `queued` "Waiting to be indexed", `indexing` "Indexing…", `ready` "Ready · N pages" (plus pages
  without text), `ready` + `reindex_state` "Ready · re-indexing…", `ready` + `index_error_message` "Ready · last
  re-index failed: …", `failed` "Failed: …", `uploaded` "Not indexed yet". A ready document stays usable while
  it is re-indexed or after a failed re-index (questions use the previous version).
- **Retry / Start indexing** is offered for `failed`, `uploaded`, and `ready` documents whose last re-index failed
  (`index_error_message` set, no `reindex_state`), matching what Laravel's reindex endpoint accepts.
- **Polling** (`src/hooks/usePolling.js`): the current page is re-loaded every 3 s while any document on it is
  queued, indexing or re-indexing, then goes idle; after a failed load it retries every 10 s. Requests never overlap,
  leaving the page aborts the running request, and a hidden tab slows polling to at least every 15 s (it never stops).
- **Download** fetches the PDF as a Blob and saves it under the name from `Content-Disposition` (UTF-8 names work).
  Errors stay on the page as a message.
- **Delete** asks first, describing what Laravel actually does: the PDF and its search index are deleted; questions
  already asked keep their question and answer text (which may still quote the document), but this document's
  passages, page references and citation details are removed; questions about it still waiting for an answer fail.
- **Selection** (`src/selection/SelectionContext.jsx`): documents chosen for a question (9c adds the checkboxes), kept
  across pages by ID, at most 20, cleared on logout. Deleting a document (or a 404 on re-index/delete) removes it.

## Structure

```
src/
  api/client.js            apiRequest (fetch), apiUpload (XHR, progress), apiDownload (Blob + file name);
                           cookies, CSRF, 419 retry, 401 handling, error parsing (ApiError)
  api/auth.js              register, login, logout, current user
  api/documents.js         list, get, upload, reindex, delete, download
  api/health.js            GET /api/health
  auth/AuthContext.jsx     current user (useAuth), logs out on any 401
  auth/RouteGuards.jsx     RequireAuth (protected pages), GuestOnly (login/register)
  hooks/usePolling.js      polling without overlapping requests (documents list, health banner)
  selection/               SelectionContext (selected documents for questions)
  documents/               UploadForm, DocumentRow, status.js (labels, checks), saveFile.js
  components/              Layout, HealthBanner, FormField, ErrorMessage, Pagination
  pages/                   LoginPage, RegisterPage, DocumentsPage
  test/                    fakeServer (fetch), fakeXhr (uploads), documents (fixtures), renderApp, setup
```
