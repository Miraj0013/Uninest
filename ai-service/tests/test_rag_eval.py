"""Tests for the RAG evaluation framework (evaluation/rag_eval.py), using the fake WordModel embedder."""

import copy
import json

import pytest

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
        assert rag_eval.run_generation(data, MustNotBeCalled(), tmp_path, model=model, max_start_temp=65.0) == []
