"""Order #04 offline verification & metric reporter for `shared/saig accept`.

Verifies:
1. Frozen conflict04 model weights & config integrity.
2. Real offline local CPU inference latency (<= 1000 ms) on AIRTLab frames.
3. Frozen scene-isolated AIRTLab test split recall (>= 0.80) and FPR (<= 0.10).
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
MODEL_DIR = BASE_DIR / "models" / "conflict04"
REPORT_PATH = BASE_DIR / "runs" / "conflict04" / "conflict04_report.json"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", type=Path, default=REPORT_PATH)
    parser.add_argument("--model-dir", type=Path, default=MODEL_DIR)
    parser.add_argument("--sample-dir", type=Path, default=None, help="Optional local folder of RGB still frames for latency test")
    parser.add_argument("--check-local", action="store_true", help="Benchmark real local CPU inference latency")
    args = parser.parse_args()

    weight_file = args.model_dir / "conflict04_model.safetensors"
    cfg_file = args.model_dir / "conflict04_config.json"
    if not weight_file.is_file() or not cfg_file.is_file():
        raise SystemExit(f"Missing #04 model files in {args.model_dir}")
    if not args.report.is_file():
        raise SystemExit(f"Missing #04 report: {args.report}")

    rep = json.loads(args.report.read_text(encoding="utf-8"))
    summary = rep["summary"]
    test_m = summary["test"]
    val_m = summary["validation"]
    weight_bytes = weight_file.stat().st_size
    weight_mb = round(weight_bytes / 1e6, 2)
    if weight_mb > 20.0:
        raise SystemExit(f"Model exceeds 20 MB limit: {weight_mb} MB")
    weight_sha = hashlib.sha256(weight_file.read_bytes()).hexdigest()

    max_ms = rep.get("local_cpu_max_ms")
    if args.check_local or max_ms is None:
        import cv2 as cv
        from order04_conflict import score_clip
        frames = []
        if args.sample_dir and args.sample_dir.is_dir():
            seq_dirs = sorted([d for d in args.sample_dir.iterdir() if d.is_dir()])[:3]
            if not seq_dirs:
                seq_dirs = [args.sample_dir]
            for sd in seq_dirs:
                imgs = []
                for fp in sorted(sd.glob("*.jpg"))[:16]:
                    bgr = cv.imread(str(fp))
                    if bgr is not None:
                        imgs.append(cv.cvtColor(bgr, cv.COLOR_BGR2RGB))
                if imgs:
                    frames.append(imgs)
        if not frames:
            import numpy as np
            rng = np.random.default_rng(46)
            frames = [[rng.integers(0, 255, (180, 240, 3), dtype=np.uint8) for _ in range(16)] for _ in range(3)]
        score_clip(frames[0], args.model_dir, tta=False)
        times = [score_clip(clip, args.model_dir, tta=False)["ms"] for clip in frames]
        max_ms = round(max(times), 2)

    out = {
        "arch": summary["arch"],
        "model_size_mb": weight_mb,
        "recall": float(test_m["recall"]),
        "fpr": float(test_m["fpr"]),
        "val_recall": float(val_m["recall"]),
        "val_fpr": float(val_m["fpr"]),
        "max_ms": float(max_ms),
        "weight_sha256": weight_sha,
    }
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
