"""Check the source markers ([S1], [S2], ...) in a model answer.

What this check proves, and what it does not:
- A *valid* citation means the marker refers to a source that was actually
  retrieved and shown to the model in this prompt, so the answer points at a
  real passage with a known document, page and chunk.
- It does NOT prove that the passage supports the claim next to the marker.
  A model can cite [S1] for a sentence S1 never says. Verifying factual
  support would need a separate check (not implemented).
- An *invalid* citation is a marker for a label that was not in the prompt
  (for example [S7] when only S1–S3 were given). These are tracked and
  reported, never silently dropped.
"""

import re
from dataclasses import dataclass, field

from app.rag.prompt import PromptSource

# [S1], [s2], [S1, S3], [S1; S2] ... Other styles ("Source 1", "(S1)") are not counted.
MARKER = re.compile(r"\[\s*(S\d+(?:\s*[,;]\s*S\d+)*)\s*\]", re.IGNORECASE)
LABEL = re.compile(r"S\d+", re.IGNORECASE)


@dataclass
class Citation:
    """A valid source reference. It identifies the passage; it does not prove support."""

    label: str
    document_id: str
    chunk_id: str
    filename: str
    page_number: int
    chunk_index: int
    score: float


@dataclass
class CitationCheck:
    citations: list[Citation] = field(default_factory=list)  # valid references, first-mention order, unique
    invalid_labels: list[str] = field(default_factory=list)  # labels not shown to the model, unique
    marker_count: int = 0  # how many bracketed markers the answer contained


def document_id_of(chunk_id: str) -> str:
    """Chunk IDs are "{document_id}:{original}" (see indexing.py)."""
    return chunk_id.split(":", 1)[0]


def check_citations(answer: str, sources: list[PromptSource]) -> CitationCheck:
    by_label = {source.label: source for source in sources}
    check = CitationCheck()
    seen: set[str] = set()
    for marker in MARKER.finditer(answer or ""):
        check.marker_count += 1
        for raw in LABEL.findall(marker.group(1)):
            label = raw.upper()
            if label in seen:
                continue
            seen.add(label)
            source = by_label.get(label)
            if source is None:
                check.invalid_labels.append(label)
                continue
            chunk = source.result.chunk
            check.citations.append(Citation(
                label=label, document_id=document_id_of(chunk.chunk_id), chunk_id=chunk.chunk_id,
                filename=chunk.filename, page_number=chunk.page_number, chunk_index=chunk.chunk_index,
                score=source.result.score,
            ))
    return check
