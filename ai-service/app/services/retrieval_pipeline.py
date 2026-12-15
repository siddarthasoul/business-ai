from uuid import UUID

from app.services.embedding_service import embedding_service
from app.services.reranker_service import reranker_service
from app.services.vector_store import vector_store


def retrieve_chunks(
    *,
    query: str,
    knowledge_space_id: str,
    limit: int = 5,
    candidate_limit: int = 30,
    current_version_ids: list[str] | None = None,
) -> dict:
    query = query.strip()

    if not query:
        raise ValueError("Query cannot be empty")

    UUID(knowledge_space_id)

    if not 1 <= limit <= 20:
        raise ValueError("Limit must be between 1 and 20")

    if not limit <= candidate_limit <= 50:
        raise ValueError(
            "Candidate limit must be between final limit and 50"
        )

    if current_version_ids is None:
        raise ValueError("Current version IDs are required")

    for version_id in current_version_ids:
        UUID(version_id)

    if not current_version_ids:
        return {
            "query": query,
            "knowledge_space_id": knowledge_space_id,
            "candidate_count": 0,
            "result_count": 0,
            "reranker_model": reranker_service.model_name,
            "results": [],
        }

    query_embedding = embedding_service.embed_query(query)

    candidates = vector_store.search(
        knowledge_space_id=knowledge_space_id,
        query_embedding=query_embedding,
        limit=candidate_limit,
        current_version_ids=current_version_ids,
    )

    reranked = reranker_service.rerank(
        query=query,
        documents=candidates,
    )

    results = reranked[:limit]

    return {
        "query": query,
        "knowledge_space_id": knowledge_space_id,
        "candidate_count": len(candidates),
        "result_count": len(results),
        "reranker_model": reranker_service.model_name,
        "results": results,
    }
