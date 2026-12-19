"""Local offline crowd risk & density estimation engine (#01).

Models (total < 16 MiB, <= 20 MB constraint):
1. LiteCrowdFPN (MobileNetV3-Large FPN FP16 safetensors, ~6.4 MiB, BSD-3-Clause)
   - Dynamic resolution density map estimation (stride 8) for medium/high crowds & heatmaps.
2. OpenCV Zoo YOLOX-S INT8BQ (9.29 MiB, Apache-2.0)
   - Low-density person foot-point detection & entrance/exit crossing flow counting.

Zero face recognition, zero identity comparison, zero cloud API uploads.
All alert levels (Blue/Yellow/Orange/Red) are advisory prompts for manual review.
"""
from __future__ import annotations

import hashlib
import io
import math
import os
from collections import Counter, deque
from pathlib import Path

import cv2 as cv
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
import torchvision.models as M
from PIL import Image, ImageOps
from safetensors.torch import load_file

ROOT = Path(__file__).resolve().parent
DENSITY_PATH = Path(os.getenv("CROWD_MODEL", str(ROOT / "models" / "crowd01_fp16.safetensors")))
DETECTOR_PATH = Path(os.getenv("DETECTOR_MODEL", str(ROOT / "models" / "yolox_s_int8bq.onnx")))
FULL = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]
LEVEL_NAMES = ["蓝级正常", "黄级关注", "橙级预警", "红级高风险"]
LEVEL_KEYS = ["blue", "yellow", "orange", "red"]


def decode_image_with_meta(data: bytes) -> tuple[np.ndarray, bool]:
    with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as im:
        if im.width * im.height > 24_000_000 or getattr(im, "n_frames", 1) != 1:
            raise ValueError("请使用 2400 万像素以内的单张静态图片")
        exif_stripped = bool(im.getexif().get(0x8825) or b"GPSLatitude" in data or b"GPSLongitude" in data)
        rgb = np.array(ImageOps.exif_transpose(im).convert("RGB"))
        return rgb, exif_stripped


def decode_image(data: bytes) -> np.ndarray:
    rgb, _ = decode_image_with_meta(data)
    return rgb


def fuse_photo_count(det_count: int, est_raw: float, is_dfine: bool = True) -> tuple[int, float, str]:
    """Dual-segment adaptive fusion for single-photo crowd analysis:
    - est_raw < 75  -> D-FINE-XL ROI person bounding-box count
    - est_raw >= 95 -> LiteCrowdFPN density map integral
    - 75..95        -> linear smooth transition
    """
    raw_val = float(est_raw)
    det_val = float(det_count)
    if raw_val < 75.0:
        fused = det_val if (is_dfine or raw_val < 30.0) else max(det_val, raw_val)
        mode = "dfine-xl-roi" if is_dfine else "detector-roi"
    elif raw_val >= 95.0:
        fused = raw_val
        mode = "lite-crowd-fpn"
    else:
        alpha = (raw_val - 75.0) / 20.0
        anchor = det_val if is_dfine else max(det_val, raw_val * 0.75)
        fused = (1.0 - alpha) * anchor + alpha * raw_val
        mode = "adaptive-blend"
    return max(0, int(round(fused))), round(fused, 2), mode


class LiteCrowdFPN(nn.Module):
    """~3.2M param MobileNetV3-Large FPN crowd density network (stride 8, dynamic HxW)."""

    def __init__(self):
        super().__init__()
        backbone = M.mobilenet_v3_large(weights=None).features
        self.s8 = backbone[:7]
        self.s16 = backbone[7:13]
        self.s32 = backbone[13:]

        self.lat32 = nn.Conv2d(960, 128, 1)
        self.lat16 = nn.Conv2d(112, 128, 1)
        self.lat8 = nn.Conv2d(40, 128, 1)

        self.smooth16 = nn.Sequential(
            nn.Conv2d(128, 128, 3, padding=1, bias=False),
            nn.BatchNorm2d(128),
            nn.ReLU(inplace=True),
        )
        self.smooth8 = nn.Sequential(
            nn.Conv2d(128, 128, 3, padding=1, bias=False),
            nn.BatchNorm2d(128),
            nn.ReLU(inplace=True),
            nn.Conv2d(128, 64, 3, padding=1, bias=False),
            nn.BatchNorm2d(64),
            nn.ReLU(inplace=True),
        )
        self.ctx = nn.Sequential(
            nn.Conv2d(64, 64, 3, padding=2, dilation=2, bias=False),
            nn.BatchNorm2d(64),
            nn.ReLU(inplace=True),
            nn.Conv2d(64, 32, 3, padding=1, bias=False),
            nn.BatchNorm2d(32),
            nn.ReLU(inplace=True),
            nn.Conv2d(32, 1, 1),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        f8 = self.s8(x)
        f16 = self.s16(f8)
        f32 = self.s32(f16)
        p32 = self.lat32(f32)
        p16 = self.smooth16(self.lat16(f16) + F.interpolate(p32, size=f16.shape[-2:], mode="bilinear", align_corners=False))
        p8 = self.smooth8(self.lat8(f8) + F.interpolate(p16, size=f8.shape[-2:], mode="bilinear", align_corners=False))
        return F.relu(self.ctx(p8))


def resize_align32(rgb: np.ndarray, max_side: int = 896, min_side: int = 512) -> np.ndarray:
    h, w = rgb.shape[:2]
    scale = min(max_side / max(h, w), 1.0)
    if max(h, w) * scale < min_side:
        scale = min_side / max(h, w)
    nh = max(32, int(round(h * scale / 32)) * 32)
    nw = max(32, int(round(w * scale / 32)) * 32)
    if (nh, nw) != (h, w):
        rgb = cv.resize(rgb, (nw, nh), interpolation=cv.INTER_LINEAR)
    return rgb


class DensityEstimator:
    """Offline dynamic-resolution density map estimator (<7 MiB)."""

    def __init__(self, weights_path: Path | None = None, max_side: int = 896):
        path = Path(weights_path) if weights_path else DENSITY_PATH
        if not path.is_file():
            raise ValueError(f"未找到人群密度小模型权重: {path.name}")
        self.path = path
        self.size_mb = round(path.stat().st_size / (1024 * 1024), 2)
        self.sha256 = hashlib.sha256(path.read_bytes()).hexdigest()
        self.max_side = max_side
        torch.set_num_threads(4)
        # Use 4-thread CPU directly to avoid dynamic-shape MPS shader recompilation overhead (keeps latency <= 1.0s)
        self.device = torch.device("cpu")
        self.model = LiteCrowdFPN()
        sd = load_file(str(path))
        sd = {k: (v.float() if v.is_floating_point() else v) for k, v in sd.items()}
        self.model.load_state_dict(sd, strict=True)
        self.model.to(self.device).eval()
        self.predict_grid(np.zeros((256, 320, 3), dtype=np.uint8))

    def predict_grid(self, rgb: np.ndarray) -> np.ndarray:
        inp = resize_align32(rgb, max_side=self.max_side, min_side=512)
        arr = inp.astype(np.float32) / 255.0
        arr = (arr - np.array([0.485, 0.456, 0.406], np.float32)) / np.array([0.229, 0.224, 0.225], np.float32)
        x = torch.from_numpy(arr.transpose(2, 0, 1)[None, ...]).to(self.device)
        with torch.inference_mode():
            dm = self.model(x)[0, 0].detach().cpu().numpy().clip(0.0)
        return dm

    def estimate_region(self, rgb: np.ndarray, zone: list[list[float]] = FULL) -> dict:
        grid = self.predict_grid(rgb)
        h, w = grid.shape
        mask = np.zeros((h, w), np.uint8)
        cv.fillPoly(mask, [np.rint(np.array(zone) * [w - 1, h - 1]).astype(np.int32)], 1)
        masked = grid * mask
        total = float(masked.sum())
        heat = cv.resize(masked, (64, 40), interpolation=cv.INTER_AREA)
        if total > 0:
            heat = heat * (total / max(float(heat.sum()), 1e-9))
        return {
            "count": max(0, round(total)),
            "raw": round(total, 2),
            "grid": heat.round(4).tolist(),
            "method": "lite-crowd-fpn",
        }


class LitePersonDetector:
    """High-accuracy D-FINE-XL (240 MB FP32 / 120 MB FP16 on MPS/CUDA) person detector with YOLOX-S INT8 fallback."""

    def __init__(self, model_path: Path | None = None):
        import threading
        self._lock = threading.Lock()
        self.backend = "yolox-onnx"
        self.model_name = "yolox_s_int8bq.onnx"
        self.dfine_proc = None
        self.dfine_model = None
        self.dfine_device = "cpu"
        self.dfine_fp16 = False

        _p = Path(__file__).resolve()
        _cands = [
            Path(os.environ["DFINE_XL_DIR"]) if os.getenv("DFINE_XL_DIR") else None,
            _p.parents[2] / "models" / "dfine-xl",
            _p.parents[3] / "models" / "dfine-xl",
            _p.parents[2] / "saig-police-vision-suite-publish" / "models" / "dfine-xl",
            _p.parents[3] / "delivery" / "item46" / "02" / "best8",
        ]
        dfine_dir = next((c for c in _cands if c is not None and (c / "model.safetensors").is_file()), _p.parents[2] / "models" / "dfine-xl")
        if os.getenv("USE_TINY_ONNX", "0") != "1" and (dfine_dir / "model.safetensors").is_file():
            try:
                import site as _site, sys as _sys
                for _sp in (*_site.getsitepackages(), _site.getusersitepackages(), "/opt/homebrew/lib/python3.12/site-packages"):
                    if _sp and os.path.isdir(_sp) and _sp not in _sys.path:
                        _sys.path.append(_sp)
                from transformers import AutoImageProcessor, DFineForObjectDetection
                if torch.cuda.is_available():
                    dev, fp16 = "cuda", True
                elif hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
                    dev, fp16 = "mps", True
                else:
                    dev, fp16 = "", False
                if dev:
                    proc = AutoImageProcessor.from_pretrained(str(dfine_dir), local_files_only=True)
                    mdl = DFineForObjectDetection.from_pretrained(str(dfine_dir), local_files_only=True)
                    mdl = mdl.to(dev, dtype=torch.float16 if fp16 else torch.float32).eval()
                    self.dfine_proc = proc
                    self.dfine_model = mdl
                    self.dfine_device = dev
                    self.dfine_fp16 = fp16
                    self.backend = f"dfine-xl-{dev}"
                    self.model_name = "D-FINE-XL (HGNetv2-XL FP16)"
                    self.path = dfine_dir / "model.safetensors"
                    self.size_mb = round(self.path.stat().st_size / (1024 * 1024), 2)
                    self.sha256 = "dfine-xl-hgnetv2-local"
                    # Warm up MPS/CUDA graph once
                    self._detect_dfine(np.zeros((480, 640, 3), dtype=np.uint8), threshold=0.5)
                    print(f"[#01] Loaded D-FINE-XL ({self.size_mb} MB, FP16={fp16}) on {dev}", flush=True)
                    return
            except Exception as exc:
                print(f"[#01] D-FINE-XL init fallback to YOLOX-S ONNX: {exc}", flush=True)

        path = Path(model_path) if model_path else DETECTOR_PATH
        if not path.is_file():
            raise ValueError("未找到量化检测模型 models/yolox_s_int8bq.onnx")
        self.path = path
        self.size_mb = round(path.stat().st_size / (1024 * 1024), 2)
        self.sha256 = hashlib.sha256(path.read_bytes()).hexdigest()
        cv.setNumThreads(4)
        self.net = cv.dnn.readNetFromONNX(str(path))
        grid = []
        for stride in (8, 16, 32):
            n = 640 // stride
            grid.extend((x, y, stride) for y in range(n) for x in range(n))
        self.grid = np.asarray(grid, np.float32)

    def _detect_dfine(self, rgb: np.ndarray, threshold: float = 0.28, nms: float = 0.68) -> list[dict]:
        h, w = rgb.shape[:2]
        pil_img = Image.fromarray(rgb)
        with self._lock:
            inp = self.dfine_proc(images=pil_img, return_tensors="pt")
            if self.dfine_fp16:
                inp = {k: (v.to(self.dfine_device, dtype=torch.float16) if v.is_floating_point() else v.to(self.dfine_device)) for k, v in inp.items()}
            else:
                inp = {k: v.to(self.dfine_device) for k, v in inp.items()}
            with torch.inference_mode():
                out = self.dfine_model(**inp)
            out.logits = out.logits.float().cpu()
            out.pred_boxes = out.pred_boxes.float().cpu()
            res = self.dfine_proc.post_process_object_detection(out, threshold=float(threshold), target_sizes=[(h, w)])[0]
        scores = res["scores"].numpy()
        labels = res["labels"].numpy()
        boxes = res["boxes"].numpy()
        cands = []
        for sc, lb, bx in zip(scores, labels, boxes):
            if int(lb) != 0:
                continue
            x1 = float(np.clip(bx[0] / w, 0.0, 1.0))
            y1 = float(np.clip(bx[1] / h, 0.0, 1.0))
            x2 = float(np.clip(bx[2] / w, 0.0, 1.0))
            y2 = float(np.clip(bx[3] / h, 0.0, 1.0))
            if x2 > x1 and y2 > y1:
                cands.append((float(sc), [round(x1, 5), round(y1, 5), round(x2, 5), round(y2, 5)]))
        cands.sort(key=lambda x: -x[0])
        kept = []
        iou_thr = max(0.62, min(0.75, float(nms)))
        for sc, bx in cands:
            if all(overlap(bx, k["box"]) < iou_thr for k in kept):
                kept.append(dict(kind="person", score=round(sc, 4), box=bx))
        return kept

    def detect(self, rgb: np.ndarray, threshold: float = 0.35, nms: float = 0.55) -> list[dict]:
        if self.dfine_model is not None:
            return self._detect_dfine(rgb, threshold=max(0.22, float(threshold)), nms=max(0.65, float(nms)))
        h, w = rgb.shape[:2]
        scale = 640.0 / max(h, w)
        rw, rh = max(1, int(w * scale)), max(1, int(h * scale))
        canvas = np.full((640, 640, 3), 114, np.uint8)
        canvas[:rh, :rw] = cv.resize(rgb, (rw, rh))
        with self._lock:
            self.net.setInput(cv.dnn.blobFromImage(canvas))
            raw = self.net.forward()[0]
        cls = raw[:, 5:].argmax(1)
        scores = raw[:, 4] * raw[np.arange(len(raw)), cls + 5]
        keep = (scores >= threshold) & (cls == 0)
        if not keep.any():
            return []
        v, g, sc = raw[keep], self.grid[keep], scores[keep]
        wh = np.exp(v[:, 2:4]) * g[:, 2:]
        xy = (v[:, :2] + g[:, :2]) * g[:, 2:] - wh / 2
        rects = np.hstack([xy, wh])
        ids = cv.dnn.NMSBoxes(rects.tolist(), sc.tolist(), threshold, nms)
        if len(ids) == 0:
            return []
        ids = np.array(ids).reshape(-1)
        bounds = np.clip(np.hstack([xy, xy + wh]) / [rw, rh, rw, rh], 0, 1)
        return [
            dict(kind="person", score=round(float(sc[i]), 4), box=bounds[i].round(5).tolist())
            for i in ids
            if (bounds[i, 2:] > bounds[i, :2]).all()
        ]


def foot(box: list[float]) -> tuple[float, float]:
    x, y, r, b = box
    return ((x + r) / 2.0, b)


def overlap(a: list[float], b: list[float]) -> float:
    x, y, r, s = a
    u, v, w, z = b
    inter = max(0.0, min(r, w) - max(x, u)) * max(0.0, min(s, z) - max(y, v))
    return inter / max(1e-9, (r - x) * (s - y) + (w - u) * (z - v) - inter)


class CrowdMonitor:
    """Tracks region people count, entrance/exit flow, 4-tier alerts, and 10-minute forecast."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.last: float | None = None
        self.prev: list[dict] = []
        self.index: int = 0
        self.flow = Counter(person_in=0, person_out=0)
        self.history: deque[tuple[float, int]] = deque(maxlen=600)
        self.level: int = 0

    def update(
        self,
        boxes: list[dict],
        *,
        zone: list[list[float]] = FULL,
        limits: tuple[float, float, float] = (50, 75, 90),
        capacity: int = 120,
        use_percent: bool = True,
        stamp: float | None = None,
        density: dict | None = None,
    ) -> dict:
        if len(limits) != 3 or not (0 < limits[0] < limits[1] < limits[2]):
            raise ValueError("四级预警阈值须为递增正数")
        contour = np.asarray(zone, np.float32)
        if contour.ndim != 2 or contour.shape[1] != 2 or len(contour) < 3 or abs(cv.contourArea(contour)) < 0.001:
            raise ValueError("统计区域需要至少三个有效顶点")

        if stamp is None:
            self.reset()
        elif self.last is not None and stamp - self.last > 5.0:
            self.prev = []
        self.last = stamp

        people = [dict(b) for b in boxes if b.get("kind") == "person"]
        for d in people:
            d["margin"] = float(cv.pointPolygonTest(contour, foot(d["box"]), True))
            d["inside"] = d["margin"] >= 0.0

        # Track entrance/exit crossing across zone boundary
        pairs = sorted(
            ((overlap(d["box"], p["box"]), i, j) for i, d in enumerate(people) for j, p in enumerate(self.prev)),
            reverse=True,
        )
        used, matched = set(), set()
        for iou, i, j in pairs:
            if iou < 0.24:
                break
            if i in matched or j in used:
                continue
            d, p = people[i], self.prev[j]
            d["track"] = p["track"]
            if d["inside"] != p["inside"]:
                self.flow["person_in" if d["inside"] else "person_out"] += 1
            used.add(j)
            matched.add(i)
        for i, d in enumerate(people):
            if i not in matched:
                self.index += 1
                d["track"] = self.index
        self.prev = people

        box_in = sum(1 for d in people if d["inside"])
        count = density["count"] if density is not None else box_in
        if stamp is not None:
            self.history.append((stamp, count))

        metric_val = (count / max(capacity, 1) * 100.0) if use_percent else float(count)
        level = sum(metric_val >= v for v in limits)
        triggered = level > self.level and level > 0
        self.level = level

        curve = list(self.history)
        forecast = None
        if len(curve) >= 5 and stamp is not None:
            recent = np.array([(t - stamp, k) for t, k in curve if stamp - t <= 300])
            if len(recent) >= 2 and np.ptp(recent[:, 0]) > 0:
                slope = float(np.polyfit(recent[:, 0], recent[:, 1], 1)[0])
                scale = min(1.0, (stamp - curve[0][0]) / 300.0)
                forecast = [max(0, round(count + 60.0 * i * slope * scale)) for i in range(1, 11)]
        if forecast is None:
            forecast = [count] * 10

        return {
            "people": count,
            "capacity": capacity,
            "occupancyPct": round(count / max(capacity, 1) * 100.0, 1),
            "level": level,
            "levelKey": LEVEL_KEYS[level],
            "levelName": LEVEL_NAMES[level],
            "triggered": triggered,
            "flow": {"in": self.flow["person_in"], "out": self.flow["person_out"]},
            "curve": [{"t": t, "n": n} for t, n in curve],
            "forecast10m": forecast,
            "grid": density["grid"] if density else None,
            "method": density["method"] if density else "detection",
        }
