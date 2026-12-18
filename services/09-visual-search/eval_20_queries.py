#!/usr/bin/env python3
"""Evaluate #09 Chinese text-to-image retrieval Top-5 hit rate on 20 realistic street queries (240 full-scene CC-BY photos)."""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from engine import Encoder, Index, fixtures


def run_eval(mode: str) -> dict:
    enc = Encoder(mode=mode)
    idx = Index(enc)
    t_load = time.perf_counter()
    rows = [r for r, _ in fixtures()]
    idx.insert(rows, ROOT / f"demo_{enc.backend}.npz")
    index_sec = round(time.perf_counter() - t_load, 2)

    manifest = json.loads((ROOT / "fixtures" / "street_manifest.json").read_text(encoding="utf-8"))
    queries = manifest["eval_queries"]
    file_to_caps = {it["file"]: " / ".join(it.get("captions_zh") or []) for it in manifest["items"]}

    hit5 = 0
    hit1 = 0
    details = []
    latencies = []
    for q in queries:
        qtext = q["query"]
        gt = set(q["gt_files"])
        t0 = time.perf_counter()
        res = idx.query(description=qtext, top_k=5)
        ms = round((time.perf_counter() - t0) * 1000.0, 1)
        latencies.append(ms)
        top5 = [h["name"] for h in res["hits"][:5]]
        ok5 = any(f in gt for f in top5)
        ok1 = bool(top5 and top5[0] in gt)
        hit5 += int(ok5)
        hit1 += int(ok1)
        matched_cnt = sum(1 for f in top5 if f in gt)
        details.append({
            "query": qtext,
            "top1_hit": ok1,
            "top5_hit": ok5,
            "top5_matched": matched_cnt,
            "ms": ms,
            "top1_file": top5[0] if top5 else "",
            "top1_caption": file_to_caps.get(top5[0], "") if top5 else "",
        })

    return {
        "mode": enc.backend,
        "model_name": enc.display_name,
        "weight_mb": enc.weight_mb,
        "gallery_size": len(idx.items),
        "index_sec": index_sec,
        "top1_hits": hit1,
        "top5_hits": hit5,
        "total_queries": len(queries),
        "top5_rate": round(hit5 / max(1, len(queries)), 4),
        "avg_ms": round(sum(latencies) / max(1, len(latencies)), 1),
        "details": details,
    }


def main() -> int:
    modes = sys.argv[1:] or ["chinese_clip", "tiny"]
    out = {}
    for m in modes:
        res = run_eval(m)
        out[m] = res
        print(f"=== {res['model_name']} ({res['weight_mb']} MiB) ===")
        print(f"Gallery={res['gallery_size']} | Top-5={res['top5_hits']}/{res['total_queries']} ({res['top5_rate']*100:.1f}%) | Top-1={res['top1_hits']}/{res['total_queries']} | Avg={res['avg_ms']} ms")
        for d in res["details"]:
            mark = "PASS" if d["top5_hit"] else "MISS"
            print(f"  [{mark}] {d['query']} -> Top5命中 {d['top5_matched']}/5 ({d['ms']}ms) | Top1: {d['top1_caption'][:42]}")
    (ROOT / "eval_20_report.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
