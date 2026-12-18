"""Order #03 offline verification & metric reporter for `shared/saig accept`."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
MODEL_DIR = BASE_DIR / "models" / "fall03"
REPORT_PATH = BASE_DIR / "runs" / "fall03" / "fall03_report.json"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", type=Path, default=REPORT_PATH)
    parser.add_argument("--model-dir", type=Path, default=MODEL_DIR)
    parser.add_argument("--check-local", action="store_true", help="Benchmark real local CPU inference latency")
    args = parser.parse_args()

    head_path = args.model_dir / "fall03_head.json"
    if not head_path.is_file():
        raise SystemExit(f"Missing frozen head: {head_path}")
    if not args.report.is_file():
        raise SystemExit(f"Missing evaluation report: {args.report}")

    weight_files = list(args.model_dir.glob("*.onnx")) + list(args.model_dir.glob("*.safetensors"))
    total_mb = round(sum(f.stat().st_size for f in weight_files) / 1e6, 2)
    if total_mb > 20.0:
        raise SystemExit(f"Model total size {total_mb} MB exceeds 20 MB limit")

    head_sha = hashlib.sha256(head_path.read_bytes()).hexdigest()
    rep = json.loads(args.report.read_text(encoding="utf-8"))
    ur = rep["urfall_blind"]
    cauca = rep["caucafall_holdout"]
    if ur.get("head_sha256") and ur["head_sha256"] != head_sha:
        raise SystemExit("Head SHA-256 mismatch against blind-test report")

    local_ms = rep.get("local_cpu_max_ms")
    if args.check_local or local_ms is None:
        import numpy as np
        from order03_fall import extract_observation
        rng = np.random.default_rng(3)
        frames = [rng.integers(0, 255, (360, 480, 3), dtype=np.uint8) for _ in range(4)]
        extract_observation(frames[0], None, args.model_dir)
        times, prev = [], None
        for fr in frames[1:]:
            _, prev, ms = extract_observation(fr, prev, args.model_dir)
            times.append(ms)
        local_ms = round(max(times), 2)

    out = {
        "arch": rep.get("selected_student", "yolox_int8_rtmpose_fp16"),
        "model_size_mb": total_mb,
        "ur_recall": float(ur["recall"]),
        "ur_fpr": float(ur["fpr"]),
        "cauca_recall": float(cauca["recall"]),
        "cauca_fpr": float(cauca["fpr"]),
        "recall": float(ur["recall"]),
        "fpr": float(ur["fpr"]),
        "local_cpu_max_ms": float(local_ms),
        "head_sha256": head_sha,
    }
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
