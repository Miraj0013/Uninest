"""RAG answering tests: fake embeddings + FakeLLM only (no real model, no real inference)."""

import re
import zlib

import numpy as np
import pytest

from app import config
from app.rag.answering import (
    MODEL_REFUSED,
    NO_CITATIONS,
    NO_RELEVANT_SOURCES,
    ONLY_INVALID_CITATIONS,
    AnswerError,
    answer_question,
)
from app.rag.indexing import DocumentNotIndexedError, InvalidDocumentIdError, index_document
from app.rag.llm_client import FakeLLM, LLMReply, LLMTimeoutError, LLMUnavailableError
from app.rag.prompt import CONFLICT_PREFIX, INCONSISTENCY_PREFIX, PARTIAL_PREFIX, REFUSAL_TEXT, SYSTEM_PROMPT, PromptError
from app.search.vector_store import VectorStoreError
from tests.pdf_factory import make_pdf

BIO = ["Mitosis produces two identical daughter cells.", "Meiosis produces four genetically different gametes.",
       "Photosynthesis happens inside chloroplasts."]
CHEM = ["Covalent bonds share electron pairs.", "Ionic bonds transfer electrons between atoms."]


class WordModel:
    """Fake embedder: bag of words hashed into 384 bins, so shared words mean higher cosine scores."""

    def __init__(self):
        self.encoded: list[list[str]] = []

    def encode(self, sentences, batch_size, convert_to_numpy, normalize_embeddings, show_progress_bar):
        self.encoded.append(list(sentences))
        rows = np.zeros((len(sentences), 384))
        for i, text in enumerate(sentences):
            for word in re.findall(r"[a-z]+", text.lower()):
                rows[i, zlib.crc32(word.encode()) % 384] += 1.0
            if not rows[i].any():
                rows[i, 0] = 1.0
        return rows


def cosine(a: str, b: str) -> float:
    m = WordModel()
    va, vb = m.encode([a, b], 32, True, False, False)
    return float(va @ vb / np.linalg.norm(va) / np.linalg.norm(vb))


@pytest.fixture
def model():
    return WordModel()


@pytest.fixture
def indexed(tmp_path, model):
    index_document("bio", "biology.pdf", make_pdf(BIO), model=model, index_root=tmp_path)
    index_document("chem", "chemistry.pdf", make_pdf(CHEM), model=model, index_root=tmp_path)
    model.encoded.clear()
    return tmp_path


def ask(indexed, model, llm, question="What does meiosis produce in gametes?", docs=("bio",), **kw):
    return answer_question(list(docs), question, llm, model=model, index_root=indexed, **kw)


# --- single document --------------------------------------------------------------

def test_single_document_answer_with_valid_citation(indexed, model):
    llm = FakeLLM(replies=["Meiosis produces four genetically different gametes [S1]."])

    result = ask(indexed, model, llm)

    assert (result.refused, result.refusal_reason) == (False, None)
    assert result.answer == "Meiosis produces four genetically different gametes [S1]."
    assert [(c.label, c.document_id, c.filename, c.page_number, c.chunk_id) for c in result.citations] == [
        ("S1", "bio", "biology.pdf", 2, "bio:biology.pdf#p2-c0")]
    assert result.invalid_citations == []
    assert result.llm_called and len(llm.calls) == 1
    assert result.support_verified is False  # references checked, factual support is not
    prompt = llm.calls[0]["messages"][1]["content"]
    assert "<<<SOURCE S1 | file: biology.pdf | page 2>>>" in prompt and "Meiosis produces four" in prompt


def test_retrieved_sources_keep_full_metadata_and_labels(indexed, model):
    result = ask(indexed, model, FakeLLM(replies=["Answer [S1]."]))

    top = result.retrieved[0]
    assert (top.rank, top.document_id, top.chunk_id, top.filename, top.page_number, top.chunk_index) == (
        1, "bio", "bio:biology.pdf#p2-c0", "biology.pdf", 2, 0)
    assert top.text == BIO[1] and top.label == "S1" and top.above_min_score
    assert top.score == pytest.approx(cosine("What does meiosis produce in gametes?", BIO[1]), abs=1e-5)
    assert [s.rank for s in result.retrieved] == list(range(1, len(result.retrieved) + 1))


def test_question_is_embedded_once(indexed, model):
    ask(indexed, model, FakeLLM(replies=["x [S1]"]), docs=("bio", "chem"))

    assert model.encoded == [["What does meiosis produce in gametes?"]]


# --- several documents --------------------------------------------------------------

MULTI_QUESTION = "Which bonds share electron pairs and how does meiosis produce gametes?"
MULTI_REPLY = "Covalent bonds share electron pairs [S1]; meiosis makes gametes [S2]."


def test_multi_document_results_are_merged_by_score(indexed, model, monkeypatch):
    # The biology chunk scores ~0.25 here, below the default 0.30, so lower the threshold
    # to let one chunk from each document reach the prompt.
    monkeypatch.setattr(config, "RAG_MIN_SCORE", 0.2)
    llm = FakeLLM(replies=[MULTI_REPLY])

    result = ask(indexed, model, llm, question=MULTI_QUESTION, docs=("bio", "chem"), top_k=3)

    expected = sorted(((cosine(MULTI_QUESTION, t), "bio" if t in BIO else "chem", t) for t in BIO + CHEM),
                      reverse=True)[:3]
    assert [(s.document_id, s.text) for s in result.retrieved] == [(d, t) for _, d, t in expected]
    assert [s.document_id for s in result.retrieved] == ["chem", "bio", "chem"]  # interleaved across documents
    assert [s.score for s in result.retrieved] == sorted((s.score for s in result.retrieved), reverse=True)
    assert len(result.retrieved) == 3  # top_k applies to the merged list, not per document
    assert {c.document_id for c in result.citations} == {"chem", "bio"}
    by_label = {c.label: c for c in result.citations}
    assert (by_label["S1"].document_id, by_label["S1"].filename, by_label["S1"].page_number) == ("chem", "chemistry.pdf", 1)
    assert (by_label["S2"].document_id, by_label["S2"].page_number) == ("bio", 2)


def test_chunk_below_min_score_is_not_citable(indexed, model):
    # Default threshold 0.30: the biology chunk (~0.25) is retrieved but kept out of the prompt,
    # so the model's [S2] refers to nothing it was shown and is reported as invalid.
    result = ask(indexed, model, FakeLLM(replies=[MULTI_REPLY]), question=MULTI_QUESTION, docs=("bio", "chem"),
                 top_k=3)

    bio = next(s for s in result.retrieved if s.document_id == "bio")
    assert bio.rank == 2 and bio.above_min_score is False and bio.label is None
    assert [c.label for c in result.citations] == ["S1"] and result.invalid_citations == ["S2"]
    assert result.refused is False  # one valid reference remains


def test_citation_labels_follow_the_merged_ranking(indexed, model):
    result = ask(indexed, model, FakeLLM(replies=["x [S1]"]), question="covalent bonds share electron pairs meiosis",
                 docs=("bio", "chem"), top_k=3)

    labelled = [s for s in result.retrieved if s.label]
    assert [s.label for s in labelled] == [f"S{i}" for i in range(1, len(labelled) + 1)]


def test_duplicate_document_ids_are_searched_once(indexed, model):
    result = ask(indexed, model, FakeLLM(replies=["x [S1]"]), docs=("bio", "bio", "bio"))

    assert len({s.chunk_id for s in result.retrieved}) == len(result.retrieved)


def test_equal_scores_are_ranked_by_chunk_id(tmp_path, model):
    for doc in ("doc-b", "doc-a"):  # identical content -> identical scores
        index_document(doc, "same.pdf", make_pdf(BIO), model=model, index_root=tmp_path)

    result = answer_question(["doc-b", "doc-a"], "meiosis produces gametes", FakeLLM(replies=["x [S1]"]),
                             model=model, index_root=tmp_path, top_k=2)

    assert [s.chunk_id for s in result.retrieved] == ["doc-a:same.pdf#p2-c0", "doc-b:same.pdf#p2-c0"]


def test_answers_are_deterministic(indexed, model):
    runs = [ask(indexed, model, FakeLLM(replies=["Answer [S1]."]), docs=("chem", "bio")) for _ in range(3)]

    assert runs[0] == runs[1] == runs[2]


# --- citations ----------------------------------------------------------------------

def test_invented_citation_only_is_refused_and_reported(indexed, model):
    result = ask(indexed, model, FakeLLM(replies=["Meiosis produces gametes [S7]."]))

    assert (result.refused, result.refusal_reason) == (True, ONLY_INVALID_CITATIONS)
    assert result.answer == REFUSAL_TEXT
    assert result.invalid_citations == ["S7"]
    assert result.citations == []
    assert result.raw_llm_text == "Meiosis produces gametes [S7]."  # kept for transparency


def test_mixed_valid_and_invented_citations_keep_answer_and_report_invalid(indexed, model):
    text = "Meiosis produces gametes [S1]. It happens on Mars [S9]."
    result = ask(indexed, model, FakeLLM(replies=[text]))

    assert result.refused is False and result.answer == text  # text is not silently edited
    assert [c.label for c in result.citations] == ["S1"]
    assert result.invalid_citations == ["S9"]


def test_missing_citations_are_refused(indexed, model):
    result = ask(indexed, model, FakeLLM(replies=["Meiosis produces gametes."]))

    assert (result.refused, result.refusal_reason, result.answer) == (True, NO_CITATIONS, REFUSAL_TEXT)
    assert result.citations == [] and result.invalid_citations == []


@pytest.mark.parametrize("text", [REFUSAL_TEXT, f"  {REFUSAL_TEXT}\n", f'"{REFUSAL_TEXT}"',
                                  REFUSAL_TEXT.rstrip(".").upper()])
def test_model_refusal_is_recognized(indexed, model, text):
    result = ask(indexed, model, FakeLLM(replies=[text]))

    assert (result.refused, result.refusal_reason, result.answer) == (True, MODEL_REFUSED, REFUSAL_TEXT)
    assert result.citations == [] and result.llm_called


def test_truncated_model_output_is_flagged(indexed, model):
    class LengthLLM(FakeLLM):
        def generate(self, messages, max_tokens=None, temperature=None):
            super().generate(messages, max_tokens, temperature)
            return LLMReply(text="Meiosis produces [S1] four", finish_reason="length")

    result = ask(indexed, model, LengthLLM())

    assert result.truncated is True and result.refused is False


# --- evidence threshold -------------------------------------------------------------

def test_low_scores_refuse_without_calling_the_llm(indexed, model):
    llm = FakeLLM()

    result = ask(indexed, model, llm, question="Who won the football world cup in 1998?", docs=("bio", "chem"))

    assert (result.refused, result.refusal_reason, result.answer) == (True, NO_RELEVANT_SOURCES, REFUSAL_TEXT)
    assert llm.calls == [] and result.llm_called is False
    assert result.retrieved and all(not s.above_min_score and s.label is None for s in result.retrieved)


def test_min_score_is_configurable(indexed, model, monkeypatch):
    question = "What does meiosis produce in gametes?"
    best = cosine(question, BIO[1])

    monkeypatch.setattr(config, "RAG_MIN_SCORE", best + 0.01)
    strict = FakeLLM()
    assert ask(indexed, model, strict).refusal_reason == NO_RELEVANT_SOURCES and strict.calls == []

    monkeypatch.setattr(config, "RAG_MIN_SCORE", best - 0.01)
    relaxed = FakeLLM(replies=["x [S1]"])
    assert ask(indexed, model, relaxed).refused is False and len(relaxed.calls) == 1


def test_only_chunks_above_min_score_reach_the_prompt(indexed, model, monkeypatch):
    question = "What does meiosis produce in gametes?"
    monkeypatch.setattr(config, "RAG_MIN_SCORE", cosine(question, BIO[1]) - 0.01)  # only the best chunk passes
    llm = FakeLLM(replies=["x [S1]"])

    result = ask(indexed, model, llm, question=question, top_k=3)

    prompt = llm.calls[0]["messages"][1]["content"]
    assert prompt.count("<<<SOURCE") == 1 and BIO[1] in prompt
    assert [s.label for s in result.retrieved] == ["S1"] + [None] * (len(result.retrieved) - 1)


# --- top_k --------------------------------------------------------------------------

def test_top_k_defaults_to_config(indexed, model, monkeypatch):
    monkeypatch.setattr(config, "RAG_TOP_K", 2)

    assert len(ask(indexed, model, FakeLLM(replies=["x [S1]"]), docs=("bio", "chem")).retrieved) == 2


@pytest.mark.parametrize("bad", [0, -1, 1.5, True])
def test_invalid_top_k_is_rejected(indexed, model, bad):
    with pytest.raises(VectorStoreError, match="top_k"):
        ask(indexed, model, FakeLLM(), top_k=bad)


# --- errors -------------------------------------------------------------------------

def test_missing_document_raises(indexed, model):
    llm = FakeLLM()

    with pytest.raises(DocumentNotIndexedError, match="'nope'"):
        ask(indexed, model, llm, docs=("bio", "nope"))
    assert llm.calls == []


def test_invalid_document_id_raises(indexed, model):
    with pytest.raises(InvalidDocumentIdError):
        ask(indexed, model, FakeLLM(), docs=("../bio",))


@pytest.mark.parametrize("docs", [[], (), "bio"])
def test_document_ids_must_be_a_non_empty_list(indexed, model, docs):
    with pytest.raises(AnswerError):
        answer_question(docs, "question?", FakeLLM(), model=model, index_root=indexed)


@pytest.mark.parametrize("question", ["", "   "])
def test_bad_question_is_rejected_before_any_work(indexed, model, question):
    llm = FakeLLM()

    with pytest.raises(PromptError):
        ask(indexed, model, llm, question=question)
    assert model.encoded == [] and llm.calls == []


@pytest.mark.parametrize("error", [LLMTimeoutError("slow"), LLMUnavailableError("down")])
def test_llm_errors_are_raised_not_turned_into_refusals(indexed, model, error):
    with pytest.raises(type(error)):
        ask(indexed, model, FakeLLM(error=error))


def test_any_llm_client_object_can_be_used(indexed, model):
    class MinimalClient:  # satisfies the LLMClient protocol without inheriting anything
        def __init__(self):
            self.seen = None

        def generate(self, messages, max_tokens=None, temperature=None):
            self.seen = messages
            return LLMReply(text="Gametes [S1].")

    client = MinimalClient()

    assert ask(indexed, model, client).refused is False
    assert client.seen[0]["role"] == "system"


# --- 9f: partial, conflicting and refusal-like replies (FakeLLM; says nothing about a real model) ----

def test_the_llm_receives_the_evidence_rules(indexed, model):
    llm = FakeLLM(replies=["Meiosis produces four genetically different gametes [S1]."])
    ask(indexed, model, llm)
    assert llm.calls[0]["messages"][0]["content"] == SYSTEM_PROMPT


def test_partial_answer_with_citation_is_kept_unchanged(indexed, model):
    text = f"Meiosis produces four genetically different gametes [S1]. {PARTIAL_PREFIX} how long meiosis takes."
    result = ask(indexed, model, FakeLLM(replies=[text]))

    assert (result.refused, result.answer) == (False, text)
    assert [c.label for c in result.citations] == ["S1"]


def test_missing_part_statement_without_any_cited_fact_is_refused(indexed, model):
    result = ask(indexed, model, FakeLLM(replies=[f"{PARTIAL_PREFIX} how meiosis produces gametes."]))

    assert (result.refused, result.refusal_reason, result.answer) == (True, NO_CITATIONS, REFUSAL_TEXT)


def test_conflict_answer_keeps_both_citations(indexed, model, monkeypatch):
    monkeypatch.setattr(config, "RAG_MIN_SCORE", 0.2)  # let one chunk from each document reach the prompt
    text = f"{CONFLICT_PREFIX} One source says covalent bonds share electron pairs [S1]; another says meiosis makes gametes [S2]."
    result = ask(indexed, model, FakeLLM(replies=[text]), question=MULTI_QUESTION, docs=("bio", "chem"), top_k=3)

    assert (result.refused, result.answer) == (False, text)
    assert sorted(c.label for c in result.citations) == ["S1", "S2"]


def test_inconsistency_answer_with_citations_is_kept_unchanged(indexed, model):
    text = (f"{INCONSISTENCY_PREFIX} One passage says meiosis produces four gametes [S1]; "
            "another passage of the same file gives a different number [S1].")
    result = ask(indexed, model, FakeLLM(replies=[text]))

    assert (result.refused, result.answer) == (False, text)
    assert [c.label for c in result.citations] == ["S1"]


def test_inconsistency_statement_without_any_citation_is_refused(indexed, model):
    result = ask(indexed, model, FakeLLM(replies=[f"{INCONSISTENCY_PREFIX} The formula does not match the values."]))

    assert (result.refused, result.refusal_reason, result.answer) == (True, NO_CITATIONS, REFUSAL_TEXT)


def test_refusal_followed_by_uncited_outside_knowledge_is_still_refused(indexed, model):
    text = f"{REFUSAL_TEXT} However, meiosis usually takes several hours."
    result = ask(indexed, model, FakeLLM(replies=[text]))

    # 9g: recognised as the model's refusal (before 9g: refused as no_citations).
    assert (result.refused, result.refusal_reason, result.answer) == (True, MODEL_REFUSED, REFUSAL_TEXT)
    assert result.raw_llm_text == text  # kept for transparency, never shown as the answer


# --- 9g: response validation (FakeLLM; label checks only, never semantic support) ---------------

@pytest.mark.parametrize("text", [
    f"{REFUSAL_TEXT} However, meiosis produces four genetically different gametes [S1].",  # cited extra text
    f"{REFUSAL_TEXT.rstrip('.')}, but [S1] says meiosis produces gametes.",
    f"{REFUSAL_TEXT}\n\nMeiosis produces gametes [S1].",
    "I don’t know based on the provided documents. Meiosis produces gametes [S1].",  # curly apostrophe
    f'"{REFUSAL_TEXT}" Meiosis produces gametes [S1].',
])
def test_reply_starting_with_the_refusal_is_refused_even_with_citations(indexed, model, text):
    result = ask(indexed, model, FakeLLM(replies=[text]))

    assert (result.refused, result.refusal_reason, result.answer) == (True, MODEL_REFUSED, REFUSAL_TEXT)
    assert result.citations == [] and result.invalid_citations == []
    assert result.raw_llm_text == text


def test_curly_apostrophe_exact_refusal_is_model_refused(indexed, model):
    result = ask(indexed, model, FakeLLM(replies=["I don’t know based on the provided documents."]))
    assert (result.refused, result.refusal_reason) == (True, MODEL_REFUSED)


def test_refusal_words_glued_to_more_letters_are_not_a_refusal(indexed, model):
    text = f"{REFUSAL_TEXT.rstrip('.')}ation is not a word, but meiosis produces gametes [S1]."
    result = ask(indexed, model, FakeLLM(replies=[text]))
    assert result.refused is False and [c.label for c in result.citations] == ["S1"]


def test_refusal_sentence_after_a_cited_part_keeps_the_partial_answer(indexed, model):
    text = f"Meiosis produces four genetically different gametes [S1]. {REFUSAL_TEXT}"
    result = ask(indexed, model, FakeLLM(replies=[text]))

    assert (result.refused, result.answer) == (False, text)
    assert [c.label for c in result.citations] == ["S1"]


@pytest.mark.parametrize("text", [
    "Meiosis produces gametes (S1).", "Meiosis produces gametes [Source 1].", "Meiosis produces gametes S1.",
    "Meiosis produces gametes [S 1].", "Meiosis produces gametes [1].", "Meiosis produces gametes [S1",
])
def test_malformed_citations_do_not_count(indexed, model, text):
    result = ask(indexed, model, FakeLLM(replies=[text]))
    assert (result.refused, result.refusal_reason, result.answer) == (True, NO_CITATIONS, REFUSAL_TEXT)


@pytest.mark.parametrize("text", ["Meiosis produces gametes [S0].", "Meiosis produces gametes [S9]; see [s12]."])
def test_only_unknown_labels_are_refused(indexed, model, text):
    result = ask(indexed, model, FakeLLM(replies=[text]))
    assert (result.refused, result.refusal_reason) == (True, ONLY_INVALID_CITATIONS)
    assert result.citations == [] and result.invalid_citations


@pytest.mark.parametrize("text", ["", "   ", "\n\n", "[]", "..."])
def test_empty_or_contentless_replies_are_refused(indexed, model, text):
    result = ask(indexed, model, FakeLLM(replies=[text]))
    assert (result.refused, result.refusal_reason, result.answer) == (True, NO_CITATIONS, REFUSAL_TEXT)


def test_partial_and_conflict_openings_are_not_mistaken_for_refusals(indexed, model):
    for text in (f"{PARTIAL_PREFIX} the duration. Meiosis produces gametes [S1].",
                 f"{CONFLICT_PREFIX} Meiosis produces gametes [S1].",
                 f"{INCONSISTENCY_PREFIX} Meiosis produces gametes [S1]."):
        result = ask(indexed, model, FakeLLM(replies=[text]))
        assert (result.refused, result.answer) == (False, text)
