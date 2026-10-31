import pytest

from app.documents.pdf_extractor import (
    CorruptedPDFError,
    EncryptedPDFError,
    NoExtractableTextError,
    extract_pdf_text,
)
from tests.pdf_factory import make_pdf


def test_extracts_text_with_page_numbers():
    result = extract_pdf_text(make_pdf(["First page", "Second page"]))

    assert result.total_pages == 2
    assert [(p.page_number, p.text) for p in result.pages] == [(1, "First page"), (2, "Second page")]
    assert result.pages_without_text == []


def test_keeps_blank_pages_so_numbers_stay_aligned():
    result = extract_pdf_text(make_pdf(["Intro", None, "Conclusion"]))

    assert [p.page_number for p in result.pages] == [1, 2, 3]
    assert result.pages[1].text == ""
    assert result.pages_without_text == [2]


def test_corrupted_pdf_raises():
    with pytest.raises(CorruptedPDFError):
        extract_pdf_text(b"%PDF-1.7\nthis is not really a pdf")


def test_blank_pdf_raises_no_text():
    with pytest.raises(NoExtractableTextError, match="no extractable text"):
        extract_pdf_text(make_pdf([None, None]))


def test_image_only_pdf_raises_scanned_message():
    with pytest.raises(NoExtractableTextError, match="scanned"):
        extract_pdf_text(make_pdf([None], image_pages=(1,)))


def test_encrypted_pdf_raises():
    with pytest.raises(EncryptedPDFError):
        extract_pdf_text(make_pdf(["Secret"], password="pw"))
