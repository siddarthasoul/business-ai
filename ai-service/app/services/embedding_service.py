from functools import cached_property
import os

import numpy as np
from sentence_transformers import SentenceTransformer


class EmbeddingService:
    def __init__(self, model_name: str | None = None):
        self._model_name = model_name or os.getenv(
            "EMBEDDING_MODEL",
            "sentence-transformers/all-MiniLM-L6-v2",
        )

    @property
    def model_name(self) -> str:
        return self._model_name

    @cached_property
    def model(self) -> SentenceTransformer:
        return SentenceTransformer(self.model_name)

    @property
    def dimensions(self) -> int:
        return self.model.get_sentence_embedding_dimension()

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []

        if any(not isinstance(text, str) or not text.strip() for text in texts):
            raise ValueError("Embedding input cannot contain empty text")

        vectors = self.model.encode(
            texts,
            batch_size=32,
            normalize_embeddings=True,
            convert_to_numpy=True,
            show_progress_bar=False,
        )

        if vectors.ndim != 2 or vectors.shape[1] != self.dimensions:
            raise RuntimeError("Embedding model returned an unexpected vector shape")

        if not np.isfinite(vectors).all():
            raise RuntimeError("Embedding model returned non-finite values")

        return vectors.astype(np.float32).tolist()

    def embed_query(self, text: str) -> list[float]:
        if not isinstance(text, str) or not text.strip():
            raise ValueError("Query cannot be empty")

        return self.embed_documents([text])[0]


embedding_service = EmbeddingService()
