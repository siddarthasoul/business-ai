
import asyncio

import pytest

from app.services import generation_service as generation


def collect_events(stream):
    async def collect():
        return [event async for event in stream]

    return asyncio.run(collect())


def test_empty_chunks_returns_explanatory_answer():
    events = collect_events(
        generation.stream_answer("What is this?", [])
    )

    assert [event["type"] for event in events] == [
        "metadata", "token", "done"
    ]
    assert events[0]["provider"] is None
    assert "enough information" in events[1]["text"]


def test_empty_query_is_rejected():
    with pytest.raises(ValueError):
        collect_events(generation.stream_answer("  ", []))


def test_gemini_failure_before_output_falls_back_to_nvidia(monkeypatch):
    async def failed_gemini(prompt):
        raise RuntimeError("Gemini unavailable")
        yield

    async def working_nvidia(prompt):
        yield "Hello"
        yield " world"

    monkeypatch.setattr(generation, "_stream_gemini", failed_gemini)
    monkeypatch.setattr(generation, "_stream_nvidia", working_nvidia)

    events = collect_events(
        generation.stream_answer(
            "Explain this",
            [{"text": "Reference material"}],
        )
    )

    assert events[0]["type"] == "metadata"
    assert events[0]["provider"] == "nvidia"
    assert [event["text"] for event in events if event["type"] == "token"] == [
        "Hello", " world"
    ]
    assert events[-1]["type"] == "done"


def test_provider_failure_after_output_does_not_mix_providers(monkeypatch):
    nvidia_called = False

    async def broken_gemini(prompt):
        yield "Partial answer"
        raise RuntimeError("Connection lost")

    async def nvidia(prompt):
        nonlocal nvidia_called
        nvidia_called = True
        yield "Different answer"

    monkeypatch.setattr(generation, "_stream_gemini", broken_gemini)
    monkeypatch.setattr(generation, "_stream_nvidia", nvidia)

    with pytest.raises(RuntimeError):
        collect_events(
            generation.stream_answer(
                "Explain this",
                [{"text": "Reference material"}],
            )
        )

    assert nvidia_called is False


def test_empty_provider_response_uses_fallback(monkeypatch):
    async def empty_gemini(prompt):
        if False:
            yield

    async def working_nvidia(prompt):
        yield "Fallback answer"

    monkeypatch.setattr(generation, "_stream_gemini", empty_gemini)
    monkeypatch.setattr(generation, "_stream_nvidia", working_nvidia)

    events = collect_events(
        generation.stream_answer(
            "Explain this",
            [{"text": "Reference material"}],
        )
    )

    assert events[0]["provider"] == "nvidia"
    assert events[-1]["type"] == "done"


def test_closing_answer_stream_closes_provider_stream(monkeypatch):
    provider_closed = False

    async def pending_gemini(prompt):
        nonlocal provider_closed

        try:
            yield "First token"
            await asyncio.Event().wait()
        finally:
            provider_closed = True

    monkeypatch.setattr(generation, "_stream_gemini", pending_gemini)

    async def exercise():
        answer_stream = generation.stream_answer(
            "Explain this",
            [{"text": "Reference material"}],
        )

        try:
            metadata = await anext(answer_stream)
            token = await anext(answer_stream)
        finally:
            await answer_stream.aclose()

        return metadata, token

    metadata, token = asyncio.run(exercise())

    assert metadata["type"] == "metadata"
    assert token == {"type": "token", "text": "First token"}
    assert provider_closed is True