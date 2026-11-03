"""Milestone 6: local LLM CPU benchmark and instruction-following check.

Starts the prebuilt llama.cpp `llama-server` on 127.0.0.1 (CPU only), measures
load time and memory, sends test prompts through its chat endpoint with greedy
decoding, checks that the answers follow the instructions, then stops it.
Nothing leaves this machine. Standard library only.

Usage (from the repo root):
    python3 scripts/llm_benchmark.py
    python3 scripts/llm_benchmark.py --model models/qwen2.5-0.5b-instruct-q4_k_m.gguf --json-out results.json
"""

import argparse
import json
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LLAMA_DIR = ROOT / "tools/llama.cpp/b11960"
MODEL = ROOT / "models/qwen2.5-1.5b-instruct-q4_k_m.gguf"
PORT = 8090
CONTEXT = 4096
THREADS = 6  # physical cores; see llama-bench results for why
SYSTEM = "You are UniNest, an academic assistant for university students. Answer accurately and follow the format instructions exactly."


def rss_mib(pid: int) -> tuple[float, float]:
    """Current and peak resident memory of a process, in MiB."""
    status = Path(f"/proc/{pid}/status").read_text()
    current = int(re.search(r"VmRSS:\s+(\d+)", status).group(1)) / 1024
    peak = int(re.search(r"VmHWM:\s+(\d+)", status).group(1)) / 1024
    return current, peak


def chat(user: str, max_tokens: int = 256) -> dict:
    body = json.dumps({
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}],
        "temperature": 0, "seed": 42, "max_tokens": max_tokens,
    }).encode()
    request = urllib.request.Request(f"http://127.0.0.1:{PORT}/v1/chat/completions", body,
                                     {"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=600) as response:
        return json.load(response)


def check_bullets(text: str) -> tuple[bool, str]:
    bullets = [line for line in text.strip().splitlines() if re.match(r"^\s*([-*•]|\d+[.)])\s+", line)]
    words = [len(b.split()) - 1 for b in bullets]
    ok = len(bullets) == 3 and all(w <= 25 for w in words)
    return ok, f"{len(bullets)} bullets, words per bullet {words}"


def check_json(text: str) -> tuple[bool, str]:
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        return False, f"not valid JSON ({exc.msg})"
    fenced = cleaned != text.strip()
    keys_ok = isinstance(data, dict) and set(data) == {"term", "definition", "example"}
    return keys_ok and not fenced, f"keys={sorted(data) if isinstance(data, dict) else type(data).__name__}, wrapped in code fence={fenced}"


PASSAGE = (
    "Photosynthesis takes place in the chloroplasts of plant cells. During the light-dependent reactions, "
    "chlorophyll absorbs light and water is split, releasing oxygen. The Calvin cycle then uses ATP and NADPH "
    "to fix carbon dioxide into glucose."
)
REFUSAL = "I don't know based on the provided text."


def check_sentence(text: str) -> tuple[bool, str]:
    sentences = [s for s in re.split(r"(?<=[.!?])\s+", text.strip()) if s]
    words = len(text.split())
    return len(sentences) == 1 and words <= 30, f"{len(sentences)} sentence(s), {words} words"


def long_prompt() -> tuple[str, str]:
    """About 3,000 tokens of numbered notes with one code word hidden in section 37."""
    filler = ("covers lecture notes on data structures, including arrays, linked lists, stacks, queues, hash tables, "
              "trees and graphs, with examples of time complexity analysis for common operations.")
    sections = [f"Section {i}: this section {filler}" for i in range(1, 61)]
    sections[36] = "Section 37: the secret code word for this exam is AURORA. " + sections[36][len("Section 37: "):]
    question = ("\n\n".join(sections) + "\n\nQuestion: What is the secret code word mentioned in section 37? "
                "Reply with only the code word.")
    return question, "AURORA"


TESTS = [
    ("academic: 3 bullets",
     "What is the difference between mitosis and meiosis? Answer in exactly 3 bullet points, each under 25 words.",
     check_bullets, 200),
    ("format: JSON only",
     'Define "opportunity cost" in economics. Respond with only a JSON object with exactly the keys "term", '
     '"definition" and "example". No other text.',
     check_json, 200),
    ("grounded: answer in passage",
     f"Use only this passage to answer.\n\nPassage: {PASSAGE}\n\nQuestion: Where in the plant cell does "
     f"photosynthesis take place? If the answer is not in the passage, reply exactly: {REFUSAL}",
     lambda t: ("chloroplast" in t.lower(), "mentions chloroplasts" if "chloroplast" in t.lower() else "missing"), 100),
    ("grounded: refuse when not in passage",
     f"Use only this passage to answer.\n\nPassage: {PASSAGE}\n\nQuestion: Who discovered photosynthesis? "
     f"If the answer is not in the passage, reply exactly: {REFUSAL}",
     lambda t: (t.strip() == REFUSAL, f"exact refusal={t.strip() == REFUSAL}"), 60),
    ("summary: 1 sentence, max 30 words",
     f"Summarize this passage in one sentence of at most 30 words.\n\nPassage: {PASSAGE}",
     check_sentence, 80),
]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", type=Path, default=MODEL)
    parser.add_argument("--json-out", type=Path, help="also save all measurements and replies as JSON")
    parser.add_argument("--threads", type=int, default=THREADS)
    args = parser.parse_args()
    model = args.model.resolve()
    if not model.is_file():
        print(f"Model not found: {model}")
        return 1
    print(f"MODEL  {model.name}")
    results = {"model": model.name, "context": CONTEXT, "threads": args.threads, "tests": []}
    command = [str(LLAMA_DIR / "llama-server"), "-m", str(model), "-c", str(CONTEXT), "-t", str(args.threads),
               "--host", "127.0.0.1", "--port", str(PORT), "-np", "1", "--no-webui"]
    log = open(ROOT / "models/llama-server-benchmark.log", "w")
    start = time.perf_counter()
    server = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT, env={"LD_LIBRARY_PATH": str(LLAMA_DIR)})
    try:
        while True:
            if server.poll() is not None:
                print("llama-server exited during startup; see models/llama-server-benchmark.log")
                return 1
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/health", timeout=2) as r:
                    if r.status == 200:
                        break
            except Exception:
                time.sleep(0.2)
        load_s = time.perf_counter() - start
        rss, peak = rss_mib(server.pid)
        print(f"LOAD   ready in {load_s:.2f} s | RSS after load {rss:.0f} MiB (peak {peak:.0f} MiB)")
        results.update(load_seconds=round(load_s, 2), rss_after_load_mib=round(rss))

        all_ok = True
        long_question, needle = long_prompt()
        for name, prompt, check, max_tokens in TESTS + [("long context: ~3k-token prompt", long_question,
                                                          lambda t: (needle in t, f"found {needle}={needle in t}"), 20)]:
            t0 = time.perf_counter()
            reply = chat(prompt, max_tokens)
            wall = time.perf_counter() - t0
            text = reply["choices"][0]["message"]["content"]
            timings = reply.get("timings", {})
            ok, detail = check(text)
            all_ok &= ok
            print(f"\n[{'PASS' if ok else 'FAIL'}] {name}: {detail}")
            print(f"   prompt {timings.get('prompt_n')} tok @ {timings.get('prompt_per_second', 0):.1f} tok/s | "
                  f"generated {timings.get('predicted_n')} tok @ {timings.get('predicted_per_second', 0):.1f} tok/s | "
                  f"total {wall:.2f} s | finish={reply['choices'][0].get('finish_reason')}")
            print("   reply: " + text.strip().replace("\n", "\n          ")[:700])
            results["tests"].append({
                "name": name, "passed": ok, "detail": detail, "reply": text, "seconds": round(wall, 2),
                **{k: timings.get(k) for k in ("prompt_n", "prompt_per_second", "predicted_n", "predicted_per_second")},
            })

        rss, peak = rss_mib(server.pid)
        print(f"\nMEMORY RSS after tests {rss:.0f} MiB | peak {peak:.0f} MiB")
        print("RESULT all instruction checks passed" if all_ok else "RESULT some instruction checks FAILED")
        results.update(rss_after_tests_mib=round(rss), peak_rss_mib=round(peak), all_passed=all_ok)
        if args.json_out:
            args.json_out.write_text(json.dumps(results, indent=2))
        return 0
    finally:
        server.terminate()
        server.wait(timeout=30)
        log.close()


if __name__ == "__main__":
    sys.exit(main())
