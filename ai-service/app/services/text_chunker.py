from dataclasses import dataclass
import re
import tiktoken


@dataclass(frozen=True)
class TextChunk:
    index: int
    text: str
    token_count: int
    char_count: int


class TextChunker:
    def __init__(
        self,
        chunk_size: int = 500,
        overlap: int = 80,
        encoding_name: str = "cl100k_base",
    ):
        if chunk_size <= 0:
            raise ValueError("chunk_size must be positive")
        if overlap < 0 or overlap >= chunk_size:
            raise ValueError("overlap must be >= 0 and smaller than chunk_size")

        self.chunk_size = chunk_size
        self.overlap = overlap
        self.encoding = tiktoken.get_encoding(encoding_name)

    def _sections(self, text: str) -> list[str]:
        lines = text.splitlines()
        title = None
        parent = None
        current = []
        sections = []

        def flush():
            content = "\n".join(current).strip()
            if content:
                sections.append(content)

        for line in lines:
            heading = re.match(r"^(#{1,6})\s+(.+)$", line.strip())

            if not heading:
                current.append(line)
                continue

            level = len(heading.group(1))

            if level == 1:
                if title is None and not current:
                    title = line.strip()
                else:
                    flush()
                    current = [line.strip()]
                continue

            if level == 2:
                flush()
                parent = line.strip()
                current = [title, parent] if title else [parent]
                continue

            if level == 3 and parent:
                flush()
                current = [title, parent, line.strip()] if title else [parent, line.strip()]
                continue

            current.append(line)

        flush()
        return sections

    def _split_large_section(self, text: str) -> list[str]:
        tokens = self.encoding.encode(text)
        parts = []
        start = 0

        while start < len(tokens):
            end = min(start + self.chunk_size, len(tokens))
            parts.append(self.encoding.decode(tokens[start:end]).strip())

            if end == len(tokens):
                break

            start = end - self.overlap

        return parts

    def chunk(self, text: str) -> list[TextChunk]:
        text = text.strip()
        if not text:
            return []

        sections = self._sections(text) or [text]
        groups = []
        current = []
        current_tokens = 0

        def emit(content):
            chunk_text = "\n\n".join(content).strip()
            if not chunk_text:
                return

            token_count = len(self.encoding.encode(chunk_text))
            groups.append(
                TextChunk(
                    index=len(groups),
                    text=chunk_text,
                    token_count=token_count,
                    char_count=len(chunk_text),
                )
            )

        for section in sections:
            section_tokens = len(self.encoding.encode(section))

            if section_tokens > self.chunk_size:
                if current:
                    emit(current)
                    current = []
                    current_tokens = 0

                for part in self._split_large_section(section):
                    emit([part])
                continue

            separator_tokens = 2 if current else 0

            if current and current_tokens + separator_tokens + section_tokens > self.chunk_size:
                emit(current)
                current = []
                current_tokens = 0

            current.append(section)
            current_tokens += section_tokens + (2 if len(current) > 1 else 0)

        if current:
            emit(current)

        return groups


text_chunker = TextChunker()
