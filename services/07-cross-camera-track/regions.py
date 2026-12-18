"""Automated item crops using quantized YOLOX-S (9.29 MiB). Always masks upper 32% head region of every detected person."""
import numpy as np
from PIL import Image
from detect import Detector, image
from engine import jpeg


class Regions:
    def __init__(self):
        self.detector = Detector()

    def below_head(self, rect):
        x, y, r, b = rect
        if b - y < 75 or r - x < 28:
            return None
        # Strictly exclude upper 32% of person bounding box (head & neck)
        start = int(y + 0.32 * (b - y))
        return start if start + 24 < b else None

    def extract(self, data):
        rgb = image(data)
        h, w = rgb.shape[:2]
        dets = self.detector.detect(rgb, 0.32)
        boxes = [(d["kind"], tuple(np.rint(np.array(d["box"]) * [w, h, w, h]).astype(int))) for d in dets]
        exclusions = []
        valid = []
        for kind, (x, y, r, b) in boxes:
            if kind == "person":
                line = self.below_head((x, y, r, b))
                exclusions.append((x, y, r, line or b))
                if line:
                    valid.append(("衣着", (x, line, r, b)))
            elif kind in ("backpack", "umbrella", "suitcase", "bicycle", "motorcycle"):
                valid.append(("物件", (x, y, r, b)))
        output = []
        clean = rgb.copy()
        for x, y, r, b in exclusions:
            clean[y:b, x:r] = 0
        for kind, (x, y, r, b) in valid:
            tile = clean[y:b, x:r]
            if min(tile.shape[:2]) < 24 or np.mean(np.max(tile, axis=2) > 0) < 0.8:
                continue
            output.append((kind, jpeg(Image.fromarray(tile))))
        return output
