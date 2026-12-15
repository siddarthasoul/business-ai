from types import SimpleNamespace

import pytest

from app.services import ingestion_pipeline as pipeline


KNOWLEDGE_SPACE_ID = "11111111-1111-4111-8111-111111111111"
DOCUMENT_ID = "22222222-2222-4222-8222-222222222222"
VERSION_ID = "33333333-3333-4333-8333-333333333333"


def make_chunks():
    return [
        SimpleNamespace(
            index=0,
            text="First chunk",
            token_count=2,
            char_count=11,
        ),
        SimpleNamespace(
            index=1,
            text="Second chunk",
            token_count=2,
            char_count=12,
        ),
    ]


def test_ingestion_pipeline_processes_and_stores_document(monkeypatch):
    chunks = make_chunks()
    calls = {}

    monkeypatch.setattr(
        pipeline.document_parser,
        "parse",
        lambda content, mime_type: SimpleNamespace(
            text="Parsed document text",
            page_count=3,
        ),
    )

    monkeypatch.setattr(
        pipeline.vector_store,
        "ensure_collection",
        lambda: calls.update(collection_ready=True),
    )

    monkeypatch.setattr(
        pipeline.text_chunker,
        "chunk",
        lambda text: chunks,
    )

    monkeypatch.setattr(
        pipeline.embedding_service,
        "embed_documents",
        lambda texts: calls.update(embedded=texts) or [[0.1], [0.2]],
    )

    def fake_upsert(**kwargs):
        calls["upsert"] = kwargs
        return 2

    monkeypatch.setattr(pipeline.vector_store, "upsert_chunks", fake_upsert)

    result = pipeline.ingest_document(
        content=b"document",
        mime_type="text/plain",
        knowledge_space_id=KNOWLEDGE_SPACE_ID,
        document_id=DOCUMENT_ID,
        document_version_id=VERSION_ID,
        document_title="Test document",
    )

    assert calls["collection_ready"] is True
    assert calls["embedded"] == ["First chunk", "Second chunk"]
    assert calls["upsert"]["chunks"] == chunks
    assert calls["upsert"]["embeddings"] == [[0.1], [0.2]]

    assert result["document_id"] == DOCUMENT_ID
    assert result["document_version_id"] == VERSION_ID
    assert result["knowledge_space_id"] == KNOWLEDGE_SPACE_ID
    assert result["page_count"] == 3
    assert result["chunk_count"] == 2
    assert result["stored_count"] == 2

    assert result["chunks"][0]["index"] == 0
    assert result["chunks"][0]["text"] == "First chunk"
    assert result["chunks"][0]["metadata"] == {
        "char_count": 11,
        "page_count": 3,
    }
    assert result["chunks"][0]["point_id"]


def test_ingestion_rejects_document_without_usable_chunks(monkeypatch):
    monkeypatch.setattr(
        pipeline.document_parser,
        "parse",
        lambda *args: SimpleNamespace(text=" ", page_count=None),
    )
    monkeypatch.setattr(pipeline.vector_store, "ensure_collection", lambda: None)
    monkeypatch.setattr(pipeline.text_chunker, "chunk", lambda text: [])

    def unexpected_call(*args, **kwargs):
        pytest.fail("Embedding and storage should not run")

    monkeypatch.setattr(pipeline.embedding_service, "embed_documents", unexpected_call)
    monkeypatch.setattr(pipeline.vector_store, "upsert_chunks", unexpected_call)

    with pytest.raises(ValueError, match="no usable text"):
        pipeline.ingest_document(
            content=b"document",
            mime_type="text/plain",
            knowledge_space_id=KNOWLEDGE_SPACE_ID,
            document_id=DOCUMENT_ID,
            document_version_id=VERSION_ID,
            document_title="Test document",
        )


def test_ingestion_rejects_incomplete_vector_storage(monkeypatch):
    monkeypatch.setattr(
        pipeline.document_parser,
        "parse",
        lambda *args: SimpleNamespace(text="Document", page_count=1),
    )
    monkeypatch.setattr(pipeline.vector_store, "ensure_collection", lambda: None)

    chunks = make_chunks()
    monkeypatch.setattr(pipeline.text_chunker, "chunk", lambda text: chunks)
    monkeypatch.setattr(
        pipeline.embedding_service,
        "embed_documents",
        lambda texts: [[0.1], [0.2]],
    )
    monkeypatch.setattr(
        pipeline.vector_store,
        "upsert_chunks",
        lambda **kwargs: 1,
    )

    with pytest.raises(RuntimeError, match="Not all chunks were stored"):
        pipeline.ingest_document(
            content=b"document",
            mime_type="text/plain",
            knowledge_space_id=KNOWLEDGE_SPACE_ID,
            document_id=DOCUMENT_ID,
            document_version_id=VERSION_ID,
            document_title="Test document",
        )


def test_ingestion_propagates_embedding_failure(monkeypatch):
    monkeypatch.setattr(
        pipeline.document_parser,
        "parse",
        lambda *args: SimpleNamespace(text="Document", page_count=1),
    )
    monkeypatch.setattr(pipeline.vector_store, "ensure_collection", lambda: None)
    monkeypatch.setattr(pipeline.text_chunker, "chunk", lambda text: make_chunks())

    def fail_embedding(texts):
        raise RuntimeError("Embedding unavailable")

    monkeypatch.setattr(pipeline.embedding_service, "embed_documents", fail_embedding)

    with pytest.raises(RuntimeError, match="Embedding unavailable"):
        pipeline.ingest_document(
            content=b"document",
            mime_type="text/plain",
            knowledge_space_id=KNOWLEDGE_SPACE_ID,
            document_id=DOCUMENT_ID,
            document_version_id=VERSION_ID,
            document_title="Test document",
        )


def test_ingestion_uses_deterministic_point_ids(monkeypatch):
    chunks = make_chunks()

    monkeypatch.setattr(
        pipeline.document_parser,
        "parse",
        lambda *args: SimpleNamespace(text="Document", page_count=1),
    )
    monkeypatch.setattr(pipeline.vector_store, "ensure_collection", lambda: None)
    monkeypatch.setattr(pipeline.text_chunker, "chunk", lambda text: chunks)
    monkeypatch.setattr(
        pipeline.embedding_service,
        "embed_documents",
        lambda texts: [[0.1], [0.2]],
    )
    monkeypatch.setattr(pipeline.vector_store, "upsert_chunks", lambda **kwargs: 2)

    first = pipeline.ingest_document(
        content=b"document",
        mime_type="text/plain",
        knowledge_space_id=KNOWLEDGE_SPACE_ID,
        document_id=DOCUMENT_ID,
        document_version_id=VERSION_ID,
        document_title="Test document",
    )

    second = pipeline.ingest_document(
        content=b"document",
        mime_type="text/plain",
        knowledge_space_id=KNOWLEDGE_SPACE_ID,
        document_id=DOCUMENT_ID,
        document_version_id=VERSION_ID,
        document_title="Test document",
    )

    assert [c["point_id"] for c in first["chunks"]] == [
        c["point_id"] for c in second["chunks"]
    ]
