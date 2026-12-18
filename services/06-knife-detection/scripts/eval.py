#!/usr/bin/env python3
"""#06 管制刀具识别离线评测脚本：在指定留出目录上复现召回率、长条物误报率与单图 P95 延迟。"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.fp_guard import KnifeAdvisoryDetectorV2


def iter_images(folder: Path) -> list[Path]:
    exts = {".jpg", ".jpeg", ".png", ".webp"}
    if not folder.exists():
        return []
    return sorted(p for p in folder.rglob("*") if p.suffix.lower() in exts and p.is_file())


def eval_split(detector: KnifeAdvisoryDetectorV2, images: list[Path], threshold: float) -> dict:
    hits = 0
    latencies = []
    for p in images:
        t0 = time.perf_counter()
        res = detector.detect_bytes(p.read_bytes(), threshold=threshold)
        latencies.append((time.perf_counter() - t0) * 1000.0)
        if res.get("count", 0) > 0:
            hits += 1
    latencies.sort()
    n = len(images)
    p95 = latencies[int(0.95 * (n - 1))] if n else 0.0
    avg = sum(latencies) / n if n else 0.0
    return {
        "total": n,
        "flagged": hits,
        "rate": round(hits / n, 4) if n else 0.0,
        "avg_ms": round(avg, 2),
        "p95_ms": round(p95, 2),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Evaluate 10.33MB dual-stage knife advisory detector")
    ap.add_argument("--pos-dir", type=Path, help="Positive knife test images directory")
    ap.add_argument("--neg-dir", type=Path, help="Negative / long-object test images directory")
    ap.add_argument("--threshold", type=float, default=0.50, help="Detection threshold (default: 0.50)")
    ap.add_argument("--limit", type=int, default=0, help="Optional max images per split (0 = all)")
    args = ap.parse_args()

    detector = KnifeAdvisoryDetectorV2()
    # Warmup once
    out = {"model_weights_mb": detector.model_size_mb, "threshold": args.threshold}
    if args.pos_dir:
        imgs = iter_images(args.pos_dir)
        if args.limit > 0:
            imgs = imgs[: args.limit]
        out["positive_recall"] = eval_split(detector, imgs, args.threshold)
    if args.neg_dir:
        imgs = iter_images(args.neg_dir)
        if args.limit > 0:
            imgs = imgs[: args.limit]
        out["negative_fpr"] = eval_split(detector, imgs, args.threshold)
    print(json.dumps(out, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
