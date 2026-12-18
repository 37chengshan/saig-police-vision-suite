#!/usr/bin/env python3
"""复现 #09 小模型（13.64 MB）与大模型（1.4 GB）在同一 56 张无头脸实拍裁片 × 10 条中文描述上的对比评测。"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from clothing import extract
from engine import Encoder, Index, row


def evaluate(approved_rows: list[tuple[int, bytes]], queries: dict[str, list[int]], use_large: bool) -> dict:
    os.environ["USE_LARGE_SIGLIP"] = "1" if use_large else "0"
    t0 = time.perf_counter()
    enc = Encoder()
    load_s = time.perf_counter() - t0
    idx = Index(enc)
    sample = [(row(data, "C1", "2026-12-18T14:30:00"), key) for key, data in approved_rows]
    labels = {r["id"]: key for r, key in sample}
    t_idx = time.perf_counter()
    idx.insert([r for r, _ in sample])
    index_s = time.perf_counter() - t_idx
    details = []
    for q, expected in queries.items():
        ts = time.perf_counter()
        top = [labels[h["id"]] for h in idx.query(q)["hits"]]
        ms = (time.perf_counter() - ts) * 1000.0
        details.append({"q": q, "expected": expected, "top5": top, "hit": bool(set(top) & set(expected)), "ms": round(ms, 2)})
    hits = sum(d["hit"] for d in details)
    return {
        "backend": getattr(enc, "backend", "unknown"),
        "weight_mb": getattr(enc, "weight_mb", 0),
        "top5_hits": hits,
        "total_queries": len(details),
        "load_s": round(load_s, 2),
        "index_56_s": round(index_s, 2),
        "avg_query_ms": round(sum(d["ms"] for d in details) / len(details), 2),
        "max_query_ms": round(max(d["ms"] for d in details), 2),
        "details": details,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Benchmark #09 tiny (13.64MB) vs large (1.4GB) dual-encoder")
    ap.add_argument("--coco-val", type=Path, required=True, help="Path to COCO 2017 root containing val2017/ & annotations/")
    ap.add_argument("--mode", choices=["tiny", "large", "both"], default="both")
    args = ap.parse_args()

    spec = json.loads((ROOT / "docs/clothes-key.json").read_text(encoding="utf-8"))
    rows = extract(args.coco_val)
    approved = [(k, d) for k, d in rows if k in spec["approved"]]
    out = {}
    if args.mode in ("tiny", "both"):
        out["tiny_13.64mb"] = evaluate(approved, spec["queries"], use_large=False)
    if args.mode in ("large", "both"):
        out["large_1.4gb"] = evaluate(approved, spec["queries"], use_large=True)
    print(json.dumps(out, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
