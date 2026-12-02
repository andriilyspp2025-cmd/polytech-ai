#!/usr/bin/env python3
"""Retrieval evaluation: recall@k + MRR over eval_questions.json.

Usage:  python3 rag/eval/run_eval.py [--index rag/index/polytech-index.json]
Exit code 0 if mean recall@k >= 0.6, else 1.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from polytech_rag.retrieve import Retriever  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", default=os.path.join(HERE, "..", "index", "polytech-index.json"))
    ap.add_argument("--questions", default=os.path.join(HERE, "eval_questions.json"))
    args = ap.parse_args()

    with open(args.questions, encoding="utf-8") as f:
        suite = json.load(f)
    k = int(suite.get("k", 5))
    r = Retriever(index_path=args.index)

    recalls, mrrs = [], []
    failures = []
    print(f"{'q':<62} {'lang':<4} recall@{k}")
    for item in suite["questions"]:
        res = r.search(item["q"], k=k, lang=item.get("lang"))
        got = [x["doc_id"] for x in res]
        expect = set(item["expect"])
        hit = [d for d in got if d in expect]
        recall = len(set(hit)) / len(expect)
        rr = 0.0
        for i, d in enumerate(got, 1):
            if d in expect:
                rr = 1.0 / i
                break
        recalls.append(recall)
        mrrs.append(rr)
        ok = recall > 0
        if not ok:
            failures.append(item["q"])
        print(f"{item['q'][:60]:<62} {item.get('lang',''):<4} {recall:.2f}  got={got[:3]}"
              + ("" if ok else "   <-- MISS"))
    mr = sum(recalls) / len(recalls)
    mm = sum(mrrs) / len(mrrs)
    print(f"\nmean recall@{k} = {mr:.3f}   MRR = {mm:.3f}   questions = {len(recalls)}")
    if failures:
        print("Misses:")
        for f in failures:
            print("  -", f)
    return 0 if mr >= 0.6 else 1


if __name__ == "__main__":
    sys.exit(main())
