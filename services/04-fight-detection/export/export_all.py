#!/usr/bin/env python3
"""#04 街区安盾（激烈肢体冲突）· S3D 模型 ONNX / OpenVINO IR 导出与精度/延迟实测脚本。"""
from __future__ import annotations
import json, sys, time
from pathlib import Path
import numpy as np
import torch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
OUT = ROOT / "export" / "out"

def main() -> int:
    import onnx
    import onnxruntime as ort
    import openvino as ov
    from order04_conflict import load_conflict_model

    model, cfg, _ = load_conflict_model()
    model = model.float().eval().cpu()

    onnx_dir = OUT / "onnx"
    ov_dir = OUT / "openvino"
    onnx_dir.mkdir(parents=True, exist_ok=True)
    ov_dir.mkdir(parents=True, exist_ok=True)

    dummy = torch.randn(1, 3, 16, 112, 112)
    with torch.inference_mode():
        pt_logit = float(model(dummy).reshape(-1)[0].item())
        pt_prob = float(1.0 / (1.0 + np.exp(-pt_logit)))

    onnx_fp32 = onnx_dir / "conflict04_s3d_fp32.onnx"
    torch.onnx.export(
        model, (dummy,), str(onnx_fp32),
        input_names=["clip"], output_names=["logit"],
        opset_version=17, do_constant_folding=True, dynamo=False,
    )
    onnx.checker.check_model(str(onnx_fp32))

    x = dummy.numpy()
    sess = ort.InferenceSession(str(onnx_fp32), providers=["CPUExecutionProvider"])
    _ = sess.run(None, {"clip": x})
    t0 = time.perf_counter()
    for _ in range(3):
        ort_out = sess.run(None, {"clip": x})[0]
    ort_ms = round((time.perf_counter() - t0) * 1000.0 / 3.0, 2)
    ort_prob = float(1.0 / (1.0 + np.exp(-float(ort_out.reshape(-1)[0]))))

    core = ov.Core()
    ov_m = core.read_model(str(onnx_fp32))
    xml_path = ov_dir / "conflict04_s3d.xml"
    ov.save_model(ov_m, str(xml_path), compress_to_fp16=True)
    compiled = core.compile_model(str(xml_path), "CPU")
    _ = compiled([x])
    t1 = time.perf_counter()
    for _ in range(3):
        ov_res = compiled([x])
    ov_ms = round((time.perf_counter() - t1) * 1000.0 / 3.0, 2)
    ov_val = float(list(ov_res.values())[0].reshape(-1)[0])
    ov_prob = float(1.0 / (1.0 + np.exp(-ov_val)))
    ov_mb = round((xml_path.stat().st_size + xml_path.with_suffix(".bin").stat().st_size) / 1e6, 2)

    report = {
        "order": "04",
        "onnx_fp32": {"file": onnx_fp32.name, "mb": round(onnx_fp32.stat().st_size / 1e6, 2), "cpu_ms": ort_ms, "prob_diff_vs_pt": round(abs(pt_prob - ort_prob), 6)},
        "openvino_fp16": {"xml": xml_path.name, "mb": ov_mb, "cpu_ms": ov_ms, "prob_diff_vs_pt": round(abs(pt_prob - ov_prob), 6)},
    }
    (OUT / "benchmark_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
