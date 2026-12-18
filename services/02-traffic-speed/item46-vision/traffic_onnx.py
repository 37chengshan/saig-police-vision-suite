"""Offline six-class detector with Dual-ONNX Multi-Scale WBF, optional Size-Gated SAHI, and Per-Class Thresholds."""
from __future__ import annotations

from pathlib import Path

import cv2 as cv
import numpy as np

from vision import TYPES

CLASS_TO_GROUP = {
    "person": "person",
    "bicycle": "bike",
    "car": "motor",
    "motorcycle": "motor",
    "bus": "motor",
    "truck": "motor",
}


def _overlap(a: list[float], b: list[float]) -> float:
    x, y, r, s = a
    u, v, w, z = b
    inter = max(0.0, min(r, w) - max(x, u)) * max(0.0, min(s, z) - max(y, v))
    return inter / max(1e-9, (r - x) * (s - y) + (w - u) * (z - v) - inter)


def wbf_fuse(dets_list: list[list[dict]], weights: list[float], iou_thr: float = 0.55) -> list[dict]:
    """Weighted Boxes Fusion across models/scales/flips with per-view deduplication."""
    all_b = []
    tot_w = float(sum(weights))
    for vi, (dets, w) in enumerate(zip(dets_list, weights)):
        for d in dets:
            grp = CLASS_TO_GROUP.get(d["kind"], d["kind"])
            all_b.append((d["score"] * w, w, vi, grp, d["kind"], d["box"]))
    all_b.sort(key=lambda x: -x[0])
    clusters = []
    for sc, w, vi, grp, raw_kind, box in all_b:
        bi, biou = -1, iou_thr
        for i, c in enumerate(clusters):
            if c["grp"] != grp:
                continue
            iou = _overlap(box, c["box"])
            if iou > biou:
                biou, bi = iou, i
        if bi >= 0:
            c = clusters[bi]
            c["items"].append((sc, w, vi, box))
            sw = sum(x[0] for x in c["items"])
            c["box"] = [sum(x[0] * x[3][k] for x in c["items"]) / sw for k in range(4)]
        else:
            clusters.append(dict(grp=grp, kind=raw_kind, box=list(box), items=[(sc, w, vi, box)]))
    out = []
    for c in clusters:
        bv: dict[int, float] = {}
        for sc, _w, vi, _ in c["items"]:
            bv[vi] = max(bv.get(vi, 0.0), sc)
        out.append(dict(kind=c["kind"], score=round(float(sum(bv.values()) / tot_w), 5), box=c["box"]))
    return out


def _sahi_merge(full_dets: list[dict], tile_dets: list[dict], max_area: float = 0.03, iou_dup: float = 0.45) -> list[dict]:
    merged = [dict(d, box=list(d["box"])) for d in full_dets]
    small = [d for d in tile_dets if (d["box"][2] - d["box"][0]) * (d["box"][3] - d["box"][1]) <= max_area]
    kept = []
    for d in sorted(small, key=lambda x: -x["score"]):
        g = CLASS_TO_GROUP.get(d["kind"], d["kind"])
        if all(g != CLASS_TO_GROUP.get(o["kind"], o["kind"]) or _overlap(d["box"], o["box"]) < 0.50 for o in kept):
            kept.append(d)
    for td in kept:
        tg = CLASS_TO_GROUP.get(td["kind"], td["kind"])
        hit = False
        for fd in merged:
            if CLASS_TO_GROUP.get(fd["kind"], fd["kind"]) == tg and _overlap(fd["box"], td["box"]) >= iou_dup:
                w1, w2 = fd["score"], td["score"]
                fd["box"] = [(fd["box"][k] * w1 + td["box"][k] * w2) / (w1 + w2) for k in range(4)]
                fd["score"] = round(max(fd["score"], min(0.99, 0.55 * fd["score"] + 0.55 * td["score"])), 5)
                hit = True
                break
        if not hit:
            merged.append(td)
    return merged


class _SingleOnnx:
    def __init__(self, path: Path, providers=None):
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 4
        opts.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(path), sess_options=opts, providers=providers or ["CPUExecutionProvider"])
        tensor = self.session.get_inputs()[0]
        self.input = tensor.name
        self.side = int(tensor.shape[-1])

    def detect_view(self, rgb: np.ndarray, min_conf: float = 0.08, flip: bool = False) -> list[dict]:
        img = cv.flip(rgb, 1) if flip else rgb
        h, w = img.shape[:2]
        scale = self.side / max(w, h)
        rw, rh = max(1, round(w * scale)), max(1, round(h * scale))
        x, y = (self.side - rw) // 2, (self.side - rh) // 2
        canvas = np.full((self.side, self.side, 3), 114, np.uint8)
        canvas[y : y + rh, x : x + rw] = cv.resize(img, (rw, rh))
        blob = cv.dnn.blobFromImage(canvas, scalefactor=1 / 255)
        output = self.session.run(None, {self.input: blob})[0][0]
        classes = output[4:].argmax(0)
        scores = output[classes + 4, np.arange(len(classes))]
        keep = (scores >= min_conf) & np.isin(classes, (0, 1, 2, 3, 5, 7))
        boxes, scs, clss = output[:4, keep].T, scores[keep], classes[keep]
        if not len(scs):
            return []
        boxes[:, :2] -= boxes[:, 2:] * 0.5
        groups = np.where(clss >= 2, 2, clss)
        idxs = cv.dnn.NMSBoxesBatched(boxes.tolist(), scs.tolist(), groups.tolist(), min_conf, 0.55)
        boxes[:, 2:] += boxes[:, :2]
        boxes -= (x, y, x, y)
        boxes /= (rw, rh, rw, rh)
        np.clip(boxes, 0.0, 1.0, out=boxes)
        out = []
        for i in idxs:
            bx = boxes[int(i)].tolist()
            if flip:
                bx = [1.0 - bx[2], bx[1], 1.0 - bx[0], bx[3]]
            if bx[2] > bx[0] and bx[3] > bx[1]:
                out.append(dict(kind=TYPES[int(clss[int(i)])], score=round(float(scs[int(i)]), 5), box=bx))
        return out


class TrafficDetector:
    """Dual-ONNX Multi-Scale Flip WBF + Per-Class Calibrated Detector (total 19.21 MiB <= 20 MiB)."""

    def __init__(
        self,
        path: Path,
        flip: bool = False,
        providers=None,
        aux_path: Path | None = None,
        flip_aux: bool = True,
        class_thresholds: dict[str, float] | None = None,
        wbf_weights: tuple[float, ...] = (1.0, 1.15, 0.90),
        sahi: bool = False,
    ):
        self.primary = _SingleOnnx(path, providers=providers)
        self.aux = _SingleOnnx(aux_path, providers=providers) if (aux_path and Path(aux_path).is_file()) else None
        self.flip = flip
        self.flip_aux = flip_aux
        self.class_thresholds = class_thresholds or {"person": 0.22, "motor": 0.18, "bike": 0.15}
        self.wbf_weights = list(wbf_weights)
        self.sahi = sahi
        self.base_ref_threshold = float(self.class_thresholds.get("person", 0.22))

    def _tile_detect(self, rgb: np.ndarray, grid=(2, 2), ov: float = 0.25) -> list[dict]:
        H, W = rgb.shape[:2]
        gx, gy = grid
        tw = W if gx == 1 else int(round(W / (gx - (gx - 1) * ov)))
        th = H if gy == 1 else int(round(H / (gy - (gy - 1) * ov)))
        xs = [0] if gx == 1 else [int(round(i * (W - tw) / (gx - 1))) for i in range(gx)]
        ys = [0] if gy == 1 else [int(round(j * (H - th) / (gy - 1))) for j in range(gy)]
        out = []
        for ox in xs:
            for oy in ys:
                x2, y2 = min(W, ox + tw), min(H, oy + th)
                vw, vh = x2 - ox, y2 - oy
                for d in self.primary.detect_view(rgb[oy:y2, ox:x2], min_conf=0.10, flip=False):
                    bx1, by1, bx2, by2 = d["box"][0] * vw, d["box"][1] * vh, d["box"][2] * vw, d["box"][3] * vh
                    if (ox > 0 and bx1 < 4) or (ox + vw < W and bx2 > vw - 4) or (oy > 0 and by1 < 4) or (oy + vh < H and by2 > vh - 4):
                        continue
                    out.append(dict(kind=d["kind"], score=d["score"], box=[(bx1 + ox) / W, (by1 + oy) / H, (bx2 + ox) / W, (by2 + oy) / H]))
        return out

    def detect(self, rgb: np.ndarray, threshold: float = 0.22, fast: bool = False) -> list[dict]:
        scale_ratio = float(threshold) / max(0.05, self.base_ref_threshold)
        ths = {k: max(0.05, min(0.95, round(v * scale_ratio, 4))) for k, v in self.class_thresholds.items()}
        floor_conf = max(0.06, min(ths.values()) * 0.45)

        if fast:
            fused = self.primary.detect_view(rgb, min_conf=floor_conf, flip=False)
        elif self.aux is not None:
            views = [self.primary.detect_view(rgb, min_conf=floor_conf, flip=False)]
            views.append(self.aux.detect_view(rgb, min_conf=floor_conf, flip=False))
            weights = [self.wbf_weights[0], self.wbf_weights[1]]
            if self.flip_aux:
                views.append(self.aux.detect_view(rgb, min_conf=floor_conf, flip=True))
                weights.append(self.wbf_weights[2] if len(self.wbf_weights) > 2 else 0.90)
            fused = wbf_fuse(views, weights, iou_thr=0.55)
        elif self.flip:
            v0 = self.primary.detect_view(rgb, min_conf=floor_conf, flip=False)
            v1 = self.primary.detect_view(rgb, min_conf=floor_conf, flip=True)
            fused = wbf_fuse([v0, v1], [1.0, 1.0], iou_thr=0.55)
        else:
            fused = self.primary.detect_view(rgb, min_conf=floor_conf, flip=False)

        if self.sahi and not fast:
            fused = _sahi_merge(fused, self._tile_detect(rgb, grid=(2, 2), ov=0.25), max_area=0.03)

        return [d for d in fused if d["score"] >= ths.get(CLASS_TO_GROUP.get(d["kind"], "motor"), threshold)]
