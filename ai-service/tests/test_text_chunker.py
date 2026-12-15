import pytest

from app.services.text_chunker import TextChunker


def test_empty_text_returns_no_chunks():
    chunker = TextChunker()

    assert chunker.chunk("   ") == []


def test_chunks_have_sequential_indexes_and_correct_counts():
    chunker = TextChunker(chunk_size=30, overlap=5)

    chunks = chunker.chunk(
        "This is the first paragraph.\n\n"
        "This is the second paragraph."
    )

    assert chunks
    assert [chunk.index for chunk in chunks] == list(range(len(chunks)))

    for chunk in chunks:
        assert chunk.token_count == len(chunker.encoding.encode(chunk.text))
        assert chunk.char_count == len(chunk.text)


def test_oversized_section_is_split_with_overlap():
    chunker = TextChunker(chunk_size=20, overlap=5)

    text = " ".join(f"word{i}" for i in range(100))
    chunks = chunker.chunk(text)

    assert len(chunks) > 1

    for chunk in chunks:
        assert chunk.token_count <= 20

    first_tokens = chunker.encoding.encode(chunks[0].text)
    second_tokens = chunker.encoding.encode(chunks[1].text)

    assert first_tokens[-5:] == second_tokens[:5]


def test_markdown_heading_context_is_preserved():
    chunker = TextChunker(chunk_size=15, overlap=5)

    chunks = chunker.chunk(
        "# Main Title\n"
        "## Installation\n"
        "Install the application.\n"
        "## Configuration\n"
        "Configure the environment."
    )

    assert len(chunks) == 2
    assert "# Main Title" in chunks[0].text
    assert "## Installation" in chunks[0].text
    assert "# Main Title" in chunks[1].text
    assert "## Configuration" in chunks[1].text


def test_invalid_chunk_size_is_rejected():
    with pytest.raises(ValueError):
        TextChunker(chunk_size=0)


def test_invalid_overlap_is_rejected():
    with pytest.raises(ValueError):
        TextChunker(chunk_size=10, overlap=10)
