import csv
import io
from dataclasses import dataclass
from html.parser import HTMLParser


MAX_DOCUMENT_BYTES = 10 * 1024 * 1024


@dataclass(frozen=True)
class ParsedDocument:
    text: str
    mime_type: str
    page_count: int | None = None


class HTMLTextExtractor(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "noscript"}:
            self.hidden_depth += 1
        elif tag in {"p", "div", "br", "li", "h1", "h2", "h3", "tr"}:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in {"script", "style", "noscript"} and self.hidden_depth:
            self.hidden_depth -= 1
        elif tag in {"p", "div", "li", "h1", "h2", "h3", "tr"}:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden_depth:
            self.parts.append(data)


class DocumentParser:
    SUPPORTED_TYPES = {
        "application/pdf",
        "text/plain",
        "text/markdown",
        "text/html",
        "text/csv",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }

    def parse(self, content: bytes, mime_type: str) -> ParsedDocument:
        if not content:
            raise ValueError("Document is empty")

        if len(content) > MAX_DOCUMENT_BYTES:
            raise ValueError("Document exceeds the 10 MB limit")

        mime_type = mime_type.split(";", 1)[0].strip().lower()

        if mime_type not in self.SUPPORTED_TYPES:
            raise ValueError(f"Unsupported document type: {mime_type}")

        if mime_type == "application/pdf":
            text, pages = self._parse_pdf(content)
            return ParsedDocument(text, mime_type, pages)

        if mime_type == "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
            text = self._parse_docx(content)
        elif mime_type == "text/html":
            text = self._parse_html(content)
        elif mime_type == "text/csv":
            text = self._parse_csv(content)
        else:
            text = self._decode_text(content)

        text = self._normalize(text)

        if not text:
            raise ValueError("No readable text found in document")

        return ParsedDocument(text=text, mime_type=mime_type)

    @staticmethod
    def _decode_text(content: bytes) -> str:
        try:
            return content.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise ValueError("Document must contain valid UTF-8 text") from exc

    @staticmethod
    def _parse_pdf(content: bytes) -> tuple[str, int]:
        from pypdf import PdfReader

        try:
            reader = PdfReader(io.BytesIO(content), strict=True)

            if reader.is_encrypted:
                raise ValueError("Encrypted PDF documents are not supported")

            pages = len(reader.pages)
            text = "\n".join(page.extract_text() or "" for page in reader.pages)
            return text, pages
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError("Unable to read PDF document") from exc

    @staticmethod
    def _parse_docx(content: bytes) -> str:
        from docx import Document

        try:
            document = Document(io.BytesIO(content))
            parts = [paragraph.text for paragraph in document.paragraphs]

            for table in document.tables:
                for row in table.rows:
                    parts.append(" | ".join(cell.text for cell in row.cells))

            return "\n".join(parts)
        except Exception as exc:
            raise ValueError("Unable to read DOCX document") from exc

    @staticmethod
    def _parse_html(content: bytes) -> str:
        parser = HTMLTextExtractor()
        try:
            parser.feed(DocumentParser._decode_text(content))
            parser.close()
            return "".join(parser.parts)
        except Exception as exc:
            raise ValueError("Unable to read HTML document") from exc

    @staticmethod
    def _parse_csv(content: bytes) -> str:
        try:
            reader = csv.reader(io.StringIO(DocumentParser._decode_text(content)))
            return "\n".join(" | ".join(row) for row in reader)
        except csv.Error as exc:
            raise ValueError("Unable to read CSV document") from exc

    @staticmethod
    def _normalize(text: str) -> str:
        lines = [" ".join(line.split()) for line in text.splitlines()]
        return "\n".join(line for line in lines if line).strip()


document_parser = DocumentParser()
