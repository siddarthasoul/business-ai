
import json

import pytest
from fastapi.testclient import TestClient

from app import main


API_KEY = "test-service-key"

PAYLOAD = {
    "query": "What is RAG?",
    "knowledge_space_id": "test-space",
    "current_version_ids": ["version-1"],
    "limit": 5,
    "candidate_limit": 10,
}


@pytest.fixture(autouse=True)
def mock_vector_store_lifecycle(monkeypatch):
    monkeypatch.setattr(
        main.vector_store,
        "ensure_collection",
        lambda: None,
    )
    monkeypatch.setattr(
        main.vector_store,
        "close",
        lambda: None,
    )


def test_stream_endpoint_returns_ordered_sse_events(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_API_KEY", API_KEY)

    monkeypatch.setattr(
        main,
        "retrieve_chunks",
        lambda **kwargs: {
            "results": [{"text": "RAG retrieves relevant context."}],
            "sources": [],
        },
    )

    async def fake_stream(**kwargs):
        yield {"type": "metadata", "provider": "gemini", "model": "test-model"}
        yield {"type": "token", "text": "RAG retrieves "}
        yield {"type": "token", "text": "relevant context."}
        yield {"type": "done"}

    monkeypatch.setattr(main, "stream_answer", fake_stream)

    with TestClient(main.app) as client:
        response = client.post(
            "/internal/v1/answer/stream",
            json=PAYLOAD,
            headers={"X-AI-Service-Key": API_KEY},
        )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-cache, no-transform"
    assert response.headers["x-accel-buffering"] == "no"

    events = [
        block for block in response.text.strip().split("\n\n") if block
    ]

    event_names = [
        next(
            line[7:]
            for line in block.splitlines()
            if line.startswith("event: ")
        )
        for block in events
    ]

    assert event_names == ["sources", "metadata", "token", "token", "done"]

    payloads = [
        json.loads(
            next(
                line[6:]
                for line in block.splitlines()
                if line.startswith("data: ")
            )
        )
        for block in events
    ]

    assert payloads[0]["results"][0]["text"] == "RAG retrieves relevant context."
    assert payloads[1]["provider"] == "gemini"
    assert payloads[2]["text"] == "RAG retrieves "
    assert payloads[3]["text"] == "relevant context."


def test_stream_endpoint_rejects_invalid_service_key(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_API_KEY", API_KEY)

    with TestClient(main.app) as client:
        response = client.post(
            "/internal/v1/answer/stream",
            json=PAYLOAD,
            headers={"X-AI-Service-Key": "wrong-key"},
        )

    assert response.status_code == 401


def test_stream_endpoint_rejects_invalid_query(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_API_KEY", API_KEY)

    payload = {**PAYLOAD, "query": "   "}

    with TestClient(main.app) as client:
        response = client.post(
            "/internal/v1/answer/stream",
            json=payload,
            headers={"X-AI-Service-Key": API_KEY},
        )

    assert response.status_code == 422


def test_stream_endpoint_emits_safe_error_event(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_API_KEY", API_KEY)

    monkeypatch.setattr(
        main,
        "retrieve_chunks",
        lambda **kwargs: {"results": []},
    )

    async def broken_stream(**kwargs):
        yield {"type": "metadata", "provider": "gemini", "model": "test"}
        yield {"type": "token", "text": "Partial"}
        raise RuntimeError("Private provider error details")

    monkeypatch.setattr(main, "stream_answer", broken_stream)

    with TestClient(main.app) as client:
        response = client.post(
            "/internal/v1/answer/stream",
            json=PAYLOAD,
            headers={"X-AI-Service-Key": API_KEY},
        )

    assert response.status_code == 200
    assert "event: sources" in response.text
    assert "event: token" in response.text
    assert "event: error" in response.text
    assert "Private provider error details" not in response.text
    assert "Answer generation failed" in response.text



def test_stream_endpoint_closes_answer_generator(monkeypatch):
    monkeypatch.setenv("AI_SERVICE_API_KEY", API_KEY)

    closed = []

    monkeypatch.setattr(
        main,
        "retrieve_chunks",
        lambda **kwargs: {"results": []},
    )

    async def tracked_stream(**kwargs):
        try:
            yield {"type": "token", "text": "Hello"}
        finally:
            closed.append(True)

    monkeypatch.setattr(main, "stream_answer", tracked_stream)

    with TestClient(main.app) as client:
        response = client.post(
            "/internal/v1/answer/stream",
            json=PAYLOAD,
            headers={"X-AI-Service-Key": API_KEY},
        )

    assert response.status_code == 200
    assert closed == [True]