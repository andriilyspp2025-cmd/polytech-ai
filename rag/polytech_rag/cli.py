"""CLI: python3 -m polytech_rag ingest | retrieve "query" [--k 6] [--json]"""
from __future__ import annotations

import argparse
import json
import os
import sys

# allow running from repo root without install
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from polytech_rag.ingest import build_index  # noqa: E402
from polytech_rag.retrieve import Retriever  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(prog="polytech_rag")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_ing = sub.add_parser("ingest", help="Build the vector index from knowledge-base/")
    p_ing.add_argument("--kb-dir", default=None)
    p_ing.add_argument("--index", default=None)
    p_ing.add_argument("--backend", default="auto", choices=["auto", "hashing", "http", "sentence-transformers"])
    p_ing.add_argument("--model", default="")
    p_ing.add_argument("--max-chars", type=int, default=1200)

    p_ret = sub.add_parser("retrieve", help="Query the index")
    p_ret.add_argument("query")
    p_ret.add_argument("--index", default=None)
    p_ret.add_argument("--k", type=int, default=6)
    p_ret.add_argument("--lang", default=None, choices=["uk", "en"])
    p_ret.add_argument("--json", action="store_true")

    args = parser.parse_args()
    if args.cmd == "ingest":
        build_index(kb_dir=args.kb_dir, index_path=args.index, backend=args.backend,
                    model=args.model, max_chars=args.max_chars)
    elif args.cmd == "retrieve":
        r = Retriever(index_path=args.index)
        results = r.search(args.query, k=args.k, lang=args.lang)
        if args.json:
            print(json.dumps(results, ensure_ascii=False, indent=2))
        else:
            for i, res in enumerate(results, 1):
                print(f"\n[{i}] score={res['score']}  {res['doc_id']}  «{res['title']}»"
                      + (f" > {res['heading']}" if res["heading"] else ""))
                print(res["text"][:600])
                for s in res["sources"]:
                    print(f"    source: {s}")


if __name__ == "__main__":
    main()
