"""Single-process safeguard and deleted-ID persistence (8e deployment review).

Some tests start real Python subprocesses, because the guarantees are about
separate processes: a second process is refused, a killed process releases its
lock, and a restarted process still refuses deleted IDs. No model, no LLM.
"""

import subprocess
import sys
import textwrap
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import config, single_process
from app.main import app
from app.rag import indexing
from app.single_process import SingleProcessError
from tests.pdf_factory import make_pdf

SERVICE_DIR = Path(__file__).resolve().parents[1]


def run_python(code: str, *args: str, **kwargs) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-c", textwrap.dedent(code), *args], cwd=SERVICE_DIR,
                          capture_output=True, text=True, timeout=60, **kwargs)


# --- the index-folder lock -------------------------------------------------------------

def test_a_second_lock_on_the_same_folder_is_refused_until_released(tmp_path):
    fd = single_process.acquire_index_lock(tmp_path)
    try:
        with pytest.raises(SingleProcessError, match="Another UniNest AI-service process"):
            single_process.acquire_index_lock(tmp_path)
    finally:
        single_process.release_index_lock(fd)

    single_process.release_index_lock(single_process.acquire_index_lock(tmp_path))  # free again


def test_different_index_folders_do_not_block_each_other(tmp_path):
    first = single_process.acquire_index_lock(tmp_path / "a")
    second = single_process.acquire_index_lock(tmp_path / "b")
    single_process.release_index_lock(first)
    single_process.release_index_lock(second)


def test_lock_file_names_the_holding_process(tmp_path):
    import os

    fd = single_process.acquire_index_lock(tmp_path)
    try:
        assert (tmp_path / single_process.LOCK_FILENAME).read_text().strip() == str(os.getpid())
    finally:
        single_process.release_index_lock(fd)


def test_another_process_is_refused_while_this_one_holds_the_lock(tmp_path):
    fd = single_process.acquire_index_lock(tmp_path)
    try:
        result = run_python("""
            import sys
            from app import single_process
            try:
                single_process.acquire_index_lock(sys.argv[1])
            except single_process.SingleProcessError:
                print("refused")
        """, str(tmp_path))
    finally:
        single_process.release_index_lock(fd)

    assert result.stdout.strip() == "refused", result.stderr


def test_a_killed_process_releases_its_lock(tmp_path):
    holder = subprocess.Popen(
        [sys.executable, "-c", "import sys, time\nfrom app import single_process\n"
                               "single_process.acquire_index_lock(sys.argv[1]); print('locked', flush=True); time.sleep(60)",
         str(tmp_path)],
        cwd=SERVICE_DIR, stdout=subprocess.PIPE, text=True,
    )
    try:
        assert holder.stdout.readline().strip() == "locked"
        with pytest.raises(SingleProcessError):
            single_process.acquire_index_lock(tmp_path)
        holder.kill()  # like kill -9 or a crash: no cleanup code runs
        holder.wait(10)
    finally:
        if holder.poll() is None:
            holder.kill()

    single_process.release_index_lock(single_process.acquire_index_lock(tmp_path))  # a restart works at once


@pytest.mark.parametrize("value", ["2", "4", " 2 ", "0", "auto"])
def test_web_concurrency_other_than_one_is_refused(value):
    with pytest.raises(SingleProcessError, match="exactly one worker"):
        single_process.check_worker_setting({"WEB_CONCURRENCY": value})


@pytest.mark.parametrize("environ", [{}, {"WEB_CONCURRENCY": ""}, {"WEB_CONCURRENCY": "1"}])
def test_one_worker_settings_are_accepted(environ):
    single_process.check_worker_setting(environ)


# --- the app's startup --------------------------------------------------------------------

def test_app_startup_locks_the_index_folder_and_releases_it_on_shutdown(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "INDEX_DIR", tmp_path)
    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)

    with TestClient(app) as client:
        assert client.get("/health").status_code == 200
        with pytest.raises(SingleProcessError):
            single_process.acquire_index_lock(tmp_path)

    single_process.release_index_lock(single_process.acquire_index_lock(tmp_path))


def test_app_refuses_to_start_when_the_folder_is_already_served(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "INDEX_DIR", tmp_path)
    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)
    fd = single_process.acquire_index_lock(tmp_path)  # "the other worker"
    try:
        with pytest.raises(SingleProcessError):
            with TestClient(app):
                pass
    finally:
        single_process.release_index_lock(fd)


def test_app_refuses_to_start_with_several_workers_configured(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "INDEX_DIR", tmp_path)
    monkeypatch.setenv("WEB_CONCURRENCY", "2")

    with pytest.raises(SingleProcessError, match="exactly one worker"):
        with TestClient(app):
            pass


def test_lock_file_is_never_mistaken_for_an_index_or_leftover(tmp_path):
    fd = single_process.acquire_index_lock(tmp_path)
    try:
        indexing.validate_document_id("service")
        with pytest.raises(indexing.InvalidDocumentIdError):
            indexing.validate_document_id(single_process.LOCK_FILENAME)
    finally:
        single_process.release_index_lock(fd)


# --- deleted IDs survive a restart ----------------------------------------------------------

def test_deleted_ids_are_still_refused_by_a_new_process(tmp_path):
    """The registry lives only on disk: a restarted service (a new process) still refuses the ID."""
    with pytest.raises(indexing.DocumentNotIndexedError):
        indexing.delete_document_index("doc-gone", tmp_path)  # this process "stops" here

    pdf_path = tmp_path / "a.pdf"
    pdf_path.write_bytes(make_pdf(["Mitosis produces two identical cells."]))
    result = run_python("""
        import sys
        from pathlib import Path
        from app.rag import indexing
        try:
            indexing.index_document("doc-gone", "a.pdf", Path(sys.argv[2]).read_bytes(), index_root=sys.argv[1])
            print("indexed")
        except indexing.DocumentDeletedError:
            print("refused")
    """, str(tmp_path), str(pdf_path))

    assert result.stdout.strip() == "refused", result.stderr
    assert not (tmp_path / "doc-gone").exists()
