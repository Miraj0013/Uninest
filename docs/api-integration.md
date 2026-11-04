# UniNest AI Service: Integration Guide (Laravel / React)

This guide is for the developers building the Laravel backend and the React frontend. It describes the
AI service's RAG API as implemented in Milestone 7 and verified over HTTP in 7e.

## 1. Who talks to whom

```
React (browser) ──HTTPS──▶ Laravel ──HTTP, localhost only──▶ AI service (FastAPI, 127.0.0.1:8001)
                                                               │
                                                               └─▶ llama-server (127.0.0.1:8090, local LLM)
```

- **React never calls the AI service directly.** The AI service has no authentication and is meant to listen on `127.0.0.1` only.
- **Laravel owns** users, permissions, file storage, and **document IDs**. The AI service stores only the search index per document (`data/indexes/<document_id>/`). It does not keep the PDF.
- Laravel must check that the logged-in user may access every `document_id` before calling `/rag/ask`. The AI service doesn't know about users.

## 2. Running it during development

```bash
# real service (real MiniLM embeddings; /rag/ask needs llama-server, see README)
cd ai-service && uv run uvicorn app.main:app --port 8001

# MOCK service: same endpoints, fake embeddings, fake "echo" LLM, no model needed
cd ai-service && uv run python ../scripts/rag_mock_server.py --port 8011
```

**Run exactly one AI-service process.** Never add `--workers N` and never set `WEB_CONCURRENCY` above 1.
The per-document locks that keep a delete and an index of the same document from racing only exist inside one
process. At startup the service locks its index folder (`AI_INDEX_DIR/.service.lock`, an OS `flock` that is released
automatically when the process ends, even after a crash), so a second worker or a second copy on the same folder
fails with `SingleProcessError` and `Application startup failed`. With `--workers 2`, uvicorn then stops entirely.
`--reload` is fine: it adds a file-watcher process, but only one process runs the app. The mock server always runs as one process.

The mock server is for wiring up Laravel and React. Its answers are **not real AI**: it quotes the first sentence of the best-matching passage and cites it as `[S1]`. All request checks, errors, indexing and citation metadata behave exactly as in the real service.

## 3. Document IDs

- Allowed: 1–64 characters, only `A–Z a–z 0–9 _ -` (for example `42`, `course7_lecture3`, or a UUID).
- UniNest's Laravel backend uses each document's random `ai_document_id` UUID (never the database primary key, which
  could be reused after a database reset, and never shown to the browser). The examples below use `42` for brevity.
- In `/rag/ask` they may be sent as JSON strings (`"42"`) or whole numbers (`42`). Responses always return strings.
- Anything else (dots, slashes, spaces, `true`, `4.2`) is rejected with 422.

## 4. Endpoints

### 4.1 `POST /rag/documents/{document_id}`: index or re-index a PDF

Multipart form with one field `file` (the PDF). Call it after Laravel has stored the upload.

```bash
curl -F "file=@biology.pdf;type=application/pdf" http://127.0.0.1:8001/rag/documents/42
```

`200 OK`:
```json
{
  "document_id": "42",
  "filename": "biology.pdf",
  "total_pages": 3,
  "pages_without_text": [3],
  "chunk_count": 2,
  "replaced_previous": false,
  "warnings": ["No text found on page(s) 3. They may be scanned images; OCR is not supported yet."]
}
```

| Field | Meaning |
|---|---|
| `chunk_count` | passages that can be searched |
| `pages_without_text` | pages with no text (blank or scanned); they can't be searched |
| `replaced_previous` | `true` when an older index for this ID was replaced |
| `warnings` | show these to the user (for example "page 3 looks scanned") |

**Re-uploading** the same `document_id` replaces its index: questions afterwards only use the new PDF. **If re-indexing fails** (bad PDF, server error), the previous index is kept and keeps answering. So Laravel can keep the document "ready" and just show the error.

Upload rules are the same as `POST /documents/upload`: `.pdf` file, PDF content type (or generic), at most `AI_MAX_UPLOAD_MB` (20 MB), real PDF signature.

### 4.2 `DELETE /rag/documents/{document_id}`: remove an index

Call it after the document was deleted in Laravel. It is safe to repeat.

**Deleting retires the ID for good**, even when nothing was indexed yet (the `404` case): it is recorded in
`AI_INDEX_DIR/.deleted/` before anything is removed, and any later `POST /rag/documents/{id}` for it answers
`410 document_deleted` without creating an index. So a queued, retried or slow index request can never bring back a
deleted document's index, in whatever order the requests arrive. Use a new ID (Laravel uses fresh UUIDs) for new uploads.

```bash
curl -X DELETE http://127.0.0.1:8001/rag/documents/42
```

- `204 No Content`: the index was removed. From that moment `/rag/ask` answers `404 document_not_indexed` for this ID.
- `404 document_not_indexed`: there was nothing to remove. Treat it as success.
- `422 invalid_document_id`: bad ID format (bug in the caller).
- `500 delete_failed`: the folder could not be removed; retry later.

If the same document is being indexed right now, the delete **waits** for that indexing to finish and then removes the
result, so an index can't reappear after a delete. The folder is first renamed atomically (the index stops being
loadable at once) and then removed; leftovers of an interrupted delete are cleaned up on the next index/load/delete.

### 4.3 `POST /rag/ask`: ask a question

```bash
curl -H "Content-Type: application/json" http://127.0.0.1:8001/rag/ask \
  -d '{"document_ids": [42, 43], "question": "Which bonds share electron pairs between atoms?", "top_k": 3}'
```

Request:

| Field | Type | Required | Rules |
|---|---|---|---|
| `document_ids` | list of strings or whole numbers | yes | 1–`AI_RAG_MAX_DOCUMENTS` (20); every one must be indexed |
| `question` | string | yes | not empty, at most `AI_RAG_MAX_QUESTION_CHARS` (1000) |
| `top_k` | integer | no | passages to retrieve across all documents, 1–`AI_RAG_MAX_TOP_K` (10); default `AI_RAG_TOP_K` (3) |

`200 OK`. Captured from the mock server for `{"document_ids": ["42"], "question": "What does meiosis produce in reproductive cells?"}`; scores come from the fake embedder, `text` is shortened:
```json
{
  "question": "What does meiosis produce in reproductive cells?",
  "answer": "Meiosis produces four genetically different gametes. [S1]",
  "refused": false,
  "refusal_reason": null,
  "citations": [
    {"label": "S1", "document_id": "42", "chunk_id": "42:biology.pdf#p2-c0", "filename": "biology.pdf",
     "page_number": 2, "chunk_index": 0, "score": 0.419}
  ],
  "invalid_citations": [],
  "retrieved": [
    {"rank": 1, "score": 0.419, "document_id": "42", "chunk_id": "42:biology.pdf#p2-c0", "filename": "biology.pdf",
     "page_number": 2, "chunk_index": 0, "text": "Meiosis produces four genetically different gametes. It happ…",
     "above_min_score": true, "label": "S1"},
    {"rank": 2, "score": 0.21, "document_id": "42", "chunk_id": "42:biology.pdf#p1-c0", "filename": "biology.pdf",
     "page_number": 1, "chunk_index": 0, "text": "Mitosis produces two identical daughter cells. It is used fo…",
     "above_min_score": false, "label": null}
  ],
  "llm_called": true,
  "truncated": false,
  "support_verified": false,
  "citation_note": "Citations are checked as source references only: each one refers to a passage that was retrieved and shown to the model. They do not prove that the passage supports the statement.",
  "raw_llm_text": "Meiosis produces four genetically different gametes. [S1]",
  "prompt_tokens": 0,
  "completion_tokens": 6,
  "llm_seconds": 0.0
}
```

| Field | How to use it |
|---|---|
| `answer` | text to show. Contains markers like `[S1]`; replace them with links using `citations` |
| `refused` / `refusal_reason` | see 4.4 |
| `citations` | one entry per valid marker: show as "biology.pdf, page 2". `document_id` tells Laravel which stored PDF to open |
| `invalid_citations` | markers the model invented (for example `["S7"]`). Don't link them; optionally strip them from the displayed text |
| `retrieved` | all passages found, best first, including ones below the relevance threshold (`above_min_score: false`). Useful for a "sources" panel or debugging; `label` is set only if the model saw the passage |
| `truncated` | `true` if the answer hit the length limit; show "answer may be cut off" |
| `support_verified` | **always `false`**. A citation proves which passage was referenced, not that it supports the sentence. Show citations as "sources", not as verified facts |
| `raw_llm_text`, token counts, `llm_seconds` | for logging and monitoring, not for display |

### 4.4 Refusals are normal answers (HTTP 200)

When the documents don't support an answer, the response is `200` with `"refused": true` and
`"answer": "I don't know based on the provided documents."`. `citations` is empty.

| `refusal_reason` | Meaning | Suggested UI text |
|---|---|---|
| `no_relevant_sources` | nothing in the documents was similar enough (`AI_RAG_MIN_SCORE`, currently an experimental 0.30). The LLM was not called, so this is fast | "I couldn't find this in your documents. Try rephrasing or selecting other documents." |
| `model_refused` | the model said the passages don't contain the answer | same as above |
| `no_citations` | the model answered without citing any passage, so the answer was withheld | "I couldn't find a sourced answer in your documents." |
| `only_invalid_citations` | the model cited passages it was never shown, so the answer was withheld | same as above |

Don't show `raw_llm_text` for refused answers; it is the withheld, unsourced text.

## 5. Errors

Format (all `/rag` errors except malformed request bodies):
```json
{"detail": {"error": "document_not_indexed", "message": "Document '99' has not been indexed."}}
```
Messages are short and safe to log. They never contain stack traces, file paths or server addresses.
Malformed JSON or wrong field types return FastAPI's standard format: `{"detail": [{"loc": [...], "msg": "...", "type": "..."}]}` with status 422.

| HTTP | `error` | Cause | Laravel / UI handling | Retry? |
|---|---|---|---|---|
| 400 | `empty_file` | zero-byte upload | "The file is empty." | no |
| 413 | `file_too_large` | over 20 MB | "File is larger than 20 MB." | no |
| 415 | `unsupported_file_type` | not a PDF | "Only PDF files are supported." | no |
| 422 | `corrupted_pdf` / `encrypted_pdf` / `empty_pdf` / `no_extractable_text` | unusable PDF (`no_extractable_text` = scanned; OCR not supported) | show `message` | no |
| 422 | `invalid_document_id` | ID format | bug in Laravel: log it | no |
| 422 | `invalid_question` | empty or too long | "Please enter a question (max 1000 characters)." | no |
| 422 | `invalid_request` | no IDs, too many, bad `top_k` | bug in Laravel: log it | no |
| 422 | *(list format)* | malformed body | bug in Laravel: log it | no |
| 404 | `document_not_indexed` | the document was never indexed (or indexing failed the first time) | re-run indexing for that document, or tell the user it is still processing | after re-indexing |
| 500 | `indexing_failed` | server-side failure while indexing; previous index unchanged | "Indexing failed, please try again later." Alert the admins | once, later |
| 500 | `delete_failed` | the index folder could not be removed (`DELETE`); the ID is already retired if this happened after recording it | retry the delete later | yes, with backoff |
| 410 | `document_deleted` | `POST` for an ID that was deleted before | the document is gone: drop the job; never retry | no |
| 500 | `corrupt_index` / `search_failed` | saved index damaged | re-index the document; alert admins if it repeats | after re-indexing |
| 500 | `llm_config_error` | `AI_LLM_URL` misconfigured | alert admins | no |
| 502 | `llm_bad_response` | the LLM returned something unreadable | "The assistant had a problem, please try again." | yes, once |
| 503 | `llm_unavailable` | llama-server not running, still loading, or busy with another question too long | "The assistant is offline or busy. Please try again shortly." | yes, with backoff (for example 10 s, 30 s) |
| 504 | `llm_timeout` | no answer within `AI_LLM_TIMEOUT_S` (180 s) | "The assistant took too long. Try a shorter question or fewer documents." | maybe once |

## 6. Timing and timeouts

These figures are from the project laptop (CPU only). Treat them as rough.

- **Indexing:** the first request after the service starts loads the embedding model (~10–40 s). After that it takes about 3 s per 20 pages. UniNest's Laravel uses a queued job with an HTTP timeout of 300 s (`UNINEST_AI_INDEX_TIMEOUT`), job timeout 330 s, queue `retry_after` 400 s; run the worker as `php artisan queue:work --timeout=330`.
- **Deleting** an index can wait for a running index of the same document, so give it the same timeout as indexing.
- **Asking:** the LLM answers in roughly 40–60 s on this CPU. llama-server handles **one question at a time**; others wait up to `AI_LLM_TIMEOUT_S` for their turn, then get `503`. Worst case is about 2 × `AI_LLM_TIMEOUT_S` (wait + answer). UniNest's Laravel asks from a queued job with a 300 s HTTP timeout (`UNINEST_AI_ASK_TIMEOUT`), so run the AI service with `AI_LLM_TIMEOUT_S=120` (worst case ≈ 240 s); React polls the question.
- `no_relevant_sources` refusals are fast (no LLM call).
- The service doesn't stream answers yet.

## 7. Laravel flow (Milestones 8e and 8f, see `backend/README.md`)

1. User uploads a PDF; Laravel stores it, creates the row (`status = queued`, random `ai_document_id`) and, after commit, queues `IndexDocument`.
2. The job (`status = indexing`) sends `POST /rag/documents/{ai_document_id}`:
   - on 200, `status = ready`, stores `page_count`, `chunk_count`, `pages_without_text`;
   - on 4xx (unusable PDF, bad ID), `status = failed` with the AI `error`/`message`, no retry;
   - on 5xx, connection errors and timeouts, the error is shown and the job retries (30 s, 120 s; 3 attempts), then fails.
   A ready document that is re-indexed stays `ready` (with `reindex_state`), and a failed re-index keeps it `ready`.
3. User deletes the document: after the row is deleted, `DeleteDocumentIndex` sends `DELETE /rag/documents/{ai_document_id}` (404 = done; retried up to 5 times).
4. User asks a question (`POST /api/questions`, `202`): Laravel checks that every selected document belongs to the user and is ready, then the `AskQuestion` job sends `POST /rag/ask` with their `ai_document_id`s. The answer is validated (every passage and citation must belong to the documents sent) and translated back to Laravel IDs; `chunk_id`, UUIDs and `raw_llm_text` are never stored or shown. AI errors become Laravel error codes with Laravel's own messages.
5. React polls `GET /api/questions/{id}` and shows `answer` with its `[S…]` markers turned into source links (`original_name`, `page_number`), or the refusal text.

## 8. Known limitations

- Real-LLM answers have not been verified on this laptop yet: the CPU overheats under LLM load (see `docs/llm-benchmark.md`). All API behavior was verified with fake embeddings and a fake LLM.
- `AI_RAG_MIN_SCORE` (0.30) is an experimental starting value and must be tuned on real lecture PDFs with the real embedding model.
- No streaming. No authentication (localhost-only by design; Laravel refuses non-local AI URLs).
- Single process only (see section 2). Scaling out would need a cross-process lock per document first.
- Deleted IDs are kept in `AI_INDEX_DIR/.deleted/` (one empty file each, never cleaned up). Removing that folder, or
  moving to an empty `AI_INDEX_DIR`, forgets them, so late index requests for deleted documents would succeed again.
- Scanned PDFs need OCR, which is not implemented.
- A PDF can contain text designed to manipulate the model (prompt injection). The prompt treats passages as untrusted data and answers are citation-checked, but this cannot be fully prevented.
