"""Vector store: JSON-serializable index with chunks, embeddings, BM25 stats."""
from __future__ import annotations

import json
import math
import os
from collections import Counter

from .text import terms, bigrams


class VectorStore:
    def __init__(self):
        self.chunks: list[dict] = []
        self.vectors: dict[str, object] = {}      # chunk_id -> sparse dict | dense list
        self.vector_kind: str = "sparse"
        self.df: dict[str, int] = {}               # document frequency per feature
        self.n_docs: int = 0
        self.avgdl: float = 0.0
        self.meta: dict = {}

    # ---- BM25 helpers -------------------------------------------------
    def doc_freq(self, chunk: dict) -> Counter:
        toks = terms(chunk["text"])
        return Counter(set(toks + bigrams(toks)))

    def finalize_bm25(self) -> None:
        df: Counter = Counter()
        total = 0
        for ch in self.chunks:
            df.update(self.doc_freq(ch))
            total += len(terms(ch["text"]))
        self.df = dict(df)
        self.n_docs = len(self.chunks)
        self.avgdl = (total / self.n_docs) if self.n_docs else 0.0

    def idf_map(self) -> dict[str, float]:
        n = max(self.n_docs, 1)
        return {feat: math.log((1 + n) / (1 + c)) + 1.0 for feat, c in self.df.items()}

    def bm25(self, query_terms: list[str], chunk: dict, k1: float = 1.5, b: float = 0.75) -> float:
        if not self.n_docs:
            return 0.0
        tf: Counter = Counter(terms(chunk["text"]))
        dl = sum(tf.values())
        score = 0.0
        for t in set(query_terms):
            idf = math.log((1 + self.n_docs) / (1 + self.df.get(t, 0))) + 1.0
            f = tf.get(t, 0)
            score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * dl / (self.avgdl or 1.0)))
        return score

    # ---- persistence --------------------------------------------------
    def save(self, path: str) -> None:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(
                {
                    "meta": self.meta,
                    "vector_kind": self.vector_kind,
                    "chunks": self.chunks,
                    "vectors": self.vectors,
                    "df": self.df,
                    "n_docs": self.n_docs,
                    "avgdl": self.avgdl,
                },
                f,
                ensure_ascii=False,
            )

    @classmethod
    def load(cls, path: str) -> "VectorStore":
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        store = cls()
        store.meta = data.get("meta", {})
        store.vector_kind = data.get("vector_kind", "sparse")
        store.chunks = data.get("chunks", [])
        store.vectors = data.get("vectors", {})
        store.df = data.get("df", {})
        store.n_docs = data.get("n_docs", 0)
        store.avgdl = data.get("avgdl", 0.0)
        return store
