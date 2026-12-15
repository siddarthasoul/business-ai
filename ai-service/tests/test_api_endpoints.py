import pytest
from fastapi.testclient import TestClient

from app import main


API_KEY = "test-service-key"
SPACE_ID = "11111111-1111-4111-8111-111111111111"
DOCUMENT_ID = "22222222-2222-4222-8222-222222222222"
VERSION_ID = "33333333-3333-4333-8333-333333333333"

HEADERS = {"X-AI-Service-Key": API_KEY}

PAYLOAD = {
    "query": "What is RAG?",
    "knowledge_space_id": SPACE_ID,
    "current_version_ids": [VERSION_ID],
    "limit": 5,
    "candidate_limit": 10,
}


@pytest.fixture(autouse=True)
def setup_environment(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_API_KEY", API_KEY)
    monkeypatch.setattr(main.vector_store, "ensure_collection", lambda: None)
    monkeypatch.setattr(main.vector_store, "close", lambda: None)


@pytest.fixture
def client():
    with TestClient(main.app) as test_client:
        yield test_client


def test_health_endpoint(client):
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {
        "success": True,
        "service": "ai-service",
    }


def test_ingest_endpoint_success(client, monkeypatch):
    monkeypatch.setattr(
        main,
        "ingest_document",
        lambda **kwargs: {
            "document_id": kwargs["document_id"],
            "document_version_id": kwargs["document_version_id"],
            "knowledge_space_id": kwargs["knowledge_space_id"],
            "page_count": 1,
            "chunk_count": 2,
            "stored_count": 2,
            "chunks": [],
        },
    )
    monkeypatch.setattr(
        main,
        "embedding_service",
        type("FakeEmbedding", (), {"model_name": "test-model"})(),
    )

    response = client.post(
        "/internal/v1/ingest",
        content=b"Test document",
        headers={
            **HEADERS,
            "X-Knowledge-Space-Id": SPACE_ID,
            "X-Document-Id": DOCUMENT_ID,
            "X-Document-Version-Id": VERSION_ID,
            "X-Document-Title": "Test document",
            "X-Mime-Type": "text/plain",
        },
    )

    assert response.status_code == 200
    assert response.json()["success"] is True
    assert response.json()["stored_count"] == 2
    assert response.json()["embedding_model"] == "test-model"


def test_ingest_rejects_invalid_service_key(client):
    response = client.post(
        "/internal/v1/ingest",
        content=b"Test document",
        headers={
            "X-AI-Service-Key": "wrong-key",
            "X-Knowledge-Space-Id": SPACE_ID,
            "X-Document-Id": DOCUMENT_ID,
            "X-Document-Version-Id": VERSION_ID,
            "X-Document-Title": "Test",
            "X-Mime-Type": "text/plain",
        },
    )

    assert response.status_code == 401


def test_ingest_rejects_invalid_document_ids(client):
    response = client.post(
        "/internal/v1/ingest",
        content=b"Test document",
        headers={
            **HEADERS,
            "X-Knowledge-Space-Id": "invalid",
            "X-Document-Id": DOCUMENT_ID,
            "X-Document-Version-Id": VERSION_ID,
            "X-Document-Title": "Test",
            "X-Mime-Type": "text/plain",
        },
    )

    assert response.status_code == 400


def test_delete_document_success(client, monkeypatch):
    calls = {}

    def fake_delete(**kwargs):
        calls.update(kwargs)
        return 0

    monkeypatch.setattr(main.vector_store, "delete_document", fake_delete)

    response = client.post(
        "/internal/v1/documents/delete",
        json={
            "knowledge_space_id": SPACE_ID,
            "document_id": DOCUMENT_ID,
        },
        headers=HEADERS,
    )

    assert response.status_code == 200
    assert response.json()["success"] is True
    assert response.json()["remaining_points"] == 0
    assert calls == {
        "knowledge_space_id": SPACE_ID,
        "document_id": DOCUMENT_ID,
    }


def test_delete_document_rejects_invalid_ids(client):
    response = client.post(
        "/internal/v1/documents/delete",
        json={
            "knowledge_space_id": "invalid",
            "document_id": DOCUMENT_ID,
        },
        headers=HEADERS,
    )

    assert response.status_code == 400


def test_retrieve_endpoint_success(client, monkeypatch):
    calls = {}

    def fake_retrieve(**kwargs):
        calls.update(kwargs)
        return {
            "query": kwargs["query"],
            "candidate_count": 2,
            "result_count": 1,
            "results": [{"text": "RAG retrieves relevant context."}],
        }

    monkeypatch.setattr(main, "retrieve_chunks", fake_retrieve)

    response = client.post(
        "/internal/v1/retrieve",
        json=PAYLOAD,
        headers=HEADERS,
    )

    assert response.status_code == 200
    assert response.json()["success"] is True
    assert response.json()["result_count"] == 1
    assert calls["knowledge_space_id"] == SPACE_ID
    assert calls["current_version_ids"] == [VERSION_ID]


def test_retrieve_rejects_missing_version_ids(client):
    payload = {key: value for key, value in PAYLOAD.items()
               if key != "current_version_ids"}

    response = client.post(
        "/internal/v1/retrieve",
        json=payload,
        headers=HEADERS,
    )

    assert response.status_code == 422


def test_answer_endpoint_success(client, monkeypatch):
    monkeypatch.setattr(
        main,
        "retrieve_chunks",
        lambda **kwargs: {
            "query": kwargs["query"],
            "results": [{"text": "Retrieved context"}],
            "result_count": 1,
        },
    )

    monkeypatch.setattr(
        main,
        "generate_answer",
        lambda **kwargs: {
            "answer": "RAG combines retrieval and generation.",
            "provider": "test-provider",
        },
    )

    response = client.post(
        "/internal/v1/answer",
        json=PAYLOAD,
        headers=HEADERS,
    )

    assert response.status_code == 200
    assert response.json()["success"] is True
    assert response.json()["answer"] == (
        "RAG combines retrieval and generation."
    )
    assert response.json()["provider"] == "test-provider"


def test_answer_returns_503_when_generation_providers_fail(
    client, monkeypatch
):
    monkeypatch.setattr(
        main,
        "retrieve_chunks",
        lambda **kwargs: {"results": []},
    )

    def fail_generation(**kwargs):
        raise RuntimeError("Private provider error")

    monkeypatch.setattr(main, "generate_answer", fail_generation)

    response = client.post(
        "/internal/v1/answer",
        json=PAYLOAD,
        headers=HEADERS,
    )

    assert response.status_code == 503
    assert response.json()["detail"] == "Answer generation unavailable"
    assert "Private provider error" not in response.text


def test_internal_endpoint_rejects_missing_service_key(client, monkeypatch):
    monkeypatch.setenv("AI_SERVICE_API_KEY", "")

    response = client.post(
        "/internal/v1/retrieve",
        json=PAYLOAD,
    )

    assert response.status_code == 401
