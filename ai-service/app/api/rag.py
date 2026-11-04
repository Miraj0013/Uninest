"""RAG endpoints: index a PDF for a document, and answer questions from indexed documents.

The local LLM (llama-server) is a separate process; this service never starts it.
Dependencies (LLM client, embedding model, index folder) are injected with
FastAPI `Depends`, so tests can swap in FakeLLM and fake embeddings.
"""

import logging
import os
from dataclasses import asdict
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile
from starlette.concurrency import run_in_threadpool

from app import config
from app.api.documents import ALLOWED_CONTENT_TYPES, PDF_SIGNATURE, _error
from app.documents.chunker import ChunkingConfigError
from app.documents.pdf_extractor import PDFExtractionError
from app.embeddings.embedder import EmbeddingError
from app.rag.answering import AnswerError, RAGAnswer, answer_question
from app.rag.indexing import (
    CorruptIndexError,
    DocumentDeletedError,
    DocumentNotIndexedError,
    InvalidDocumentIdError,
    delete_document_index,
    index_document,
    validate_document_id,
)
from app.rag.llm_client import (
    LLMClient,
    LLMConfigError,
    LLMResponseError,
    LLMTimeoutError,
    LLMUnavailableError,
    LlamaServerClient,
)
from app.rag.prompt import PromptError
from app.rag.schemas import AskRequest, AskResponse, CitationOut, IndexDocumentResponse, RetrievedSourceOut
from app.search.vector_store import VectorStoreError

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/rag", tags=["rag"])


# --- dependencies (overridden in tests) ---------------------------------------------

def get_llm_client() -> LLMClient:
    """Client for the separately started local llama-server (config.LLM_URL)."""
    try:
        return LlamaServerClient()
    except LLMConfigError as exc:
        logger.error("LLM client misconfigured: %s", exc)
        raise _error(500, "llm_config_error", "The local LLM is not configured correctly.") from exc


def get_embedding_model() -> Any | None:
    """None = the shared real MiniLM model, loaded on first use (embedder.get_model)."""
    return None


def get_index_root() -> Path | None:
    """None = config.INDEX_DIR."""
    return None


# --- helpers ------------------------------------------------------------------------

async def _read_pdf_upload(file: UploadFile) -> tuple[str, bytes]:
    """Same checks, order, codes and messages as POST /documents/upload (Milestone 2).

    The constants and error helper are imported from app.api.documents; a parity
    test keeps both endpoints' responses identical.
    """
    filename = os.path.basename(file.filename or "") or "document.pdf"
    if not filename.lower().endswith(".pdf"):
        raise _error(415, "unsupported_file_type", "Only PDF files (.pdf) are supported.")
    if (file.content_type or "") not in ALLOWED_CONTENT_TYPES:
        raise _error(415, "unsupported_file_type", f"Unsupported content type: {file.content_type}.")
    data = await file.read(config.MAX_UPLOAD_BYTES + 1)
    await file.close()
    if len(data) > config.MAX_UPLOAD_BYTES:
        raise _error(413, "file_too_large", f"File exceeds the {config.MAX_UPLOAD_MB} MB limit.")
    if not data:
        raise _error(400, "empty_file", "The uploaded file is empty.")
    if PDF_SIGNATURE not in data[:1024]:
        raise _error(415, "unsupported_file_type", "The file is not a PDF.")
    return filename, data


def _validate_document_id(document_id: str) -> str:
    try:
        return validate_document_id(document_id)
    except InvalidDocumentIdError as exc:
        raise _error(422, exc.code, str(exc)) from exc


def _internal(code: str, message: str, exc: Exception) -> HTTPException:
    """500 with a short generic message; details only go to the server log, never to the client."""
    logger.exception("%s: %s", code, exc)
    return _error(500, code, message)


def _to_response(result: RAGAnswer) -> AskResponse:
    reply = result.llm_reply
    return AskResponse(
        question=result.question, answer=result.answer, refused=result.refused,
        refusal_reason=result.refusal_reason,
        citations=[CitationOut(**asdict(c)) for c in result.citations],
        invalid_citations=result.invalid_citations,
        retrieved=[RetrievedSourceOut(**asdict(s)) for s in result.retrieved],
        llm_called=result.llm_called, truncated=result.truncated, support_verified=result.support_verified,
        raw_llm_text=result.raw_llm_text,
        prompt_tokens=reply.prompt_tokens if reply else None,
        completion_tokens=reply.completion_tokens if reply else None,
        llm_seconds=reply.seconds if reply else None,
    )


# --- endpoints ----------------------------------------------------------------------

@router.post("/documents/{document_id}", response_model=IndexDocumentResponse)
async def index_document_endpoint(
    document_id: str,
    file: UploadFile = File(...),
    model: Any | None = Depends(get_embedding_model),
    index_root: Path | None = Depends(get_index_root),
) -> IndexDocumentResponse:
    """Index (or re-index) a PDF for `document_id`. A failed re-index keeps the previous index."""
    document_id = _validate_document_id(document_id)
    filename, data = await _read_pdf_upload(file)
    try:
        result = await run_in_threadpool(index_document, document_id, filename, data, model, index_root)
    except DocumentDeletedError as exc:
        raise _error(410, exc.code, "This document was deleted and can't be indexed again.") from exc
    except PDFExtractionError as exc:
        raise _error(422, exc.code, str(exc)) from exc
    except (EmbeddingError, ChunkingConfigError, VectorStoreError, CorruptIndexError, OSError) as exc:
        raise _internal("indexing_failed", "The document could not be indexed. The previous index, if any, "
                                           "is unchanged.", exc) from exc

    warnings = []
    if result.pages_without_text:
        pages = ", ".join(str(n) for n in result.pages_without_text)
        warnings.append(f"No text found on page(s) {pages}. They may be scanned images; OCR is not supported yet.")
    return IndexDocumentResponse(
        document_id=result.document_id, filename=result.filename, total_pages=result.total_pages,
        pages_without_text=result.pages_without_text, chunk_count=result.chunk_count,
        replaced_previous=result.replaced_previous, warnings=warnings,
    )


@router.delete("/documents/{document_id}", status_code=204)
async def delete_document_endpoint(
    document_id: str,
    index_root: Path | None = Depends(get_index_root),
) -> Response:
    """Remove a document's index. Waits for an indexing run of the same document to finish first."""
    document_id = _validate_document_id(document_id)
    try:
        await run_in_threadpool(delete_document_index, document_id, index_root)
    except DocumentNotIndexedError as exc:
        raise _error(404, exc.code, str(exc)) from exc
    except OSError as exc:
        raise _internal("delete_failed", "The document index could not be deleted. Retry later.", exc) from exc
    return Response(status_code=204)


@router.post("/ask", response_model=AskResponse)
async def ask_endpoint(
    request: AskRequest,
    llm: LLMClient = Depends(get_llm_client),
    model: Any | None = Depends(get_embedding_model),
    index_root: Path | None = Depends(get_index_root),
) -> AskResponse:
    """Answer a question from indexed documents. Refusals are normal 200 answers with refused=true."""
    if not request.document_ids:
        raise _error(422, "invalid_request", "Provide at least one document ID.")
    if len(request.document_ids) > config.RAG_MAX_DOCUMENTS:
        raise _error(422, "invalid_request", f"At most {config.RAG_MAX_DOCUMENTS} documents per question.")
    if request.top_k is not None and not 1 <= request.top_k <= config.RAG_MAX_TOP_K:
        raise _error(422, "invalid_request", f"top_k must be between 1 and {config.RAG_MAX_TOP_K}.")
    for document_id in request.document_ids:
        _validate_document_id(document_id)

    try:
        result = await run_in_threadpool(answer_question, request.document_ids, request.question, llm,
                                         request.top_k, model, index_root)
    except PromptError as exc:
        raise _error(422, "invalid_question", str(exc)) from exc
    except AnswerError as exc:
        raise _error(422, exc.code, str(exc)) from exc
    except DocumentNotIndexedError as exc:
        raise _error(404, exc.code, str(exc)) from exc
    except LLMUnavailableError as exc:
        raise _error(503, exc.code, "The local LLM is not running or not ready. Start llama-server and retry.") from exc
    except LLMTimeoutError as exc:
        raise _error(504, exc.code, "The local LLM did not answer in time.") from exc
    except LLMResponseError as exc:
        logger.error("llm_bad_response: %s", exc)
        raise _error(502, exc.code, "The local LLM returned an unexpected response.") from exc
    except LLMConfigError as exc:
        raise _internal("llm_config_error", "The local LLM is not configured correctly.", exc) from exc
    except CorruptIndexError as exc:
        raise _internal(exc.code, "The index for this document is damaged. Re-index the document.", exc) from exc
    except (VectorStoreError, EmbeddingError) as exc:
        raise _internal("search_failed", "The documents could not be searched. Re-index them and retry.", exc) from exc
    return _to_response(result)
