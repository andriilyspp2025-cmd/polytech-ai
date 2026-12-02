"""Shared runtime: config, index, retrieval, prompt loading, LLM calls."""
from __future__ import annotations

import json
import os
import sys
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "rag"))

from polytech_rag.ingest import build_index  # noqa: E402
from polytech_rag.retrieve import Retriever  # noqa: E402
from polytech_rag.text import detect_lang  # noqa: E402


def load_config() -> dict:
    path = os.environ.get("POLYTECH_CONFIG") or os.path.join(ROOT, "config", "polytech.json")
    with open(path, encoding="utf-8") as f:
        cfg = json.load(f)
    cfg["_root"] = ROOT
    return cfg


def index_path(cfg: dict) -> str:
    return os.path.join(cfg["_root"], cfg["paths"]["index_path"])


def ensure_index(cfg: dict) -> Retriever:
    path = index_path(cfg)
    if not os.path.exists(path):
        build_index(
            kb_dir=os.path.join(cfg["_root"], cfg["paths"]["knowledge_base_dir"]),
            index_path=path,
            backend=cfg.get("embedding", {}).get("backend", "auto"),
            model=cfg.get("embedding", {}).get("model", ""),
            max_chars=cfg.get("chunking", {}).get("max_chars", 1200),
            overlap_chars=cfg.get("chunking", {}).get("overlap_chars", 220),
        )
    return Retriever(index_path=path, config=cfg)


def load_system_prompt(cfg: dict, lang: str) -> str:
    prompts_dir = os.path.join(cfg["_root"], cfg["paths"]["prompts_dir"])
    name = "system-prompt.en.md" if lang == "en" else "system-prompt.md"
    path = os.path.join(prompts_dir, name)
    if not os.path.exists(path):
        path = os.path.join(prompts_dir, "system-prompt.md")
    with open(path, encoding="utf-8") as f:
        return f.read()


def build_context(results: list[dict]) -> str:
    if not results:
        return "(База знань не дала релевантних фрагментів.)"
    parts = []
    for i, r in enumerate(results, 1):
        src = f"  Джерело: {r['sources'][0]}" if r.get("sources") else ""
        parts.append(f"<fragment {i} doc={r['doc_id']} score={r['score']}>{src}\n{r['text']}\n</fragment>")
    return "\n\n".join(parts)


def llm_chat(cfg: dict, messages: list[dict], mock: bool = False) -> str:
    """Call an OpenAI-compatible chat completions endpoint. mock=True returns a
    pipeline-testing stub containing the retrieved context."""
    llm = cfg.get("llm", {})
    if mock or os.environ.get("POLYTECH_LLM") == "mock":
        user = next((m["content"] for m in reversed(messages) if m["role"] == "user"), "")
        ctx = next((m["content"] for m in messages if m["role"] == "system" and "fragment" in m["content"]), "")
        return ("[MOCK LLM — pipeline test, no model call]\n"
                f"Query: {user[:200]}\n\nRetrieved context present: {'yes' if ctx else 'no'}")
    base = os.environ.get("POLYTECH_LLM_BASE_URL") or llm.get("base_url", "http://localhost:11434/v1")
    model = os.environ.get("POLYTECH_LLM_MODEL") or llm.get("model", "llama3.1")
    api_key = os.environ.get("POLYTECH_LLM_API_KEY") or llm.get("api_key", "")
    payload = json.dumps({
        "model": model,
        "messages": messages,
        "temperature": llm.get("temperature", 0.3),
        "max_tokens": llm.get("max_tokens", 2048),
    }).encode("utf-8")
    req = urllib.request.Request(
        base.rstrip("/") + "/chat/completions",
        data=payload,
        headers={"Content-Type": "application/json",
                 **({"Authorization": f"Bearer {api_key}"} if api_key else {})},
    )
    with urllib.request.urlopen(req, timeout=int(llm.get("timeout_s", 120))) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return data["choices"][0]["message"]["content"]


def answer(cfg: dict, retriever: Retriever, user_query: str, lang: str | None = None,
           k: int | None = None, mock: bool = False, history: list[dict] | None = None) -> dict:
    """Full RAG turn: retrieve -> build messages -> LLM. Returns answer + sources.
    Nothing about the user or the query is persisted."""
    lang = lang or detect_lang(user_query)
    results = retriever.search(user_query, k=k or cfg["retrieval"]["top_k"], lang=lang)
    context = build_context(results)
    system = load_system_prompt(cfg, lang)
    rag_note = (
        "КОНТЕКСТ З БАЗИ ЗНАНЬ ЛПНУ (використовуй як джерело фактів, цитуй джерела):\n\n"
        + context
    )
    messages = [{"role": "system", "content": system + "\n\n" + rag_note}]
    if history:
        messages.extend(history[-8:])  # bounded context window
    messages.append({"role": "user", "content": user_query})
    text = llm_chat(cfg, messages, mock=mock)
    return {
        "answer": text,
        "lang": lang,
        "sources": retriever.sources_of(results),
        "chunks": [{"doc_id": r["doc_id"], "title": r["title"], "heading": r["heading"],
                     "score": r["score"]} for r in results],
    }
