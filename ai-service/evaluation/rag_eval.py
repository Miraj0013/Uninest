"""Reproducible evaluation of UniNest's RAG pipeline (Milestone 9e).

Two separate stages, never mixed in one number:

1. Retrieval (default): the real indexing + search code (MiniLM, FAISS, the same merge
   as answer_question) on the evaluation documents. Measures whether the right pages
   are found and whether the RAG_MIN_SCORE threshold refuses the right questions.
   No LLM is involved.
2. Generation (--llm mock|real): the full answer_question pipeline.
   - mock: a fake LLM that quotes and cites the best source. It checks the pipeline's
     refusal and citation logic only; its "answers" say nothing about answer quality.
   - real: only through scripts/rag_eval_guarded.py, which runs llama-server and this script
     inside the unchanged thermal guard (abort at 95 °C / sustained throttling kills both).
     This script never starts llama-server and refuses --llm real outside the guard. Every
     question waits until the CPU is below --max-start-temp (65 °C); results are rewritten
     after every question, and LLM errors/timeouts are recorded per question.

Every question selects all evaluation documents, like a student selecting all their
materials. Each evaluation page fits in one chunk, so "source" means (document, page).

Run from ai-service/:
    uv run python -m evaluation.rag_eval                      # retrieval, real MiniLM
    uv run python -m evaluation.rag_eval --llm mock           # + mock generation
    python3 ../scripts/rag_eval_guarded.py ../data/eval/<run> --smoke  # real LLM, 1 question per category
    ... --out ../data/eval/results.json                       # save full results (git-ignored)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import statistics
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

import pymupdf

from app import config
from app.rag import answering
from app.rag.indexing import index_document
from app.rag.llm_client import LLMError, LLMReply
from app.rag.prompt import SYSTEM_PROMPT

DATASET = Path(__file__).with_name("rag_eval_set.json")
CATEGORIES = ("single", "multi_passage", "multi_document", "no_evidence", "unrelated")
REFUSE_CATEGORIES = {"no_evidence", "unrelated"}
WIDE_K = 10  # retrieval depth for rank/MRR, independent of the answer top_k
SWEEP = [round(0.20 + 0.05 * i, 2) for i in range(9)]  # 0.20 .. 0.60, informational only
ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


# ---------------------------------------------------------------- dataset

def load_dataset(path: Path = DATASET) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    validate_dataset(data)
    return data


def validate_dataset(data: dict) -> None:
    """Raise ValueError if the dataset is inconsistent (so a typo can't silently skew metrics)."""
    pages = {}
    for doc in data["documents"]:
        if not ID_PATTERN.match(doc["id"]) or doc["id"] in pages:
            raise ValueError(f"bad or duplicate document id: {doc['id']!r}")
        if not doc["pages"] or any(not p.strip() for p in doc["pages"]):
            raise ValueError(f"document {doc['id']} has an empty page")
        if any(len(p) > config.CHUNK_SIZE for p in doc["pages"]):
            raise ValueError(f"document {doc['id']} has a page longer than one chunk")
        pages[doc["id"]] = len(doc["pages"])
    seen = set()
    for q in data["questions"]:
        qid, sources = q["id"], q["expected_sources"]
        if qid in seen or q["category"] not in CATEGORIES or not q["question"].strip():
            raise ValueError(f"bad question {qid!r}")
        seen.add(qid)
        for s in sources:
            if not 1 <= s["page"] <= pages.get(s["document"], 0):
                raise ValueError(f"{qid}: unknown source {s}")
        docs = {s["document"] for s in sources}
        if q["category"] in REFUSE_CATEGORIES and sources:
            raise ValueError(f"{qid}: questions to refuse have no expected sources")
        if q["category"] not in REFUSE_CATEGORIES and not sources:
            raise ValueError(f"{qid}: answerable questions need expected sources")
        if q["category"] == "multi_passage" and (len(sources) < 2 or len(docs) != 1):
            raise ValueError(f"{qid}: multi_passage needs 2+ pages of one document")
        if q["category"] == "multi_document" and len(docs) < 2:
            raise ValueError(f"{qid}: multi_document needs 2+ documents")


def make_pdf(pages: list[str]) -> bytes:
    doc = pymupdf.open()
    for text in pages:
        page = doc.new_page()
        page.insert_textbox(pymupdf.Rect(50, 50, 550, 800), text, fontsize=11)
    return doc.tobytes()


def build_indexes(data: dict, index_root: Path, model: Any | None = None) -> None:
    """Index every evaluation document with the production indexing code."""
    for doc in data["documents"]:
        result = index_document(doc["id"], doc["filename"], make_pdf(doc["pages"]), model=model, index_root=index_root)
        if result.chunk_count != len(doc["pages"]):
            raise ValueError(f"{doc['id']}: expected one chunk per page, got {result.chunk_count}")


# ---------------------------------------------------------------- retrieval stage

def _key(item: dict) -> tuple[str, int]:
    return item["document"], item["page"]


def retrieval_metrics(hits: list[dict], expected: list[dict], k: int, threshold: float) -> dict:
    """Metrics for one question. `hits` are sorted best first (rank 1 = hits[0])."""
    expected_keys = {_key(e) for e in expected}
    top = hits[:k]
    top_keys = [_key(h) for h in top]
    evidence = {_key(h) for h in top if h["score"] >= threshold}
    rank = next((i for i, h in enumerate(hits, 1) if _key(h) in expected_keys), None)
    expected_scores = [h["score"] for h in hits if _key(h) in expected_keys]
    refused = not evidence
    answerable = bool(expected_keys)
    return {
        "top1_score": hits[0]["score"] if hits else None,
        "best_expected_score": max(expected_scores) if expected_scores else None,
        "hit_at_k": bool(expected_keys & set(top_keys)) if answerable else None,
        "recall_at_k": len(expected_keys & set(top_keys)) / len(expected_keys) if answerable else None,
        "rank_first_expected": rank,
        "reciprocal_rank": (1 / rank if rank else 0.0) if answerable else None,
        "evidence_count": len(evidence),
        "refused_by_threshold": refused,
        # Correct: refuse when nothing should be found; otherwise answer WITH an expected page as evidence.
        "refusal_correct": refused if not answerable else bool(evidence & expected_keys),
    }


def run_retrieval(data: dict, index_root: Path, model: Any | None = None, k: int | None = None,
                  threshold: float | None = None) -> list[dict]:
    k = config.RAG_TOP_K if k is None else k
    threshold = config.RAG_MIN_SCORE if threshold is None else threshold
    doc_ids = [d["id"] for d in data["documents"]]
    rows = []
    for q in data["questions"]:
        # The same retrieval answer_question uses: one query vector, merged and sorted across documents.
        found = answering._retrieve(doc_ids, q["question"], WIDE_K, model, index_root)
        hits = [{"document": doc_id, "page": r.chunk.page_number, "score": round(float(r.score), 4)}
                for doc_id, r in found]
        rows.append({"id": q["id"], "category": q["category"], "question": q["question"], "hits": hits,
                     **retrieval_metrics(hits, q["expected_sources"], k, threshold)})
    return rows


def _mean(values: list) -> float | None:
    values = [float(v) for v in values if v is not None]
    return round(statistics.fmean(values), 3) if values else None


def summarize_retrieval(rows: list[dict]) -> dict:
    summary = {}
    for category in (*CATEGORIES, "answerable", "should_refuse", "all"):
        group = [r for r in rows if category == "all" or r["category"] == category
                 or (category == "answerable" and r["category"] not in REFUSE_CATEGORIES)
                 or (category == "should_refuse" and r["category"] in REFUSE_CATEGORIES)]
        if not group:
            continue
        summary[category] = {
            "n": len(group),
            "hit_at_k": _mean([r["hit_at_k"] for r in group]),
            "recall_at_k": _mean([r["recall_at_k"] for r in group]),
            "mrr": _mean([r["reciprocal_rank"] for r in group]),
            "refusal_correct": _mean([r["refusal_correct"] for r in group]),
            "refused_by_threshold": _mean([r["refused_by_threshold"] for r in group]),
            "mean_top1_score": _mean([r["top1_score"] for r in group]),
        }
    return summary


def threshold_sweep(rows: list[dict], expected_by_id: dict, k: int) -> list[dict]:
    """How refusal correctness would change with other thresholds. Informational: the baseline stays."""
    out = []
    for t in SWEEP:
        results = [retrieval_metrics(r["hits"], expected_by_id[r["id"]], k, t) | {"category": r["category"]} for r in rows]
        ans = [m for m in results if m["category"] not in REFUSE_CATEGORIES]
        ref = [m for m in results if m["category"] in REFUSE_CATEGORIES]
        out.append({"threshold": t,
                    "answerable_kept": _mean([m["refusal_correct"] for m in ans]),
                    "should_refuse_refused": _mean([m["refusal_correct"] for m in ref]),
                    "no_evidence_refused": _mean([m["refusal_correct"] for m in results if m["category"] == "no_evidence"]),
                    "unrelated_refused": _mean([m["refusal_correct"] for m in results if m["category"] == "unrelated"])})
    return out


# ---------------------------------------------------------------- generation stage

_SOURCE = re.compile(r"<<<SOURCE (S\d+) \|[^\n]*>>>\n(.*?)\n<<<END SOURCE \1>>>", re.DOTALL)


class MockLLM:
    """Fake LLM (same idea as EchoLLM in scripts/rag_mock_server.py): quotes the first
    sentence of the first prompt source and cites it. Tests pipeline logic, not answers."""

    def generate(self, messages, max_tokens=None, temperature=None):
        match = _SOURCE.search(messages[-1]["content"])
        if not match:
            return LLMReply(text=answering.REFUSAL_TEXT, finish_reason="stop")
        label, text = match.groups()
        sentence = re.split(r"(?<=[.!?])\s", text.strip(), maxsplit=1)[0]
        return LLMReply(text=f"{sentence} [{label}]", finish_reason="stop", seconds=0.0)


def generation_metrics(answer: answering.RAGAnswer, q: dict, score_answers: bool = True) -> dict:
    """score_answers=False (mock LLM): answer-quality fields stay None, because a fake answer says nothing."""
    expected = {_key(e) for e in q["expected_sources"]}
    cited = {(c.document_id, c.page_number) for c in answer.citations}
    keywords = [kw.lower() for kw in q.get("expected_keywords", [])]
    text = answer.answer.lower()
    should_refuse = q["category"] in REFUSE_CATEGORIES
    return {
        "refused": answer.refused,
        "refusal_reason": answer.refusal_reason,
        "refusal_correct": answer.refused == should_refuse,
        "llm_called": answer.llm_called,
        "citation_count": len(answer.citations),
        "invalid_citation_count": len(answer.invalid_citations),
        # A citation pointing at an expected page. A reference check only: it never proves support.
        "cites_expected_source": bool(cited & expected) if expected and not answer.refused else None,
        "keyword_coverage": (sum(kw in text for kw in keywords) / len(keywords)
                             if score_answers and keywords and not answer.refused else None),
        "truncated": answer.truncated,
        "llm_seconds": answer.llm_reply.seconds if answer.llm_reply else None,
        "answer": answer.answer,
    }


def cpu_package_temp() -> float | None:
    """Read the CPU package temperature in °C (x86_pkg_temp), or None if unavailable."""
    for zone in Path("/sys/class/thermal").glob("thermal_zone*"):
        try:
            if (zone / "type").read_text().strip() == "x86_pkg_temp":
                return int((zone / "temp").read_text()) / 1000
        except (OSError, ValueError):
            continue
    return None


GUARD_ENV = "UNINEST_THERMAL_GUARD"  # set only by scripts/rag_eval_guarded.py (the guard's process group)
STOP_ERRORS = {"llm_unavailable", "llm_config_error"}  # the server is gone or misconfigured: stop, don't keep failing


def select_questions(questions: list[dict], per_category: int | None = None, limit: int | None = None) -> list[dict]:
    """The first `per_category` questions of every category (dataset order), then the first `limit` of those."""
    if per_category is not None:
        counts: dict[str, int] = {}
        picked = []
        for q in questions:
            if counts.get(q["category"], 0) < per_category:
                picked.append(q)
                counts[q["category"]] = counts.get(q["category"], 0) + 1
        questions = picked
    return list(questions)[:limit]


def wait_until_cool(limit_c: float, timeout_s: float, poll_s: float = 5.0) -> float | None:
    """Wait until the CPU package is below `limit_c`. Returns the temperature, or None on timeout/unreadable."""
    start = time.monotonic()
    while True:
        temp = cpu_package_temp()
        if temp is None:
            return None
        if temp < limit_c:
            return temp
        if time.monotonic() - start >= timeout_s:
            return None
        time.sleep(poll_s)


def run_generation(data: dict, llm: Any, index_root: Path, model: Any | None = None, limit: int | None = None,
                   max_start_temp: float | None = None, pause_s: float = 0.0, score_answers: bool = True,
                   questions: list[dict] | None = None, cool_timeout_s: float = 1800.0,
                   on_row: Callable[[list[dict]], None] | None = None) -> list[dict]:
    """Answer each question. With `max_start_temp`, every question starts only below that CPU temperature
    (waiting up to `cool_timeout_s`); otherwise the run stops. LLM errors are recorded per question;
    `llm_unavailable`/`llm_config_error` stop the run. `on_row(rows)` is called after every question."""
    doc_ids = [d["id"] for d in data["documents"]]
    rows: list[dict] = []
    for q in (data["questions"] if questions is None else questions)[:limit]:
        temp = None
        if max_start_temp is not None:
            temp = wait_until_cool(max_start_temp, cool_timeout_s)
            if temp is None:
                print(f"STOP: CPU package not below {max_start_temp} °C within {cool_timeout_s:.0f} s (or unreadable)",
                      file=sys.stderr)
                break
        row = {"id": q["id"], "category": q["category"], "start_temp_c": temp, "error": None}
        try:
            answer = answering.answer_question(doc_ids, q["question"], llm, model=model, index_root=index_root)
            row.update(generation_metrics(answer, q, score_answers))
        except LLMError as exc:
            row["error"] = getattr(exc, "code", "llm_error")
        rows.append(row)
        if on_row:
            on_row(rows)
        if row["error"] in STOP_ERRORS:
            print(f"STOP: {row['error']} at {q['id']}", file=sys.stderr)
            break
        if pause_s:
            time.sleep(pause_s)
    return rows


def summarize_generation(rows: list[dict]) -> dict:
    """Rates are over completed questions (no error); errors and timeouts are counted separately.

    answerable_correct = answered (not refused), cites an expected page, no unknown labels. It is a
    reference check, not proof that the answer is right (citations never prove support).
    """
    summary = {}
    for category in (*CATEGORIES, "answerable", "should_refuse", "all"):
        group = [r for r in rows if category in ("all", r["category"])
                 or (category == "answerable" and r["category"] not in REFUSE_CATEGORIES)
                 or (category == "should_refuse" and r["category"] in REFUSE_CATEGORIES)]
        if not group:
            continue
        done = [r for r in group if r["error"] is None]
        answered = [r for r in done if not r["refused"]]
        summary[category] = {
            "n": len(group),
            "completed": len(done),
            "errors": len(group) - len(done),
            "timeouts": sum(r["error"] == "llm_timeout" for r in group),
            "refusal_correct": _mean([r["refusal_correct"] for r in done]),
            "answerable_correct": _mean([not r["refused"] and bool(r["cites_expected_source"]) and r["invalid_citation_count"] == 0
                                         for r in done if r["category"] not in REFUSE_CATEGORIES]),
            "citation_valid": _mean([r["invalid_citation_count"] == 0 for r in answered]),
            "llm_called": _mean([r["llm_called"] for r in done]),
            "cites_expected_source": _mean([r["cites_expected_source"] for r in done]),
            "invalid_citations": sum(r["invalid_citation_count"] for r in done),
            "keyword_coverage": _mean([r["keyword_coverage"] for r in done]),
        }
    return summary


def write_results(path: Path, results: dict) -> None:
    """Write atomically, so a thermal abort mid-run leaves the last complete file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(results, indent=2), encoding="utf-8")
    os.replace(tmp, path)


# ---------------------------------------------------------------- report

def _table(summary: dict, columns: list[str]) -> str:
    lines = ["| group | " + " | ".join(columns) + " |", "|---" * (len(columns) + 1) + "|"]
    for name, values in summary.items():
        lines.append(f"| {name} | " + " | ".join("–" if values.get(c) is None else str(values[c]) for c in columns) + " |")
    return "\n".join(lines)


GENERATION_COLUMNS = ["n", "completed", "errors", "timeouts", "refusal_correct", "answerable_correct", "citation_valid",
                      "cites_expected_source", "invalid_citations", "keyword_coverage"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="UniNest RAG evaluation (see module docstring).")
    parser.add_argument("--llm", choices=["none", "mock", "real"], default="none")
    parser.add_argument("--per-category", type=int, help="generation: only the first N questions of each category")
    parser.add_argument("--limit", type=int, help="generation: only the first N selected questions")
    parser.add_argument("--max-start-temp", type=float, default=65.0, help="real LLM: CPU must be below this before each question")
    parser.add_argument("--cool-timeout", type=float, default=1800.0, help="real LLM: max seconds to wait for that; then stop")
    parser.add_argument("--pause", type=float, default=20.0, help="real LLM: minimum seconds between questions")
    parser.add_argument("--out", type=Path, help="write full JSON results here (rewritten after every real-LLM question)")
    args = parser.parse_args(argv)

    if args.llm == "real":
        # Checked before loading anything: real inference only inside the thermal guard's process group.
        if os.environ.get(GUARD_ENV) != "1":
            print("Refusing --llm real outside the thermal guard. Use: python3 scripts/rag_eval_guarded.py <out_dir>",
                  file=sys.stderr)
            return 2
        if args.out is None:
            print("--llm real needs --out, so results survive a thermal abort.", file=sys.stderr)
            return 2

    data = load_dataset()
    k, threshold = config.RAG_TOP_K, config.RAG_MIN_SCORE
    selected = select_questions(data["questions"], args.per_category, args.limit)
    meta = {"dataset_sha256": hashlib.sha256(DATASET.read_bytes()).hexdigest(), "embedding_model": config.EMBEDDING_MODEL_NAME,
            "system_prompt_sha256": hashlib.sha256(SYSTEM_PROMPT.encode()).hexdigest(),
            "top_k": k, "min_score": threshold, "chunk_size": config.CHUNK_SIZE, "chunk_overlap": config.CHUNK_OVERLAP,
            "llm_url": config.LLM_URL, "llm_max_tokens": config.LLM_MAX_TOKENS, "llm_temperature": config.LLM_TEMPERATURE,
            "llm_timeout_s": config.LLM_TIMEOUT_S, "questions": len(data["questions"]), "documents": len(data["documents"]),
            "generation_questions": [q["id"] for q in selected] if args.llm != "none" else []}
    print("# UniNest RAG evaluation\n\n" + json.dumps(meta, indent=2))

    with tempfile.TemporaryDirectory(prefix="uninest-eval-") as tmp:
        index_root = Path(tmp)
        build_indexes(data, index_root)
        rows = run_retrieval(data, index_root, k=k, threshold=threshold)
        expected_by_id = {q["id"]: q["expected_sources"] for q in data["questions"]}
        results = {"meta": meta, "retrieval": {"summary": summarize_retrieval(rows), "rows": rows,
                                               "sweep": threshold_sweep(rows, expected_by_id, k)}}
        print(f"\n## Retrieval (real {config.EMBEDDING_MODEL_NAME}, top_k={k}, min_score={threshold}; no LLM)\n")
        print(_table(results["retrieval"]["summary"], ["n", "hit_at_k", "recall_at_k", "mrr", "refusal_correct", "mean_top1_score"]))
        print("\n### Per question (score of best expected page / top-1 score)\n")
        for r in rows:
            print(f"- {r['id']:4} {r['category']:15} top1={r['top1_score']:.3f} expected={r['best_expected_score']} "
                  f"rank={r['rank_first_expected']} refused={r['refused_by_threshold']} correct={r['refusal_correct']}")
        print("\n### Threshold sweep (informational; the baseline stays " + str(threshold) + ")\n")
        print(_table({str(s["threshold"]): s for s in results["retrieval"]["sweep"]},
                     ["answerable_kept", "should_refuse_refused", "no_evidence_refused", "unrelated_refused"]))

        if args.llm != "none":
            if args.llm == "mock":
                llm, temp_limit, pause = MockLLM(), None, 0.0
                label = "MOCK LLM: pipeline logic only, NOT real-model results"
            else:
                from app.rag.llm_client import LlamaServerClient
                llm, temp_limit, pause = LlamaServerClient(), args.max_start_temp, args.pause
                label = f"REAL LLM at {config.LLM_URL}"
            results["generation"] = {"llm": args.llm, "label": label, "complete": False, "summary": {}, "rows": []}

            def save(gen_rows: list[dict]) -> None:
                results["generation"].update(summary=summarize_generation(gen_rows), rows=gen_rows)
                if args.out and args.llm == "real":
                    write_results(args.out, results)

            gen = run_generation(data, llm, index_root, questions=selected, max_start_temp=temp_limit, pause_s=pause,
                                 score_answers=args.llm == "real", cool_timeout_s=args.cool_timeout, on_row=save)
            save(gen)
            results["generation"]["complete"] = len(gen) == len(selected) and not any(r["error"] in STOP_ERRORS for r in gen)
            print(f"\n## Generation ({label}; {len(gen)}/{len(selected)} questions"
                  f"{'' if results['generation']['complete'] else ', STOPPED EARLY'})\n")
            print(_table(results["generation"]["summary"], GENERATION_COLUMNS))

    if args.out:
        write_results(args.out, results)
        print(f"\nFull results: {args.out}")
    return 0 if args.llm == "none" or results["generation"]["complete"] else 1


if __name__ == "__main__":
    sys.exit(main())
