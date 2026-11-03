"""Thermally guarded Qwen2.5-0.5B vs 1.5B comparison (reads sensors only; changes no settings).

Rules:
- start each run only when the CPU package is below 65 °C;
- stop everything if the package reaches 95 °C or throttling is sustained
  (throttle counter rising every second for 15 consecutive seconds);
- record temperatures for every run.

Usage (from the repo root):
    python3 scripts/llm_thermal_guard.py <output-dir>
"""

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1])
LLAMA = REPO / "tools/llama.cpp/b11960"
BIG = REPO / "models/qwen2.5-1.5b-instruct-q4_k_m.gguf"
SMALL = REPO / "models/qwen2.5-0.5b-instruct-q4_k_m.gguf"

START_BELOW_C = 65
ABORT_AT_C = 95
SUSTAINED_THROTTLE_S = 15
COOL_TIMEOUT_S = 1800


def zone(name):
    for z in Path("/sys/class/thermal").glob("thermal_zone*"):
        if (z / "type").read_text().strip() == name:
            return z / "temp"
    raise RuntimeError(f"thermal zone {name} not found")


PKG = zone("x86_pkg_temp")
THROTTLE = Path("/sys/devices/system/cpu/cpu0/thermal_throttle/package_throttle_count")


def temp_c() -> float:
    return int(PKG.read_text()) / 1000


def throttle_count() -> int:
    return int(THROTTLE.read_text())


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def wait_until_cool() -> float:
    start = time.time()
    while True:
        t = temp_c()
        if t < START_BELOW_C:
            return t
        if time.time() - start > COOL_TIMEOUT_S:
            raise TimeoutError(f"CPU did not cool below {START_BELOW_C} °C within {COOL_TIMEOUT_S // 60} min (now {t:.0f} °C)")
        if int(time.time() - start) % 60 < 5:
            log(f"   waiting to cool: {t:.0f} °C, load {open('/proc/loadavg').read().split()[0]}")
        time.sleep(5)


def guarded_run(label, command, env, runs):
    """Run one benchmark step and append its temperature record to `runs` (aborted runs too).

    Returns stdout. Raises RuntimeError on a thermal abort.
    """
    start_temp = wait_until_cool()
    log(f"START {label} at {start_temp:.0f} °C")
    t0, thr0 = time.time(), throttle_count()
    proc = subprocess.Popen(command, cwd=REPO, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            text=True, start_new_session=True)  # own process group, so llama-server dies too
    peak, rising_streak, last_thr, abort_reason, samples = start_temp, 0, thr0, None, []
    while proc.poll() is None:
        time.sleep(1)
        t, thr = temp_c(), throttle_count()
        peak = max(peak, t)
        samples.append(t)
        rising_streak = rising_streak + 1 if thr > last_thr else 0
        last_thr = thr
        if t >= ABORT_AT_C:
            abort_reason = f"package reached {t:.0f} °C (limit {ABORT_AT_C} °C)"
        elif rising_streak >= SUSTAINED_THROTTLE_S:
            abort_reason = f"thermal throttling sustained for {rising_streak} s"
        if abort_reason:
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
            break
    stdout = proc.stdout.read()
    record = {
        "run": label, "start_c": start_temp, "peak_c": peak, "end_c": temp_c(),
        "mean_c": round(sum(samples) / len(samples), 1) if samples else start_temp,
        "throttle_events": throttle_count() - thr0, "longest_throttle_streak_s": rising_streak,
        "seconds": round(time.time() - t0, 1), "aborted": abort_reason,
    }
    log(f"END   {label}: peak {peak:.0f} °C, mean {record['mean_c']} °C, end {record['end_c']:.0f} °C, "
        f"throttle events {record['throttle_events']}, {record['seconds']} s" + (f" | ABORTED: {abort_reason}" if abort_reason else ""))
    runs.append(record)
    if abort_reason:
        raise RuntimeError(abort_reason)
    return stdout


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    env = {"LD_LIBRARY_PATH": str(LLAMA), "PATH": os.environ["PATH"]}
    runs, bench = [], []
    log(f"baseline: package {temp_c():.0f} °C, throttle count {throttle_count()}, "
        f"turbo {'off' if Path('/sys/devices/system/cpu/intel_pstate/no_turbo').read_text().strip() == '1' else 'on'}")
    try:
        for i, model in enumerate([BIG, SMALL, SMALL, BIG], start=1):  # ABBA order cancels drift
            out = guarded_run(f"bench {i} {model.name}",
                              [str(LLAMA / "llama-bench"), "-m", str(model), "-p", "512,2048", "-n", "128",
                               "-t", "6", "-r", "3", "-o", "json"], env, runs)
            for row in json.loads(out):
                test = f"pp{row['n_prompt']}" if row["n_prompt"] else f"tg{row['n_gen']}"
                bench.append({"run": i, "model": model.name, "test": test,
                              "avg_ts": row["avg_ts"], "stddev_ts": row["stddev_ts"]})
                print(f"   {test:>7}: {row['avg_ts']:.2f} ± {row['stddev_ts']:.2f} tok/s", flush=True)
        for model in [BIG, SMALL]:
            out = guarded_run(f"instruction tests {model.name}",
                              [sys.executable, "-I", "scripts/llm_benchmark.py", "--model", str(model),
                               "--json-out", str(OUT / f"{model.stem}.json")], env, runs)
            print(out, flush=True)
        status = "completed"
    except (RuntimeError, TimeoutError) as exc:
        status = f"stopped: {exc}"
        log(f"BENCHMARK STOPPED: {exc}")
    (OUT / "guarded_results.json").write_text(json.dumps({"status": status, "runs": runs, "bench": bench}, indent=2))
    log(f"DONE ({status})")


if __name__ == "__main__":
    main()
