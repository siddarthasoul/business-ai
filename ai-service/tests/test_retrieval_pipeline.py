from uuid import uuid4

import pytest

from app.services import retrieval_pipeline as pipeline


SPACE_ID = str(uuid4())
VERSION_ID = str(uuid4())


def test_retrieval_embeds_searches_and_reranks(monkeypatch):
    calls = {}

    def fake_embed_query(query):
        calls["query"] = query
        return [0.1, 0.2, 0.3]

    def fake_search(**kwargs):
        calls["search"] = kwargs
        return [
            {"text": "First result", "score": 0.8},
            {"text": "Second result", "score": 0.7},
        ]

    def fake_rerank(**kwargs):
        calls["rerank"] = kwargs
        return [
            {"text": "Second result", "rerank_score": 0.9},
            {"text": "First result", "rerank_score": 0.5},
        ]

    monkeypatch.setattr(pipeline.embedding_service, "embed_query", fake_embed_query)
    monkeypatch.setattr(pipeline.vector_store, "search", fake_search)
    monkeypatch.setattr(pipeline.reranker_service, "rerank", fake_rerank)

    result = pipeline.retrieve_chunks(
        query="  What is RAG?  ",
        knowledge_space_id=SPACE_ID,
        limit=1,
        candidate_limit=10,
        current_version_ids=[VERSION_ID],
    )

    assert result["query"] == "What is RAG?"
    assert result["candidate_count"] == 2
    assert result["result_count"] == 1
    assert result["results"][0]["text"] == "Second result"

    assert calls["query"] == "What is RAG?"
    assert calls["search"]["knowledge_space_id"] == SPACE_ID
    assert calls["search"]["current_version_ids"] == [VERSION_ID]
    assert calls["search"]["limit"] == 10
    assert calls["rerank"]["query"] == "What is RAG?"


def test_empty_version_list_returns_without_model_calls(monkeypatch):
    def unexpected_call(*args, **kwargs):
        pytest.fail("Embedding, search or reranking should not run")

    monkeypatch.setattr(pipeline.embedding_service, "embed_query", unexpected_call)
    monkeypatch.setattr(pipeline.vector_store, "search", unexpected_call)
    monkeypatch.setattr(pipeline.reranker_service, "rerank", unexpected_call)

    result = pipeline.retrieve_chunks(
        query="What is RAG?",
        knowledge_space_id=SPACE_ID,
        current_version_ids=[],
    )

    assert result["candidate_count"] == 0
    assert result["result_count"] == 0
    assert result["results"] == []


@pytest.mark.parametrize("query", ["", "   "])
def test_empty_query_is_rejected(query):
    with pytest.raises(ValueError, match="Query cannot be empty"):
        pipeline.retrieve_chunks(
            query=query,
            knowledge_space_id=SPACE_ID,
            current_version_ids=[VERSION_ID],
        )


def test_invalid_knowledge_space_id_is_rejected():
    with pytest.raises(ValueError):
        pipeline.retrieve_chunks(
            query="test",
            knowledge_space_id="invalid",
            current_version_ids=[VERSION_ID],
        )


@pytest.mark.parametrize("limit", [0, 21])
def test_invalid_result_limit_is_rejected(limit):
    with pytest.raises(ValueError, match="Limit must be between"):
        pipeline.retrieve_chunks(
            query="test",
            knowledge_space_id=SPACE_ID,
            limit=limit,
            current_version_ids=[VERSION_ID],
        )


@pytest.mark.parametrize("candidate_limit", [4, 51])
def test_invalid_candidate_limit_is_rejected(candidate_limit):
    with pytest.raises(ValueError, match="Candidate limit"):
        pipeline.retrieve_chunks(
            query="test",
            knowledge_space_id=SPACE_ID,
            limit=5,
            candidate_limit=candidate_limit,
            current_version_ids=[VERSION_ID],
        )


def test_missing_version_ids_are_rejected():
    with pytest.raises(ValueError, match="Current version IDs are required"):
        pipeline.retrieve_chunks(
            query="test",
            knowledge_space_id=SPACE_ID,
        )


def test_invalid_version_id_is_rejected():
    with pytest.raises(ValueError):
        pipeline.retrieve_chunks(
            query="test",
            knowledge_space_id=SPACE_ID,
            current_version_ids=["invalid"],
        )
