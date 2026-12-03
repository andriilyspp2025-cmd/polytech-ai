#!/usr/bin/env python3
"""Polytech AI — CLI assistant.

Usage:
  python3 app/assistant.py                      # interactive chat
  python3 app/assistant.py -q "Як обрати вибіркові дисципліни?"
  python3 app/assistant.py -q "..." --mock       # pipeline test without an LLM
  python3 app/assistant.py -q "..." --lang en

Access: in shared deployments only @lpnu.ua accounts are allowed (see app/auth.py).
Locally, pass --email your.name@lpnu.ua to simulate sign-in (dev only).
"""
from __future__ import annotations

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from auth import AuthError, SessionStore, allowed_domains, check_lpnu_email  # noqa: E402
from privacy import PrivacyGate  # noqa: E402
from rag_runtime import answer, ensure_index, load_config  # noqa: E402


def sign_in_local(email: str, cfg: dict) -> str:
    """Dev-mode sign-in: validates the @lpnu.ua domain only. Returns a session token."""
    check_lpnu_email(email, allowed_domains(cfg))
    return SessionStore(ttl_s=cfg.get("auth", {}).get("session_ttl_s", 3600)).create(email)


def main() -> None:
    ap = argparse.ArgumentParser(description="Polytech AI — асистент студента ЛПНУ")
    ap.add_argument("-q", "--query", help="Одноразове запитання (інакше — інтерактивний чат)")
    ap.add_argument("--lang", choices=["uk", "en"], default=None)
    ap.add_argument("--k", type=int, default=None, help="Скільки фрагментів RAG")
    ap.add_argument("--mock", action="store_true", help="Без LLM: показати лише RAG-pipeline")
    ap.add_argument("--email", default=os.environ.get("POLYTECH_EMAIL", ""),
                    help="Ваш @lpnu.ua email (dev sign-in)")
    args = ap.parse_args()

    cfg = load_config()
    gate = PrivacyGate(cfg)

    if args.email:
        try:
            sign_in_local(args.email, cfg)
            print(f"[auth] OK: {args.email} (@lpnu.ua access verified, dev mode)")
        except AuthError as e:
            print(f"[auth] DENIED: {e}", file=sys.stderr)
            sys.exit(2)

    retriever = ensure_index(cfg)
    print(f"[rag] index ready: {len(retriever.store.chunks)} chunks "
          f"({retriever.store.meta.get('backend')})")
    print(f"[privacy] log_queries={gate.log_queries} retention_days={gate.retention_days} "
          f"— розмови не зберігаються\n")

    def ask(q: str) -> None:
        res = answer(cfg, retriever, q, lang=args.lang, k=args.k, mock=args.mock)
        print("\n=== Polytech AI ===")
        print(res["answer"])
        if res["sources"]:
            print("\nДжерела:")
            for s in res["sources"]:
                print(f"  - {s}")
        print()

    if args.query:
        ask(args.query)
        return

    print("Polytech AI (interactive). Ctrl+C / 'exit' to quit.")
    history: list[dict] = []
    while True:
        try:
            q = input("you> ").strip()
        except (EOFError, KeyboardInterrupt):
            print("\nbye!")
            return
        if not q:
            continue
        if q.lower() in ("exit", "quit", "вихід"):
            print("bye!")
            return
        res = answer(cfg, retriever, q, lang=args.lang, k=args.k, mock=args.mock, history=history)
        history.append({"role": "user", "content": q})
        history.append({"role": "assistant", "content": res["answer"]})
        print("\n=== Polytech AI ===")
        print(res["answer"])
        if res["sources"]:
            print("\nДжерела:")
            for s in res["sources"]:
                print(f"  - {s}")
        print()


if __name__ == "__main__":
    main()
