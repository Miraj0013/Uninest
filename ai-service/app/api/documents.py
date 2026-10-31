import os

from fastapi import APIRouter, File, HTTPException, UploadFile
from starlette.concurrency import run_in_threadpool

from app import config
from app.documents.pdf_extractor import PDFExtractionError, extract_pdf_text
from app.documents.schemas import DocumentUploadResponse, PageTextOut

router = APIRouter(prefix="/documents", tags=["documents"])

# Browsers and HTTP clients don't always send application/pdf, so we also
# accept generic types and rely on the PDF signature check below.
ALLOWED_CONTENT_TYPES = {"application/pdf", "application/x-pdf", "application/octet-stream", ""}

# The PDF spec allows the "%PDF-" header anywhere in the first 1024 bytes.
PDF_SIGNATURE = b"%PDF-"


def _error(status_code: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"error": code, "message": message})


@router.post("/upload", response_model=DocumentUploadResponse)
async def upload_document(file: UploadFile = File(...)) -> DocumentUploadResponse:
    """Accept a PDF upload and return its text page by page.

    The file is processed in memory and is not stored.
    """
    filename = os.path.basename(file.filename or "") or "document.pdf"

    if not filename.lower().endswith(".pdf"):
        raise _error(415, "unsupported_file_type", "Only PDF files (.pdf) are supported.")
    if (file.content_type or "") not in ALLOWED_CONTENT_TYPES:
        raise _error(415, "unsupported_file_type", f"Unsupported content type: {file.content_type}.")

    # Read at most one byte past the limit, so oversized files are not loaded fully.
    data = await file.read(config.MAX_UPLOAD_BYTES + 1)
    await file.close()

    if len(data) > config.MAX_UPLOAD_BYTES:
        raise _error(413, "file_too_large", f"File exceeds the {config.MAX_UPLOAD_MB} MB limit.")
    if not data:
        raise _error(400, "empty_file", "The uploaded file is empty.")
    if PDF_SIGNATURE not in data[:1024]:
        raise _error(415, "unsupported_file_type", "The file is not a PDF.")

    try:
        extracted = await run_in_threadpool(extract_pdf_text, data)
    except PDFExtractionError as exc:
        raise _error(422, exc.code, str(exc)) from exc

    warnings = []
    if extracted.pages_without_text:
        pages = ", ".join(str(n) for n in extracted.pages_without_text)
        warnings.append(f"No text found on page(s) {pages}. They may be scanned images; OCR is not supported yet.")

    return DocumentUploadResponse(
        filename=filename,
        total_pages=extracted.total_pages,
        pages=[PageTextOut(page_number=p.page_number, text=p.text) for p in extracted.pages],
        pages_without_text=extracted.pages_without_text,
        warnings=warnings,
    )
