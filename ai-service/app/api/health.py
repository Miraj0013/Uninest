from fastapi import APIRouter

from app import config

router = APIRouter(tags=["health"])


@router.get("/health")
def health() -> dict[str, str]:
    """Liveness check used by Laravel and developers to confirm the service is up."""
    return {"status": "ok", "service": config.SERVICE_NAME, "version": config.VERSION}
