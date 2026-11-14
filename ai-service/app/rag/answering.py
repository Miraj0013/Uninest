"""Answer a question from one or more indexed documents with the local LLM.

    question
      -> clean_question                    (empty / too long rejected before any work)
      -> load_document_index (each doc)    (7b; missing documents raise clearly)
      -> embed_texts([question]) once      (same MiniLM model as the chunks)
      -> VectorStore.search per document   (cosine similarity)
      -> merge + rank across documents     (score desc, then chunk_id; top_k overall)
      -> evidence check: score >= RAG_MIN_SCORE, else refuse WITHOUT calling the LLM
      -> build_prompt (7a)                 (only chunks that passed the check)
      -> llm.generate                      (any LLMClient: LlamaServerClient or FakeLLM)
      -> refusal + citation checks         (citations.py)
      -> RAGAnswer

Refusal reasons:
- "no_relevant_sources": no retrieved chunk reached RAG_MIN_SCORE (LLM not called).
- "model_refused": the model answered with the refusal sentence.
- "no_citations": the answer contains no source markers.
- "only_invalid_citations": every marker refers to a source that wasn't in the prompt.
An answer with some valid and some invalid markers is kept, and the invalid
labels are reported in `invalid_citations`.

Citations are checked as *source references only* (see citations.py): they do
not prove that a passage supports a claim, so `support_verified` is always False.
"""

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app import config
from app.embeddings.embedder import embed_texts
from app.rag.citations import Citation, check_citations
from app.rag.indexing import load_document_index, validate_document_id
from app.rag.llm_client import LLMClient, LLMReply
from app.rag.prompt import REFUSAL_TEXT, build_prompt, clean_question
from app.search.vector_store import SearchResult

NO_RELEVANT_SOURCES = "no_relevant_sources"
MODEL_REFUSED = "model_refused"
NO_CITATIONS = "no_citations"
ONLY_INVALID_CITATIONS = "only_invalid_citations"


class AnswerError(ValueError):
    """Invalid request to answer_question (for example no document IDs)."""

    code = "invalid_request"


@dataclass
class RetrievedSource:
    """A chunk found by search, with where it came from and whether the model saw it."""

    rank: int  # 1 = best across all requested documents
    score: float  # cosine similarity
    document_id: str
    chunk_id: str
    filename: str
    page_number: int
    chunk_index: int
    text: str
    above_min_score: bool
    label: str | None = None  # "S1"... if it was included in the prompt


@dataclass
class RAGAnswer:
    question: str
    answer: str  # the model's text, or REFUSAL_TEXT when refused
    refused: bool
    refusal_reason: str | None
    citations: list[Citation] = field(default_factory=list)  # valid source references
    invalid_citations: list[str] = field(default_factory=list)  # labels the model invented
    retrieved: list[RetrievedSource] = field(default_factory=list)
    llm_called: bool = False
    raw_llm_text: str | None = None  # unmodified model output, kept for transparency
    truncated: bool = False  # the model hit max_tokens
    support_verified: bool = False  # citations are checked as references, never as proof
    llm_reply: LLMReply | None = None


def _normalize_reply(value: str) -> str:
    """Lower-case, single spaces, straight apostrophes, no surrounding quotes."""
    value = value.replace("’", "'").replace("‘", "'")
    return " ".join(value.strip().strip("\"'“”").split()).casefold()


_REFUSAL_NORMALIZED = _normalize_reply(REFUSAL_TEXT).rstrip(".")


def _is_refusal(text: str) -> bool:
    """True for the refusal sentence, also when the reply only STARTS with it (9g).

    A reply like "I don't know based on the provided documents. However, X [S1]." contradicts
    itself; the extra text is withheld (still in raw_llm_text). The sentence later in a reply,
    after a cited part, is left alone so partial answers keep working.
    """
    reply = _normalize_reply(text)
    if not reply.startswith(_REFUSAL_NORMALIZED):
        return False
    rest = reply[len(_REFUSAL_NORMALIZED):]
    return rest == "" or not (rest[0].isalnum() or rest[0] == "_")  # "documents." / "documents, but" / not "documentsX"


def _retrieve(document_ids: list[str], question: str, top_k: int | None, model: Any | None,
              index_root: str | Path | None) -> list[tuple[str, SearchResult]]:
    stores = [(doc_id, load_document_index(doc_id, index_root).store) for doc_id in document_ids]
    query = embed_texts([question], model=model)[0]  # embedded once for all documents
    k = config.RAG_TOP_K if top_k is None else top_k
    hits = [(doc_id, result) for doc_id, store in stores for result in store.search(query, top_k=k)]
    hits.sort(key=lambda hit: (-hit[1].score, hit[1].chunk.chunk_id))  # deterministic across documents
    return hits[:k]


def answer_question(document_ids: list[str], question: str, llm: LLMClient, top_k: int | None = None,
                    model: Any | None = None, index_root: str | Path | None = None) -> RAGAnswer:
    """Answer `question` from the given documents, or refuse when the evidence is insufficient.

    Raises PromptError (bad question), AnswerError (no document IDs), InvalidDocumentIdError,
    DocumentNotIndexedError, CorruptIndexError, VectorStoreError (bad top_k) and any
    LLMError from `llm` (unavailable, timeout, bad response); LLM errors are never
    turned into refusals, so callers can report them.
    """
    question = clean_question(question)
    if isinstance(document_ids, str) or not document_ids:
        raise AnswerError("Provide at least one document ID (as a list).")
    document_ids = list(dict.fromkeys(validate_document_id(doc_id) for doc_id in document_ids))

    hits = _retrieve(document_ids, question, top_k, model, index_root)
    retrieved = [
        RetrievedSource(rank=rank, score=result.score, document_id=doc_id, chunk_id=result.chunk.chunk_id,
                        filename=result.chunk.filename, page_number=result.chunk.page_number,
                        chunk_index=result.chunk.chunk_index, text=result.chunk.text,
                        above_min_score=result.score >= config.RAG_MIN_SCORE)
        for rank, (doc_id, result) in enumerate(hits, start=1)
    ]
    evidence = [result for (_, result), source in zip(hits, retrieved) if source.above_min_score]
    if not evidence:
        return RAGAnswer(question=question, answer=REFUSAL_TEXT, refused=True,
                         refusal_reason=NO_RELEVANT_SOURCES, retrieved=retrieved)

    built = build_prompt(question, evidence)
    labels = {source.result.chunk.chunk_id: source.label for source in built.sources}
    for source in retrieved:
        source.label = labels.get(source.chunk_id)

    reply = llm.generate(built.messages)
    base = dict(question=question, retrieved=retrieved, llm_called=True, raw_llm_text=reply.text,
                truncated=reply.finish_reason == "length", llm_reply=reply)

    if _is_refusal(reply.text):
        return RAGAnswer(answer=REFUSAL_TEXT, refused=True, refusal_reason=MODEL_REFUSED, **base)

    check = check_citations(reply.text, built.sources)
    if not check.citations:
        reason = ONLY_INVALID_CITATIONS if check.invalid_labels else NO_CITATIONS
        return RAGAnswer(answer=REFUSAL_TEXT, refused=True, refusal_reason=reason,
                         invalid_citations=check.invalid_labels, **base)

    return RAGAnswer(answer=reply.text, refused=False, refusal_reason=None, citations=check.citations,
                     invalid_citations=check.invalid_labels, **base)
