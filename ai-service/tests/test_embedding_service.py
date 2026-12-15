import numpy as np
import pytest

from app.services.embedding_service import EmbeddingService


class FakeEmbeddingModel:
    def __init__(self, vectors, dimensions=3):
        self.vectors = np.asarray(vectors, dtype=np.float32)
        self.dimensions = dimensions
        self.calls = []

    def get_sentence_embedding_dimension(self):
        return self.dimensions

    def encode(self, texts, **kwargs):
        self.calls.append((texts, kwargs))
        return self.vectors


def test_embed_documents_returns_normalized_vectors():
    service = EmbeddingService("fake-model")
    model = FakeEmbeddingModel([[0.6, 0.8, 0.0]])
    service.__dict__["model"] = model

    result = service.embed_documents(["hello"])

    assert result == [[pytest.approx(0.6), pytest.approx(0.8), pytest.approx(0.0)]]
    assert model.calls[0][1]["normalize_embeddings"] is True


def test_empty_document_list_returns_empty_list():
    service = EmbeddingService("fake-model")

    assert service.embed_documents([]) == []


@pytest.mark.parametrize("texts", [[""], ["hello", "  "], [None]])
def test_invalid_document_text_is_rejected(texts):
    service = EmbeddingService("fake-model")

    with pytest.raises(ValueError, match="empty text"):
        service.embed_documents(texts)


def test_embed_query_rejects_empty_query():
    service = EmbeddingService("fake-model")

    with pytest.raises(ValueError, match="Query cannot be empty"):
        service.embed_query("  ")


def test_unexpected_embedding_dimensions_are_rejected():
    service = EmbeddingService("fake-model")
    model = FakeEmbeddingModel([[0.1, 0.2]], dimensions=3)
    service.__dict__["model"] = model

    with pytest.raises(RuntimeError, match="unexpected vector shape"):
        service.embed_documents(["hello"])


def test_non_finite_embedding_values_are_rejected():
    service = EmbeddingService("fake-model")
    model = FakeEmbeddingModel([[float("nan"), 0.2, 0.3]])
    service.__dict__["model"] = model

    with pytest.raises(RuntimeError, match="non-finite"):
        service.embed_documents(["hello"])


def test_embed_query_uses_document_embedding_pipeline():
    service = EmbeddingService("fake-model")
    model = FakeEmbeddingModel([[0.1, 0.2, 0.3]])
    service.__dict__["model"] = model

    result = service.embed_query("What is RAG?")

    assert len(result) == 3
    assert model.calls[0][0] == ["What is RAG?"]
