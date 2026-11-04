"""UniNest AI service entry point.

Run with exactly ONE process:  uv run uvicorn app.main:app --reload --port 8001
Never use --workers or WEB_CONCURRENCY > 1: the per-document locks that keep
deletes and re-indexes safe only work inside one process. Startup refuses a
second process on the same index folder (see app/single_process.py).
"""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app import config, single_process
from app.api import documents, health, rag

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    single_process.check_worker_setting()
    lock_fd = single_process.acquire_index_lock(config.INDEX_DIR)
    logger.info("Index folder %s locked by this process (single-process mode).", config.INDEX_DIR)
    try:
        yield
    finally:
        single_process.release_index_lock(lock_fd)


app = FastAPI(title="UniNest AI Service", version=config.VERSION, lifespan=lifespan)

app.include_router(health.router)
app.include_router(documents.router)
app.include_router(rag.router)
