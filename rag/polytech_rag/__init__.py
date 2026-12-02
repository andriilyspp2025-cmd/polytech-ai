"""Polytech AI RAG engine — retrieval-augmented knowledge base for LPNU students.

Pure-stdlib by default (hashing embeddings + BM25 hybrid). Optional dense
embeddings via sentence-transformers or an OpenAI-compatible embeddings API.
"""

__version__ = "0.1.0"

from .retrieve import Retriever
from .ingest import build_index

__all__ = ["Retriever", "build_index", "__version__"]
