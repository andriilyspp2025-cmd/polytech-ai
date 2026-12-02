"""Embedding backends.

Backends (first match wins):
  1. explicit `backend` param / POLYTECH_EMBED_BACKEND env:
       "hashing" | "http" | "sentence-transformers" | "auto"
  2. "auto": sentence-transformers if importable, else hashing.
  3. "http": OpenAI-compatible POST {embed_base_url}/v1/embeddings
     (env POLYTECH_EMBED_BASE_URL, POLYTECH_EMBED_API_KEY, model from config).

All backends return vectors as either:
  - sparse: dict[int, float]  (hashing backend; dim = 2**15)
  - dense:  list[float]        (http / sentence-transformers)
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import urllib.request

from .text import terms, bigrams

HASH_DIM = 1 << 15


def _hash(term: str) -> int:
    # sha256[:8] — identical to the Node.js port in website/backend (rag.service.ts)
    return int.from_bytes(hashlib.sha256(term.encode("utf-8")).digest()[:8], "big") % HASH_DIM


class HashingEmbedder:
    """Sparse weighted bag-of-words embedder (unigrams + bigrams, IDF-weighted).
    Pure stdlib; deterministic; good lexical-semantic signal for hybrid RAG."""

    kind = "sparse"

    def __init__(self, idf: dict[str, float] | None = None, n_docs: int = 0):
        self.idf = idf or {}
        self.n_docs = n_docs

    def _features(self, text: str) -> list[str]:
        toks = terms(text)
        return toks + bigrams(toks)

    def _idf(self, feat: str) -> float:
        if feat in self.idf:
            return self.idf[feat]
        return math.log(1 + max(self.n_docs, 1))  # unseen term: max idf

    def embed(self, text: str) -> dict[int, float]:
        vec: dict[int, float] = {}
        for feat in self._features(text):
            h = _hash(feat)
            vec[h] = vec.get(h, 0.0) + self._idf(feat)
        norm = math.sqrt(sum(v * v for v in vec.values())) or 1.0
        return {h: v / norm for h, v in vec.items()}

    def fit_idf(self, docs_terms: list[list[str]]) -> None:
        """Compute IDF over a corpus (list of term lists)."""
        from collections import Counter

        n = len(docs_terms)
        df: Counter = Counter()
        for toks in docs_terms:
            for feat in set(toks + bigrams(toks)):
                df[feat] += 1
        self.n_docs = n
        self.idf = {feat: math.log((1 + n) / (1 + c)) + 1.0 for feat, c in df.items()}


class HttpEmbedder:
    """OpenAI-compatible embeddings over HTTP (e.g. Ollama /v1, vLLM, LM Studio)."""

    kind = "dense"

    def __init__(self, base_url: str, model: str, api_key: str = ""):
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.api_key = api_key

    def embed(self, text: str) -> list[float]:
        payload = json.dumps({"input": text, "model": self.model}).encode("utf-8")
        req = urllib.request.Request(
            f"{self.base_url}/v1/embeddings",
            data=payload,
            headers={"Content-Type": "application/json",
                     **({"Authorization": f"Bearer {self.api_key}"} if self.api_key else {})},
        )
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return [float(x) for x in data["data"][0]["embedding"]]


class SentenceTransformersEmbedder:
    kind = "dense"

    def __init__(self, model_name: str):
        from sentence_transformers import SentenceTransformer  # type: ignore

        self.model = SentenceTransformer(model_name)

    def embed(self, text: str) -> list[float]:
        return [float(x) for x in self.model.encode(text, normalize_embeddings=True)]


def make_embedder(backend: str = "auto", model: str = "", embed_base_url: str = "",
                  api_key: str = "", idf: dict[str, float] | None = None, n_docs: int = 0):
    """Factory. Returns (embedder, kind). Falls back to hashing on any failure."""
    backend = (backend or os.environ.get("POLYTECH_EMBED_BACKEND") or "auto").lower()
    if backend in ("auto", "sentence-transformers"):
        try:
            return SentenceTransformersEmbedder(model or "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"), "dense"
        except Exception:
            if backend == "sentence-transformers":
                raise
    if backend in ("auto", "http"):
        base = embed_base_url or os.environ.get("POLYTECH_EMBED_BASE_URL", "")
        if base:
            try:
                emb = HttpEmbedder(base, model or os.environ.get("POLYTECH_EMBED_MODEL", "nomic-embed-text"))
                emb.embed("ping")  # probe
                return emb, "dense"
            except Exception:
                pass
    return HashingEmbedder(idf=idf, n_docs=n_docs), "sparse"


def cosine(a, b, kind: str) -> float:
    if kind == "sparse":
        if len(a) > len(b):
            a, b = b, a
        return sum(v * b.get(h, 0.0) for h, v in a.items())
    # dense
    return sum(x * y for x, y in zip(a, b))
