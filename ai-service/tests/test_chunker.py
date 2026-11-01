import pytest

from app import config
from app.documents.chunker import ChunkingConfigError, chunk_pages, split_text
from app.documents.pdf_extractor import PageText, extract_pdf_text
from tests.pdf_factory import make_pdf

# 26 distinct words, so we can check exactly which words land in which chunk.
WORDS = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike " \
        "november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu"


def test_short_text_is_a_single_chunk():
    assert split_text("Photosynthesis converts light into energy.", 1000, 150) == [
        "Photosynthesis converts light into energy."
    ]


def test_whitespace_is_normalised():
    assert split_text("  Line one\n\nLine   two\t end  ", 1000, 150) == ["Line one Line two end"]


def test_text_without_spaces_overlaps_exactly():
    text = "abcdefghijklmnopqrstuvwxy"  # 25 characters, no spaces to break on

    chunks = split_text(text, chunk_size=10, chunk_overlap=3)

    assert chunks == ["abcdefghij", "hijklmnopq", "opqrstuvwx", "vwxy"]
    for previous, current in zip(chunks, chunks[1:]):
        assert current[:3] == previous[-3:]


def test_chunks_break_on_word_boundaries_and_overlap():
    chunks = split_text(WORDS, chunk_size=40, chunk_overlap=12)

    # Each chunk starts ~12 characters before the previous one ended, moved
    # forward to a whole word ("ike november" -> "november").
    assert chunks == [
        "alpha bravo charlie delta echo foxtrot",
        "echo foxtrot golf hotel india juliet",
        "india juliet kilo lima mike november",
        "november oscar papa quebec romeo sierra",
        "romeo sierra tango uniform victor",
        "victor whiskey xray yankee zulu",
    ]
    original_words = set(WORDS.split())
    for chunk in chunks:
        assert len(chunk) <= 40
        assert set(chunk.split()) <= original_words  # no word was cut in half
    for previous, current in zip(chunks, chunks[1:]):
        assert current.split()[0] in previous.split()  # neighbours share context


def test_zero_overlap_produces_no_shared_words():
    chunks = split_text(WORDS, chunk_size=40, chunk_overlap=0)

    all_words = [w for chunk in chunks for w in chunk.split()]
    assert all_words == WORDS.split()


def test_long_text_uses_default_size_and_keeps_all_content():
    sentence = "The mitochondria is the powerhouse of the cell. "
    text = sentence * 120  # about 5,900 characters

    chunks = split_text(text, config.CHUNK_SIZE, config.CHUNK_OVERLAP)

    assert len(chunks) == 7
    assert all(len(c) <= 1000 for c in chunks)
    assert all(len(c) > 800 for c in chunks[:-1])  # chunks are reasonably full
    assert chunks[0].startswith("The mitochondria")
    assert chunks[-1].endswith("of the cell.")


def test_tiny_chunk_size_never_produces_empty_chunks():
    # Regression: a 1-character window landing on a space used to yield "".
    assert split_text("a b c", chunk_size=1, chunk_overlap=0) == ["a", "b", "c"]


def test_extreme_settings_terminate_and_cover_all_text():
    """Every non-space character is unique, so each chunk's position is unambiguous."""
    text = " ".join("".join(chr(0x4E00 + i * 7 + k) for k in range(i % 7 + 1)) for i in range(60))
    giant_word = "".join(chr(0x4E00 + i) for i in range(300))

    for sample in (text, giant_word):
        for size, overlap in [(1, 0), (2, 1), (3, 2), (7, 6), (10, 0), (40, 39), (40, 12), (1000, 150)]:
            chunks = split_text(sample, size, overlap)

            spans = [(sample.find(c), sample.find(c) + len(c)) for c in chunks]
            assert all(c and len(c) <= size and start != -1 for c, (start, _) in zip(chunks, spans))
            assert spans[0][0] == 0 and spans[-1][1] == len(sample)  # nothing lost at either end
            for (s1, e1), (s2, e2) in zip(spans, spans[1:]):
                assert s2 > s1  # always moves forward, so the loop terminates
                assert e1 - s2 <= overlap  # never overlaps more than configured
                assert not sample[e1:s2].strip()  # no text skipped between chunks


def test_empty_and_whitespace_only_text_gives_no_chunks():
    assert split_text("", 1000, 150) == []
    assert split_text("   \n\t  ", 1000, 150) == []


def test_chunk_pages_keeps_pages_separate_and_skips_empty_pages():
    pages = [
        PageText(page_number=1, text="Page one text."),
        PageText(page_number=2, text=""),
        PageText(page_number=3, text="Page three text."),
    ]

    chunks = chunk_pages(pages, filename="lecture.pdf")

    assert [(c.page_number, c.text) for c in chunks] == [(1, "Page one text."), (3, "Page three text.")]


def test_chunk_never_mixes_pages():
    pages = [PageText(1, "a " * 30), PageText(2, "b " * 30)]

    chunks = chunk_pages(pages, filename="notes.pdf", chunk_size=20, chunk_overlap=5)

    for chunk in chunks:
        expected_letter = "a" if chunk.page_number == 1 else "b"
        assert set(chunk.text.split()) == {expected_letter}
    assert {c.page_number for c in chunks} == {1, 2}


def test_chunk_metadata_and_unique_ids():
    pages = [PageText(1, WORDS), PageText(2, "Short second page.")]

    chunks = chunk_pages(pages, filename="lecture.pdf", chunk_size=40, chunk_overlap=12)

    first = chunks[0]
    assert first.chunk_id == "lecture.pdf#p1-c0"
    assert first.filename == "lecture.pdf"
    assert first.page_number == 1
    assert first.chunk_index == 0
    assert first.text == "alpha bravo charlie delta echo foxtrot"

    last = chunks[-1]
    assert (last.chunk_id, last.page_number, last.chunk_index) == ("lecture.pdf#p2-c0", 2, 0)
    assert [c.chunk_index for c in chunks if c.page_number == 1] == [0, 1, 2, 3, 4, 5]

    ids = [c.chunk_id for c in chunks]
    assert len(ids) == len(set(ids))


def test_chunk_pages_uses_config_defaults(monkeypatch):
    monkeypatch.setattr(config, "CHUNK_SIZE", 40)
    monkeypatch.setattr(config, "CHUNK_OVERLAP", 12)

    chunks = chunk_pages([PageText(1, WORDS)], filename="x.pdf")

    assert len(chunks) == 6


def test_works_on_real_extracted_pdf():
    extracted = extract_pdf_text(make_pdf(["Binary search halves the range.", None, "Hash tables give O(1) lookups."]))

    chunks = chunk_pages(extracted.pages, filename="algorithms.pdf")

    assert [(c.chunk_id, c.page_number, c.text) for c in chunks] == [
        ("algorithms.pdf#p1-c0", 1, "Binary search halves the range."),
        ("algorithms.pdf#p3-c0", 3, "Hash tables give O(1) lookups."),
    ]


@pytest.mark.parametrize(
    ("chunk_size", "chunk_overlap", "message"),
    [
        (0, 0, "chunk_size must be greater than 0"),
        (-5, 0, "chunk_size must be greater than 0"),
        (100, -1, "chunk_overlap must be 0 or more"),
        (100, 100, "must be smaller than chunk_size"),
        (100, 150, "must be smaller than chunk_size"),
    ],
)
def test_invalid_configuration_is_rejected(chunk_size, chunk_overlap, message):
    with pytest.raises(ChunkingConfigError, match=message):
        chunk_pages([PageText(1, "text")], filename="x.pdf", chunk_size=chunk_size, chunk_overlap=chunk_overlap)
    with pytest.raises(ChunkingConfigError, match=message):
        split_text("text", chunk_size, chunk_overlap)


def test_invalid_configuration_is_rejected_even_for_empty_documents():
    with pytest.raises(ChunkingConfigError):
        chunk_pages([], filename="x.pdf", chunk_size=100, chunk_overlap=200)
