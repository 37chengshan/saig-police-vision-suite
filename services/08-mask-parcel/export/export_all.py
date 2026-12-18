#!/usr/bin/env python3
"""#08 慧眼巡检（遮挡物与超大件包裹）· ONNX / OpenVINO IR 导出与精度/延迟实测脚本。"""
from __future__ import annotations
import json, sys, time
from pathlib import Path
import numpy as np
import torch
import torch.nn as nn

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
OUT = ROOT / "export" / "out"

class SsdHeadWrapper(nn.Module):
    def __init__(self, det: nn.Module):
        super().__init__()
        self.backbone = det.backbone
        self.head = det.head
    def forward(self, x: torch.Tensor):
        feats = list(self.backbone(x).values())
        out = self.head(feats)
        return out["cls_logits"], out["bbox_regression"]

def main() -> int:
    import onnx
    import onnxruntime as ort
    import openvino as ov
    from order08_mask_parcel import load_mask08_models

    det, cls_net, head, _ = load_mask08_models()
    det = det.float().eval().cpu()
    cls_net = cls_net.float().eval().cpu()

    onnx_dir = OUT / "onnx"
    ov_dir = OUT / "openvino"
    onnx_dir.mkdir(parents=True, exist_ok=True)
    ov_dir.mkdir(parents=True, exist_ok=True)
    core = ov.Core()
    report = {"order": "08", "onnx": {}, "openvino": {}}

    # 1. MobileNetV3-Large object classifier
    dummy_cls = torch.randn(1, 3, 224, 224)
    with torch.inference_mode():
        pt_cls = torch.softmax(cls_net(dummy_cls), dim=-1).numpy()
    cls_onnx = onnx_dir / "mask08_mv3_large_fp32.onnx"
    torch.onnx.export(cls_net, (dummy_cls,), str(cls_onnx), input_names=["crop"], output_names=["logits"], opset_version=17, do_constant_folding=True, dynamo=False)
    onnx.checker.check_model(str(cls_onnx))

    sess = ort.InferenceSession(str(cls_onnx), providers=["CPUExecutionProvider"])
    _ = sess.run(None, {"crop": dummy_cls.numpy()})
    t0 = time.perf_counter()
    for _ in range(5):
        ort_logits = sess.run(None, {"crop": dummy_cls.numpy()})[0]
    ort_ms = round((time.perf_counter() - t0) * 1000.0 / 5.0, 2)
    ex = np.exp(ort_logits - ort_logits.max(axis=-1, keepdims=True))
    ort_p = ex / ex.sum(axis=-1, keepdims=True)
    report["onnx"]["mv3_large"] = {"file": cls_onnx.name, "mb": round(cls_onnx.stat().st_size / 1e6, 2), "cpu_ms": ort_ms, "max_prob_diff": round(float(np.max(np.abs(pt_cls - ort_p))), 6)}

    ov_m = core.read_model(str(cls_onnx))
    xml_cls = ov_dir / "mask08_mv3_large.xml"
    ov.save_model(ov_m, str(xml_cls), compress_to_fp16=True)
    c_cls = core.compile_model(str(xml_cls), "CPU")
    _ = c_cls([dummy_cls.numpy()])
    t1 = time.perf_counter()
    for _ in range(5):
        ov_out = list(c_cls([dummy_cls.numpy()]).values())[0]
    ov_ms = round((time.perf_counter() - t1) * 1000.0 / 5.0, 2)
    ex2 = np.exp(ov_out - ov_out.max(axis=-1, keepdims=True))
    ov_p = ex2 / ex2.sum(axis=-1, keepdims=True)
    ov_mb = round((xml_cls.stat().st_size + xml_cls.with_suffix(".bin").stat().st_size) / 1e6, 2)
    report["openvino"]["mv3_large"] = {"xml": xml_cls.name, "mb": ov_mb, "cpu_ms": ov_ms, "max_prob_diff": round(float(np.max(np.abs(pt_cls - ov_p))), 6)}

    # 2. SSDLite320 backbone + detection head
    ssd_w = SsdHeadWrapper(det).eval()
    dummy_ssd = torch.randn(1, 3, 320, 320)
    with torch.inference_mode():
        pt_l, pt_b = ssd_w(dummy_ssd)
    ssd_onnx = onnx_dir / "mask08_ssdlite_backbone_fp32.onnx"
    torch.onnx.export(ssd_w, (dummy_ssd,), str(ssd_onnx), input_names=["image"], output_names=["cls_logits", "bbox_regression"], opset_version=17, do_constant_folding=True, dynamo=False)
    onnx.checker.check_model(str(ssd_onnx))

    sess2 = ort.InferenceSession(str(ssd_onnx), providers=["CPUExecutionProvider"])
    _ = sess2.run(None, {"image": dummy_ssd.numpy()})
    t2 = time.perf_counter()
    for _ in range(5):
        o_l, o_b = sess2.run(None, {"image": dummy_ssd.numpy()})
    ort2_ms = round((time.perf_counter() - t2) * 1000.0 / 5.0, 2)
    report["onnx"]["ssdlite320"] = {"file": ssd_onnx.name, "mb": round(ssd_onnx.stat().st_size / 1e6, 2), "cpu_ms": ort2_ms, "max_logit_diff": round(float(np.max(np.abs(pt_l.numpy() - o_l))), 5)}

    ov_m2 = core.read_model(str(ssd_onnx))
    xml_ssd = ov_dir / "mask08_ssdlite.xml"
    ov.save_model(ov_m2, str(xml_ssd), compress_to_fp16=True)
    c_ssd = core.compile_model(str(xml_ssd), "CPU")
    _ = c_ssd([dummy_ssd.numpy()])
    t3 = time.perf_counter()
    for _ in range(5):
        ov_l = list(c_ssd([dummy_ssd.numpy()]).values())[0]
    ov2_ms = round((time.perf_counter() - t3) * 1000.0 / 5.0, 2)
    ov2_mb = round((xml_ssd.stat().st_size + xml_ssd.with_suffix(".bin").stat().st_size) / 1e6, 2)
    report["openvino"]["ssdlite320"] = {"xml": xml_ssd.name, "mb": ov2_mb, "cpu_ms": ov2_ms, "max_logit_diff": round(float(np.max(np.abs(pt_l.numpy() - ov_l))), 5)}

    (OUT / "benchmark_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
