import io

import pytest
from docx import Document
from pypdf import PdfWriter

from app.services.document_parser import (
    DocumentParser,
    MAX_DOCUMENT_BYTES,
)


@pytest.fixture
def parser():
    return DocumentParser()


def test_parse_plain_text(parser):
    result = parser.parse(
        b"  Hello   world  \n\n Second   line ",
        "text/plain",
    )

    assert result.text == "Hello world\nSecond line"
    assert result.mime_type == "text/plain"
    assert result.page_count is None


def test_parse_utf8_bom(parser):
    result = parser.parse(
        b"\xef\xbb\xbfHello from UTF-8",
        "text/plain",
    )

    assert result.text == "Hello from UTF-8"


def test_parse_markdown(parser):
    result = parser.parse(
        b"# Heading\n\nSome **important** text.",
        "text/markdown",
    )

    assert result.text == "# Heading\nSome **important** text."


def test_parse_html_excludes_hidden_content(parser):
    html = b"""
    <html>
      <body>
        <h1>Visible heading</h1>
        <p>Visible paragraph</p>
        <script>secret_script()</script>
        <style>.secret { display: none; }</style>
        <noscript>Secret fallback</noscript>
      </body>
    </html>
    """

    result = parser.parse(html, "text/html")

    assert "Visible heading" in result.text
    assert "Visible paragraph" in result.text
    assert "secret_script" not in result.text
    assert "display: none" not in result.text
    assert "Secret fallback" not in result.text


def test_parse_csv(parser):
    result = parser.parse(
        b"name,role\nAlice,Developer\nBob,Designer",
        "text/csv",
    )

    assert result.text == (
        "name | role\n"
        "Alice | Developer\n"
        "Bob | Designer"
    )


def test_parse_docx_paragraphs_and_tables(parser):
    document = Document()
    document.add_paragraph("Document introduction")

    table = document.add_table(rows=1, cols=2)
    table.cell(0, 0).text = "Name"
    table.cell(0, 1).text = "Role"

    table.add_row()
    table.cell(1, 0).text = "Alice"
    table.cell(1, 1).text = "Developer"

    buffer = io.BytesIO()
    document.save(buffer)

    result = parser.parse(
        buffer.getvalue(),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )

    assert "Document introduction" in result.text
    assert "Name | Role" in result.text
    assert "Alice | Developer" in result.text


def test_parse_pdf_and_count_pages(parser):
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    writer.add_blank_page(width=72, height=72)

    buffer = io.BytesIO()
    writer.write(buffer)

    result = parser.parse(buffer.getvalue(), "application/pdf")

    assert result.mime_type == "application/pdf"
    assert result.page_count == 2


def test_reject_empty_document(parser):
    with pytest.raises(ValueError, match="Document is empty"):
        parser.parse(b"", "text/plain")


def test_reject_document_over_size_limit(parser):
    with pytest.raises(ValueError, match="10 MB limit"):
        parser.parse(b"x" * (MAX_DOCUMENT_BYTES + 1), "text/plain")


def test_reject_unsupported_mime_type(parser):
    with pytest.raises(ValueError, match="Unsupported document type"):
        parser.parse(b"content", "application/json")


def test_normalize_mime_type_with_parameters(parser):
    result = parser.parse(
        b"Hello",
        "TEXT/PLAIN; charset=utf-8",
    )

    assert result.mime_type == "text/plain"
    assert result.text == "Hello"


def test_reject_invalid_utf8(parser):
    with pytest.raises(ValueError, match="valid UTF-8"):
        parser.parse(b"\xff\xfe\xfa", "text/plain")


def test_reject_document_without_readable_text(parser):
    with pytest.raises(ValueError, match="No readable text"):
        parser.parse(b"   \n  \n", "text/plain")


def test_reject_invalid_pdf(parser):
    with pytest.raises(ValueError, match="Unable to read PDF"):
        parser.parse(b"not a pdf", "application/pdf")


def test_reject_encrypted_pdf(parser):
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    writer.encrypt("test-password")

    buffer = io.BytesIO()
    writer.write(buffer)

    with pytest.raises(ValueError, match="Encrypted PDF"):
        parser.parse(buffer.getvalue(), "application/pdf")


def test_reject_invalid_docx(parser):
    with pytest.raises(ValueError, match="Unable to read DOCX"):
        parser.parse(
            b"not a docx",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        )
