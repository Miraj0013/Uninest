"""Real-LLM RAG evaluation under the thermal guard (Milestone 9h).

The guard (llm_thermal_guard.py, used unchanged and checked by SHA-256) only protects
processes it starts itself: it waits until the CPU is below 65 °C, starts ONE command in
its own process group, and kills that whole group at 95 °C or after 15 s of sustained
throttling. So this script asks the guard to run itself in "--inner" mode, which starts
llama-server (same settings as llm_benchmark.py) and then the evaluation, both inside
that group. A thermal abort therefore stops the model and the evaluation together.

Never start llama-server by hand for an evaluation: nothing would watch the temperature.

Usage (from the repo root, after the cooling repair; stdlib only):
    python3 scripts/rag_eval_guarded.py data/eval/smoke-1 --smoke --dry-run   # checks only, starts nothing
    python3 scripts/rag_eval_guarded.py data/eval/smoke-1 --smoke             # 5 questions, 1 per category
    python3 scripts/rag_eval_guarded.py data/eval/full-1                      # all 32 questions

Output folder (data/ is git-ignored): results.json (rewritten after every question),
evaluation.log, llama-server.log, thermal.json (the guard's temperature record).
"""

import argparse
import hashlib
import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
REPO = SCRIPTS.parent
GUARD = SCRIPTS / "llm_thermal_guard.py"
GUARD_SHA256 = "c5fddc0fb72fc8a8836da12c8925ee78a366d1c1195bffb986b2d7dcdf1ceac6"  # docs/llm-benchmark.md
GUARD_ENV = "UNINEST_THERMAL_GUARD"  # evaluation/rag_eval.py refuses --llm real without it

sys.path.insert(0, str(SCRIPTS))
import llm_benchmark as bench  # noqa: E402  (constants only: same llama-server settings as the benchmark)

SERVER_URL = f"http://127.0.0.1:{bench.PORT}"
STARTUP_TIMEOUT_S = 120


def server_command() -> list[str]:
    return [str(bench.LLAMA_DIR / "llama-server"), "-m", str(bench.MODEL), "-c", str(bench.CONTEXT),
            "-t", str(bench.THREADS), "--host", "127.0.0.1", "--port", str(bench.PORT), "-np", "1", "--no-webui"]


def eval_command(out_dir: Path, eval_args: list[str]) -> list[str]:
    return ["uv", "run", "python", "-m", "evaluation.rag_eval", "--llm", "real",
            "--out", str(out_dir.resolve() / "results.json"), *eval_args]


def preflight(out_dir: Path) -> list[str]:
    """Problems that must be fixed before a run (empty list = ready). Reads only; starts nothing."""
    problems = []
    if hashlib.sha256(GUARD.read_bytes()).hexdigest() != GUARD_SHA256:
        problems.append("thermal guard changed: SHA-256 does not match docs/llm-benchmark.md")
    for path in (bench.LLAMA_DIR / "llama-server", bench.MODEL):
        if not path.is_file():
            problems.append(f"missing: {path}")
    with socket.socket() as sock:
        sock.settimeout(1)
        if sock.connect_ex(("127.0.0.1", bench.PORT)) == 0:
            problems.append(f"port {bench.PORT} is in use: stop that (unguarded) server first")
    if (out_dir / "results.json").exists():
        problems.append(f"{out_dir}/results.json exists: choose a new output folder")
    try:
        temps = [z for z in Path("/sys/class/thermal").glob("thermal_zone*") if (z / "type").read_text().strip() == "x86_pkg_temp"]
        int((temps[0] / "temp").read_text())
    except (OSError, ValueError, IndexError):
        problems.append("CPU package temperature (x86_pkg_temp) is not readable")
    return problems


def inner(out_dir: Path, eval_args: list[str]) -> int:
    """Runs inside the guard's process group: llama-server, then the evaluation, then stop the server."""
    with open(out_dir / "llama-server.log", "w") as server_log:
        server = subprocess.Popen(server_command(), stdout=server_log, stderr=subprocess.STDOUT,
                                  env={**os.environ, "LD_LIBRARY_PATH": str(bench.LLAMA_DIR)})
        try:
            deadline = time.monotonic() + STARTUP_TIMEOUT_S
            while True:
                if server.poll() is not None:
                    print(f"llama-server exited during startup (code {server.returncode}); see llama-server.log")
                    return 3
                try:
                    with urllib.request.urlopen(f"{SERVER_URL}/health", timeout=2) as response:
                        if response.status == 200:
                            break
                except OSError:
                    pass
                if time.monotonic() > deadline:
                    print(f"llama-server not healthy within {STARTUP_TIMEOUT_S} s")
                    return 3
                time.sleep(1)
            env = {**os.environ, GUARD_ENV: "1", "AI_LLM_URL": SERVER_URL}
            with open(out_dir / "evaluation.log", "w") as log:
                code = subprocess.run(eval_command(out_dir, eval_args), cwd=REPO / "ai-service", env=env,
                                      stdout=log, stderr=subprocess.STDOUT).returncode
            print(f"evaluation finished with exit code {code} (0 = all selected questions completed)")
            return code
        finally:
            server.terminate()
            try:
                server.wait(timeout=15)
            except subprocess.TimeoutExpired:
                server.kill()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("out_dir", type=Path, help="new folder for this run, e.g. data/eval/smoke-1")
    parser.add_argument("--smoke", action="store_true", help="1 question per category (5 questions)")
    parser.add_argument("--limit", type=int, help="only the first N selected questions")
    parser.add_argument("--dry-run", action="store_true", help="run the checks and print the commands; start nothing")
    parser.add_argument("--inner", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    eval_args = (["--per-category", "1"] if args.smoke else []) + (["--limit", str(args.limit)] if args.limit else [])

    if args.inner:
        try:
            return inner(args.out_dir, eval_args)
        except Exception as exc:  # the guard discards stderr, so report on stdout
            print(f"inner run failed: {exc!r}")
            return 4

    problems = preflight(args.out_dir)
    print("Guarded command: " + " ".join(server_command()) + "\n  then (in ai-service/): " + " ".join(eval_command(args.out_dir, eval_args)))
    for problem in problems:
        print(f"NOT READY: {problem}")
    if problems:
        return 2
    if args.dry_run:
        print("Dry run: all checks passed; nothing was started.")
        return 0

    args.out_dir.mkdir(parents=True, exist_ok=True)
    sys.argv[1:] = [str(args.out_dir)]  # llm_thermal_guard reads sys.argv[1] at import
    import llm_thermal_guard as guard  # noqa: E402  (checked by SHA-256 above, used unchanged)

    runs: list[dict] = []
    command = [sys.executable, str(Path(__file__).resolve()), str(args.out_dir), "--inner", *(["--smoke"] if args.smoke else []),
               *(["--limit", str(args.limit)] if args.limit else [])]
    code = 1
    try:
        output = guard.guarded_run("rag-eval", command, dict(os.environ), runs)
        print(output)
        code = 0 if "exit code 0 " in output else 1  # the guard returns normally even if the inner run failed
    except RuntimeError as exc:  # thermal abort: llama-server and the evaluation were killed together
        print(f"ABORTED by the thermal guard: {exc}. Partial results (if any): {args.out_dir}/results.json")
    except TimeoutError as exc:  # never cooled below the start limit
        print(f"NOT STARTED: {exc}")
    finally:
        (args.out_dir / "thermal.json").write_text(json.dumps(runs, indent=2))
    return code


if __name__ == "__main__":
    sys.exit(main())
