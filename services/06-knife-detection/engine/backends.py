"""#06 管制刀具类物品识别 · 多硬件推理后端抽象层（本地离线，零外网依赖）。

支持通过 `--backend` 或环境变量 `KNIFE_BACKEND` 切换：
- onnx      : 默认通用基线（onnxruntime），按平台自动选择 CUDA / DirectML / CoreML / CPU
- openvino  : Intel CPU / iGPU / NPU（OpenVINO Runtime，加载 FP16/INT8 IR .xml）
- tensorrt  : NVIDIA GPU / Jetson（TensorRT .engine，需本机 tensorrt + pycuda/cuda-python）
- coreml    : Apple Silicon ANE/GPU（coremltools .mlpackage）
- rknn      : 瑞芯微 RK3588/RK3568 NPU（rknnlite .rknn）
- ascend    : 华为昇腾 Atlas 200/300 NPU（acl / ais_bench .om）
- tflite    : Android / ARM 边缘设备（ai_edge_litert / tflite_runtime .tflite）
- pytorch   : 仓库内置原生 FP16 权重（D-FINE-Nano 7.33 MiB + MobileNetV3-Small 2.99 MiB）
"""
from __future__ import annotations

import os
import platform
import time
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from .detector import KNIFE_CLASS_ID, ROOT
from .fp_guard import (
    EXTENDED_SAFE_LONG_OBJECT_CLASSES,
    KnifeAdvisoryDetectorV2,
    apply_stage1_fp_guard,
    box_iou_and_containment,
)
from .zoom_crop import render_annotated_overview, render_zoom_crop, to_base64_jpeg

SUPPORTED_BACKENDS = (
    "onnx",
    "openvino",
    "tensorrt",
    "coreml",
    "rknn",
    "ascend",
    "tflite",
    "pytorch",
)

IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(1, 3, 1, 1)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(1, 3, 1, 1)


def _sigmoid(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, -40.0, 40.0)
    return 1.0 / (1.0 + np.exp(-x))


def preprocess_detector_input(rgb: Image.Image, size: int = 640) -> np.ndarray:
    arr = np.asarray(rgb.resize((size, size), Image.BILINEAR), dtype=np.float32) / 255.0
    return np.ascontiguousarray(np.transpose(arr, (2, 0, 1))[None, ...])


def preprocess_verifier_crop(rgb: Image.Image, box_norm: list[float], input_size: int = 224, pad_scale: float = 1.65) -> np.ndarray:
    W, H = rgb.size
    x1, y1, x2, y2 = box_norm
    cx, cy = (x1 + x2) * 0.5, (y1 + y2) * 0.5
    side = max(48.0, min(float(max(W, H)), max((x2 - x1) * W, (y2 - y1) * H) * pad_scale))
    px1 = max(0, int(round(cx * W - side * 0.5)))
    py1 = max(0, int(round(cy * H - side * 0.5)))
    px2 = min(W, int(round(cx * W + side * 0.5)))
    py2 = min(H, int(round(cy * H + side * 0.5)))
    crop = rgb if (px2 - px1 < 8 or py2 - py1 < 8) else rgb.crop((px1, py1, px2, py2))
    arr = np.asarray(crop.resize((input_size, input_size), Image.BILINEAR), dtype=np.float32) / 255.0
    nchw = np.transpose(arr, (2, 0, 1))[None, ...]
    return np.ascontiguousarray((nchw - IMAGENET_MEAN) / IMAGENET_STD)


def decode_dfine_outputs(logits: np.ndarray, pred_boxes: np.ndarray, min_score: float = 0.20) -> list[dict[str, Any]]:
    """Decode D-FINE [1, N, C] logits + [1, N, 4] cxcywh normalized boxes."""
    probs = _sigmoid(logits[0])  # [N, C]
    cls_ids = probs.argmax(axis=-1)
    scores = probs.max(axis=-1)
    boxes = pred_boxes[0]
    out = []
    for cid, sc, bx in zip(cls_ids.tolist(), scores.tolist(), boxes.tolist()):
        if sc < min_score:
            continue
        cx, cy, bw, bh = bx
        box = [
            round(max(0.0, min(1.0, cx - bw * 0.5)), 4),
            round(max(0.0, min(1.0, cy - bh * 0.5)), 4),
            round(max(0.0, min(1.0, cx + bw * 0.5)), 4),
            round(max(0.0, min(1.0, cy + bh * 0.5)), 4),
        ]
        if box[2] > box[0] and box[3] > box[1]:
            out.append({"class_id": int(cid), "score": round(float(sc), 4), "box": box})
    return out


def select_ort_providers() -> list[str]:
    """按当前操作系统与硬件自动选择 ONNX Runtime ExecutionProvider。"""
    import onnxruntime as ort

    avail = set(ort.get_available_providers())
    sys_name = platform.system()
    preferred: list[str] = []
    if "CUDAExecutionProvider" in avail:
        preferred.append("CUDAExecutionProvider")
    if sys_name == "Windows" and "DmlExecutionProvider" in avail:
        preferred.append("DmlExecutionProvider")
    if sys_name == "Darwin" and "CoreMLExecutionProvider" in avail:
        preferred.append("CoreMLExecutionProvider")
    preferred.append("CPUExecutionProvider")
    return [p for p in preferred if p in avail] or ["CPUExecutionProvider"]


class BaseKnifeBackend(ABC):
    name: str = "base"

    def __init__(self, threshold: float = 0.35, verifier_threshold: float = 0.15, high_conf_bypass: float = 0.68):
        self.default_threshold = threshold
        self.verifier_threshold = verifier_threshold
        self.high_conf_bypass = high_conf_bypass
        self.device = "cpu"
        self.is_finetuned = True
        self.stage2_enabled = False

    @abstractmethod
    def run_stage1(self, rgb: Image.Image) -> list[dict[str, Any]]:
        """返回原始检测列表 [{'class_id', 'score', 'box'}]。"""

    def run_stage2(self, rgb: Image.Image, boxes: list[list[float]]) -> list[float]:
        """对模糊候选框返回刀具概率列表 [0..1]。默认无复核头时返回全 1.0。"""
        return [1.0 for _ in boxes]

    def detect_image(
        self,
        img: Image.Image,
        threshold: float | None = None,
        include_renders: bool = True,
        **_kwargs: Any,
    ) -> dict[str, Any]:
        t0 = time.perf_counter()
        th = float(self.default_threshold if threshold is None else threshold)
        rgb = img.convert("RGB")
        raw_preds = self.run_stage1(rgb)

        raw_knives: list[dict[str, Any]] = []
        all_s1_safes: list[dict[str, Any]] = []
        visible_safes: list[dict[str, Any]] = []
        for p in raw_preds:
            icid, sc, box_norm = p["class_id"], p["score"], p["box"]
            if icid in EXTENDED_SAFE_LONG_OBJECT_CLASSES and sc >= 0.25:
                obj = {
                    "class_id": icid,
                    "label_zh": EXTENDED_SAFE_LONG_OBJECT_CLASSES[icid],
                    "score": sc,
                    "box": box_norm,
                }
                all_s1_safes.append(obj)
                if sc >= 0.40:
                    visible_safes.append(obj)
            elif icid == KNIFE_CLASS_ID and sc >= th:
                raw_knives.append({
                    "class_id": icid,
                    "kind": "knife",
                    "label_zh": "疑似长刀类物品（提示）",
                    "score": sc,
                    "box": box_norm,
                })

        kept_knives, suppressed = apply_stage1_fp_guard(
            raw_knives,
            all_s1_safes,
            high_conf_bypass=self.high_conf_bypass,
            same_box_ratio=0.42,
        )

        stage2_used = False
        stage2_ms = 0.0
        if self.stage2_enabled and kept_knives and not any(k["score"] >= self.high_conf_bypass for k in kept_knives):
            stage2_used = True
            ts2 = time.perf_counter()
            probs = self.run_stage2(rgb, [k["box"] for k in kept_knives])
            stage2_ms = round((time.perf_counter() - ts2) * 1000.0, 1)
            next_kept = []
            for k, prob in zip(kept_knives, probs):
                if k["score"] >= self.high_conf_bypass or prob >= self.verifier_threshold:
                    next_kept.append({**k, "verifier_prob": round(float(prob), 4)})
                else:
                    suppressed.append({
                        **k,
                        "verifier_prob": round(float(prob), 4),
                        "suppressed_by": "轻量裁剪复核头排除",
                        "suppressed_rule": "stage2_crop_verifier",
                    })
            kept_knives = next_kept

        detections_out: list[dict[str, Any]] = []
        for idx, k in enumerate(kept_knives, start=1):
            item: dict[str, Any] = {
                "rank": idx,
                "kind": "knife",
                "label_zh": k["label_zh"],
                "score": k["score"],
                "box": k["box"],
                "advisory_only": True,
                "review_status": "pending_review",
            }
            if include_renders:
                zoom_bytes, zoom_meta = render_zoom_crop(rgb, k["box"], k["score"])
                item["zoom_meta"] = zoom_meta
                item["zoom_crop_jpeg"] = to_base64_jpeg(zoom_bytes)
            detections_out.append(item)

        final_safes = [
            s for s in visible_safes
            if not any(
                box_iou_and_containment(k["box"], s["box"])[0] >= 0.25
                or box_iou_and_containment(s["box"], k["box"])[1] >= 0.45
                for k in kept_knives
            )
        ]
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        res: dict[str, Any] = {
            "order_id": "06",
            "backend": self.name,
            "advisory_only": True,
            "notice": "所有识别结果仅作安全提示，须交由值班人员人工复核，系统不自动定性、不自动处置、不做人脸识别。",
            "triggered": len(detections_out) > 0,
            "max_score": max((d["score"] for d in detections_out), default=0.0),
            "threshold": th,
            "elapsed_ms": elapsed_ms,
            "within_1s": elapsed_ms <= 1000.0,
            "device": self.device,
            "model_finetuned": True,
            "stage2_verifier_enabled": self.stage2_enabled,
            "stage2_verifier_used": stage2_used,
            "stage2_ms": stage2_ms,
            "detections": detections_out,
            "excluded_long_objects": final_safes,
            "suppressed_false_positives": suppressed,
        }
        if include_renders:
            res["overview_jpeg"] = to_base64_jpeg(render_annotated_overview(rgb, detections_out, final_safes))
        return res


class OnnxKnifeBackend(BaseKnifeBackend):
    name = "onnx"

    def __init__(self, model_path: str | Path, verifier_path: str | Path | None = None, **kwargs: Any):
        super().__init__(**kwargs)
        import onnxruntime as ort

        self.providers = select_ort_providers()
        self.det_sess = ort.InferenceSession(str(model_path), providers=self.providers)
        self.det_in = self.det_sess.get_inputs()[0].name
        self.device = "+".join(self.det_sess.get_providers())
        self.ver_sess = None
        if verifier_path and Path(verifier_path).is_file():
            self.ver_sess = ort.InferenceSession(str(verifier_path), providers=self.providers)
            self.ver_in = self.ver_sess.get_inputs()[0].name
            self.stage2_enabled = True

    def run_stage1(self, rgb: Image.Image) -> list[dict[str, Any]]:
        inp = preprocess_detector_input(rgb, size=640)
        logits, pred_boxes = self.det_sess.run(None, {self.det_in: inp})
        return decode_dfine_outputs(logits, pred_boxes, min_score=0.20)

    def run_stage2(self, rgb: Image.Image, boxes: list[list[float]]) -> list[float]:
        if self.ver_sess is None or not boxes:
            return [1.0 for _ in boxes]
        batch = np.concatenate([preprocess_verifier_crop(rgb, b) for b in boxes], axis=0)
        out = self.ver_sess.run(None, {self.ver_in: batch})[0]
        probs = _sigmoid(np.asarray(out).reshape(-1))
        return [float(x) for x in probs.tolist()]


class OpenVinoKnifeBackend(BaseKnifeBackend):
    name = "openvino"

    def __init__(self, model_xml: str | Path, verifier_xml: str | Path | None = None, device: str = "AUTO", **kwargs: Any):
        super().__init__(**kwargs)
        from openvino.runtime import Core

        core = Core()
        self.det_compiled = core.compile_model(str(model_xml), device)
        self.device = f"OpenVINO:{device}"
        self.ver_compiled = None
        if verifier_xml and Path(verifier_xml).is_file():
            self.ver_compiled = core.compile_model(str(verifier_xml), device)
            self.stage2_enabled = True

    def run_stage1(self, rgb: Image.Image) -> list[dict[str, Any]]:
        inp = preprocess_detector_input(rgb, size=640)
        res = self.det_compiled([inp])
        outputs = list(res.values())
        return decode_dfine_outputs(np.asarray(outputs[0]), np.asarray(outputs[1]), min_score=0.20)

    def run_stage2(self, rgb: Image.Image, boxes: list[list[float]]) -> list[float]:
        if self.ver_compiled is None or not boxes:
            return [1.0 for _ in boxes]
        probs = []
        for b in boxes:
            crop = preprocess_verifier_crop(rgb, b)
            out = list(self.ver_compiled([crop]).values())[0]
            probs.append(float(_sigmoid(np.asarray(out).reshape(-1))[0]))
        return probs


class CoreMLKnifeBackend(BaseKnifeBackend):
    name = "coreml"

    def __init__(self, model_pkg: str | Path, verifier_pkg: str | Path | None = None, **kwargs: Any):
        super().__init__(**kwargs)
        import coremltools as ct

        self.det = ct.models.MLModel(str(model_pkg))
        self.device = "CoreML:ANE/GPU"
        self.ver = None
        if verifier_pkg and Path(verifier_pkg).exists():
            self.ver = ct.models.MLModel(str(verifier_pkg))
            self.stage2_enabled = True

    def run_stage1(self, rgb: Image.Image) -> list[dict[str, Any]]:
        inp = preprocess_detector_input(rgb, size=640)
        out = self.det.predict({"pixel_values": inp})
        keys = list(out.keys())
        logits = out.get("logits", out[keys[0]])
        boxes = out.get("pred_boxes", out[keys[1]])
        return decode_dfine_outputs(np.asarray(logits), np.asarray(boxes), min_score=0.20)

    def run_stage2(self, rgb: Image.Image, boxes: list[list[float]]) -> list[float]:
        if self.ver is None or not boxes:
            return [1.0 for _ in boxes]
        probs = []
        for b in boxes:
            crop = preprocess_verifier_crop(rgb, b)
            out = self.ver.predict({"crop": crop})
            val = next(iter(out.values()))
            probs.append(float(_sigmoid(np.asarray(val).reshape(-1))[0]))
        return probs


class TFLiteKnifeBackend(BaseKnifeBackend):
    name = "tflite"

    def __init__(self, model_path: str | Path, verifier_path: str | Path | None = None, **kwargs: Any):
        super().__init__(**kwargs)
        try:
            from ai_edge_litert.interpreter import Interpreter
        except ImportError:
            from tflite_runtime.interpreter import Interpreter
        self.det = Interpreter(model_path=str(model_path))
        self.det.allocate_tensors()
        self.det_in = self.det.get_input_details()[0]
        self.det_outs = self.det.get_output_details()
        self.device = "TFLite:CPU/Delegate"
        self.ver = None
        if verifier_path and Path(verifier_path).is_file():
            self.ver = Interpreter(model_path=str(verifier_path))
            self.ver.allocate_tensors()
            self.ver_in = self.ver.get_input_details()[0]
            self.ver_out = self.ver.get_output_details()[0]
            self.stage2_enabled = True

    def run_stage1(self, rgb: Image.Image) -> list[dict[str, Any]]:
        inp = preprocess_detector_input(rgb, size=640)
        if self.det_in["shape"][-1] == 3:
            inp = np.transpose(inp, (0, 2, 3, 1))
        self.det.set_tensor(self.det_in["index"], inp.astype(self.det_in["dtype"]))
        self.det.invoke()
        outs = [self.det.get_tensor(d["index"]) for d in self.det_outs]
        logits, boxes = (outs[0], outs[1]) if outs[0].shape[-1] > 4 else (outs[1], outs[0])
        return decode_dfine_outputs(logits, boxes, min_score=0.20)

    def run_stage2(self, rgb: Image.Image, boxes: list[list[float]]) -> list[float]:
        if self.ver is None or not boxes:
            return [1.0 for _ in boxes]
        probs = []
        for b in boxes:
            crop = preprocess_verifier_crop(rgb, b)
            if self.ver_in["shape"][-1] == 3:
                crop = np.transpose(crop, (0, 2, 3, 1))
            self.ver.set_tensor(self.ver_in["index"], crop.astype(self.ver_in["dtype"]))
            self.ver.invoke()
            val = self.ver.get_tensor(self.ver_out["index"])
            probs.append(float(_sigmoid(np.asarray(val).reshape(-1))[0]))
        return probs


class TensorRTKnifeBackend(BaseKnifeBackend):
    name = "tensorrt"

    def __init__(self, engine_path: str | Path, verifier_engine: str | Path | None = None, **kwargs: Any):
        super().__init__(**kwargs)
        try:
            import tensorrt as trt
            import torch
        except ImportError as exc:
            raise RuntimeError("TensorRT 后端需在 NVIDIA GPU/Jetson 上安装 tensorrt 与 CUDA 版 torch，并用 export/tensorrt_build.sh 编译 .engine。") from exc
        logger = trt.Logger(trt.Logger.WARNING)
        runtime = trt.Runtime(logger)
        self.engine = runtime.deserialize_cuda_engine(Path(engine_path).read_bytes())
        if self.engine is None:
            raise RuntimeError(f"无法反序列化 TensorRT engine: {engine_path}")
        self.ctx = self.engine.create_execution_context()
        self._torch = torch
        self.device = f"TensorRT:{torch.cuda.get_device_name(0)}"
        self.ver_engine = None
        if verifier_engine and Path(verifier_engine).is_file():
            self.ver_engine = runtime.deserialize_cuda_engine(Path(verifier_engine).read_bytes())
            self.ver_ctx = self.ver_engine.create_execution_context()
            self.stage2_enabled = True

    def _exec(self, engine, ctx, arr: np.ndarray) -> list[np.ndarray]:
        torch = self._torch
        t_in = torch.from_numpy(arr).cuda().contiguous()
        bindings: list[int] = []
        outs = []
        for idx in range(engine.num_io_tensors):
            name = engine.get_tensor_name(idx)
            mode = engine.get_tensor_mode(name)
            if mode == engine.get_tensor_mode(engine.get_tensor_name(0)) and idx == 0:
                ctx.set_input_shape(name, tuple(t_in.shape))
                ctx.set_tensor_address(name, int(t_in.data_ptr()))
                bindings.append(int(t_in.data_ptr()))
            else:
                shape = tuple(ctx.get_tensor_shape(name))
                t_out = torch.empty(shape, dtype=torch.float32, device="cuda")
                ctx.set_tensor_address(name, int(t_out.data_ptr()))
                outs.append(t_out)
        ctx.execute_async_v3(torch.cuda.current_stream().cuda_stream)
        torch.cuda.synchronize()
        return [o.cpu().numpy() for o in outs]

    def run_stage1(self, rgb: Image.Image) -> list[dict[str, Any]]:
        outs = self._exec(self.engine, self.ctx, preprocess_detector_input(rgb, size=640))
        logits, boxes = (outs[0], outs[1]) if outs[0].shape[-1] > 4 else (outs[1], outs[0])
        return decode_dfine_outputs(logits, boxes, min_score=0.20)

    def run_stage2(self, rgb: Image.Image, boxes: list[list[float]]) -> list[float]:
        if self.ver_engine is None or not boxes:
            return [1.0 for _ in boxes]
        probs = []
        for b in boxes:
            out = self._exec(self.ver_engine, self.ver_ctx, preprocess_verifier_crop(rgb, b))[0]
            probs.append(float(_sigmoid(out.reshape(-1))[0]))
        return probs


class RknnKnifeBackend(BaseKnifeBackend):
    name = "rknn"

    def __init__(self, rknn_path: str | Path, verifier_rknn: str | Path | None = None, **kwargs: Any):
        super().__init__(**kwargs)
        try:
            from rknnlite.api import RKNNLite
        except ImportError as exc:
            raise RuntimeError("RKNN 后端需在瑞芯微 RK3588/RK3568 设备安装 rknn-toolkit-lite2，并先用 export/rknn_convert.py 转换 .rknn 模型。") from exc
        self.det = RKNNLite()
        assert self.det.load_rknn(str(rknn_path)) == 0
        assert self.det.init_runtime(core_mask=RKNNLite.NPU_CORE_AUTO) == 0
        self.device = "RKNN:NPU_AUTO"
        self.ver = None
        if verifier_rknn and Path(verifier_rknn).is_file():
            self.ver = RKNNLite()
            assert self.ver.load_rknn(str(verifier_rknn)) == 0
            assert self.ver.init_runtime(core_mask=RKNNLite.NPU_CORE_AUTO) == 0
            self.stage2_enabled = True

    def run_stage1(self, rgb: Image.Image) -> list[dict[str, Any]]:
        arr = np.asarray(rgb.resize((640, 640), Image.BILINEAR), dtype=np.uint8)[None, ...]
        outs = self.det.inference(inputs=[arr])
        logits, boxes = (outs[0], outs[1]) if outs[0].shape[-1] > 4 else (outs[1], outs[0])
        return decode_dfine_outputs(np.asarray(logits), np.asarray(boxes), min_score=0.20)

    def run_stage2(self, rgb: Image.Image, boxes: list[list[float]]) -> list[float]:
        if self.ver is None or not boxes:
            return [1.0 for _ in boxes]
        probs = []
        for b in boxes:
            crop = preprocess_verifier_crop(rgb, b)
            out = self.ver.inference(inputs=[crop])[0]
            probs.append(float(_sigmoid(np.asarray(out).reshape(-1))[0]))
        return probs


class AscendKnifeBackend(BaseKnifeBackend):
    name = "ascend"

    def __init__(self, om_path: str | Path, verifier_om: str | Path | None = None, device_id: int = 0, **kwargs: Any):
        super().__init__(**kwargs)
        try:
            from ais_bench.infer.interface import InferSession
        except ImportError as exc:
            raise RuntimeError("昇腾后端需在 Atlas 200/300 设备安装 CANN + ais_bench，并先用 export/ascend_atc.sh 编译 .om 模型。") from exc
        self.det = InferSession(device_id, str(om_path))
        self.device = f"Ascend:NPU{device_id}"
        self.ver = None
        if verifier_om and Path(verifier_om).is_file():
            self.ver = InferSession(device_id, str(verifier_om))
            self.stage2_enabled = True

    def run_stage1(self, rgb: Image.Image) -> list[dict[str, Any]]:
        outs = self.det.infer([preprocess_detector_input(rgb, size=640)])
        logits, boxes = (outs[0], outs[1]) if outs[0].shape[-1] > 4 else (outs[1], outs[0])
        return decode_dfine_outputs(np.asarray(logits), np.asarray(boxes), min_score=0.20)

    def run_stage2(self, rgb: Image.Image, boxes: list[list[float]]) -> list[float]:
        if self.ver is None or not boxes:
            return [1.0 for _ in boxes]
        probs = []
        for b in boxes:
            out = self.ver.infer([preprocess_verifier_crop(rgb, b)])[0]
            probs.append(float(_sigmoid(np.asarray(out).reshape(-1))[0]))
        return probs


def create_backend(
    backend: str | None = None,
    model_path: str | Path | None = None,
    verifier_path: str | Path | None = None,
    threshold: float = 0.35,
    verifier_threshold: float = 0.15,
    high_conf_bypass: float = 0.68,
):
    """统一后端工厂：默认优先 onnx（若存在已导出的 .onnx 文件），否则无缝回落至仓库内置 PyTorch FP16 双段权重。"""
    chosen = (backend or os.environ.get("KNIFE_BACKEND") or "onnx").strip().lower()
    if chosen not in SUPPORTED_BACKENDS:
        raise ValueError(f"Unsupported backend={chosen!r}; choose from {SUPPORTED_BACKENDS}")

    export_dir = Path(os.environ.get("KNIFE_EXPORT_DIR") or (ROOT / "export" / "out"))
    common = dict(threshold=threshold, verifier_threshold=verifier_threshold, high_conf_bypass=high_conf_bypass)

    if chosen == "onnx":
        mp = Path(model_path) if model_path else _first_existing([
            export_dir / "onnx" / "dfine_nano_knife_int8.onnx",
            export_dir / "onnx" / "dfine_nano_knife_fp16.onnx",
            export_dir / "onnx" / "dfine_nano_knife_fp32.onnx",
            ROOT / "models" / "dfine_nano_knife.onnx",
        ])
        vp = Path(verifier_path) if verifier_path else _first_existing([
            export_dir / "onnx" / "knife_crop_verifier_int8.onnx",
            export_dir / "onnx" / "knife_crop_verifier_fp16.onnx",
            export_dir / "onnx" / "knife_crop_verifier_fp32.onnx",
            ROOT / "models" / "knife_crop_verifier.onnx",
        ])
        if mp and mp.is_file():
            return OnnxKnifeBackend(mp, vp, **common)
        # 若尚未放置/导出 ONNX 附件，自动回落到仓库自带的 10.32 MiB 原生权重确保开箱即用
        if model_path is not None:
            raise FileNotFoundError(f"ONNX 模型不存在: {model_path}（请先运行 python3 export/export_all.py --formats onnx 或下载 Release 附件）")
        det = KnifeAdvisoryDetectorV2()
        det.default_threshold = threshold
        return det

    if chosen == "pytorch":
        det = KnifeAdvisoryDetectorV2()
        det.default_threshold = threshold
        return det

    if chosen == "openvino":
        mp = Path(model_path or export_dir / "openvino" / "dfine_nano_knife.xml")
        vp = Path(verifier_path or export_dir / "openvino" / "knife_crop_verifier.xml")
        return OpenVinoKnifeBackend(mp, vp if vp.is_file() else None, **common)

    if chosen == "coreml":
        mp = Path(model_path or export_dir / "coreml" / "dfine_nano_knife.mlpackage")
        vp = Path(verifier_path or export_dir / "coreml" / "knife_crop_verifier.mlpackage")
        return CoreMLKnifeBackend(mp, vp if vp.exists() else None, **common)

    if chosen == "tflite":
        mp = Path(model_path or export_dir / "tflite" / "dfine_nano_knife.tflite")
        vp = Path(verifier_path or export_dir / "tflite" / "knife_crop_verifier.tflite")
        return TFLiteKnifeBackend(mp, vp if vp.is_file() else None, **common)

    if chosen == "tensorrt":
        mp = Path(model_path or export_dir / "tensorrt" / "dfine_nano_knife_fp16.engine")
        vp = Path(verifier_path or export_dir / "tensorrt" / "knife_crop_verifier_fp16.engine")
        return TensorRTKnifeBackend(mp, vp if vp.is_file() else None, **common)

    if chosen == "rknn":
        mp = Path(model_path or export_dir / "rknn" / "dfine_nano_knife_rk3588.rknn")
        vp = Path(verifier_path or export_dir / "rknn" / "knife_crop_verifier_rk3588.rknn")
        return RknnKnifeBackend(mp, vp if vp.is_file() else None, **common)

    if chosen == "ascend":
        mp = Path(model_path or export_dir / "ascend" / "dfine_nano_knife.om")
        vp = Path(verifier_path or export_dir / "ascend" / "knife_crop_verifier.om")
        return AscendKnifeBackend(mp, vp if vp.is_file() else None, **common)

    raise ValueError(f"Unhandled backend: {chosen}")


def _first_existing(candidates: list[Path]) -> Path | None:
    for p in candidates:
        if p.is_file():
            return p
    return None
