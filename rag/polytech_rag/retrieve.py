"""Hybrid retrieval: dense/hashing cosine + BM25, with per-doc caps and
near-duplicate suppression (MMR-lite)."""
from __future__ import annotations

import math
import os

from .embed import make_embedder, cosine
from .store import VectorStore
from .text import terms, bigrams, detect_lang, jaccard

DEFAULT_INDEX = os.path.join(os.path.dirname(__file__), "..", "index", "polytech-index.json")


class Retriever:
    def __init__(self, index_path: str | None = None, config: dict | None = None):
        self.index_path = os.path.abspath(index_path or DEFAULT_INDEX)
        self.store = VectorStore.load(self.index_path)
        cfg = (config or {}).get("retrieval", {})
        self.top_k = int(cfg.get("top_k", 6))
        self.max_per_doc = int(cfg.get("max_chunks_per_doc", 2))
        self.dense_w = float(cfg.get("dense_weight", 0.55))
        self.bm25_w = float(cfg.get("bm25_weight", 0.45))
        self.min_score = float(cfg.get("min_score", 0.02))
        self.lang_boost = float(cfg.get("lang_boost", 0.08))
        self.topic_boost = float(cfg.get("topic_boost", 0.08))
        self.dup_jaccard = float(cfg.get("dup_jaccard", 0.85))
        self.embedder, self.kind = make_embedder(
            backend=(config or {}).get("embedding", {}).get("backend", "auto"),
            model=(config or {}).get("embedding", {}).get("model", ""),
            idf=self.store.idf_map(),
            n_docs=self.store.n_docs,
        )
        if self.kind == "sparse":
            # reload vectors as int-keyed dicts for fast dot products
            self.store.vectors = {
                cid: {int(h): v for h, v in vec.items()} for cid, vec in self.store.vectors.items()
            }

    def _query_lang(self, query: str) -> str:
        return detect_lang(query)

    def search(self, query: str, k: int | None = None, lang: str | None = None) -> list[dict]:
        k = k or self.top_k
        qlang = lang or self._query_lang(query)
        q_terms = terms(query) + bigrams(terms(query))
        q_vec = self.embedder.embed(query)

        scored: list[tuple[float, dict]] = []
        bm25_scores: dict[str, float] = {}
        for ch in self.store.chunks:
            bm = self.store.bm25(terms(query), ch)
            bm25_scores[ch["chunk_id"]] = bm
        max_bm = max(bm25_scores.values()) if bm25_scores else 1.0
        max_bm = max_bm or 1.0

        for ch in self.store.chunks:
            vec = self.store.vectors.get(ch["chunk_id"])
            dense = cosine(q_vec, vec, self.kind) if vec is not None else 0.0
            dense = max(dense, 0.0)
            bm = bm25_scores[ch["chunk_id"]] / max_bm
            score = self.dense_w * dense + self.bm25_w * bm
            if ch.get("lang", "uk") == qlang:
                score += self.lang_boost
            qset = set(q_terms)
            if qset & set(t.lower() for t in ch.get("topics", [])):
                score += self.topic_boost
            if score >= self.min_score:
                qset_terms = set(terms(query))
                matched = len(qset_terms & set(terms(ch["text"])))
                scored.append((score, ch, matched))

        scored.sort(key=lambda x: x[0], reverse=True)

        # Relevance gate: drop hash-collision junk — keep only hits that contain an
        # actual query term, or are very strong matches relative to the top hit.
        top = scored[0][0] if scored else 0.0
        threshold = max(0.12, 0.45 * top)
        relevant = [s for s in scored if s[0] >= threshold and (s[2] > 0 or s[0] >= 0.55 * top)]

        # MMR-lite: suppress near-duplicates and cap chunks per document
        selected: list[tuple[float, dict]] = []
        per_doc: dict[str, int] = {}
        for score, ch, _matched in relevant:
            if len(selected) >= max(k * 3, k):
                break
            if per_doc.get(ch["doc_id"], 0) >= self.max_per_doc:
                continue
            tokset = set(terms(ch["text"]))
            if any(jaccard(tokset, set(terms(s[1]["text"]))) > self.dup_jaccard for s in selected):
                continue
            selected.append((score, ch))
            per_doc[ch["doc_id"]] = per_doc.get(ch["doc_id"], 0) + 1
            if len(selected) >= k:
                break

        results = []
        for score, ch in selected:
            results.append(
                {
                    "chunk_id": ch["chunk_id"],
                    "doc_id": ch["doc_id"],
                    "title": ch["title"],
                    "heading": ch["heading"],
                    "lang": ch.get("lang", "uk"),
                    "score": round(score, 4),
                    "text": ch["text"],
                    "sources": ch.get("sources", []),
                }
            )
        return results

    def sources_of(self, results: list[dict]) -> list[str]:
        seen: list[str] = []
        for r in results:
            for s in r.get("sources", []):
                if s not in seen:
                    seen.append(s)
        return seen
