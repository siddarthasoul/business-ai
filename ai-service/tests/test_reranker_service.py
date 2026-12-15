import numpy as np
import pytest

from app.services.reranker_service import RerankerService


class FakeCrossEncoder:
    def __init__(self, scores):
        self.scores = np.asarray(scores)
        self.calls = []

    def predict(self, pairs, **kwargs):
        self.calls.append((pairs, kwargs))
        return self.scores


def test_reranker_sorts_documents_by_score():
    service = RerankerService("fake-model")
    model = FakeCrossEncoder([0.2, 0.9, 0.5])
    service.__dict__["model"] = model

    documents = [
        {"text": "First", "score": 0.8},
        {"text": "Second", "score": 0.7},
        {"text": "Third", "score": 0.6},
    ]

    results = service.rerank(query="test query", documents=documents)

    assert [item["text"] for item in results] == [
        "Second", "Third", "First"
    ]
    assert [item["rerank_score"] for item in results] == [
        0.9, 0.5, 0.2
    ]


def test_reranker_preserves_original_vector_score():
    service = RerankerService("fake-model")
    service.__dict__["model"] = FakeCrossEncoder([0.9])

    results = service.rerank(
        query="test",
        documents=[{"text": "Relevant", "score": 0.75}],
    )

    assert results[0]["vector_score"] == 0.75
    assert results[0]["rerank_score"] == 0.9
    assert "score" not in results[0]


def test_empty_documents_return_empty_list():
    service = RerankerService("fake-model")

    assert service.rerank(query="test", documents=[]) == []


def test_empty_query_is_rejected():
    service = RerankerService("fake-model")

    with pytest.raises(ValueError, match="Query cannot be empty"):
        service.rerank(query="  ", documents=[{"text": "Document"}])


@pytest.mark.parametrize(
    "documents",
    [
        [{"text": ""}],
        [{"text": "  "}],
        [{"missing": "text"}],
        [{"text": None}],
    ],
)
def test_invalid_document_text_is_rejected(documents):
    service = RerankerService("fake-model")

    with pytest.raises(ValueError, match="must contain text"):
        service.rerank(query="test", documents=documents)


def test_invalid_score_count_is_rejected():
    service = RerankerService("fake-model")
    service.__dict__["model"] = FakeCrossEncoder([0.1])

    with pytest.raises(RuntimeError, match="invalid scores"):
        service.rerank(
            query="test",
            documents=[
                {"text": "First"},
                {"text": "Second"},
            ],
        )


def test_non_finite_scores_are_rejected():
    service = RerankerService("fake-model")
    service.__dict__["model"] = FakeCrossEncoder([float("nan")])

    with pytest.raises(RuntimeError, match="invalid scores"):
        service.rerank(
            query="test",
            documents=[{"text": "Document"}],
        )


def test_reranker_does_not_mutate_input_documents():
    service = RerankerService("fake-model")
    service.__dict__["model"] = FakeCrossEncoder([0.9])

    document = {"text": "Relevant", "score": 0.75}
    original = document.copy()

    service.rerank(query="test", documents=[document])

    assert document == original
