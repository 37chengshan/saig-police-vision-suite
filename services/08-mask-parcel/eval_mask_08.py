"""Order #08 offline verification & metric reporter for `shared/saig accept`."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
MODEL_DIR = BASE_DIR / "models" / "mask08"
REPORT_PATH = BASE_DIR / "runs" / "mask08" / "mask08_report.json"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", type=Path, default=REPORT_PATH)
    parser.add_argument("--model-dir", type=Path, default=MODEL_DIR)
    parser.add_argument("--check-local", action="store_true")
    args = parser.parse_args()

    head_path = args.model_dir / "mask08_head.json"
    if not head_path.is_file():
        raise SystemExit(f"Missing #08 frozen head: {head_path}")
    if not args.report.is_file():
        raise SystemExit(f"Missing #08 evaluation report: {args.report}")

    weight_files = list(args.model_dir.glob("*.safetensors")) + list(args.model_dir.glob("*.onnx"))
    total_mb = round(sum(f.stat().st_size for f in weight_files) / 1e6, 2)
    if total_mb > 100.0:
        raise SystemExit(f"Model total size {total_mb} MB exceeds 100 MB repo budget")

    head_sha = hashlib.sha256(head_path.read_bytes()).hexdigest()
    rep = json.loads(args.report.read_text(encoding="utf-8"))
    c1 = rep["class1_fullface"]
    c2 = rep["class2_parcel"]

    local_ms = rep.get("local_cpu_max_ms")
    if args.check_local or local_ms is None:
        import numpy as np
        from order08_mask_parcel import analyze_frame_08
        rng = np.random.default_rng(8)
        frames = [rng.integers(0, 255, (360, 480, 3), dtype=np.uint8) for _ in range(3)]
        analyze_frame_08(frames[0], enabled=True, in_window=True, model_dir=args.model_dir)
        times = [analyze_frame_08(fr, enabled=True, in_window=True, model_dir=args.model_dir)["ms"] for fr in frames[1:]]
        local_ms = round(max(times), 2)

    out = {
        "model_size_mb": total_mb,
        "class1_recall": float(c1["recall"]),
        "class1_fpr": float(c1["fpr"]),
        "both_classes_ok": 1 if c2.get("both_classes_supported") else 0,
        "fpr": float(c1["fpr"]),
        "local_cpu_max_ms": float(local_ms),
        "head_sha256": head_sha,
    }
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
