"""Make sure only ONE AI-service process uses an index folder.

Indexing, loading and deleting a document take a per-document lock that only
exists inside one process (app/rag/indexing.py). That lock, checked together
with the deleted-ID registry, is what keeps a delete and an index of the same
document from racing. Two processes on the same folder (uvicorn --workers 2,
WEB_CONCURRENCY=2, or two copies of the service) would each have their own
locks, so a deleted document could get its index back. This module refuses
to start such a second process.

How: at startup the process takes an exclusive, non-blocking `flock` on
INDEX_DIR/.service.lock and keeps it until it exits. The operating system
releases it automatically when the process ends, even after a crash or
`kill -9`, so a stale lock file never blocks a restart.
"""

import fcntl
import os
from pathlib import Path

LOCK_FILENAME = ".service.lock"  # starts with a dot: can't collide with a document ID


class SingleProcessError(RuntimeError):
    """Another process already serves this index folder, or several workers were requested."""


def check_worker_setting(environ: dict[str, str] | None = None) -> None:
    """Reject WEB_CONCURRENCY > 1 (uvicorn reads it as its default --workers)."""
    value = (environ if environ is not None else os.environ).get("WEB_CONCURRENCY", "").strip()
    if value not in ("", "1"):
        raise SingleProcessError(
            f"WEB_CONCURRENCY={value!r}: the UniNest AI service supports exactly one worker process. "
            "Unset it (or set it to 1) and start without --workers."
        )


def acquire_index_lock(index_dir: str | Path) -> int:
    """Lock `index_dir` for this process. Returns the file descriptor; pass it to release_index_lock()."""
    index_dir = Path(index_dir)
    index_dir.mkdir(parents=True, exist_ok=True)
    fd = os.open(index_dir / LOCK_FILENAME, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise SingleProcessError(
            f"Another UniNest AI-service process is already using the index folder {index_dir}. "
            "Run exactly one process (no --workers, no second copy), or give each copy its own AI_INDEX_DIR."
        ) from None
    os.ftruncate(fd, 0)
    os.write(fd, f"{os.getpid()}\n".encode())  # for humans: which process holds it
    return fd


def release_index_lock(fd: int) -> None:
    fcntl.flock(fd, fcntl.LOCK_UN)
    os.close(fd)
