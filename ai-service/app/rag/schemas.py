"""Request and response models for the /rag endpoints."""

from typing import Annotated, Any

from pydantic import BaseModel, BeforeValidator, Field


def _int_id_to_str(value: Any) -> Any:
    """Laravel often sends numeric IDs (42); accept whole numbers as "42". Booleans, floats etc. stay invalid."""
    return str(value) if isinstance(value, int) and not isinstance(value, bool) else value


DocumentId = Annotated[str, BeforeValidator(_int_id_to_str)]

CITATION_NOTE = (
    "Citations are checked as source references only: each one refers to a passage that was retrieved "
    "and shown to the model. They do not prove that the passage supports the statement."
)


class IndexDocumentResponse(BaseModel):
    document_id: str
    filename: str
    total_pages: int
    pages_without_text: list[int]
    chunk_count: int
    replaced_previous: bool  # an older index for this document was replaced
    warnings: list[str] = []


class AskRequest(BaseModel):
    document_ids: list[DocumentId] = Field(description="Documents to search, e.g. [\"42\", \"43\"] or [42, 43].")
    question: str
    top_k: int | None = Field(default=None, description="Chunks to retrieve (default AI_RAG_TOP_K).")


class CitationOut(BaseModel):
    label: str
    document_id: str
    chunk_id: str
    filename: str
    page_number: int
    chunk_index: int
    score: float


class RetrievedSourceOut(BaseModel):
    rank: int
    score: float
    document_id: str
    chunk_id: str
    filename: str
    page_number: int
    chunk_index: int
    text: str
    above_min_score: bool
    label: str | None  # "S1"... if the passage was included in the prompt


class AskResponse(BaseModel):
    question: str
    answer: str
    refused: bool
    refusal_reason: str | None
    citations: list[CitationOut]
    invalid_citations: list[str]
    retrieved: list[RetrievedSourceOut]
    llm_called: bool
    truncated: bool
    support_verified: bool  # always false; see citation_note
    citation_note: str = CITATION_NOTE
    raw_llm_text: str | None
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    llm_seconds: float | None = None
