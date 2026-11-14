"""Tests for the RAG evaluation framework (evaluation/rag_eval.py), using the fake WordModel embedder."""

import copy
import json
import os

import pytest

from app import config
from app.rag.llm_client import FakeLLM, LLMTimeoutError, LLMUnavailableError
from evaluation import rag_eval
from tests.test_rag_answering import WordModel


@pytest.fixture(scope="module")
def data():
    return rag_eval.load_dataset()


def test_dataset_has_every_category_and_a_canary(data):
    counts = {c: sum(q["category"] == c for q in data["questions"]) for c in rag_eval.CATEGORIES}
    assert all(n >= 5 for n in counts.values()), counts
    assert data["canary"].startswith("UNINEST-RAG-EVAL-CANARY-")
    # Keep every evaluation text in this one file: the canary marks it for leakage checks.
    assert data["canary"] in rag_eval.DATASET.read_text()


@pytest.mark.parametrize("break_it, message", [
    (lambda d: d["questions"][0]["expected_sources"].__setitem__(0, {"document": "eval-trees", "page": 9}), "unknown source"),
    (lambda d: d["questions"][-1]["expected_sources"].append({"document": "eval-trees", "page": 1}), "no expected sources"),
    (lambda d: next(q for q in d["questions"] if q["category"] == "multi_document")
        .__setitem__("expected_sources", [{"document": "eval-trees", "page": 1}, {"document": "eval-trees", "page": 2}]), r"2\+ documents"),
    (lambda d: d["questions"].append(dict(d["questions"][0])), "bad question"),
    (lambda d: d["documents"][0]["pages"].__setitem__(0, "x" * 5000), "longer than one chunk"),
])
def test_validate_dataset_rejects_mistakes(data, break_it, message):
    broken = copy.deepcopy(data)
    break_it(broken)
    with pytest.raises(ValueError, match=message):
        rag_eval.validate_dataset(broken)


def test_retrieval_metrics_answerable():
    hits = [{"document": "a", "page": 2, "score": 0.5}, {"document": "b", "page": 1, "score": 0.4},
            {"document": "a", "page": 1, "score": 0.25}, {"document": "c", "page": 1, "score": 0.2}]
    expected = [{"document": "b", "page": 1}, {"document": "c", "page": 1}]
    m = rag_eval.retrieval_metrics(hits, expected, k=3, threshold=0.3)
    assert m["hit_at_k"] is True and m["recall_at_k"] == 0.5
    assert m["rank_first_expected"] == 2 and m["reciprocal_rank"] == 0.5
    assert m["best_expected_score"] == 0.4 and m["evidence_count"] == 2
    assert m["refusal_correct"] is True  # answered, with an expected page as evidence
    # Above the threshold only a wrong page would remain: that is not a correct answer path.
    assert rag_eval.retrieval_metrics(hits, expected, k=3, threshold=0.45)["refusal_correct"] is False


def test_retrieval_metrics_should_refuse():
    hits = [{"document": "a", "page": 1, "score": 0.29}]
    m = rag_eval.retrieval_metrics(hits, [], k=3, threshold=0.3)
    assert m["refused_by_threshold"] is True and m["refusal_correct"] is True
    assert m["hit_at_k"] is None and m["reciprocal_rank"] is None
    assert rag_eval.retrieval_metrics(hits, [], k=3, threshold=0.2)["refusal_correct"] is False


def test_pipeline_end_to_end_with_fake_embedder_and_mock_llm(tmp_path, data):
    model = WordModel()
    rag_eval.build_indexes(data, tmp_path, model=model)
    rows = rag_eval.run_retrieval(data, tmp_path, model=model)
    assert [r["id"] for r in rows] == [q["id"] for q in data["questions"]]
    assert all(len(r["hits"]) == rag_eval.WIDE_K for r in rows)
    assert all(r["hits"] == sorted(r["hits"], key=lambda h: -h["score"]) for r in rows)
    summary = rag_eval.summarize_retrieval(rows)
    assert summary["all"]["n"] == len(data["questions"]) and summary["should_refuse"]["hit_at_k"] is None
    expected_by_id = {q["id"]: q["expected_sources"] for q in data["questions"]}
    sweep = rag_eval.threshold_sweep(rows, expected_by_id, k=3)
    refused = [s["should_refuse_refused"] for s in sweep]
    assert refused == sorted(refused)  # a higher threshold never refuses fewer questions

    gen = rag_eval.run_generation(data, rag_eval.MockLLM(), tmp_path, model=model, score_answers=False)
    for row in gen:
        if row["refused"] and not row["llm_called"]:
            assert row["refusal_reason"] == "no_relevant_sources"
        else:
            assert row["citation_count"] == 1 and row["invalid_citation_count"] == 0  # the mock always cites S1
    assert all(row["keyword_coverage"] is None for row in gen)  # fake answers are never scored
    json.dumps(gen)  # results must be serializable for --out


def test_real_llm_runs_stop_when_the_cpu_is_hot(tmp_path, data, monkeypatch):
    class MustNotBeCalled:
        def generate(self, *a, **k):
            raise AssertionError("LLM called although the CPU was too hot")

    model = WordModel()
    rag_eval.build_indexes(data, tmp_path, model=model)
    for temp in (90.0, 65.0, None):  # too hot, exactly at the limit, unreadable
        monkeypatch.setattr(rag_eval, "cpu_package_temp", lambda temp=temp: temp)
        assert rag_eval.run_generation(data, MustNotBeCalled(), tmp_path, model=model, max_start_temp=65.0,
                                       cool_timeout_s=0) == []


# --- 9h: real-run readiness (no inference; fake LLMs and patched temperatures) ----------------

def test_smoke_selection_takes_one_question_per_category(data):
    picked = rag_eval.select_questions(data["questions"], per_category=1)
    assert [q["id"] for q in picked] == ["s01", "m01", "d01", "n01", "u01"]
    assert len(rag_eval.select_questions(data["questions"])) == 32
    assert [q["id"] for q in rag_eval.select_questions(data["questions"], per_category=1, limit=2)] == ["s01", "m01"]


def test_wait_until_cool_waits_then_returns_or_times_out(monkeypatch):
    temps = iter([80.0, 70.0, 60.0])
    monkeypatch.setattr(rag_eval, "cpu_package_temp", lambda: next(temps))
    monkeypatch.setattr(rag_eval.time, "sleep", lambda s: None)
    assert rag_eval.wait_until_cool(65.0, timeout_s=3600) == 60.0

    clock = iter([0.0, 10.0, 2000.0])
    monkeypatch.setattr(rag_eval, "cpu_package_temp", lambda: 90.0)
    monkeypatch.setattr(rag_eval.time, "monotonic", lambda: next(clock))
    assert rag_eval.wait_until_cool(65.0, timeout_s=1800) is None


@pytest.fixture
def indexed_eval(tmp_path, data, monkeypatch):
    model = WordModel()
    rag_eval.build_indexes(data, tmp_path, model=model)
    monkeypatch.setattr(config, "RAG_MIN_SCORE", 0.0)  # every question reaches the (fake) LLM
    return tmp_path, model


def test_llm_timeouts_are_recorded_and_the_run_continues(data, indexed_eval):
    index_root, model = indexed_eval
    questions = rag_eval.select_questions(data["questions"], per_category=1)
    seen = []
    rows = rag_eval.run_generation(data, FakeLLM(error=LLMTimeoutError("slow")), index_root, model=model,
                                   questions=questions, on_row=lambda r: seen.append(len(r)))
    assert [r["error"] for r in rows] == ["llm_timeout"] * 5 and seen == [1, 2, 3, 4, 5]
    summary = rag_eval.summarize_generation(rows)["all"]
    assert (summary["n"], summary["completed"], summary["errors"], summary["timeouts"]) == (5, 0, 5, 5)
    assert summary["refusal_correct"] is None  # no rates from failed questions


def test_unavailable_llm_stops_the_run(data, indexed_eval):
    index_root, model = indexed_eval
    rows = rag_eval.run_generation(data, FakeLLM(error=LLMUnavailableError("down")), index_root, model=model)
    assert [r["error"] for r in rows] == ["llm_unavailable"]


def test_generation_summary_separates_the_headline_numbers():
    def row(category, refused, cites=None, invalid=0, error=None):
        return {"category": category, "error": error, "refused": refused, "llm_called": True, "invalid_citation_count": invalid,
                "cites_expected_source": cites, "keyword_coverage": None,
                "refusal_correct": refused == (category in rag_eval.REFUSE_CATEGORIES)}
    rows = [row("single", False, cites=True), row("single", False, cites=False), row("single", False, cites=True, invalid=1),
            row("single", True), row("no_evidence", True), row("no_evidence", False), row("unrelated", True),
            row("single", None, error="llm_timeout"), row("unrelated", None, error="llm_bad_response")]
    s = rag_eval.summarize_generation(rows)
    assert s["answerable"]["answerable_correct"] == 0.25  # 1 of 4 completed: answered + expected page + no unknown label
    assert s["no_evidence"]["refusal_correct"] == 0.5 and s["unrelated"]["refusal_correct"] == 1.0
    assert s["all"]["citation_valid"] == 0.75  # answered replies (4) without unknown labels (3)
    assert (s["all"]["errors"], s["all"]["timeouts"], s["all"]["completed"]) == (2, 1, 7)


def test_results_are_written_atomically(tmp_path):
    path = tmp_path / "run" / "results.json"
    rag_eval.write_results(path, {"a": 1})
    rag_eval.write_results(path, {"a": 2})
    assert json.loads(path.read_text()) == {"a": 2} and [p.name for p in path.parent.iterdir()] == ["results.json"]


def test_real_mode_refuses_outside_the_guard_and_without_out(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(rag_eval, "load_dataset", lambda: pytest.fail("must refuse before loading anything"))
    monkeypatch.delenv(rag_eval.GUARD_ENV, raising=False)
    assert rag_eval.main(["--llm", "real", "--out", str(tmp_path / "r.json")]) == 2
    assert "outside the thermal guard" in capsys.readouterr().err
    monkeypatch.setenv(rag_eval.GUARD_ENV, "1")
    assert rag_eval.main(["--llm", "real"]) == 2
    assert "needs --out" in capsys.readouterr().err
    assert os.environ[rag_eval.GUARD_ENV] == "1"


def test_main_mock_run_end_to_end_with_fake_embedder(monkeypatch, tmp_path, capsys):
    from app.embeddings import embedder
    monkeypatch.setattr(embedder, "_load_model", lambda *a, **k: WordModel())
    embedder.clear_model_cache()
    out = tmp_path / "results.json"
    try:
        assert rag_eval.main(["--llm", "mock", "--per-category", "1", "--out", str(out)]) == 0
    finally:
        embedder.clear_model_cache()
    results = json.loads(out.read_text())
    assert results["meta"]["generation_questions"] == ["s01", "m01", "d01", "n01", "u01"]
    assert results["generation"]["complete"] is True and len(results["generation"]["rows"]) == 5
    assert "NOT real-model results" in results["generation"]["label"]
    assert len(results["meta"]["system_prompt_sha256"]) == 64
