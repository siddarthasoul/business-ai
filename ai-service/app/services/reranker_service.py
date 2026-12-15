from functools import cached_property
import os

import numpy as np
from sentence_transformers import CrossEncoder


class RerankerService:
    def __init__(self, model_name: str | None = None):
        self._model_name = model_name or os.getenv(
            "RERANKER_MODEL",
            "cross-encoder/ms-marco-MiniLM-L-6-v2",
        )

    @property
    def model_name(self) -> str:
        return self._model_name

    @cached_property
    def model(self) -> CrossEncoder:
        return CrossEncoder(self.model_name)

    def rerank(
        self,
        *,
        query: str,
        documents: list[dict],
    ) -> list[dict]:
        if not query.strip():
            raise ValueError("Query cannot be empty")

        if not documents:
            return []

        if any(
            not isinstance(doc.get("text"), str) or not doc["text"].strip()
            for doc in documents
        ):
            raise ValueError("Reranking documents must contain text")

        pairs = [[query, doc["text"]] for doc in documents]

        scores = self.model.predict(
            pairs,
            batch_size=16,
            show_progress_bar=False,
        )

        scores = np.asarray(scores).reshape(-1)

        if len(scores) != len(documents) or not np.isfinite(scores).all():
            raise RuntimeError("Reranker returned invalid scores")

        reranked = []

        for document, score in zip(documents, scores):
            result = dict(document)
            result["vector_score"] = result.pop("score", None)
            result["rerank_score"] = float(score)
            reranked.append(result)

        return sorted(
            reranked,
            key=lambda item: item["rerank_score"],
            reverse=True,
        )


reranker_service = RerankerService()
