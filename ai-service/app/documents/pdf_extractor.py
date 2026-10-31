"""Extract text from PDF bytes, page by page, using PyMuPDF.

This module has no FastAPI dependency so it can be reused by the
ingestion/RAG pipeline later. Everything happens in memory: the PDF is
opened from bytes and nothing is written to disk.
"""

from dataclasses import dataclass, field

import pymupdf


class PDFExtractionError(Exception):
    """Base class for PDF problems the caller should report to the user."""

    code = "pdf_error"


class CorruptedPDFError(PDFExtractionError):
    code = "corrupted_pdf"


class EncryptedPDFError(PDFExtractionError):
    code = "encrypted_pdf"


class EmptyPDFError(PDFExtractionError):
    code = "empty_pdf"


class NoExtractableTextError(PDFExtractionError):
    """The PDF has pages, but none of them contain a text layer."""

    code = "no_extractable_text"


@dataclass
class PageText:
    page_number: int  # 1-based, matches what a reader sees in a PDF viewer
    text: str
    has_images: bool = False


@dataclass
class ExtractedPDF:
    total_pages: int
    pages: list[PageText]
    pages_without_text: list[int] = field(default_factory=list)


def extract_pdf_text(data: bytes) -> ExtractedPDF:
    """Return the text of every page in the PDF.

    Raises a PDFExtractionError subclass when the document cannot be used.
    Pages without text are kept (with empty text) so page numbers stay aligned.
    """
    try:
        doc = pymupdf.open(stream=data, filetype="pdf")
    except Exception as exc:  # PyMuPDF raises several error types for bad data
        raise CorruptedPDFError("The file could not be opened as a PDF. It may be corrupted.") from exc

    with doc:
        if doc.needs_pass:
            raise EncryptedPDFError("The PDF is password-protected and cannot be read.")
        if doc.page_count == 0:
            raise EmptyPDFError("The PDF has no pages.")

        pages: list[PageText] = []
        try:
            for index, page in enumerate(doc):
                text = page.get_text("text").strip()
                has_images = bool(page.get_images(full=False))
                pages.append(PageText(page_number=index + 1, text=text, has_images=has_images))
        except Exception as exc:
            raise CorruptedPDFError("The PDF is damaged and its pages could not be read.") from exc

    pages_without_text = [p.page_number for p in pages if not p.text]

    if len(pages_without_text) == len(pages):
        if any(p.has_images for p in pages):
            raise NoExtractableTextError(
                "The PDF contains only images (it looks scanned). "
                "Text recognition (OCR) is not supported yet."
            )
        raise NoExtractableTextError("The PDF contains no extractable text.")

    return ExtractedPDF(total_pages=len(pages), pages=pages, pages_without_text=pages_without_text)
