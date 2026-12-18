#!/usr/bin/env python3
"""#03 安护守望（晕倒跌倒）· ONNX (OpenCV DNN / ORT) 与 OpenVINO IR 一键导出与延迟实测脚本。"""
from __future__ import annotations
import json, shutil, time
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "models" / "fall03"
OUT = ROOT / "export" / "out"

def main() -> int:
    import onnxruntime as ort
    import openvino as ov

    onnx_dir = OUT / "onnx"
    ov_dir = OUT / "openvino"
    onnx_dir.mkdir(parents=True, exist_ok=True)
    ov_dir.mkdir(parents=True, exist_ok=True)

    specs = [
        ("yolox_s_int8bq", MODELS / "yolox_s_int8bq.onnx", (1, 3, 640, 640)),
        ("rtmpose_t_fp16", MODELS / "rtmpose_t_fp16.onnx", (1, 3, 256, 192)),
    ]
    report = {"order": "03", "onnx": {}, "openvino": {}}
    core = ov.Core()

    for name, src, shape in specs:
        dst_onnx = onnx_dir / src.name
        shutil.copy2(src, dst_onnx)
        x = np.random.randn(*shape).astype(np.float32)

        # ONNX benchmark (ORT preferred; block-quantized INT8 uses OpenCV DNN natively)
        ort_out = None
        try:
            sess = ort.InferenceSession(str(dst_onnx), providers=["CPUExecutionProvider"])
            inp = sess.get_inputs()[0]
            _ = sess.run(None, {inp.name: x})
            t0 = time.perf_counter()
            for _ in range(5):
                ort_out = sess.run(None, {inp.name: x})[0]
            ms = round((time.perf_counter() - t0) * 1000.0 / 5.0, 2)
            report["onnx"][name] = {"file": src.name, "mb": round(src.stat().st_size / 1e6, 2), "runtime": "onnxruntime", "cpu_ms": ms}
        except Exception:
            net = cv2.dnn.readNetFromONNX(str(dst_onnx))
            net.setInput(x)
            _ = net.forward()
            t0 = time.perf_counter()
            for _ in range(5):
                net.setInput(x)
                ort_out = net.forward()
            ms = round((time.perf_counter() - t0) * 1000.0 / 5.0, 2)
            report["onnx"][name] = {"file": src.name, "mb": round(src.stat().st_size / 1e6, 2), "runtime": "opencv_dnn", "cpu_ms": ms}

        # OpenVINO IR FP16 conversion & CPU benchmark
        try:
            ov_m = core.read_model(str(dst_onnx))
            xml_path = ov_dir / f"{name}.xml"
            ov.save_model(ov_m, str(xml_path), compress_to_fp16=True)
            compiled = core.compile_model(str(xml_path), "CPU")
            _ = compiled([x])
            t1 = time.perf_counter()
            for _ in range(5):
                ov_res = compiled([x])
            ov_ms = round((time.perf_counter() - t1) * 1000.0 / 5.0, 2)
            ov_arr = list(ov_res.values())[0]
            max_diff = round(float(np.max(np.abs(ort_out - ov_arr))), 5) if ort_out is not None and ort_out.shape == ov_arr.shape else None
            sz_mb = round((xml_path.stat().st_size + xml_path.with_suffix(".bin").stat().st_size) / 1e6, 2)
            report["openvino"][name] = {"xml": xml_path.name, "mb": sz_mb, "cpu_ms": ov_ms, "max_diff_vs_onnx": max_diff}
        except Exception as exc:
            report["openvino"][name] = {"status": "fallback_opencv_dnn", "note": str(exc)[:120]}

    (OUT / "benchmark_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
