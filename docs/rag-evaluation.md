# RAG evaluation (Milestone 9e)

Reproducible evaluation of UniNest's retrieval-augmented answering. Code: `ai-service/evaluation/rag_eval.py`.
Dataset: `ai-service/evaluation/rag_eval_set.json`. Tests: `ai-service/tests/test_rag_eval.py`.

```bash
cd ai-service
uv run python -m evaluation.rag_eval                 # retrieval only (real MiniLM, no LLM)
uv run python -m evaluation.rag_eval --llm mock      # + pipeline check with a fake LLM
uv run python -m evaluation.rag_eval --out ../data/eval/results.json   # full per-question JSON (git-ignored)
```

## Dataset

Written for this evaluation only (no copied text). 4 short course documents with 3 pages each (BSTs/AVL/traversals,
hash tables, normalization, sorting); every page fits in one chunk, so a "source" is a (document, page) pair.
32 questions. **Every question selects all 4 documents**, so retrieval has to pick the right page from 12.

| category | n | meaning | expected result |
|---|---|---|---|
| single | 12 | answer on one page | answer from that page |
| multi_passage | 5 | needs two pages of one document | both pages retrieved |
| multi_document | 5 | needs pages from two documents | both documents retrieved |
| no_evidence | 5 | on-topic but not covered (red-black trees, radix sort, 4NF, cuckoo hashing, B+ trees) | refuse |
| unrelated | 5 | off-topic (football, capitals, recipes…) | refuse |

**Leakage:** the file contains the canary `UNINEST-RAG-EVAL-CANARY-7f3c9a2e-41d8-4b6e-9c05-d2a8e61f0b74`.
Never put these documents or questions into fine-tuning data; `grep -r` the training set for the canary to check.
`validate_dataset` rejects inconsistent entries (unknown pages, refusal questions with sources, a multi-document
question that uses one document, pages longer than one chunk).

## Metrics

Retrieval and generation are measured separately and never combined into one score.

Retrieval (the production code: `index_document`, `answering._retrieve`, the same merge/sort, `top_k` = `AI_RAG_TOP_K`):

- **hit@k**: at least one expected page among the top k (k = 3).
- **recall@k**: share of the expected pages among the top k (matters for multi-page questions).
- **MRR**: 1 / rank of the first expected page (searched 10 deep).
- **refusal correctness at the threshold**: questions to refuse must have no passage ≥ `AI_RAG_MIN_SCORE`.
  Answerable questions must keep **an expected page** above the threshold (keeping only wrong pages counts as wrong).

Generation (`answer_question`, end to end):

- refusal correctness, whether the LLM was called, valid/invalid citations, and **cites an expected source**.
  The last one only checks that a citation points at an expected page. Like the app, it never claims the passage
  supports the sentence.
- keyword coverage (expected keywords present in the answer): a rough real-model signal, **only computed for the real LLM**.

## Baseline (2026-11-12, `AI_RAG_MIN_SCORE` = 0.30, top_k 3, chunk 1000/150, dataset sha256 `298bcee7…7807`)

### Retrieval: real `all-MiniLM-L6-v2` + FAISS, no LLM

| group | n | hit@3 | recall@3 | MRR | refusal correct | mean top-1 score |
|---|---|---|---|---|---|---|
| single | 12 | 1.00 | 1.00 | 0.875 | 1.00 | 0.646 |
| multi_passage | 5 | 1.00 | 1.00 | 1.00 | 1.00 | 0.643 |
| multi_document | 5 | 1.00 | 0.90 | 0.90 | 1.00 | 0.581 |
| no_evidence | 5 | – | – | – | **0.00** | 0.480 |
| unrelated | 5 | – | – | – | 1.00 | 0.085 |
| **answerable** | 22 | **1.00** | **0.977** | **0.909** | **1.00** | 0.631 |
| **should refuse** | 10 | – | – | – | **0.50** | 0.283 |

Score ranges: the expected page scored 0.372–0.786 (lowest: d04, a two-part question). Unrelated questions peaked
at 0.066–0.104. **On-topic questions without evidence scored 0.321–0.559, overlapping the answerable range.**
Four questions had the expected page at rank 2 (s01, s07, s08, d04); one multi-document question (d04) found only one
of its two pages in the top 3.

Threshold sweep (informational; **the baseline stays 0.30** until real-model results exist):

| threshold | answerable kept | no-evidence refused | unrelated refused |
|---|---|---|---|
| 0.20–0.30 | 1.00 | 0.00 | 1.00 |
| 0.35 | 1.00 | 0.20 | 1.00 |
| 0.40 | 0.955 | 0.20 | 1.00 |
| 0.50 | 0.909 | 0.40 | 1.00 |
| 0.55 | 0.773 | 0.80 | 1.00 |
| 0.60 | 0.682 | 1.00 | 1.00 |

### Generation: MOCK LLM (pipeline logic only, NOT real-model results)

The mock quotes the first sentence of source S1 and cites `[S1]`. These numbers only check the pipeline's refusal and citation logic.
They say nothing about answer quality.

| group | n | refusal correct | LLM called | cites expected source | invalid citations |
|---|---|---|---|---|---|
| answerable (22) | 22 | 1.00 | 1.00 | 0.818 | 0 |
| no_evidence | 5 | 0.00 | 1.00 | – | 0 |
| unrelated | 5 | 1.00 (no LLM call) | 0.00 | – | 0 |

"Cites expected source" is 0.818 rather than 1.00 because S1 is the top-scoring passage, which was a neighbouring page
for s01, s07, s08 and d04. This is retrieval ranking, not LLM behaviour.

### Generation: real Qwen2.5-1.5B — **not run**

The CPU package was at 82–92 °C at idle or light load (9d and this milestone), above the thermal guard's 65 °C start limit.
`--llm real` is ready: it never starts llama-server, it checks the CPU temperature before every question (stops at
≥ `--max-start-temp`, default 65 °C, or if the temperature can't be read), and it pauses `--pause` seconds (default 20) between questions.

## Findings

1. **Retrieval is strong on this set.** Every answerable question had an expected page in the top 3 (hit@3 = 1.00, MRR 0.91).
2. **0.30 refuses off-topic questions with a wide margin** (≤ 0.104 vs ≥ 0.372 for real evidence).
3. **The threshold cannot refuse on-topic questions without evidence.** MiniLM scores "red-black tree" against BST/AVL text
   as 0.32–0.56, the same range as true answers. No single threshold separates them: 0.60 refuses all of them but drops 32% of
   answerable questions. These refusals therefore depend on the LLM following the "only from sources" instruction, which is
   untested with the real model.
4. Multi-part questions are the weakest retrieval case (d04: second page at score 0.37, outside the top 3).

## Limitations

- Small and hand-written (32 questions, 12 pages, one author). One question changes a category's rate by 8–20 points.
  Treat the numbers as a regression baseline, not as a general accuracy estimate.
- Clean, short pages, one chunk each. Real lecture PDFs (longer, noisy, multi-chunk pages, scanned pages) will score lower.
- English only. Scores are from one machine; MiniLM on CPU is deterministic in practice, but tiny float differences are possible.
- Keyword coverage is a crude proxy, and citations are checked as references, not as factual support.
- No real-LLM numbers yet.

## Recommendations

1. Keep 0.30 as the retrieval floor (it removes off-topic questions without losing answers). Don't raise it on this data alone.
2. Run `--llm real --limit 5` after the cooling repair, then the full set. The key real-model metric is refusal correctness
   on `no_evidence` (finding 3).
3. If the real model answers no-evidence questions, consider small, testable changes: a stricter refusal instruction, a
   cross-encoder re-ranker, or a relative check (top score vs runner-up). Do one at a time and re-run this evaluation.
4. Grow the set with questions written against real course PDFs (kept separate from the LoRA data, with the canary).
5. Before tuning `top_k` for multi-part questions, compare top_k 3 vs 5 on the multi-document category.

## 9f: Refusal reliability review (prompt revision, 2026-11-14)

Finding 3 above shows the threshold cannot refuse on-topic questions without evidence, so those refusals depend on the
prompt. This section reviews why a model may answer anyway and records the minimal prompt change. **No real-LLM
results exist yet. Nothing below measures real refusal accuracy.**

### Why a model may answer from related but insufficient passages

1. **"Contain the answer" was undefined.** A passage about a neighbouring topic looks like it contains the answer, and
   Qwen already knows most textbook facts, so it can fill the gap from memory and still add a citation.
2. **Refusal was all-or-nothing.** There was no allowed way to answer only part of a question. A model holding half the
   answer is more likely to answer everything than to refuse.
3. **Contradicting passages had no rule**, so the model would silently pick one.
4. **The code checks references, not support.** `check_citations` accepts any label that was shown, so an answer from
   memory ending in `[S1]` passes. That is by design (`support_verified` is always false) and is why the prompt has to
   carry this rule.

### Prompt change (`app/rag/prompt.py`)

The refusal sentence, the source block format, the labels, the injection rule and all code paths are unchanged.
Laravel's permission checks and React are not affected.

| | Before | After |
|---|---|---|
| Rule 1 | Answer ONLY with information **from** the numbered sources. Do not use outside knowledge. | Answer ONLY with information **stated in** the numbered sources. Do not use outside knowledge, **even if you know the answer**. |
| Rule 2 (new) | – | Before answering, find the sentences in the sources that state the answer. A source about a related or similar topic is not evidence (example: French vs American Revolution). |
| Refusal | If the sources do not contain the answer, reply with exactly … | If **no source states** the answer, reply with exactly … (same sentence) |
| Partial (new) | – | Answer the supported part with citations, then one sentence starting "The provided documents do not cover" naming the missing part. Never fill the gap yourself. |
| Conflict (new) | – | Start with "The sources disagree.", give each version with its own citation, don't choose between them. |
| User message, last line | Answer using only the sources above … If they do not contain the answer, reply exactly: … | Answer using only **facts stated in** the sources above … If **no source states** the answer, reply exactly: … |

The example uses history on purpose: an example from the evaluation topics (trees, hashing, normalization, sorting) would
tune the prompt to the test questions. A test enforces this. The system prompt grew from 794 to 1,437 characters
(~160 tokens), roughly 2–3 s more prompt processing per question on this laptop.

How the four cases end up (unchanged `answering.py` logic):

| Case | Expected model reply | Pipeline result |
|---|---|---|
| Directly supported | cited answer | answered |
| Partially supported | cited part + "The provided documents do not cover …" | answered, text kept as is |
| Unsupported | exact refusal sentence | refused (`model_refused`) |
| Unsupported, model disobeys with uncited text | e.g. refusal sentence + "However, …" | refused (`no_citations`) |
| Conflicting | "The sources disagree." + each version cited | answered, all citations kept |

### Tests added (FakeLLM / string checks only)

- `tests/test_rag_prompt.py`: the rules are numbered 1–8; the evidence rule rejects related topics and outside knowledge;
  the refusal sentence is unchanged and comes before the partial and conflict rules; the partial and conflict rules require
  citations; the injection rule is kept; the user message ends with the evidence requirement; the example avoids evaluation
  topics and the canary.
- `tests/test_rag_answering.py`: the LLM receives the new system prompt; a cited partial answer is kept unchanged; a
  missing-part statement with no cited fact is refused; a conflict answer keeps both citations; the refusal sentence
  followed by uncited outside knowledge is refused.
- Two mutations (removing the related-topic sentence, using an evaluation topic in the example) were caught.

### Limitations

- These tests check what the prompt says and how the pipeline treats given replies. **They do not show that Qwen2.5-1.5B
  follows the rules.** Small models often ignore long rule lists, so the effect may be small or zero.
- A stricter evidence rule may also cause **over-refusal** of answerable questions. The real run must report answerable
  refusal rates next to no-evidence refusal rates.
- Partial and conflict answers are not flagged in the API (no schema change). The fixed openings are plain text, so a
  later milestone could detect them if real runs show they are used.
- ~~A reply that starts with the refusal sentence but adds **cited** text is treated as an answer.~~ Fixed in 9g (below).
- The 9e mock-LLM numbers are unchanged: the mock does not read the rules.

### Next step

After the cooling repair: `uv run python -m evaluation.rag_eval --llm real --limit 5`, then the full set, with the 0.30
threshold unchanged. Compare refusal correctness on `no_evidence` (baseline 0/5 by threshold) with answerable refusals.
Only then consider a re-ranker or a refusal check in code, one change at a time.

## 9g: Response validation (2026-11-14)

Review of how `answering.py` and `llm_client.py` treat model replies (FakeLLM / stubbed HTTP tests only, no inference):

| Reply | Before 9g | After 9g |
|---|---|---|
| Exact refusal (any case, quotes, spacing) | refused `model_refused` | same |
| Refusal sentence + extra text **without** citation | refused `no_citations` | refused `model_refused` |
| Refusal sentence + extra text **with** a valid citation | **answered** (self-contradicting text shown) | refused `model_refused` |
| Refusal with a curly apostrophe (`don’t`), with or without citation | `no_citations` / **answered** | refused `model_refused` |
| Cited part, then the refusal sentence (a partial answer) | answered | same (kept) |
| Partial ("The provided documents do not cover …") / conflict ("The sources disagree.") with valid citations | answered | same |
| No citation, or malformed: `(S1)`, `[Source 1]`, `S1`, `[S 1]`, `[1]`, `[S1` | refused `no_citations` | same |
| Only unknown labels (`[S0]`, `[S9]`) | refused `only_invalid_citations` | same |
| Empty / whitespace / `[]` / `...` | refused `no_citations` | same |
| Non-JSON, missing `choices`/content, non-text content | `LLMResponseError` → 502 | same |

**Change (smallest safe fix):** `_is_refusal` now also accepts a reply that **starts with** the refusal sentence
(after a word boundary, so "documentsX" doesn't count) and treats `’`/`‘` as `'`. The extra text is withheld from
`answer` and `citations`, and stays only in `raw_llm_text` (which Laravel never stores). The refusal reason is the existing
`model_refused`: no API or schema change, and it is one of Laravel's four allowed reasons (`AnswerTranslator::REFUSAL_REASONS`).
The refusal sentence later in a reply is deliberately ignored, so partial answers that start with a cited part survive.

**Trade-off:** a model that opens with the refusal and then gives a genuinely supported, cited partial answer now loses
that partial answer. That is the conservative choice: the user sees one clear refusal instead of contradictory text, and
the prompt already tells the model to put the cited part first.

**Tests:** `test_rag_answering.py` (prefix refusals with citations, newline, quotes, curly apostrophe; the word boundary;
refusal after a cited part kept; malformed citations; unknown labels only; empty replies; partial and conflict openings
not mistaken for refusals); `test_rag_api.py` (the same through `/rag/ask`: 200, unchanged JSON shape, empty
`citations`). Reverting to exact-only matching makes 8 tests fail.

**Limitations:**
- Citations are still checked as **labels only**: whether `[S1]` really supports a sentence is not verified, and no text
  matching was added on purpose.
- Partial and conflict answers are recognised only by the prompt's convention and are not flagged in the API.
- A model that refuses in other words ("The sources don't say") without citing anything is refused as `no_citations`. With a
  citation it is answered; only real-model runs will show how often that happens.
- Nothing here measures real-model behaviour. The next step is unchanged: the real `--llm real` run after the cooling repair.

## 9h: Real-model readiness audit and run guide (2026-11-14)

### Gaps found and fixed (no inference was run)

| Gap | Fix |
|---|---|
| The guard only watches processes it starts itself. A hand-started llama-server plus `--llm real` had **no temperature monitoring during inference** (only a check before each question). | `scripts/rag_eval_guarded.py` runs llama-server **and** the evaluation as one command inside `guarded_run` (guard unchanged, SHA-256 checked first), so an abort at 95 °C or after 15 s of throttling kills both. `rag_eval.py` refuses `--llm real` unless started that way (`UNINEST_THERMAL_GUARD=1`). |
| Before each question the script **stopped** as soon as the CPU was ≥ 65 °C. On this laptop that's always true right after a question, so a full run could never finish. | Each question now **waits** until the CPU is below 65 °C (up to `--cool-timeout`, 1800 s, the guard's own limit), then stops if it still isn't. |
| One LLM error or timeout crashed the run; results were written only at the end, so an abort lost everything. | Errors are recorded per question (`llm_timeout`, `llm_bad_response`, …); `llm_unavailable`/`llm_config_error` stop the run. `results.json` is rewritten atomically after every question. Real mode requires `--out`. |
| `--limit 5` meant 5 single-page questions, with no refusal case. | `--per-category 1` (wrapper: `--smoke`) runs s01, m01, d01, n01 and u01. |
| The summary had no answerable accuracy, error or timeout counts. | Added `completed`, `errors`, `timeouts`, `answerable_correct`, `citation_valid`, plus the `answerable`/`should_refuse` groups. |

Results also record the system-prompt SHA-256, LLM settings and the selected question IDs.

### What the results report

- **Answerable accuracy**: `answerable.answerable_correct` means answered (not refused), cites an expected page and has no unknown labels.
  This is a reference check, not proof the answer is correct.
- **Unsupported on-topic refusal**: `no_evidence.refusal_correct` (threshold baseline 0/5).
- **Unrelated refusal**: `unrelated.refusal_correct`.
- **Citation validity**: `citation_valid` (answered replies without unknown labels) and `invalid_citations`.
- **Errors and timeouts**: `errors` and `timeouts` per group. Rates are computed over completed questions only.
- Also: **over-refusal**, i.e. answerable questions refused (`1 − answerable.refusal_correct`). Compare it with `no_evidence`.

### Step by step, after the cooling repair

Prerequisites: the CPU must idle below 65 °C. Check with `sensors | grep Package` after a few minutes of rest. Close heavy apps,
don't run the Laravel/React stack, and don't start llama-server yourself. Use only the base model
`models/qwen2.5-1.5b-instruct-q4_k_m.gguf`, read-only. No LoRA adapter is involved.

1. Checks only (starts nothing): guard SHA-256, llama-server binary and model present, port 8090 free, temperature readable,
   output folder new.
   ```bash
   python3 scripts/rag_eval_guarded.py data/eval/smoke-1 --smoke --dry-run
   ```
2. Smoke run, 5 questions (one per category):
   ```bash
   python3 scripts/rag_eval_guarded.py data/eval/smoke-1 --smoke
   ```
   The guard waits until the CPU is below 65 °C, starts llama-server (6 threads, context 4096, 127.0.0.1:8090) and then the
   evaluation. Every question waits below 65 °C again, with at least 20 s between questions.
3. Read `data/eval/smoke-1/evaluation.log` (tables) and `thermal.json` (peak temperature, aborts). If the guard aborted,
   stop: the hardware is not ready yet. Don't retry right away or change any limits.
4. Full run (32 questions; expect it to take long because of the cool-downs):
   ```bash
   python3 scripts/rag_eval_guarded.py data/eval/full-1
   ```
5. Record the numbers here next to the 9e baseline, with the threshold still 0.30. Don't tune anything in the same step.

Exit codes: 0 = all selected questions completed; 1 = thermal abort, stopped early, or not started; 2 = preflight failed.

### Dataset isolation

The evaluation text exists only in `ai-service/evaluation/rag_eval_set.json`, its tests and this report. No training data is
in the repository (`notebooks/` holds only a README). Before training, check your LoRA dataset folder:
`grep -rl "UNINEST-RAG-EVAL-CANARY" <your-training-data-folder>` should print nothing. The run outputs in `data/eval/`
contain the evaluation questions and model answers, so never use them as training data either.

### Verified without inference

- `--dry-run` passed every check and started nothing.
- With port 8090 occupied, preflight refused (exit 2).
- Tests: smoke selection; waiting for cool-down and timing out; timeouts recorded with the run continuing; unavailable stops the run;
  the summary's headline numbers; atomic writes; real mode refused outside the guard and without `--out`; a mock run end to end.
- Removing the guard-only check makes a test fail.
- Not verified: an actual guarded run (llama-server startup inside the guard, abort behaviour under load). That is the smoke run above.
