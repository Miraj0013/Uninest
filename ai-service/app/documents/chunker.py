"""Split page-based text into smaller, overlapping chunks for retrieval.

Input is the page list produced by pdf_extractor (anything with
`page_number` and `text`). Each page is chunked on its own, so a chunk never
mixes text from two pages and always points back to exactly one page.

How a page is split:
1. Whitespace (line breaks, repeated spaces) is collapsed to single spaces.
2. A window of `chunk_size` characters is taken. If it would cut a word in
   half, the window is shortened to end at the last space inside it.
3. The next window starts `chunk_overlap` characters before the previous one
   ended (moved forward to the next word start), so neighbouring chunks share
   some context.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Protocol

from app import config


class ChunkingConfigError(ValueError):
    """Raised when chunk_size / chunk_overlap are not usable."""


class PageLike(Protocol):
    page_number: int
    text: str


@dataclass
class TextChunk:
    chunk_id: str  # unique within one document, e.g. "lecture.pdf#p2-c0"
    filename: str
    page_number: int
    chunk_index: int  # position of the chunk within its page, starting at 0
    text: str


def validate_chunk_settings(chunk_size: int, chunk_overlap: int) -> None:
    if chunk_size <= 0:
        raise ChunkingConfigError(f"chunk_size must be greater than 0 (got {chunk_size}).")
    if chunk_overlap < 0:
        raise ChunkingConfigError(f"chunk_overlap must be 0 or more (got {chunk_overlap}).")
    if chunk_overlap >= chunk_size:
        raise ChunkingConfigError(
            f"chunk_overlap ({chunk_overlap}) must be smaller than chunk_size ({chunk_size})."
        )


def split_text(text: str, chunk_size: int, chunk_overlap: int) -> list[str]:
    """Split one page of text into chunks of at most `chunk_size` characters."""
    validate_chunk_settings(chunk_size, chunk_overlap)

    text = " ".join(text.split())  # collapse all whitespace to single spaces
    if not text:
        return []

    chunks: list[str] = []
    start = 0
    while True:
        end = min(start + chunk_size, len(text))

        # Avoid cutting a word in half: end at the last space in the window.
        # Only do this if the chunk stays longer than the overlap, otherwise
        # the next chunk could not move forward.
        if end < len(text) and text[end] != " ":
            last_space = text.rfind(" ", start, end)
            if last_space > start + chunk_overlap:
                end = last_space

        chunk = text[start:end].strip()
        if chunk:  # a tiny window can land on a single space; skip it
            chunks.append(chunk)
        if end >= len(text):
            return chunks

        # Step back by the overlap, then skip forward to the start of a word.
        start = end - chunk_overlap
        next_space = text.find(" ", start, end)
        if start > 0 and text[start - 1] != " " and next_space != -1:
            start = next_space + 1


def chunk_pages(
    pages: Iterable[PageLike],
    filename: str,
    chunk_size: int | None = None,
    chunk_overlap: int | None = None,
) -> list[TextChunk]:
    """Chunk every page of a document. Empty pages produce no chunks.

    chunk_size / chunk_overlap default to config.CHUNK_SIZE / config.CHUNK_OVERLAP.
    """
    size = config.CHUNK_SIZE if chunk_size is None else chunk_size
    overlap = config.CHUNK_OVERLAP if chunk_overlap is None else chunk_overlap
    validate_chunk_settings(size, overlap)

    chunks: list[TextChunk] = []
    for page in pages:
        for index, text in enumerate(split_text(page.text or "", size, overlap)):
            chunks.append(
                TextChunk(
                    chunk_id=f"{filename}#p{page.page_number}-c{index}",
                    filename=filename,
                    page_number=page.page_number,
                    chunk_index=index,
                    text=text,
                )
            )
    return chunks
