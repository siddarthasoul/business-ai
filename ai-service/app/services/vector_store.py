
import os
from uuid import UUID, uuid5, NAMESPACE_URL

from qdrant_client import QdrantClient, models


class VectorStore:
    def __init__(self):
        self.url = os.getenv("QDRANT_URL", "http://localhost:6333")
        self.collection = os.getenv(
            "QDRANT_COLLECTION", "business_ai_chunks"
        )
        self.dimensions = 384
        self.client = QdrantClient(
            url=self.url,
            api_key=os.getenv("QDRANT_API_KEY") or None,
        )

    def ensure_collection(self) -> None:
        if not self.client.collection_exists(self.collection):
            self.client.create_collection(
                collection_name=self.collection,
                vectors_config=models.VectorParams(
                    size=self.dimensions,
                    distance=models.Distance.COSINE,
                ),
            )

        for field in ("knowledge_space_id", "document_version_id", "document_id"):
            self.client.create_payload_index(
                collection_name=self.collection,
                field_name=field,
                field_schema=models.PayloadSchemaType.KEYWORD,
            )

    def upsert_chunks(
        self,
        knowledge_space_id: str,
        document_id: str,
        document_version_id: str,
        document_title: str,
        chunks: list,
        embeddings: list[list[float]],
    ) -> int:
        UUID(knowledge_space_id)
        UUID(document_id)
        UUID(document_version_id)

        if not document_title or not document_title.strip():
            raise ValueError("Document title is required")

        document_title = document_title.strip()

        if len(chunks) != len(embeddings):
            raise ValueError("Chunks and embeddings count do not match")

        points = []

        for chunk, vector in zip(chunks, embeddings):
            if len(vector) != self.dimensions:
                raise ValueError("Unexpected embedding dimensions")

            point_id = str(
                uuid5(
                    NAMESPACE_URL,
                    f"{document_version_id}:{chunk.index}",
                )
            )

            points.append(
                models.PointStruct(
                    id=point_id,
                    vector=vector,
                    payload={
                        "knowledge_space_id": knowledge_space_id,
                        "document_id": document_id,
                        "document_version_id": document_version_id,
                        "document_title": document_title,
                        "chunk_index": chunk.index,
                        "text": chunk.text,
                        "token_count": chunk.token_count,
                        "char_count": chunk.char_count,
                    },
                )
            )

        if not points:
            raise ValueError("No points provided for Qdrant upsert")

        response = self.client.upsert(
            collection_name=self.collection,
            points=points,
            wait=True,
        )

        if response.status != "completed":
            raise RuntimeError(
                f"Qdrant upsert was not completed: {response.status}"
            )

        expected_ids = [point.id for point in points]

        stored_points = self.client.retrieve(
            collection_name=self.collection,
            ids=expected_ids,
            with_payload=True,
            with_vectors=False,
        )

        stored_by_id = {
            str(point.id): point for point in stored_points
        }

        missing_ids = [
            point_id
            for point_id in expected_ids
            if point_id not in stored_by_id
        ]

        if missing_ids:
            raise RuntimeError(
                f"Qdrant verification failed: {len(missing_ids)} points missing"
            )

        for point in points:
            stored = stored_by_id[str(point.id)]
            payload = stored.payload or {}

            if (
                payload.get("knowledge_space_id") != knowledge_space_id
                or payload.get("document_id") != document_id
                or payload.get("document_version_id") != document_version_id
                or payload.get("document_title") != document_title
                or payload.get("chunk_index") != point.payload["chunk_index"]
            ):
                raise RuntimeError(
                    f"Qdrant payload verification failed for point {point.id}"
                )

        return len(stored_points)

    def search(
        self,
        knowledge_space_id: str,
        query_embedding: list[float],
        limit: int = 5,
        current_version_ids: list[str] | None = None,
    ) -> list[dict]:
        UUID(knowledge_space_id)

        if len(query_embedding) != self.dimensions:
            raise ValueError("Unexpected query embedding dimensions")

        if not 1 <= limit <= 50:
            raise ValueError("Search limit must be between 1 and 50")

        result = self.client.query_points(
            collection_name=self.collection,
            query=query_embedding,
            query_filter=models.Filter(
                must=[
                    models.FieldCondition(
                        key="knowledge_space_id",
                        match=models.MatchValue(
                            value=knowledge_space_id
                        ),
                    ),
                    models.FieldCondition(
                        key="document_version_id",
                        match=models.MatchAny(
                            any=current_version_ids or []
                        ),
                    ),
                ]
            ),
            limit=limit,
            with_payload=True,
        )

        return [
            {
                "score": point.score,
                "text": point.payload.get("text", ""),
                "document_id": point.payload.get("document_id"),
                "document_version_id": point.payload.get(
                    "document_version_id"
                ),
                "document_title": point.payload.get("document_title"),
                "chunk_index": point.payload.get("chunk_index"),
            }
            for point in result.points
        ]


    def delete_document(
        self,
        knowledge_space_id: str,
        document_id: str,
    ) -> int:
        UUID(knowledge_space_id)
        UUID(document_id)

        point_filter = models.Filter(
            must=[
                models.FieldCondition(
                    key="knowledge_space_id",
                    match=models.MatchValue(value=knowledge_space_id),
                ),
                models.FieldCondition(
                    key="document_id",
                    match=models.MatchValue(value=document_id),
                ),
            ]
        )

        self.client.delete(
            collection_name=self.collection,
            points_selector=models.FilterSelector(
                filter=point_filter,
            ),
            wait=True,
        )

        remaining = self.client.count(
            collection_name=self.collection,
            count_filter=point_filter,
            exact=True,
        ).count

        if remaining:
            raise RuntimeError(
                f"Qdrant deletion verification failed: {remaining} points remain"
            )

        return remaining

    def close(self) -> None:
        self.client.close()


vector_store = VectorStore()
