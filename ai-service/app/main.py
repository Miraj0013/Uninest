"""UniNest AI service entry point.

Run with:  uv run uvicorn app.main:app --reload --port 8001
"""

from fastapi import FastAPI

from app import config
from app.api import documents, health, rag

app = FastAPI(title="UniNest AI Service", version=config.VERSION)

app.include_router(health.router)
app.include_router(documents.router)
app.include_router(rag.router)
