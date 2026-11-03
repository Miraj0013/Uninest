"""Guarded Qwen2.5-0.5B benchmark with 2 threads.

Reuses `guarded_run` from llm_thermal_guard.py unchanged (65 °C start,
95 °C / 15 s sustained-throttling abort, per-run temperature records).
Stops at the first abort; never retries with more threads.

Before and after each phase it also records (read-only) the turbo state,
package temperature and throttle counters, and flags any phase in which
turbo changed (thermald can switch turbo off/on while the CPU is hot).

Usage (from the repo root):
    python3 scripts/llm_guarded_0_5b.py models/benchmark-results
"""

import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import llm_thermal_guard as guard  # noqa: E402  (reads sys.argv[1] as its output dir)

THREADS = 2
MODEL = guard.SMALL
NO_TURBO = Path("/sys/devices/system/cpu/intel_pstate/no_turbo")
CPU_DIR = Path("/sys/devices/system/cpu")


def snapshot() -> dict:
    """Read-only view of turbo, temperature and throttle counters right now."""
    core_throttle = sum(int(p.read_text()) for p in CPU_DIR.glob("cpu[0-9]*/thermal_throttle/core_throttle_count"))
    return {
        "time": time.strftime("%H:%M:%S"),
        "turbo": "off" if NO_TURBO.read_text().strip() == "1" else "on",
        "package_c": guard.temp_c(),
        "package_throttle_count": guard.throttle_count(),
        "core_throttle_count_total": core_throttle,
    }


def run_phase(phases: list, name: str, command: list, env: dict, runs: list) -> str:
    """Run one guarded phase with before/after snapshots; the after snapshot is kept even on abort."""
    before = snapshot()
    guard.log(f"PHASE {name} before: turbo {before['turbo']}, {before['package_c']:.0f} °C, "
              f"package throttle {before['package_throttle_count']}")
    phase = {"phase": name, "before": before}
    phases.append(phase)
    try:
        return guard.guarded_run(name, command, env, runs)
    finally:
        after = snapshot()
        phase["after"] = after
        phase["package_throttle_events"] = after["package_throttle_count"] - before["package_throttle_count"]
        phase["core_throttle_events"] = after["core_throttle_count_total"] - before["core_throttle_count_total"]
        phase["turbo_changed"] = after["turbo"] != before["turbo"]
        flag = f" | FLAG: turbo changed {before['turbo']} -> {after['turbo']}" if phase["turbo_changed"] else ""
        guard.log(f"PHASE {name} after: turbo {after['turbo']}, {after['package_c']:.0f} °C, "
                  f"package throttle +{phase['package_throttle_events']}, core throttle +{phase['core_throttle_events']}{flag}")


def main():
    out_dir = guard.OUT
    out_dir.mkdir(parents=True, exist_ok=True)
    env = {"LD_LIBRARY_PATH": str(guard.LLAMA), "PATH": os.environ["PATH"]}
    runs, bench, phases = [], [], []
    turbo_off = NO_TURBO.read_text().strip() == "1"
    guard.log(f"baseline: package {guard.temp_c():.0f} °C, throttle count {guard.throttle_count()}, "
              f"turbo {'off' if turbo_off else 'on'}, model {MODEL.name}, threads {THREADS}")
    try:
        out = run_phase(phases, f"bench {MODEL.name} t{THREADS}",
                        [str(guard.LLAMA / "llama-bench"), "-m", str(MODEL), "-p", "512,2048", "-n", "128",
                         "-t", str(THREADS), "-r", "3", "-o", "json"], env, runs)
        for row in json.loads(out):
            test = f"pp{row['n_prompt']}" if row["n_prompt"] else f"tg{row['n_gen']}"
            bench.append({"model": MODEL.name, "threads": THREADS, "test": test,
                          "avg_ts": row["avg_ts"], "stddev_ts": row["stddev_ts"]})
            print(f"   {test:>7}: {row['avg_ts']:.2f} ± {row['stddev_ts']:.2f} tok/s", flush=True)

        out = run_phase(phases, f"instruction tests {MODEL.name} t{THREADS}",
                        [sys.executable, "-I", "scripts/llm_benchmark.py", "--model", str(MODEL),
                         "--threads", str(THREADS), "--json-out", str(out_dir / f"{MODEL.stem}_t{THREADS}.json")],
                        env, runs)
        print(out, flush=True)
        status = "completed"
    except (RuntimeError, TimeoutError) as exc:
        status = f"stopped: {exc}"
        guard.log(f"BENCHMARK STOPPED: {exc}")
    turbo_changed_phases = [p["phase"] for p in phases if p.get("turbo_changed")]
    if turbo_changed_phases:
        guard.log(f"FLAG: turbo changed during: {', '.join(turbo_changed_phases)}; results from these phases "
                  "mix turbo on and off and are not directly comparable.")
    result = {"status": status, "turbo_off": turbo_off, "threads": THREADS, "runs": runs, "bench": bench,
              "phases": phases, "turbo_changed_phases": turbo_changed_phases,
              "finished": time.strftime("%Y-%m-%d %H:%M:%S")}
    (out_dir / f"guarded_{MODEL.stem}_t{THREADS}.json").write_text(json.dumps(result, indent=2, ensure_ascii=False))
    guard.log(f"DONE ({status})")


if __name__ == "__main__":
    main()
