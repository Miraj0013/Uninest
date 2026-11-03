# Milestone 6: Local LLM CPU Benchmark

Date: 2026-11-02. First benchmark of a local instruction model for UniNest. CPU only, nothing sent to any external service.

## What was tested

| Item | Value |
|---|---|
| Model | Qwen2.5-1.5B-Instruct, GGUF Q4_K_M (4-bit) |
| Source | Official Qwen repo [`Qwen/Qwen2.5-1.5B-Instruct-GGUF`](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF), commit `91cad51170dc346986eccefdc2dd33a9da36ead9` |
| File | `models/qwen2.5-1.5b-instruct-q4_k_m.gguf` (git-ignored) |
| Size | 1,117,320,736 bytes (1.12 GB) |
| SHA-256 | `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e` (matches the Hugging Face listing) |
| License | Apache-2.0, not gated |
| Runtime | llama.cpp prebuilt CPU binary `llama-b11960-bin-ubuntu-x64.tar.gz`. Build b11960 is the stable release **v0.8.0** (2026-10-28, commit `8642541b2`). `llama-server --version`: `0.8.0-dev (build 11960, commit 8642541b2)` |
| Runtime archive | 22,686,210 bytes, SHA-256 `31cc3a6bc638ac6c48dc4b1b74888f1eaadf3d14227c1e5f67daf9a49541d97a` (matches GitHub's digest); 55 MB extracted to `tools/llama.cpp/b11960/` (git-ignored) |
| Runtime license | MIT |
| Backend | CPU only. llama.cpp auto-selected `libggml-cpu-haswell.so` (AVX2 + FMA). No CUDA or Vulkan libraries are in this build; `--list-devices` shows no GPU |
| Settings | context 4096, 6 threads, 1 parallel slot, temperature 0, seed 42 |

**Why b11960 instead of b12038:** the earlier report named b12038 (newest nightly). Every recent `bNNNNN` build is published as a GitHub pre-release; the officially released stable version v0.8.0 points to build b11960, so that one was used.

## Machine during the test

- Intel Core i7-9750H, 6 cores / 12 threads, AVX2/FMA (no AVX-512), on mains power, turbo enabled, governor `powersave` with `balance_performance` (the normal intel_pstate setup).
- 15.5 GiB RAM, ~10 GiB available. DMI lists one memory-device entry, so the RAM may be a **single module, which would mean single-channel and half the memory bandwidth**. Not confirmed (needs `sudo dmidecode -t memory`).
- Brave browser and the desktop were running (~25–40% of one core), and load average reached 8–10 during the benchmark.
- **CPU package temperature: 78–94 °C.** Core clocks fell from ~4.0 GHz to ~3.5 GHz when hot: the CPU throttles under sustained load.

## Results

### Speed (llama-bench, 3 runs each, tokens/second)

| Threads | Prompt 512 tok | Prompt 2048 tok | Generate 128 tok |
|---|---|---|---|
| 4 | 63.2 ± 5.6 | 55.0 ± 1.8 | 7.3 ± 0.2 |
| **6** | **68.0 ± 5.1** | **61.7 ± 2.7** | 6.5 ± 0.4 |
| 12 | 57.5 ± 5.1 | 53.1 ± 2.0 | 6.7 ± 0.7 |

A later generation-only re-run, starting with the CPU already at 94 °C, gave 4.5 ± 0.7 (4 threads) and 4.9 ± 0.0 (6 threads). **Expect 5–8 tokens/s for generation depending on temperature.** 6 threads is the best choice: fastest prompt processing, and generation is about the same at every thread count (it is limited by memory bandwidth, not cores).

### Load time and memory (llama-server)

| Measure | Result |
|---|---|
| Start until `/health` OK | 2.31 s (model file already in the OS page cache after download; a cold start from disk will be slower) |
| Memory after load (RSS) | 1,842 MiB |
| Peak memory after all tests | 1,936 MiB |

With the embedding stack from Milestone 4 (~720 MB) the whole AI service would need about 2.7 GB, well within the ~10 GiB available.

### Instruction following (6 prompts, all passed)

| Test | Check | Result | Prompt tok (speed) | Generated tok (speed) | Total |
|---|---|---|---|---|---|
| Academic: mitosis vs meiosis | exactly 3 bullets, each < 25 words | PASS (19/15/11 words) | 61 (74.5/s) | 63 (8.1/s) | 8.5 s |
| Define "opportunity cost" | JSON only, keys term/definition/example | PASS (valid JSON, no extra text) | 38 (71.6/s) | 71 (8.1/s) | 9.2 s |
| Passage question (answer present) | answer from passage | PASS ("chloroplasts") | 99 (71.8/s) | 14 (6.0/s) | 3.6 s |
| Passage question (answer absent) | reply exactly "I don't know based on the provided text." | PASS (exact) | 32* (61.6/s) | 11 (5.4/s) | 2.4 s |
| Summarize passage | 1 sentence, ≤ 30 words | PASS (1 sentence, 26 words) | 73 (47.8/s) | 38 (5.5/s) | 8.2 s |
| ~2.5k-token notes, find code word | reply with only the word | PASS ("AURORA") | 2,490 (51.1/s) | 4 (3.1/s) | 49.7 s |

\*Only 32 new tokens: llama-server reused its cache of the system prompt and passage from the previous request.

Example answer (mitosis vs meiosis):
> - Mitosis results in two genetically identical daughter cells from one parent cell, while meiosis produces four genetically diverse gametes.
> - Mitosis involves one round of cell division, whereas meiosis involves two rounds of cell division.
> - Mitosis occurs in somatic cells, while meiosis occurs in reproductive cells.

## What this means for RAG

- **Quality:** good enough to continue. It followed every format instruction and correctly refused when the answer wasn't in the passage. That refusal behavior is the one RAG needs most.
- **Speed is the main concern.** Prompt processing (~50–70 tok/s) dominates. A typical RAG prompt (5 chunks × ~190 tokens + instructions ≈ 1,200–1,700 tokens) takes **~20–30 s** to read, plus ~150 answer tokens at 5–8 tok/s (**~20–30 s**). That is roughly **40–60 s per answer** on this laptop.
- Options to evaluate before or during RAG integration (not done yet):
  1. Send fewer/shorter chunks (e.g. top 3 chunks of ~500 characters) to cut prompt time 2–3×.
  2. Keep the system prompt identical across requests so llama-server's prompt cache skips it (seen working above).
  3. Stream the answer so the student sees text after the prompt is read.
  4. Improve cooling, close heavy apps, and check whether a second RAM module (dual channel) is possible. Generation speed scales with memory bandwidth.
  5. Benchmark a smaller model (Qwen2.5-0.5B-Instruct) for speed, or Q4_0 quantization (often faster prompt processing on CPU), if the latency above is too high.

## Follow-up: Qwen2.5-0.5B comparison (not completed)

Goal: compare Qwen2.5-0.5B-Instruct Q4_K_M with the 1.5B baseline above. **No 0.5B results exist**: every attempt was stopped by the thermal guard.

| 0.5B model file | Value |
|---|---|
| Source | Official [`Qwen/Qwen2.5-0.5B-Instruct-GGUF`](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF), commit `9217f5db79a29953eb74d5343926648285ec7e67` |
| File | `models/qwen2.5-0.5b-instruct-q4_k_m.gguf` (git-ignored), 491,400,032 bytes |
| SHA-256 | `74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db` (verified) |
| License | Apache-2.0 |

**Thermal guard rules** (`scripts/llm_thermal_guard.py`): start each run only below 65 °C (wait up to 30 min); stop everything at 95 °C or after 15 s of continuous throttling; record start/peak/mean/end temperature, throttle events and duration for every run, including aborted ones. The guard only reads sensors; it changes no settings.

| Guarded attempt | Model | Threads | Turbo | Start | Peak | Stopped after | Throttle events | Result |
|---|---|---|---|---|---|---|---|---|
| 1 | 1.5B | 6 | off | 63 °C | 95 °C | 19.1 s | 294 | aborted (95 °C) |
| 2 (Brave closed) | 1.5B | 6 | off | 57 °C | 95 °C | 11.1 s | 143 | aborted (95 °C) |
| 3 | 0.5B | 2 | on | 57 °C | 96 °C | 1.0 s | 8 | aborted (96 °C) |

Two earlier attempts produced no runs: one unguarded comparison was stopped when the temperature rules were introduced, and one guarded attempt never started because the CPU swung between 69 and 97 °C at idle. Per instructions, nothing was retried with more threads.

**Decision:** Qwen2.5-1.5B-Instruct Q4_K_M is the **provisional** model, because it is the only one with completed instruction tests. Its results above were measured under different conditions (turbo on, 78–94 °C, no 95 °C limit).

### Thermal findings (read-only investigation)

- Laptop: Lenovo IdeaPad L340-15IRH Gaming (product 81LK). CPU and GPU share the cooling system.
- Idle package temperature: 69–97 °C before the user cleaned the vents, 47–59 °C after.
- Under load the package still reaches 95 °C within 1–19 s and cools within seconds when the load stops. This pattern points to poor CPU-to-heatsink heat transfer (likely dried thermal paste), not dust.
- Ruled out: the GTX 1050 (suspended almost all the time; display runs on the Intel GPU), power source (on mains), power limits holding it back (firmware long-term limit is 200 W).
- **Turbo changes on its own.** `no_turbo` resets to 0 (turbo on) at every boot. `thermald` 2.5.6 (running `--adaptive`, cooling order: `rapl_controller`, then `intel_pstate`) contains code that writes `no_turbo`, so it can switch turbo off as a cooling step and on again; it does not log this at its default level. `power-profiles-daemon` 0.21 only watches `no_turbo`. No command, script or config file sets it. `scripts/llm_guarded_0_5b.py` therefore records turbo state, package temperature and throttle counters before and after each phase and flags any phase where turbo changed.
- Safe improvements without changing settings: close heavy apps, hard flat surface with clear vents, cooling pad, compressed-air cleaning while powered off, and professional thermal-paste replacement. Settings changes (cap max frequency, disable turbo, lower power limits) would need sudo and explicit approval.

## How to reproduce

```bash
# from the repo root
L=tools/llama.cpp/b11960
LD_LIBRARY_PATH=$L $L/llama-bench -m models/qwen2.5-1.5b-instruct-q4_k_m.gguf -p 512,2048 -n 128 -t 4,6,12 -r 3
python3 scripts/llm_benchmark.py      # load time, memory, 6 instruction tests (server on 127.0.0.1:8090)
python3 scripts/llm_benchmark.py --model models/qwen2.5-0.5b-instruct-q4_k_m.gguf --threads 2 --json-out out.json

# thermally guarded runs (results go to the git-ignored models/benchmark-results/)
python3 scripts/llm_thermal_guard.py models/benchmark-results   # A-B-B-A 1.5B vs 0.5B, 6 threads
python3 scripts/llm_guarded_0_5b.py models/benchmark-results    # 0.5B only, 2 threads, turbo snapshots
sha256sum scripts/llm_thermal_guard.py   # expected c5fddc0fb72fc8a8836da12c8925ee78a366d1c1195bffb986b2d7dcdf1ceac6
```

Download sources (verify with `sha256sum` against the values above):
- Model: `https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/91cad51170dc346986eccefdc2dd33a9da36ead9/qwen2.5-1.5b-instruct-q4_k_m.gguf`
- Runtime: `https://github.com/ggml-org/llama.cpp/releases/download/b11960/llama-b11960-bin-ubuntu-x64.tar.gz`
