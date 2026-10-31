"""Build small PDFs in memory for tests, so no binary fixtures are committed."""

import pymupdf


def make_pdf(pages: list[str | None], image_pages: tuple[int, ...] = (), password: str | None = None) -> bytes:
    """Create a PDF with one page per item.

    A string becomes the page text; None leaves the page without text.
    Page numbers (1-based) in image_pages get a small image, imitating a scanned page.
    """
    doc = pymupdf.open()
    for number, text in enumerate(pages, start=1):
        page = doc.new_page()
        if text:
            page.insert_text((72, 72), text)
        if number in image_pages:
            pixmap = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 20, 20), False)
            pixmap.clear_with(180)
            page.insert_image(pymupdf.Rect(72, 100, 272, 300), pixmap=pixmap)

    if password:
        data = doc.tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw=password + "-owner", user_pw=password)
    else:
        data = doc.tobytes()
    doc.close()
    return data
