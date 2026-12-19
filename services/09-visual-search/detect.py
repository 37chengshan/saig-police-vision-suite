"""Adapted from shared police-vision/vision.py, still image detection only."""
import os
from pathlib import Path
import hashlib
import io

import cv2 as cv
import numpy as np
from PIL import Image, ImageOps

_MODEL_DIR = Path(os.getenv("MODEL_DIR", str(Path(__file__).parent / "models")))
_FALLBACK_07 = Path(__file__).resolve().parent.parent / "07-cross-camera-track" / "models" / "yolox_s_int8bq.onnx"
MODEL = _MODEL_DIR / "yolox_s_int8bq.onnx"
DIGEST = "dcaae0aaa2fea4167f89235ee340eb869d3707b25712218d4c7ce921ac90e2ba"
TYPES = {0: "person", 1: "bicycle", 2: "car", 3: "motorcycle", 5: "bus", 7: "truck",
         24: "backpack", 25: "umbrella", 28: "suitcase", 43: "knife"}
FULL = [[0, 0], [1, 0], [1, 1], [0, 1]]


def image(data):
    with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as im:
        if im.width * im.height > 24000000 or getattr(im, "n_frames", 1) != 1:
            raise ValueError("请使用 2400 万像素以内的单张图片")
        return np.array(ImageOps.exif_transpose(im).convert("RGB"))


class Detector:
    def __init__(self):
        cand = MODEL if MODEL.exists() else (_FALLBACK_07 if _FALLBACK_07.exists() else MODEL)
        if not cand.exists() or hashlib.sha256(cand.read_bytes()).hexdigest() != DIGEST:
            raise ValueError("缺少本地检测模型或校验失败")
        cv.setNumThreads(4)
        self.net = cv.dnn.readNetFromONNX(str(cand))
        grid = []
        for stride in (8, 16, 32):
            n = 640 // stride
            grid.extend((x, y, stride) for y in range(n) for x in range(n))
        self.grid = np.asarray(grid, np.float32)

    def detect(self, rgb, threshold=.35, nms=.55):
        h, w = rgb.shape[:2]
        scale = 640 / max(h, w)
        rw, rh = max(1, int(w * scale)), max(1, int(h * scale))
        canvas = np.full((640, 640, 3), 114, np.uint8)
        canvas[:rh, :rw] = cv.resize(rgb, (rw, rh))
        self.net.setInput(cv.dnn.blobFromImage(canvas))
        raw = self.net.forward()[0]
        cls = raw[:, 5:].argmax(1)
        scores = raw[:, 4] * raw[np.arange(len(raw)), cls + 5]
        keep = (scores >= threshold) & np.isin(cls, list(TYPES))
        if not keep.any():
            return []
        v, grid, scores, cls = raw[keep], self.grid[keep], scores[keep], cls[keep]
        wh = np.exp(v[:, 2:4]) * grid[:, 2:]
        xy = (v[:, :2] + grid[:, :2]) * grid[:, 2:] - wh / 2
        rects = np.hstack([xy, wh])
        ids = cv.dnn.NMSBoxesBatched(rects.tolist(), scores.tolist(), cls.tolist(), threshold, nms)
        bounds = np.clip(np.hstack([xy, xy + wh]) / [rw, rh, rw, rh], 0, 1)
        return [dict(kind=TYPES[cls[i]], score=round(float(scores[i]), 4),
                     box=bounds[i].round(5).tolist()) for i in ids
                if (bounds[i, 2:] > bounds[i, :2]).all()]
