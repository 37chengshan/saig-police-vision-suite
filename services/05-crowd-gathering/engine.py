"""Local offline crowd gathering detection engine (#05).

Model: OpenCV Zoo YOLOX-S INT8 Block-Quantized (9.29 MB, Apache-2.0).
Detects persons only (foot-point localization), never performs identity/face comparison.
All outputs are advisory alerts for manual review.
"""
from __future__ import annotations

import hashlib
import io
import math
import os
from collections import Counter, deque
from datetime import datetime, timezone, timedelta
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent
MODEL_PATH = Path(os.getenv("MODEL_PATH", str(ROOT / "models" / "yolox_s_int8bq.onnx")))
MODEL_SHA256 = "6f95f97e10796a95199043726c5ec4a7d6c31c549a68b295e0a8037995f18b7e"
FULL = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]


def decode_image(data: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as im:
        if im.width * im.height > 24_000_000 or getattr(im, "n_frames", 1) != 1:
            raise ValueError("请使用 2400 万像素以内的单张静态图片")
        if im.getexif().get(0x8825) or b"GPSLatitude" in data or b"GPSLongitude" in data:
            raise ValueError("请先移除图片定位信息")
        if im.format == "JPEG":
            im.draft("RGB", (960, 960))
        return np.array(ImageOps.exif_transpose(im).convert("RGB"))


class PersonDetector:
    """High-accuracy D-FINE-XL (240 MB FP32 / 120 MB FP16 on MPS/CUDA) person detector with YOLOX-S INT8 fallback."""

    def __init__(self, model_path: Path | None = None):
        import threading
        self._lock = threading.Lock()
        self.backend = "yolox-onnx"
        self.dfine_proc = None
        self.dfine_model = None
        self.dfine_device = "cpu"
        self.dfine_fp16 = False

        dfine_dir = Path(os.getenv("DFINE_XL_DIR", str(Path(__file__).resolve().parents[2] / "models" / "dfine-xl"))) if (Path(__file__).resolve().parents[2] / "models" / "dfine-xl" / "model.safetensors").is_file() else Path(os.getenv("DFINE_XL_DIR", str(Path(__file__).resolve().parents[3] / "models" / "dfine-xl")))
        if os.getenv("USE_TINY_ONNX", "0") != "1" and (dfine_dir / "model.safetensors").is_file():
            try:
                import sys as _sys
                for _sp in ("/opt/homebrew/lib/python3.12/site-packages", "/Users/cc/Library/Python/3.12/lib/python/site-packages", "/opt/homebrew/opt/python@3.12/Frameworks/Python.framework/Versions/3.12/lib/python3.12/site-packages"):
                    if os.path.isdir(_sp) and _sp not in _sys.path:
                        _sys.path.append(_sp)
                import torch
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
                    self._torch = torch
                    self.dfine_proc = proc
                    self.dfine_model = mdl
                    self.dfine_device = dev
                    self.dfine_fp16 = fp16
                    self.backend = f"dfine-xl-{dev}"
                    self.model_path = dfine_dir / "D-FINE-XL-FP16.safetensors"
                    self.size_mb = round((dfine_dir / "model.safetensors").stat().st_size / (1024 * 1024), 2)
                    self.sha256 = "dfine-xl-hgnetv2-local"
                    self._detect_dfine(np.zeros((480, 640, 3), dtype=np.uint8), threshold=0.5)
                    print(f"[#05] Loaded D-FINE-XL ({self.size_mb} MB, FP16={fp16}) on {dev}", flush=True)
                    return
            except Exception as exc:
                print(f"[#05] D-FINE-XL init fallback to YOLOX-S ONNX: {exc}", flush=True)

        path = Path(model_path) if model_path else MODEL_PATH
        if not path.is_file():
            raise ValueError("未找到本地量化检测模型，请核对 models/yolox_s_int8bq.onnx")
        self.model_path = path
        self.size_mb = round(path.stat().st_size / (1024 * 1024), 2)
        self.sha256 = hashlib.sha256(path.read_bytes()).hexdigest()
        cv.setNumThreads(4)
        self.net = cv.dnn.readNetFromONNX(str(path))
        grid = []
        for stride in (8, 16, 32):
            n = 640 // stride
            grid.extend((x, y, stride) for y in range(n) for x in range(n))
        self.grid = np.asarray(grid, np.float32)

    def _detect_dfine(self, rgb: np.ndarray, threshold: float = 0.25, nms: float = 0.68) -> list[dict]:
        torch = self._torch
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
        iou_thr = max(0.64, min(0.75, float(nms)))
        for sc, bx in cands:
            if all(overlap(bx, k["box"]) < iou_thr for k in kept):
                kept.append(dict(kind="person", score=round(sc, 4), box=bx))
        return kept

    def detect(self, rgb: np.ndarray, threshold: float = 0.35, nms: float = 0.55) -> list[dict]:
        if self.dfine_model is not None:
            return self._detect_dfine(rgb, threshold=max(0.24, float(threshold)), nms=max(0.66, float(nms)))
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


def inside_poly(d: dict, polygon: list[list[float]]) -> bool:
    return cv.pointPolygonTest(np.asarray(polygon, np.float32), foot(d["box"]), False) >= 0


def overlap(a: list[float], b: list[float]) -> float:
    x, y, r, s = a
    u, v, w, z = b
    inter = max(0.0, min(r, w) - max(x, u)) * max(0.0, min(s, z) - max(y, v))
    return inter / max(1e-9, (r - x) * (s - y) + (w - u) * (z - v) - inter)


def in_window(clock_hhmm: str | None, start: str | None, end: str | None) -> bool:
    if not (clock_hhmm and start and end) or start == end:
        return False
    for v in (start, end):
        if len(v) != 5 or v[2] != ":" or not (v[:2] + v[3:]).isdigit() or v[:2] > "23" or v[3:] > "59":
            raise ValueError("静默时段须为 HH:MM 格式")
    return start <= clock_hhmm < end if start < end else (clock_hhmm >= start or clock_hhmm < end)


class GatheringTracker:
    """Short-horizon foot-point tracker & abnormal gathering policy evaluator."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.last: float | None = None
        self.prev: list[dict] = []
        self.index: int = 0
        self.history: deque[tuple[float, int]] = deque(maxlen=600)
        self.active: list[tuple[float, int]] = []
        self.stationary: dict[int, tuple[tuple[float, float], float]] = {}
        self.flags: set[str] = set()
        self.seen: set[str] = set()

    def update(
        self,
        boxes: list[dict],
        *,
        zone: list[list[float]] = FULL,
        exclude: list[list[float]] | None = None,
        stamp: float | None = None,
        frame: str = "",
        config: dict | None = None,
        quiet_start: str | None = None,
        quiet_end: str | None = None,
    ) -> dict:
        conf = {
            "span": 30,
            "delta": 5,
            "ratio": 50,
            "stay": 120,
            "minPeople": 6,
            **(config or {}),
        }
        contour = np.asarray(zone, np.float32)
        if contour.ndim != 2 or contour.shape[1] != 2 or len(contour) < 3 or abs(cv.contourArea(contour)) < 0.001:
            raise ValueError("统计区域需要至少三个有效顶点")

        if stamp is not None:
            if frame and frame in self.seen:
                raise ValueError("重复抓拍帧号")
            if self.last is not None and stamp <= self.last:
                raise ValueError("请按时间递增添加抓拍")
            if self.last is not None and stamp - self.last > 2.5:
                self.prev = []
                self.history.clear()
                self.active = []
                self.stationary.clear()
                self.flags.clear()
            if frame:
                self.seen.add(frame)
        else:
            self.reset()

        elapsed = (stamp - self.last) if (stamp is not None and self.last is not None) else 0.0
        self.last = stamp

        people = [dict(b) for b in boxes if b.get("kind") == "person"]
        for d in people:
            d["margin"] = float(cv.pointPolygonTest(contour, foot(d["box"]), True))
            d["inside"] = d["margin"] >= 0.0
            d["whitelisted"] = bool(exclude and inside_poly(d, exclude))

        # IoU overlap tracking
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
            used.add(j)
            matched.add(i)
        for i, d in enumerate(people):
            if i not in matched:
                self.index += 1
                d["track"] = self.index

        valid = [p for p in people if p["inside"] and not p["whitelisted"]]
        anchors = {}
        for d in valid:
            if stamp is not None:
                pt = foot(d["box"])
                origin, since = self.stationary.get(d["track"], (pt, stamp))
                if math.dist(pt, origin) > 0.065:
                    origin, since = pt, stamp
                anchors[d["track"]] = (origin, since)
                d["still"] = round(stamp - since, 1)
        self.stationary = anchors
        self.prev = people

        clock = (
            datetime.fromtimestamp(stamp, timezone(timedelta(hours=8))).strftime("%H:%M")
            if stamp is not None
            else None
        )
        quiet = in_window(clock, quiet_start, quiet_end)
        if stamp is not None:
            self.history.append((stamp, len(valid)))

        flags: set[str] = set()
        info_msg = ""
        if quiet or stamp is None:
            self.active = []
            self.stationary.clear()
            info_msg = "活动时段静默生效，未触发聚集提示" if quiet else "单张图片仅统计当前人数，无法判断突增或围聚"
        else:
            if self.active and stamp - self.active[-1][0] > 2.5:
                self.active = []
            self.active = [(t, n) for t, n in self.active if stamp - t <= conf["span"]]
            self.active.append((stamp, len(valid)))
            base = self.active[0][1]
            limit = max(base + conf["delta"], base * (1.0 + conf["ratio"] / 100.0))
            if len(self.active) >= 3 and min(n for _, n in self.active[-2:]) >= limit:
                flags.add("人数突增")
            still_people = [p for p in valid if p.get("still", 0.0) >= conf["stay"]]
            if any(sum(math.dist(foot(p["box"]), foot(q["box"])) <= 0.23 for q in still_people) >= conf["minPeople"] for p in still_people):
                flags.add("持续围聚")
            info_msg = f"白名单外 {len(valid)} 人，窗口起点 {base} 人，持续停留 {len(still_people)} 人"

        new_events = sorted(flags - self.flags)
        self.flags = flags
        return {
            "people": len(people),
            "effective": len(valid),
            "whitelisted": sum(1 for p in people if p["inside"] and p["whitelisted"]),
            "quiet": quiet,
            "events": new_events,
            "activeFlags": sorted(flags),
            "info": info_msg,
            "objects": people,
            "curve": [{"t": t, "n": n} for t, n in self.history],
        }
