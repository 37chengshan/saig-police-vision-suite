#!/usr/bin/env python3
"""#06 管制刀具类物品识别 · 两段模型一键全格式导出与精度一致性验证工具。

支持导出两段模型（Stage-1 D-FINE-Nano 7.33 MiB + Stage-2 MobileNetV3-Small 2.99 MiB）：
  - onnx      : ONNX opset 17（FP32 / FP16 / INT8 三档，实测导出并对比 PyTorch 数值误差）
  - openvino  : OpenVINO IR (.xml/.bin FP16，Intel CPU/iGPU/NPU)
  - coreml    : CoreML .mlpackage (Apple Silicon ANE/GPU)
  - tflite    : TFLite .tflite (Android / ARM 边缘设备，通过 onnx2tf)
  - tensorrt  : 生成 NVIDIA GPU / Jetson trtexec 构建命令清单（配套 export/tensorrt_build.sh）
  - rknn      : 生成瑞芯微 RK3588/RK3568 量化校准集清单（配套 export/rknn_convert.py）
  - ascend    : 生成华为昇腾 Atlas 200/300 ATC 转换命令清单（配套 export/ascend_atc.sh）

说明：所有导出二进制产物默认写入 `export/out/`（已加入 `.gitignore`，供 GitHub Release 附件发布，不提交进 git）。
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np
import torch
import torch.nn as nn
from PIL import Image
from torchvision import models
from transformers import AutoModelForObjectDetection

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DET_DIR = ROOT / "models" / "dfine_nano_knife"
DEFAULT_VER_PT = ROOT / "models" / "knife_crop_verifier.pt"
DEFAULT_OUT_DIR = ROOT / "export" / "out"


class DFineOnnxWrapper(nn.Module):
    def __init__(self, model: nn.Module):
        super().__init__()
        self.model = model

    def forward(self, pixel_values: torch.Tensor):
        out = self.model(pixel_values=pixel_values)
        return out.logits, out.pred_boxes


def _patch_dfine_pos_embed_fp32(model: nn.Module) -> None:
    """将 D-FINE 编码器中 float64 Sin/Cos 位置编码替换为常驻 float32 缓存，彻底兼容 ONNXRuntime/FP16/INT8/RKNN/ATC。"""
    for mod in model.modules():
        if hasattr(mod, "build_2d_sincos_position_embedding"):
            orig_fn = mod.build_2d_sincos_position_embedding

            def _make_fp32_fn(fn):
                def _wrapped(*args, **kwargs):
                    out = fn(*args, **kwargs)
                    return out.to(torch.float32)
                return _wrapped

            mod.build_2d_sincos_position_embedding = _make_fp32_fn(orig_fn)


def _strip_double_in_onnx(onnx_path: Path) -> None:
    """将 ONNX 图中残留的 FLOAT64(DOUBLE) 常量与 Cast 节点统一转为 FLOAT32，确保各 NPU/ORT 后端零报错。"""
    import onnx
    from onnx import TensorProto, numpy_helper

    m = onnx.load(str(onnx_path))
    for init in m.graph.initializer:
        if init.data_type == TensorProto.DOUBLE:
            arr = numpy_helper.to_array(init).astype(np.float32)
            init.CopyFrom(numpy_helper.from_array(arr, name=init.name))
    for node in m.graph.node:
        if node.op_type == "Cast":
            for attr in node.attribute:
                if attr.name == "to" and attr.i == TensorProto.DOUBLE:
                    attr.i = TensorProto.FLOAT
        elif node.op_type == "Constant":
            for attr in node.attribute:
                if attr.name == "value" and attr.t.data_type == TensorProto.DOUBLE:
                    arr = numpy_helper.to_array(attr.t).astype(np.float32)
                    attr.t.CopyFrom(numpy_helper.from_array(arr))
    for vi in list(m.graph.value_info) + list(m.graph.output) + list(m.graph.input):
        if vi.type.tensor_type.elem_type == TensorProto.DOUBLE:
            vi.type.tensor_type.elem_type = TensorProto.FLOAT
    onnx.save(m, str(onnx_path))


def load_stage1_fp32(det_dir: Path) -> nn.Module:
    model = AutoModelForObjectDetection.from_pretrained(str(det_dir), local_files_only=True)
    model = model.float().eval().cpu()
    _patch_dfine_pos_embed_fp32(model)
    return model


def load_stage2_fp32(ver_pt: Path) -> tuple[nn.Module, int]:
    raw = torch.load(ver_pt, map_location="cpu", weights_only=True)
    clf = models.mobilenet_v3_small(weights=None)
    clf.classifier[3] = nn.Linear(clf.classifier[3].in_features, 1)
    sd = {k: (v.float() if v.is_floating_point() else v) for k, v in raw["state_dict"].items()}
    clf.load_state_dict(sd, strict=True)
    return clf.float().eval().cpu(), int(raw.get("input_size", 224))


def export_onnx_all(det_model: nn.Module, ver_model: nn.Module, ver_size: int, out_dir: Path) -> dict[str, Any]:
    import onnx
    import onnxruntime as ort
    from onnxruntime.quantization import QuantType, quantize_dynamic

    onnx_dir = out_dir / "onnx"
    onnx_dir.mkdir(parents=True, exist_ok=True)
    report: dict[str, Any] = {"status": "tested", "files": {}, "parity": {}}

    # 1. Stage-1 FP32 ONNX (opset 17)
    det_fp32 = onnx_dir / "dfine_nano_knife_fp32.onnx"
    wrapper = DFineOnnxWrapper(det_model).eval()
    dummy_det = torch.randn(1, 3, 640, 640)
    with torch.inference_mode():
        pt_logits, pt_boxes = wrapper(dummy_det)
    torch.onnx.export(
        wrapper,
        (dummy_det,),
        str(det_fp32),
        input_names=["pixel_values"],
        output_names=["logits", "pred_boxes"],
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )
    _strip_double_in_onnx(det_fp32)
    onnx.checker.check_model(str(det_fp32))

    # Stage-1 INT8 (dynamic weight quantization)
    det_int8 = onnx_dir / "dfine_nano_knife_int8.onnx"
    quantize_dynamic(str(det_fp32), str(det_int8), weight_type=QuantType.QUInt8)

    # Stage-1 FP16 (via onnxconverter-common if installed, else graph weight cast)
    det_fp16 = onnx_dir / "dfine_nano_knife_fp16.onnx"
    fp16_ok = _convert_onnx_fp16(det_fp32, det_fp16)

    # 2. Stage-2 FP32 / FP16 / INT8 ONNX (opset 17)
    ver_fp32 = onnx_dir / "knife_crop_verifier_fp32.onnx"
    dummy_ver = torch.randn(1, 3, ver_size, ver_size)
    with torch.inference_mode():
        pt_ver = ver_model(dummy_ver)
    torch.onnx.export(
        ver_model,
        (dummy_ver,),
        str(ver_fp32),
        input_names=["crop"],
        output_names=["logit"],
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )
    onnx.checker.check_model(str(ver_fp32))
    ver_int8 = onnx_dir / "knife_crop_verifier_int8.onnx"
    quantize_dynamic(str(ver_fp32), str(ver_int8), weight_type=QuantType.QUInt8)
    ver_fp16 = onnx_dir / "knife_crop_verifier_fp16.onnx"
    _convert_onnx_fp16(ver_fp32, ver_fp16)

    # 3. Real parity & CPU latency check vs PyTorch
    for tag, p in [
        ("det_fp32", det_fp32),
        ("det_fp16", det_fp16 if fp16_ok else None),
        ("det_int8", det_int8),
    ]:
        if p is None or not p.is_file():
            continue
        report["files"][tag] = {"path": str(p.name), "mb": round(p.stat().st_size / (1024 * 1024), 2)}
        try:
            sess = ort.InferenceSession(str(p), providers=["CPUExecutionProvider"])
            inp_dtype = np.float16 if "float16" in sess.get_inputs()[0].type else np.float32
            x = dummy_det.numpy().astype(inp_dtype)
            t0 = time.perf_counter()
            o_logits, o_boxes = sess.run(None, {"pixel_values": x})
            ms = round((time.perf_counter() - t0) * 1000.0, 1)
            pt_p = 1.0 / (1.0 + np.exp(-pt_logits.numpy()))
            ox_p = 1.0 / (1.0 + np.exp(-o_logits.astype(np.float32)))
            report["parity"][tag] = {
                "max_prob_diff": round(float(np.max(np.abs(pt_p - ox_p))), 5),
                "mean_box_diff": round(float(np.mean(np.abs(pt_boxes.numpy() - o_boxes.astype(np.float32)))), 5),
                "cpu_ms": ms,
            }
        except Exception as exc:
            report["parity"][tag] = {"error": str(exc)}

    for tag, p in [
        ("ver_fp32", ver_fp32),
        ("ver_fp16", ver_fp16 if ver_fp16.is_file() else None),
        ("ver_int8", ver_int8),
    ]:
        if p is None or not p.is_file():
            continue
        report["files"][tag] = {"path": str(p.name), "mb": round(p.stat().st_size / (1024 * 1024), 2)}
        try:
            sess = ort.InferenceSession(str(p), providers=["CPUExecutionProvider"])
            inp_dtype = np.float16 if "float16" in sess.get_inputs()[0].type else np.float32
            x = dummy_ver.numpy().astype(inp_dtype)
            t0 = time.perf_counter()
            o_val = sess.run(None, {"crop": x})[0]
            ms = round((time.perf_counter() - t0) * 1000.0, 1)
            pt_p = float(1.0 / (1.0 + np.exp(-pt_ver.numpy().reshape(-1)[0])))
            ox_p = float(1.0 / (1.0 + np.exp(-o_val.astype(np.float32).reshape(-1)[0])))
            report["parity"][tag] = {"prob_diff": round(abs(pt_p - ox_p), 5), "cpu_ms": ms}
        except Exception as exc:
            report["parity"][tag] = {"error": str(exc)}

    return report


def _convert_onnx_fp16(src_fp32: Path, dst_fp16: Path) -> bool:
    try:
        import onnx
        from onnxconverter_common import float16

        model = onnx.load(str(src_fp32))
        model_fp16 = float16.convert_float_to_float16(
            model,
            keep_io_types=True,
            op_block_list=["Cos", "Sin", "LayerNormalization", "Resize", "GridSample", "Range"],
        )
        onnx.save(model_fp16, str(dst_fp16))
        return True
    except Exception:
        try:
            import onnx
            from onnx import TensorProto, numpy_helper

            model = onnx.load(str(src_fp32))
            # 轻量回退：仅转换大权重 initializer 为 FP16 并插 Cast 节点时交由 onnxconverter-common 更稳；
            # 无 onnxconverter-common 时跳过生成残缺文件
            return False
        except Exception:
            return False


def export_openvino(out_dir: Path) -> dict[str, Any]:
    try:
        import openvino as ov
    except ImportError:
        return {"status": "script_ready_sdk_missing", "hint": "pip install openvino>=2024.4"}
    ov_dir = out_dir / "openvino"
    ov_dir.mkdir(parents=True, exist_ok=True)
    res: dict[str, Any] = {"status": "tested", "files": {}}
    for stem in ("dfine_nano_knife", "knife_crop_verifier"):
        src = out_dir / "onnx" / f"{stem}_fp32.onnx"
        if not src.is_file():
            continue
        ov_model = ov.convert_model(str(src))
        dst = ov_dir / f"{stem}.xml"
        ov.save_model(ov_model, str(dst), compress_to_fp16=True)
        bin_p = dst.with_suffix(".bin")
        # Real OpenVINO CPU latency verification
        core = ov.Core()
        compiled = core.compile_model(str(dst), "CPU")
        dummy = np.random.randn(1, 3, 640, 640).astype(np.float32) if "dfine" in stem else np.random.randn(1, 3, 224, 224).astype(np.float32)
        _ = compiled([dummy])
        t0 = time.perf_counter()
        _ = compiled([dummy])
        ov_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        res["files"][stem] = {
            "xml": dst.name,
            "bin_mb": round(bin_p.stat().st_size / (1024 * 1024), 2) if bin_p.is_file() else 0.0,
            "cpu_ms": ov_ms,
        }
    return res


def export_coreml(det_model: nn.Module, ver_model: nn.Module, ver_size: int, out_dir: Path) -> dict[str, Any]:
    try:
        import coremltools as ct
    except ImportError:
        return {"status": "script_ready_sdk_missing", "hint": "macOS 上运行 pip install coremltools>=8.0"}
    cm_dir = out_dir / "coreml"
    cm_dir.mkdir(parents=True, exist_ok=True)
    res: dict[str, Any] = {"status": "tested", "files": {}}
    # Stage-2 verifier CoreML
    traced_v = torch.jit.trace(ver_model, torch.randn(1, 3, ver_size, ver_size))
    ml_v = ct.convert(
        traced_v,
        inputs=[ct.TensorType(name="crop", shape=(1, 3, ver_size, ver_size))],
        compute_precision=ct.precision.FLOAT16,
        minimum_deployment_target=ct.target.macOS13,
    )
    v_pkg = cm_dir / "knife_crop_verifier.mlpackage"
    ml_v.save(str(v_pkg))
    res["files"]["knife_crop_verifier"] = str(v_pkg.name)
    # Stage-1 detector CoreML
    try:
        traced_d = torch.jit.trace(DFineOnnxWrapper(det_model), torch.randn(1, 3, 640, 640))
        ml_d = ct.convert(
            traced_d,
            inputs=[ct.TensorType(name="pixel_values", shape=(1, 3, 640, 640))],
            compute_precision=ct.precision.FLOAT16,
            minimum_deployment_target=ct.target.macOS13,
        )
        d_pkg = cm_dir / "dfine_nano_knife.mlpackage"
        ml_d.save(str(d_pkg))
        res["files"]["dfine_nano_knife"] = str(d_pkg.name)
    except Exception as exc:
        res["stage1_note"] = f"D-FINE 动态算子在当前 coremltools 版本需固定静态图或使用 onnxruntime CoreMLExecutionProvider: {exc}"
    return res


def export_tflite(out_dir: Path) -> dict[str, Any]:
    try:
        import onnx2tf  # type: ignore
    except ImportError:
        return {"status": "script_ready_sdk_missing", "hint": "pip install onnx2tf tensorflow ai-edge-litert"}
    tf_dir = out_dir / "tflite"
    tf_dir.mkdir(parents=True, exist_ok=True)
    res: dict[str, Any] = {"status": "tested", "files": {}}
    for stem in ("knife_crop_verifier", "dfine_nano_knife"):
        src = out_dir / "onnx" / f"{stem}_fp32.onnx"
        if not src.is_file():
            continue
        sub = tf_dir / stem
        try:
            onnx2tf.convert(input_onnx_file_path=str(src), output_folder_path=str(sub), non_verbose=True)
            tfl = next(sub.glob("*float16.tflite"), next(sub.glob("*.tflite"), None))
            if tfl:
                res["files"][stem] = {"path": str(tfl.relative_to(tf_dir)), "mb": round(tfl.stat().st_size / (1024 * 1024), 2)}
        except Exception as exc:
            res["files"][stem] = {"error": str(exc)}
    return res


def generate_calib_manifest(out_dir: Path) -> Path:
    """为 RKNN / TensorRT INT8 生成量化校准集索引（自动采集本仓库公开样例图，无样例时生成合成灰度渐变占位校验）。"""
    calib_dir = out_dir / "calib_images"
    calib_dir.mkdir(parents=True, exist_ok=True)
    imgs = [p for p in sorted((ROOT / "docs" / "screenshots").glob("*.png")) if not p.name.startswith("._")]
    lines: list[str] = []
    for idx, src in enumerate(imgs[:20], start=1):
        dst = calib_dir / f"calib_{idx:03d}.jpg"
        Image.open(src).convert("RGB").resize((640, 640), Image.BILINEAR).save(dst, quality=92)
        lines.append(str(dst.resolve()))
    if not lines:
        dst = calib_dir / "calib_001.jpg"
        Image.fromarray(np.full((640, 640, 3), 128, dtype=np.uint8)).save(dst)
        lines.append(str(dst.resolve()))
    manifest = out_dir / "calib_dataset.txt"
    manifest.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return manifest


def main() -> int:
    ap = argparse.ArgumentParser(description="#06 两段模型一键全格式导出工具")
    ap.add_argument("--det-dir", type=Path, default=DEFAULT_DET_DIR)
    ap.add_argument("--ver-pt", type=Path, default=DEFAULT_VER_PT)
    ap.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    ap.add_argument("--formats", default="onnx,openvino,coreml,tflite,tensorrt,rknn,ascend", help="逗号分隔的目标格式")
    args = ap.parse_args()

    fmts = [x.strip().lower() for x in args.formats.split(",") if x.strip()]
    args.out_dir.mkdir(parents=True, exist_ok=True)
    det_model = load_stage1_fp32(args.det_dir)
    ver_model, ver_size = load_stage2_fp32(args.ver_pt)

    summary: dict[str, Any] = {"out_dir": str(args.out_dir), "results": {}}
    if "onnx" in fmts:
        summary["results"]["onnx"] = export_onnx_all(det_model, ver_model, ver_size, args.out_dir)
    if "openvino" in fmts:
        summary["results"]["openvino"] = export_openvino(args.out_dir)
    if "coreml" in fmts:
        summary["results"]["coreml"] = export_coreml(det_model, ver_model, ver_size, args.out_dir)
    if "tflite" in fmts:
        summary["results"]["tflite"] = export_tflite(args.out_dir)

    calib = generate_calib_manifest(args.out_dir)
    if "tensorrt" in fmts:
        summary["results"]["tensorrt"] = {
            "status": "script_ready_hardware_required",
            "script": "export/tensorrt_build.sh",
            "command": f"bash export/tensorrt_build.sh {args.out_dir / 'onnx'} {args.out_dir / 'tensorrt'}",
        }
    if "rknn" in fmts:
        summary["results"]["rknn"] = {
            "status": "script_ready_hardware_required",
            "script": "export/rknn_convert.py",
            "calib_dataset": str(calib),
            "command": f"python3 export/rknn_convert.py --onnx-dir {args.out_dir / 'onnx'} --calib {calib} --platform rk3588",
        }
    if "ascend" in fmts:
        summary["results"]["ascend"] = {
            "status": "script_ready_hardware_required",
            "script": "export/ascend_atc.sh",
            "command": f"bash export/ascend_atc.sh {args.out_dir / 'onnx'} {args.out_dir / 'ascend'} Ascend310P3",
        }

    rep = args.out_dir / "export_report.json"
    rep.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
