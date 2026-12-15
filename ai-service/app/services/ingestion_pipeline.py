from uuid import NAMESPACE_URL, uuid5

from app.services.document_parser import document_parser
from app.services.text_chunker import text_chunker
from app.services.embedding_service import embedding_service
from app.services.vector_store import vector_store


def ingest_document(
    *,
    content: bytes,
    mime_type: str,
    knowledge_space_id: str,
    document_id: str,
    document_version_id: str,
    document_title: str,
) -> dict:
    parsed = document_parser.parse(content, mime_type)
    vector_store.ensure_collection()

    chunks = text_chunker.chunk(parsed.text)
    if not chunks:
        raise ValueError("Document contains no usable text")

    embeddings = embedding_service.embed_documents(
        [chunk.text for chunk in chunks]
    )

    stored_count = vector_store.upsert_chunks(
        knowledge_space_id=knowledge_space_id,
        document_id=document_id,
        document_version_id=document_version_id,
        document_title=document_title,
        chunks=chunks,
        embeddings=embeddings,
    )

    if stored_count != len(chunks):
        raise RuntimeError("Not all chunks were stored in Qdrant")

    chunk_records = [
        {
            "index": chunk.index,
            "text": chunk.text,
            "token_count": chunk.token_count,
            "point_id": str(
                uuid5(
                    NAMESPACE_URL,
                    f"{document_version_id}:{chunk.index}",
                )
            ),
            "metadata": {
                "char_count": chunk.char_count,
                "page_count": parsed.page_count,
            },
        }
        for chunk in chunks
    ]

    return {
        "document_id": document_id,
        "document_version_id": document_version_id,
        "knowledge_space_id": knowledge_space_id,
        "page_count": parsed.page_count,
        "chunk_count": len(chunks),
        "stored_count": stored_count,
        "chunks": chunk_records,
    }
