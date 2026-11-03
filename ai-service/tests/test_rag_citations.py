"""Citation marker checks: valid references vs invented labels."""

from app.documents.chunker import TextChunk
from app.rag.citations import check_citations, document_id_of
from app.rag.prompt import PromptSource
from app.search.vector_store import SearchResult


def source(label: str, doc: str, page: int, score: float = 0.8) -> PromptSource:
    chunk = TextChunk(chunk_id=f"{doc}:notes.pdf#p{page}-c0", filename="notes.pdf", page_number=page,
                      chunk_index=0, text=f"text {label}")
    return PromptSource(label=label, result=SearchResult(rank=1, score=score, chunk=chunk))


SOURCES = [source("S1", "doc-a", 3, 0.9), source("S2", "doc-b", 7, 0.6)]


def labels(check):
    return [c.label for c in check.citations]


def test_valid_markers_map_to_document_page_and_chunk():
    check = check_citations("Meiosis makes gametes [S2]. Mitosis copies cells [S1].", SOURCES)

    assert labels(check) == ["S2", "S1"]  # first-mention order
    s2 = check.citations[0]
    assert (s2.document_id, s2.chunk_id, s2.filename, s2.page_number, s2.chunk_index, s2.score) == (
        "doc-b", "doc-b:notes.pdf#p7-c0", "notes.pdf", 7, 0, 0.6)
    assert check.invalid_labels == [] and check.marker_count == 2


def test_invented_labels_are_tracked_not_hidden():
    check = check_citations("Claim [S7]. Another [S1]. More [S12].", SOURCES)

    assert labels(check) == ["S1"]
    assert check.invalid_labels == ["S7", "S12"]
    assert check.marker_count == 3


def test_grouped_lowercase_and_repeated_markers():
    check = check_citations("Both [S1, S2]. Again [s1]; and [S2;S1] [ S2 ].", SOURCES)

    assert labels(check) == ["S1", "S2"]  # unique
    assert check.marker_count == 4


def test_other_citation_styles_are_not_counted():
    check = check_citations("See Source 1, (S1), S1 and [1] and [page 3].", SOURCES)

    assert check.citations == [] and check.invalid_labels == [] and check.marker_count == 0


def test_empty_answer_has_no_citations():
    assert check_citations("", SOURCES).marker_count == 0


def test_document_id_is_taken_from_the_chunk_id_prefix():
    assert document_id_of("course_7:week 3.pdf#p2-c1") == "course_7"
