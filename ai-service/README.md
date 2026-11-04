# UniNest AI Service

FastAPI service for document ingestion, retrieval (MiniLM + FAISS) and local LLM inference.
See the project root `README.md` for setup and run instructions.

Start it with exactly one process (development):

```bash
uv run uvicorn app.main:app --reload --port 8001
```

**Run exactly one AI-service process.** Never add `--workers N` and never set `WEB_CONCURRENCY` above 1.
The per-document locks that keep a delete and an index of the same document from racing only exist inside one
process. At startup the service locks its index folder (`AI_INDEX_DIR/.service.lock`, an OS `flock` that is released
automatically when the process ends, even after a crash), so a second worker or a second copy on the same folder
fails with `SingleProcessError` and `Application startup failed`. With `--workers 2`, uvicorn then stops entirely.
`--reload` is fine: it adds a file-watcher process, but only one process runs the app.
