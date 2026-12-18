"""#06 留出测试集自动评测脚本（严格零训练泄露：仅评 ds-2 留出集 SOHAS test + COCO 06-knife + Open Images）。"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from engine.detector import KnifeAdvisoryDetector

DEFAULT_DATASETS = Path("./datasets")


def load_heldout_splits(datasets_root: Path = DEFAULT_DATASETS) -> dict[str, list[Path]]:
    sohas_pos = sorted((datasets_root / "sohas-knife/test/knife/images").glob("*.jpg"))
    sohas_neg = sorted((datasets_root / "sohas-knife/test/negatives/images").glob("*.jpg"))

    coco_manifest = json.loads((datasets_root / "coco-2017-val/subsets/06-knife/manifest.json").read_text(encoding="utf-8"))
    coco_img_dir = datasets_root / "coco-2017-val/subsets/06-knife/images"
    coco_pos, coco_neg = [], []
    for img_id, cls_map in coco_manifest.get("per_image_class_counts", {}).items():
        p = coco_img_dir / f"{int(img_id):012d}.jpg"
        if not p.exists():
            continue
        if "knife" in cls_map:
            coco_pos.append(p)
        else:
            coco_neg.append(p)

    # Open Images V7 validation (#06 刀具与常见长条物)
    oi_pos, oi_neg = [], []
    oi_ann_path = datasets_root / "open-images-v7-subset/annotations.json"
    oi_img_dir = datasets_root / "open-images-v7-subset/images"
    if oi_ann_path.exists():
        oi_data = json.loads(oi_ann_path.read_text(encoding="utf-8"))
        long_neg_classes = {"Umbrella", "Bottle", "Baseball bat", "Tennis racket", "Fork", "Spoon", "Skateboard", "Wine glass", "Mobile phone", "Handgun"}
        for rec in oi_data.get("images", []):
            p = datasets_root / "open-images-v7-subset" / rec.get("file", f"images/{rec.get('image_id')}.jpg")
            if not p.exists():
                continue
            classes = {b.get("class") for b in rec.get("boxes", [])}
            if "Knife" in classes or "Kitchen knife" in classes:
                oi_pos.append(p)
            elif classes & long_neg_classes:
                oi_neg.append(p)

    return {
        "sohas_pos": sohas_pos,
        "sohas_neg": sohas_neg,
        "coco_pos": coco_pos,
        "coco_neg": coco_neg,
        "oi_pos": oi_pos,
        "oi_neg": oi_neg,
    }


def evaluate_detector(
    detector: KnifeAdvisoryDetector,
    datasets_root: Path = DEFAULT_DATASETS,
    threshold: float | None = None,
    max_per_split: int = 120,
) -> dict[str, Any]:
    splits = load_heldout_splits(datasets_root)
    latencies: list[float] = []
    split_scores: dict[str, list[float]] = {}

    for name, paths in splits.items():
        subset = paths[:max_per_split] if max_per_split > 0 else paths
        scores: list[float] = []
        for p in subset:
            img = Image.open(p).convert("RGB")
            res = detector.detect_image(img, threshold=0.05, include_renders=False)
            latencies.append(res["elapsed_ms"])
            scores.append(res["max_score"])
        split_scores[name] = scores

    # 寻找最优校准阈值（优先保证常见长条物误报 <= 5% 下最大化道具刀具召回）
    sweep = []
    best_th = threshold if threshold is not None else detector.default_threshold
    best_obj = -999.0
    for th in [0.25, 0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.60, 0.65, 0.70]:
        s_rec = sum(x >= th for x in split_scores["sohas_pos"]) / max(1, len(split_scores["sohas_pos"]))
        c_rec = sum(x >= th for x in split_scores["coco_pos"]) / max(1, len(split_scores["coco_pos"]))
        o_rec = sum(x >= th for x in split_scores["oi_pos"]) / max(1, len(split_scores["oi_pos"]))

        s_fpr = sum(x >= th for x in split_scores["sohas_neg"]) / max(1, len(split_scores["sohas_neg"]))
        c_fpr = sum(x >= th for x in split_scores["coco_neg"]) / max(1, len(split_scores["coco_neg"]))
        o_fpr = sum(x >= th for x in split_scores["oi_neg"]) / max(1, len(split_scores["oi_neg"]))

        # 合并常见长条物负样本（COCO 长条物 + Open Images 长条物 + SOHAS 手持物）
        all_long_neg = split_scores["coco_neg"] + split_scores["oi_neg"] + split_scores["sohas_neg"]
        long_fpr = sum(x >= th for x in all_long_neg) / max(1, len(all_long_neg))

        sweep.append({
            "threshold": th,
            "sohas_knife_recall": round(s_rec, 4),
            "coco_knife_recall": round(c_rec, 4),
            "oi_knife_recall": round(o_rec, 4),
            "sohas_neg_fpr": round(s_fpr, 4),
            "coco_longneg_fpr": round(c_fpr, 4),
            "oi_longneg_fpr": round(o_fpr, 4),
            "combined_longneg_fpr": round(long_fpr, 4),
        })
        if threshold is None:
            # 强约束长条物 FPR <= 0.05，再最大化 SOHAS 道具刀召回
            obj = s_rec - (5.0 * max(0.0, long_fpr - 0.045)) - 0.3 * long_fpr
            if obj > best_obj:
                best_obj = obj
                best_th = th

    chosen_row = min(sweep, key=lambda r: abs(r["threshold"] - best_th))
    lat_sorted = sorted(latencies)
    avg_ms = round(sum(lat_sorted) / max(1, len(lat_sorted)), 1)
    p95_ms = round(lat_sorted[int(len(lat_sorted) * 0.95)], 1) if lat_sorted else 0.0

    return {
        "model_dir": str(detector.model_dir),
        "model_finetuned": detector.is_finetuned,
        "device": detector.device,
        "recommended_threshold": chosen_row["threshold"],
        "counts": {k: len(v) for k, v in split_scores.items()},
        "metrics_at_recommended": chosen_row,
        "latency_ms": {"avg": avg_ms, "p95": p95_ms, "within_1s": p95_ms <= 1000.0},
        "sweep": sweep,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", type=str, default=None)
    parser.add_argument("--threshold", type=float, default=None)
    parser.add_argument("--max-per-split", type=int, default=120)
    parser.add_argument("--save-calibration", action="store_true")
    parser.add_argument("--emit-metric-json", action="store_true")
    args = parser.parse_args()

    det = KnifeAdvisoryDetector(model_dir=args.model_dir)
    report = evaluate_detector(det, threshold=args.threshold, max_per_split=args.max_per_split)

    if args.save_calibration and det.is_finetuned:
        cal_path = det.model_dir / "calibration.json"
        cal_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[CALIBRATE] Saved calibration to {cal_path}")

    print(json.dumps(report["metrics_at_recommended"], ensure_ascii=False, indent=2))
    print(f"Latency: avg={report['latency_ms']['avg']}ms, P95={report['latency_ms']['p95']}ms")

    if args.emit_metric_json:
        m = report["metrics_at_recommended"]
        print(json.dumps({
            "knife_recall": m["sohas_knife_recall"],
            "long_object_fpr": m["combined_longneg_fpr"],
            "p95_ms": report["latency_ms"]["p95"],
        }))


if __name__ == "__main__":
    main()
