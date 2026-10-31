"""Response models for the documents API."""

from pydantic import BaseModel


class PageTextOut(BaseModel):
    page_number: int
    text: str


class DocumentUploadResponse(BaseModel):
    filename: str
    total_pages: int
    pages: list[PageTextOut]
    # Page numbers with no text layer (e.g. scanned pages). Their text is "".
    pages_without_text: list[int] = []
    warnings: list[str] = []
