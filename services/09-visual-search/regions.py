"""Automated item & torso crops using quantized YOLOX-S (9.29 MiB) with head-masking and safe top-25% fallback."""
import numpy as np
from PIL import Image
from detect import Detector, image
from engine import jpeg


def fallback_torso_crop(rgb: np.ndarray) -> bytes:
    """Safely discard upper 25% head/neck band and retain lower 75% torso/apparel/object region."""
    h, w = rgb.shape[:2]
    top = int(h * 0.25) if h >= 32 else 0
    tile = rgb[top:, :]
    if tile.shape[0] < 16 or tile.shape[1] < 16:
        tile = rgb
    return jpeg(Image.fromarray(tile))


class Regions:
    def __init__(self):
        try:
            self.detector = Detector()
        except Exception:
            self.detector = None

    def below_head(self, rect):
        x, y, r, b = rect
        if b - y < 60 or r - x < 24:
            return None
        start = int(y + 0.32 * (b - y))
        return start if start + 20 < b else None

    def extract(self, data: bytes):
        rgb = image(data)
        if self.detector is None:
            return [("衣着", fallback_torso_crop(rgb))]
        h, w = rgb.shape[:2]
        try:
            dets = self.detector.detect(rgb, 0.30)
        except Exception:
            return [("衣着", fallback_torso_crop(rgb))]
        boxes = [(d["kind"], tuple(np.rint(np.array(d["box"]) * [w, h, w, h]).astype(int))) for d in dets]
        exclusions = []
        valid = []
        for kind, (x, y, r, b) in boxes:
            x, y = max(0, x), max(0, y)
            r, b = min(w, r), min(h, b)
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
            if min(tile.shape[:2]) < 20 or np.mean(np.max(tile, axis=2) > 0) < 0.75:
                continue
            output.append((kind, jpeg(Image.fromarray(tile))))
        if not output:
            output.append(("衣着", fallback_torso_crop(clean if exclusions else rgb)))
        return output
