"""#06 管制刀具类物品识别核心离线推理引擎（零人脸、零身份、仅提示交人工复核、单图 <=1s）。"""

from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path
from typing import Any

import torch
from PIL import Image
from transformers import AutoImageProcessor, AutoModelForObjectDetection

from .zoom_crop import render_annotated_overview, render_zoom_crop, strip_exif_and_normalize, to_base64_jpeg

ROOT = Path(__file__).resolve().parent.parent
NANO_FINETUNED_DIR = ROOT / "models" / "dfine_nano_knife"
FINETUNED_DIR = ROOT / "models" / "rtdetr_knife"
FALLBACK_BASE_DIR = Path("./models/dfine_nano_knife")

KNIFE_CLASS_ID = 43

# 常见长条物/手持安全物品（用于在画面和报告中明确解释「已排除，非刀具」）
SAFE_LONG_OBJECT_CLASSES: dict[int, str] = {
    25: "雨伞",
    34: "球棒/棍状物",
    38: "球拍",
    39: "瓶子",
    42: "餐叉",
    44: "勺子",
    67: "手机",
    76: "剪刀",
    79: "牙刷/长条小件",
    30: "滑雪板",
    36: "滑板",
    37: "冲浪板",
}


def _box_iou(a: list[float], b: list[float]) -> float:
    ix1 = max(a[0], b[0])
    iy1 = max(a[1], b[1])
    ix2 = min(a[2], b[2])
    iy2 = min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    area_a = max(1e-6, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1e-6, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / (area_a + area_b - inter + 1e-6)


class KnifeAdvisoryDetector:
    """
    本地离线管制刀具提示检测器：
    - 强制 local_files_only=True，零外网调用
    - 仅识别物体级刀具与常见长条物，不做任何人脸识别或身份比对
    - 所有输出仅作「提示（advisory_only=True）」，交人工复核
    """

    def __init__(self, model_dir: str | Path | None = None, device: str | None = None):
        if model_dir:
            chosen = Path(model_dir)
        elif (NANO_FINETUNED_DIR / "model.safetensors").exists():
            chosen = NANO_FINETUNED_DIR
        elif (FINETUNED_DIR / "model.safetensors").exists():
            chosen = FINETUNED_DIR
        else:
            chosen = FALLBACK_BASE_DIR
        if not chosen.exists():
            raise FileNotFoundError(f"本地离线模型目录不存在: {chosen}")
        self.model_dir = chosen
        self.is_finetuned = chosen in (NANO_FINETUNED_DIR, FINETUNED_DIR)
        self.is_nano = (chosen == NANO_FINETUNED_DIR) or ("nano" in chosen.name.lower())
        if device:
            self.device = device
        elif torch.cuda.is_available():
            self.device = "cuda"
        elif torch.backends.mps.is_available():
            self.device = "mps"
        else:
            self.device = "cpu"

        if self.device == "cpu":
            torch.set_num_threads(4)

        self.use_fp16 = (self.device == "mps")
        load_dtype = torch.float16 if self.use_fp16 else torch.float32
        self.processor = AutoImageProcessor.from_pretrained(self.model_dir, local_files_only=True)
        self.model = AutoModelForObjectDetection.from_pretrained(
            self.model_dir, local_files_only=True, torch_dtype=load_dtype
        ).eval().to(self.device)

        # 读取校准后的最优阈值（默认 0.45）
        self.default_threshold = 0.45
        meta_path = self.model_dir / "calibration.json"
        if meta_path.exists():
            try:
                cal = json.loads(meta_path.read_text(encoding="utf-8"))
                self.default_threshold = float(cal.get("recommended_threshold", 0.45))
            except Exception:
                pass

        # 三轮预热消除 Apple MPS / CPU 首次图编译抖动，确保首帧实测 <= 200ms
        with torch.inference_mode():
            dummy = Image.new("RGB", (640, 480), (128, 128, 128))
            inp = self.processor(images=dummy, return_tensors="pt").to(self.device)
            if self.use_fp16:
                inp = {k: v.half() if v.is_floating_point() else v for k, v in inp.items()}
            for _ in range(3):
                _ = self.model(**inp)
            if self.device == "mps":
                torch.mps.synchronize()

    def model_sha256(self) -> str:
        weights = self.model_dir / "model.safetensors"
        if not weights.exists():
            return "unknown"
        return hashlib.file_digest(weights.open("rb"), "sha256").hexdigest()

    @torch.inference_mode()
    def detect_image(
        self,
        img: Image.Image,
        threshold: float | None = None,
        long_object_suppress_iou: float = 0.45,
        include_renders: bool = True,
    ) -> dict[str, Any]:
        th = float(threshold) if threshold is not None else self.default_threshold
        t0 = time.perf_counter()

        rgb = img.convert("RGB")
        W, H = rgb.size
        inp = self.processor(images=rgb, return_tensors="pt").to(self.device)
        if self.use_fp16:
            inp = {k: v.half() if v.is_floating_point() else v for k, v in inp.items()}
        raw = self.model(**inp)
        # 取稍低阈值用于同时识别并排除高置信安全长条物
        pred = self.processor.post_process_object_detection(raw, threshold=min(0.25, th))[0]
        if self.device == "mps":
            torch.mps.synchronize()

        raw_knives: list[dict[str, Any]] = []
        safe_long_objs: list[dict[str, Any]] = []

        for cid, sc, bx in zip(pred["labels"].tolist(), pred["scores"].tolist(), pred["boxes"].tolist()):
            # HuggingFace RT-DETR 返回未归一化坐标 [0..1] 或像素坐标，统一归一化至 [0,1]
            x1, y1, x2, y2 = [float(v) for v in bx]
            if max(x1, y1, x2, y2) > 1.5:
                x1, x2 = x1 / max(1, W), x2 / max(1, W)
                y1, y2 = y1 / max(1, H), y2 / max(1, H)
            box_norm = [
                round(max(0.0, min(1.0, x1)), 4),
                round(max(0.0, min(1.0, y1)), 4),
                round(max(0.0, min(1.0, x2)), 4),
                round(max(0.0, min(1.0, y2)), 4),
            ]
            if cid in SAFE_LONG_OBJECT_CLASSES and sc >= 0.40:
                safe_long_objs.append({
                    "class_id": cid,
                    "kind": "safe_long_object",
                    "label_zh": SAFE_LONG_OBJECT_CLASSES[cid],
                    "score": round(float(sc), 4),
                    "box": box_norm,
                })
            elif cid == KNIFE_CLASS_ID and sc >= th:
                raw_knives.append({
                    "class_id": cid,
                    "kind": "knife",
                    "label_zh": "疑似长刀类物品（提示）",
                    "score": round(float(sc), 4),
                    "box": box_norm,
                })

        # 长条物互斥抑制：若同一空间框已被高置信安全长条物（雨伞/球棒/球拍/瓶子/手机等）压倒性命中，则抑制误报
        kept_knives: list[dict[str, Any]] = []
        suppressed_items: list[dict[str, Any]] = []
        for k in sorted(raw_knives, key=lambda x: x["score"], reverse=True):
            suppressed_by = None
            for safe in safe_long_objs:
                if _box_iou(k["box"], safe["box"]) >= long_object_suppress_iou and safe["score"] > k["score"] + 0.08:
                    suppressed_by = safe
                    break
            if suppressed_by:
                suppressed_items.append({**k, "suppressed_by": suppressed_by["label_zh"], "suppressed_score": suppressed_by["score"]})
            else:
                kept_knives.append(k)

        # 生成每个提示的局部放大图与整图安全标注预览
        detections_out: list[dict[str, Any]] = []
        for idx, k in enumerate(kept_knives, start=1):
            item = {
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

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)

        result: dict[str, Any] = {
            "order_id": "06",
            "advisory_only": True,
            "notice": "所有识别结果仅作安全提示，须交由值班人员人工复核，系统不自动定性、不自动处置、不做人脸识别。",
            "triggered": len(detections_out) > 0,
            "max_score": max((d["score"] for d in detections_out), default=0.0),
            "threshold": th,
            "elapsed_ms": elapsed_ms,
            "within_1s": elapsed_ms <= 1000.0,
            "device": self.device,
            "model_finetuned": self.is_finetuned,
            "detections": detections_out,
            "excluded_long_objects": safe_long_objs,
            "suppressed_false_positives": suppressed_items,
        }
        if include_renders:
            ov_bytes = render_annotated_overview(rgb, detections_out, safe_long_objs)
            result["overview_jpeg"] = to_base64_jpeg(ov_bytes)
        return result

    @torch.inference_mode()
    def detect_stream_fast(
        self,
        img: Image.Image,
        min_knife_score: float = 0.28,
        long_object_suppress_iou: float = 0.45,
    ) -> dict[str, Any]:
        """视频流高速离线检测：跳过整图重编码与概览图绘制，仅返回候选刀框、安全长条物与真实耗时。"""
        t0 = time.perf_counter()
        rgb = img.convert("RGB")
        W, H = rgb.size
        inp = self.processor(images=rgb, return_tensors="pt").to(self.device)
        if self.use_fp16:
            inp = {k: v.half() if v.is_floating_point() else v for k, v in inp.items()}
        raw = self.model(**inp)
        pred = self.processor.post_process_object_detection(raw, threshold=min(0.25, min_knife_score))[0]
        if self.device == "mps":
            torch.mps.synchronize()

        raw_knives: list[dict[str, Any]] = []
        safe_long_objs: list[dict[str, Any]] = []
        for cid, sc, bx in zip(pred["labels"].tolist(), pred["scores"].tolist(), pred["boxes"].tolist()):
            x1, y1, x2, y2 = [float(v) for v in bx]
            if max(x1, y1, x2, y2) > 1.5:
                x1, x2 = x1 / max(1, W), x2 / max(1, W)
                y1, y2 = y1 / max(1, H), y2 / max(1, H)
            box_norm = [
                round(max(0.0, min(1.0, x1)), 4),
                round(max(0.0, min(1.0, y1)), 4),
                round(max(0.0, min(1.0, x2)), 4),
                round(max(0.0, min(1.0, y2)), 4),
            ]
            if cid in SAFE_LONG_OBJECT_CLASSES and sc >= 0.40:
                safe_long_objs.append({
                    "class_id": cid,
                    "label_zh": SAFE_LONG_OBJECT_CLASSES[cid],
                    "score": round(float(sc), 4),
                    "box": box_norm,
                })
            elif cid == KNIFE_CLASS_ID and sc >= min_knife_score:
                raw_knives.append({
                    "class_id": cid,
                    "label_zh": "疑似长刀类物品（提示）",
                    "score": round(float(sc), 4),
                    "box": box_norm,
                })

        kept_knives: list[dict[str, Any]] = []
        for k in sorted(raw_knives, key=lambda x: x["score"], reverse=True):
            suppressed = False
            for safe in safe_long_objs:
                if _box_iou(k["box"], safe["box"]) >= long_object_suppress_iou and safe["score"] > k["score"] + 0.08:
                    suppressed = True
                    break
            if not suppressed:
                kept_knives.append(k)

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        return {
            "knives": kept_knives,
            "excluded_long_objects": safe_long_objs,
            "elapsed_ms": elapsed_ms,
            "device": self.device,
        }

    def detect_bytes(self, raw_bytes: bytes, threshold: float | None = None) -> dict[str, Any]:
        img, clean_jpeg = strip_exif_and_normalize(raw_bytes)
        res = self.detect_image(img, threshold=threshold, include_renders=True)
        res["clean_jpeg"] = to_base64_jpeg(clean_jpeg)
        return res
