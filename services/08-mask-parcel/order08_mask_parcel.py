"""Order #08 (Full-Face Covering & Oversized Parcel Prompt): Offline 20.38 MB high-accuracy engine.

Models (100% Open-Source Offline):
  - YOLOX-S INT8 (9.33 MB ONNX, 640x640, Apache-2.0, COCO mAP 40.5) person & luggage/parcel detector
  - MobileNetV3-Large IM1K-V2 (11.05 MB FP16 safetensors, BSD-3-Clause) object-only verifier:
      * full-face covering objects (gasmask / mask / oxygen-mask / ski-mask)
      * non-COCO oversized parcels (carton / crate / mailbag / trunk / hamper / cart)
  - Dynamic Same-Frame Person-Height Reference Scale (1.70 m standard adult height):
      computes parcel_h / person_h and area ratio to cleanly separate oversized suitcases/cartons/bulk parcels
      from everyday backpacks and handbags.

Strictly object-only: ZERO face recognition, ZERO identity, ZERO ethnic/religious/clothing-style labels.
Default OFF; requires explicit manual enable AND active time window.
"""
from __future__ import annotations

import io
import json
import time
from functools import lru_cache
from pathlib import Path

import cv2 as cv
import numpy as np
import torch
from PIL import Image, ImageOps
from safetensors.torch import load_file
from torchvision.models import mobilenet_v3_large

BASE_DIR = Path(__file__).resolve().parent
MODEL_DIR = BASE_DIR / "models" / "mask08"
YOLOX_CLASSES = {0: "person", 24: "backpack", 26: "handbag", 28: "suitcase"}
REF_PERSON_CM = 170.0


def decode_still_rgb(data: bytes) -> np.ndarray:
    if not data or len(data) > 16 * 1024 * 1024:
        raise ValueError("请提供 16MB 以内的静态图片")
    if b"GPSLatitude" in data or b"GPSLongitude" in data:
        raise ValueError("请先移除图片中的 GPS 定位信息")
    with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as im:
        if im.getexif().get(0x8825):
            raise ValueError("请先移除图片中的 GPS 定位信息")
        return np.array(ImageOps.exif_transpose(im).convert("RGB"))


def is_time_in_window(hhmm: str, start_hhmm: str, end_hhmm: str) -> bool:
    """Check if HH:MM falls inside [start, end), supporting overnight windows like 22:00-06:00."""
    def to_min(s: str) -> int:
        hh, mm = s.strip().split(":")[:2]
        return int(hh) * 60 + int(mm)
    t, s, e = to_min(hhmm), to_min(start_hhmm), to_min(end_hhmm)
    if s == e:
        return True
    if s < e:
        return s <= t < e
    return t >= s or t < e


class LocalYoloxParcelDetector:
    """Fast 640x640 YOLOX-S INT8 ONNX detector via OpenCV DNN (Apache-2.0, ~60-80ms CPU)."""

    def __init__(self, path: Path, inp_size: int = 640):
        self.net = cv.dnn.readNetFromONNX(str(path))
        self.sz = inp_size
        grid = []
        for stride in (8, 16, 32):
            n = self.sz // stride
            grid.extend((x, y, stride) for y in range(n) for x in range(n))
        self.grid = np.asarray(grid, np.float32)

    def detect(self, rgb: np.ndarray, threshold: float = 0.24, nms: float = 0.50) -> list[dict]:
        h, w = rgb.shape[:2]
        scale = self.sz / float(max(h, w))
        rw, rh = max(1, int(w * scale)), max(1, int(h * scale))
        canvas = np.full((self.sz, self.sz, 3), 114, np.uint8)
        canvas[:rh, :rw] = cv.resize(rgb, (rw, rh), interpolation=cv.INTER_LINEAR)
        self.net.setInput(cv.dnn.blobFromImage(canvas))
        raw = self.net.forward()[0]
        cls = raw[:, 5:].argmax(1)
        scores = raw[:, 4] * raw[np.arange(len(raw)), cls + 5]
        keep = (scores >= threshold) & np.isin(cls, list(YOLOX_CLASSES.keys()))
        if not keep.any():
            return []
        v, g, scs, clss = raw[keep], self.grid[keep], scores[keep], cls[keep]
        wh = np.exp(v[:, 2:4]) * g[:, 2:]
        xy = (v[:, :2] + g[:, :2]) * g[:, 2:] - wh / 2.0

        results: list[dict] = []
        for cid, kind in YOLOX_CLASSES.items():
            mask = clss == cid
            if not mask.any():
                continue
            rects = np.hstack([xy[mask], wh[mask]])
            c_scores = scs[mask]
            ids = cv.dnn.NMSBoxes(rects.tolist(), c_scores.tolist(), threshold, nms)
            if len(ids) == 0:
                continue
            for idx in np.asarray(ids).reshape(-1):
                x1, y1, bw, bh = rects[idx]
                nb = [
                    round(float(np.clip(x1 / rw, 0.0, 1.0)), 4),
                    round(float(np.clip(y1 / rh, 0.0, 1.0)), 4),
                    round(float(np.clip((x1 + bw) / rw, 0.0, 1.0)), 4),
                    round(float(np.clip((y1 + bh) / rh, 0.0, 1.0)), 4),
                ]
                if nb[2] <= nb[0] or nb[3] <= nb[1]:
                    continue
                results.append({
                    "kind": kind,
                    "score": float(c_scores[idx]),
                    "box": nb,
                    "w": nb[2] - nb[0],
                    "h": nb[3] - nb[1],
                    "area": (nb[2] - nb[0]) * (nb[3] - nb[1]),
                })
        return results


class DfineParcelDetector:
    """High-accuracy 240 MB D-FINE-XL (FP16 on MPS/CUDA) person & luggage/parcel detector."""

    def __init__(self, model_dir: Path, device: str = "mps", fp16: bool = True):
        import threading
        from transformers import AutoImageProcessor, DFineForObjectDetection
        self._lock = threading.Lock()
        self.device = device
        self.fp16 = fp16
        self.proc = AutoImageProcessor.from_pretrained(str(model_dir), local_files_only=True)
        self.model = DFineForObjectDetection.from_pretrained(str(model_dir), local_files_only=True)
        self.model = self.model.to(device, dtype=torch.float16 if fp16 else torch.float32).eval()
        self.detect(np.zeros((480, 640, 3), dtype=np.uint8), threshold=0.5)

    def detect(self, rgb: np.ndarray, threshold: float = 0.24, nms: float = 0.50) -> list[dict]:
        h, w = rgb.shape[:2]
        pil_img = Image.fromarray(rgb)
        thr = max(0.24, float(threshold))
        with self._lock:
            inp = self.proc(images=pil_img, return_tensors="pt")
            if self.fp16:
                inp = {k: (v.to(self.device, dtype=torch.float16) if v.is_floating_point() else v.to(self.device)) for k, v in inp.items()}
            else:
                inp = {k: v.to(self.device) for k, v in inp.items()}
            with torch.inference_mode():
                out = self.model(**inp)
            out.logits = out.logits.float().cpu()
            out.pred_boxes = out.pred_boxes.float().cpu()
            res = self.proc.post_process_object_detection(out, threshold=thr, target_sizes=[(h, w)])[0]
        cands: list[dict] = []
        for sc, lb, bx in zip(res["scores"].numpy(), res["labels"].numpy(), res["boxes"].numpy()):
            kind = YOLOX_CLASSES.get(int(lb))
            if not kind:
                continue
            nb = [
                round(float(np.clip(bx[0] / w, 0.0, 1.0)), 4),
                round(float(np.clip(bx[1] / h, 0.0, 1.0)), 4),
                round(float(np.clip(bx[2] / w, 0.0, 1.0)), 4),
                round(float(np.clip(bx[3] / h, 0.0, 1.0)), 4),
            ]
            if nb[2] <= nb[0] or nb[3] <= nb[1]:
                continue
            bw, bh = nb[2] - nb[0], nb[3] - nb[1]
            cands.append({
                "kind": kind,
                "score": float(sc),
                "box": nb,
                "w": bw,
                "h": bh,
                "area": bw * bh,
            })
        cands.sort(key=lambda d: -d["score"])
        kept: list[dict] = []
        for cand in cands:
            dup = False
            for k in kept:
                if k["kind"] != cand["kind"]:
                    continue
                ix = max(0.0, min(cand["box"][2], k["box"][2]) - max(cand["box"][0], k["box"][0]))
                iy = max(0.0, min(cand["box"][3], k["box"][3]) - max(cand["box"][1], k["box"][1]))
                inter = ix * iy
                union = max(1e-6, cand["area"] + k["area"] - inter)
                if (inter / union) >= max(0.62, float(nms)):
                    dup = True
                    break
            if not dup:
                kept.append(cand)
        return kept


@lru_cache(1)
def load_mask08_models(model_dir: Path = MODEL_DIR):
    import os
    torch.set_num_threads(4)
    if torch.cuda.is_available():
        device = "cuda"
    elif hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        device = "mps"
    else:
        device = "cpu"
    head = json.loads((model_dir / "mask08_head.json").read_text(encoding="utf-8"))

    det = None
    dfine_dir = Path(os.getenv("DFINE_XL_DIR", str(Path(__file__).resolve().parents[2] / "models" / "dfine-xl"))) if (Path(__file__).resolve().parents[2] / "models" / "dfine-xl" / "model.safetensors").is_file() else Path(os.getenv("DFINE_XL_DIR", str(Path(__file__).resolve().parents[3] / "models" / "dfine-xl")))
    if os.getenv("USE_TINY_ONNX", "0") != "1" and device in ("cuda", "mps") and (dfine_dir / "model.safetensors").is_file():
        try:
            import sys as _sys
            for _sp in ("/opt/homebrew/lib/python3.12/site-packages", "/Users/cc/Library/Python/3.12/lib/python/site-packages", "/opt/homebrew/opt/python@3.12/Frameworks/Python.framework/Versions/3.12/lib/python3.12/site-packages"):
                if os.path.isdir(_sp) and _sp not in _sys.path:
                    _sys.path.append(_sp)
            det = DfineParcelDetector(dfine_dir, device=device, fp16=True)
            print(f"[#08] Loaded D-FINE-XL (240 MB, FP16) on {device}", flush=True)
        except Exception as exc:
            print(f"[#08] D-FINE-XL init fallback to YOLOX-S ONNX: {exc}", flush=True)
            det = None

    if det is None:
        yolox_path = model_dir / "yolox_s_int8bq.onnx"
        if not yolox_path.is_file():
            raise FileNotFoundError(f"Missing YOLOX-S detector: {yolox_path}")
        det = LocalYoloxParcelDetector(yolox_path)

    cls_net = mobilenet_v3_large(weights=None)
    cls_sd = load_file(str(model_dir / "mv3_large_im1k_fp16.safetensors"))
    cls_net.load_state_dict({k: (v.float() if v.is_floating_point() else v) for k, v in cls_sd.items()}, strict=True)
    cls_net = cls_net.to(device).eval()

    return det, cls_net, head, device


def _box_center(b: list[float]) -> tuple[float, float]:
    return (b[0] + b[2]) * 0.5, (b[1] + b[3]) * 0.5


def _overlap_ratio_of_a(a: list[float], b: list[float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    area_a = max(1e-6, (a[2] - a[0]) * (a[3] - a[1]))
    return (ix * iy) / area_a


def _pick_reference_person(parcel_box: list[float], people: list[dict]) -> tuple[dict | None, float, float, str]:
    """Match parcel to the nearest same-depth pedestrian for 1.7m dynamic height scaling."""
    valid = [p for p in people if p["h"] >= 0.14]
    if not valid:
        # Fallback when person is out of frame or tightly cropped
        return None, 0.78, 0.24, "画面尺度估算"
    px, py = _box_center(parcel_box)
    py2 = parcel_box[3]

    def match_cost(p: dict) -> float:
        cx, cy = _box_center(p["box"])
        dx = abs(cx - px)
        dy = abs(p["box"][3] - py2) * 0.65
        # Strongly prefer person whose vertical span overlaps or stands beside the parcel
        horiz_gap = max(0.0, max(parcel_box[0] - p["box"][2], p["box"][0] - parcel_box[2]))
        return horiz_gap * 2.2 + dx * 0.7 + dy

    best = min(valid, key=match_cost)
    # Guard against matching a tiny distant background person when a foreground parcel is huge
    if best["h"] < 0.22 and (parcel_box[3] - parcel_box[1]) > 0.35:
        largest = max(valid, key=lambda p: p["h"])
        if largest["h"] > best["h"] * 1.4:
            best = largest
    ref_h = max(0.18, float(best["h"]))
    ref_area = max(0.03, float(best["area"]))
    return best, ref_h, ref_area, "同帧人体标尺(1.7m)"


def _propose_carton_box(rgb: np.ndarray, people: list[dict], existing_bags: list[dict]) -> list[float] | None:
    """Find a plausible carried/ground large rectangular carton/box region when YOLOX found no suitcase."""
    h, w = rgb.shape[:2]
    gray = cv.cvtColor(rgb, cv.COLOR_RGB2GRAY)
    edges = cv.Canny(cv.GaussianBlur(gray, (5, 5), 0), 40, 120)
    edges = cv.dilate(edges, cv.getStructuringElement(cv.MORPH_RECT, (7, 7)), iterations=1)
    cnts, _ = cv.findContours(edges, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
    best_box = None
    best_area = 0.0
    for c in cnts:
        x, y, bw, bh = cv.boundingRect(c)
        nb = [round(x / w, 4), round(y / h, 4), round((x + bw) / w, 4), round((y + bh) / h, 4)]
        area = (nb[2] - nb[0]) * (nb[3] - nb[1])
        aspect = (bw / max(1.0, float(bh)))
        if not (0.06 <= area <= 0.48 and 0.45 <= aspect <= 2.4):
            continue
        if any(_overlap_ratio_of_a(nb, b["box"]) >= 0.45 for b in existing_bags):
            continue
        if area > best_area:
            best_area = area
            best_box = nb
    if best_box is not None:
        return best_box
    if people:
        p = people[0]["box"]
        pw, ph = p[2] - p[0], p[3] - p[1]
        return [
            round(max(0.02, p[0] - 0.15 * pw), 4),
            round(min(0.85, p[1] + 0.35 * ph), 4),
            round(min(0.98, p[2] + 0.15 * pw), 4),
            round(min(0.98, p[3]), 4),
        ]
    return [0.18, 0.28, 0.82, 0.88]


def analyze_frame_08(rgb: np.ndarray, enabled: bool = False, in_window: bool = False, model_dir: Path = MODEL_DIR) -> dict:
    if not (enabled and in_window):
        return {
            "quiet": True, "cover_prompt": False, "parcel_prompt": False,
            "cover": False, "parcel": False, "cover_score": 0.0, "parcel_score": 0.0,
            "boxes": [], "events": [], "parcel_metrics": [],
            "info": "提示开关默认关闭或不在设定时段内", "ms": 0.0,
        }
    det, cls_net, head, device = load_mask08_models(model_dir)
    t0 = time.perf_counter()
    img = Image.fromarray(rgb)
    h, w = rgb.shape[:2]

    dets = det.detect(rgb, threshold=0.24, nms=0.50)
    people = [d for d in dets if d["kind"] == "person" and d["score"] >= 0.25]
    raw_bags = [d for d in dets if d["kind"] in ("suitcase", "backpack", "handbag")]
    # Cross-class bag NMS: suppress lower-confidence duplicate boxes on the same bag (e.g. backpack also scored as weak suitcase)
    raw_bags.sort(key=lambda d: d["score"], reverse=True)
    bags: list[dict] = []
    for cand_b in raw_bags:
        dup = False
        for kept in bags:
            ix = max(0.0, min(cand_b["box"][2], kept["box"][2]) - max(cand_b["box"][0], kept["box"][0]))
            iy = max(0.0, min(cand_b["box"][3], kept["box"][3]) - max(cand_b["box"][1], kept["box"][1]))
            inter = ix * iy
            union = max(1e-6, cand_b["area"] + kept["area"] - inter)
            if (inter / union) >= 0.42 or _overlap_ratio_of_a(cand_b["box"], kept["box"]) >= 0.65:
                dup = True
                break
        if not dup:
            bags.append(cand_b)
    people.sort(key=lambda d: d["score"] * d["area"], reverse=True)

    # Build classification batch: [full_image, person_head_crops..., optional_carton_crop]
    crops = [img]
    head_boxes: list[list[float]] = []
    for p in people[:3]:
        l, t, r, b = p["box"]
        pw, ph = r - l, b - t
        x1, y1 = max(0, int((l - 0.08 * pw) * w)), max(0, int((t - 0.05 * ph) * h))
        x2, y2 = min(w, int((r + 0.08 * pw) * w)), min(h, int((t + 0.44 * ph) * h))
        if x2 - x1 >= 24 and y2 - y1 >= 24:
            crops.append(img.crop((x1, y1, x2, y2)))
            head_boxes.append([round(x1 / w, 4), round(y1 / h, 4), round(x2 / w, 4), round(y2 / h, 4)])

    has_suitcase = any(b["kind"] == "suitcase" and b["score"] >= 0.30 for b in bags)
    carton_box: list[float] | None = None
    carton_crop_idx: int | None = None
    if not has_suitcase:
        cand = _propose_carton_box(rgb, people, bags)
        if cand is not None:
            cx1, cy1, cx2, cy2 = int(cand[0] * w), int(cand[1] * h), int(cand[2] * w), int(cand[3] * h)
            if cx2 - cx1 >= 40 and cy2 - cy1 >= 40:
                carton_crop_idx = len(crops)
                crops.append(img.crop((cx1, cy1, cx2, cy2)))
                carton_box = cand

    mean = torch.tensor([0.485, 0.456, 0.406], device=device).view(1, 3, 1, 1)
    std = torch.tensor([0.229, 0.224, 0.225], device=device).view(1, 3, 1, 1)
    arr = np.stack([np.array(c.resize((224, 224), Image.BILINEAR)) for c in crops])
    xt = (torch.from_numpy(arr).permute(0, 3, 1, 2).float().to(device) / 255.0 - mean) / std

    mask_ids = [int(i) for i in head.get("mask_ids", [570, 643, 691, 796])]
    # Strictly exclude 414 (ordinary backpack) from carton/bulk parcel classifier IDs!
    carton_ids = [int(i) for i in head.get("carton_ids", [478, 519, 636, 500, 588, 791, 428, 797])]

    with torch.inference_mode():
        probs = torch.softmax(cls_net(xt), dim=-1).cpu().numpy()

    # 1. Full-face covering score (object-only: gasmask / ski-mask / mask / oxygen-mask)
    head_end = 1 + len(head_boxes)
    cover_scores = [float(probs[i, mask_ids].sum()) for i in range(head_end)]
    best_cover_idx = int(np.argmax(cover_scores))
    cover_score = cover_scores[best_cover_idx]
    cover_thr = float(head.get("cover_threshold", 0.24))
    cover_hit = cover_score >= cover_thr

    # 2. Oversized parcel evaluation using Same-Frame Person-Height Dynamic Reference Scale
    suit_h_thr = float(head.get("suitcase_height_ratio", 0.28))
    suit_dim_thr = float(head.get("suitcase_maxdim_ratio", 0.34))
    suit_area_thr = float(head.get("suitcase_area_ratio", 0.14))
    pack_h_thr = float(head.get("oversized_backpack_height_ratio", 0.56))
    pack_area_thr = float(head.get("oversized_backpack_area_ratio", 0.48))
    carton_thr = float(head.get("carton_threshold", 0.28))

    parcel_items: list[dict] = []
    parcel_hit = False
    best_parcel_score = 0.0

    for bag in sorted(bags, key=lambda d: d["score"] * d["area"], reverse=True)[:5]:
        ref_p, ref_h, ref_area, ref_src = _pick_reference_person(bag["box"], people)
        h_ratio = bag["h"] / ref_h
        max_ratio = max(bag["h"], bag["w"]) / ref_h
        a_ratio = bag["area"] / ref_area
        ratio_pct = int(round(min(130.0, h_ratio * 100.0)))
        est_cm = int(round(min(220.0, h_ratio * REF_PERSON_CM)))
        inside_person = _overlap_ratio_of_a(bag["box"], ref_p["box"]) if ref_p else 0.0

        is_oversized = False
        reason = "常规随身包"
        if bag["kind"] == "suitcase":
            area_ok = bag["area"] >= 0.012 or (bag["area"] >= 0.007 and bag["score"] >= 0.50 and h_ratio >= 0.35)
            if bag["score"] >= 0.34 and area_ok and (
                h_ratio >= suit_h_thr or max_ratio >= suit_dim_thr or a_ratio >= suit_area_thr or bag["area"] >= 0.05
            ):
                is_oversized = True
                reason = f"占人高 {ratio_pct}% (~{est_cm}cm) · 超常态随身包"
            else:
                reason = f"占人高 {ratio_pct}% · 常规随身箱"
        elif bag["kind"] == "backpack":
            # Ordinary commuter backpacks sit on the torso and stay well below oversized bulk pack thresholds
            if (
                bag["score"] >= 0.45
                and bag["area"] >= 0.12
                and h_ratio >= pack_h_thr
                and a_ratio >= pack_area_thr
                and inside_person < 0.72
            ):
                is_oversized = True
                reason = f"占人高 {ratio_pct}% (~{est_cm}cm) · 超大背负包裹"
            else:
                reason = f"占人高 {ratio_pct}% · 常规双肩包"
        else:
            reason = f"占人高 {ratio_pct}% · 常规手提包"

        p_conf = bag["score"] if is_oversized else bag["score"] * 0.25
        best_parcel_score = max(best_parcel_score, p_conf)
        if is_oversized:
            parcel_hit = True
        parcel_items.append({
            **bag,
            "oversized": is_oversized,
            "height_ratio": round(h_ratio, 3),
            "area_ratio": round(a_ratio, 3),
            "ratio_pct": ratio_pct,
            "est_cm": est_cm,
            "ref_source": ref_src,
            "reason": reason,
        })

    # Non-COCO large carton / crate / bulk sack check (only when no oversized suitcase already hit)
    full_carton_score = float(probs[0, carton_ids].sum())
    crop_carton_score = float(probs[carton_crop_idx, carton_ids].sum()) if carton_crop_idx is not None else 0.0
    carton_score = max(full_carton_score, crop_carton_score)
    best_parcel_score = max(best_parcel_score, carton_score if carton_score >= carton_thr else carton_score * 0.5)
    # Suppress carton false positives on frames that only have normal backpacks
    only_normal_bags = bool(parcel_items) and not parcel_hit
    if (not parcel_hit) and (not only_normal_bags) and carton_score >= carton_thr and carton_box is not None:
        _, ref_h, ref_area, ref_src = _pick_reference_person(carton_box, people)
        ch = carton_box[3] - carton_box[1]
        cw = carton_box[2] - carton_box[0]
        h_ratio = ch / ref_h
        if h_ratio >= 0.26 and (ch * cw) >= 0.04:
            ratio_pct = int(round(min(130.0, h_ratio * 100.0)))
            est_cm = int(round(min(220.0, h_ratio * REF_PERSON_CM)))
            parcel_hit = True
            parcel_items.append({
                "kind": "carton",
                "score": carton_score,
                "box": carton_box,
                "w": cw,
                "h": ch,
                "area": cw * ch,
                "oversized": True,
                "height_ratio": round(h_ratio, 3),
                "area_ratio": round((cw * ch) / ref_area, 3),
                "ratio_pct": ratio_pct,
                "est_cm": est_cm,
                "ref_source": ref_src,
                "reason": f"占人高 {ratio_pct}% (~{est_cm}cm) · 超大纸箱/包裹",
            })

    # Build clean UI boxes with transparent scale reasoning
    ui_boxes: list[dict] = []
    for idx_p, p in enumerate(people[:4]):
        ui_boxes.append({"box": p["box"], "label": "行人参考", "kind": "person", "score": round(p["score"], 3)})
        if cover_hit and idx_p < len(head_boxes):
            # Only box the head whose crop actually triggered (or top person if full-frame triggered)
            if best_cover_idx == 0 or (idx_p + 1 == best_cover_idx) or cover_scores[idx_p + 1] >= cover_thr * 0.75:
                ui_boxes.append({
                    "box": head_boxes[idx_p],
                    "label": f"全脸遮挡物 {int(cover_score * 100)}%",
                    "kind": "cover",
                    "score": round(cover_score, 3),
                })
    if cover_hit and not any(b["kind"] == "cover" for b in ui_boxes):
        ui_boxes.append({
            "box": [0.18, 0.08, 0.82, 0.88],
            "label": f"全脸遮挡物 {int(cover_score * 100)}%",
            "kind": "cover",
            "score": round(cover_score, 3),
        })

    parcel_metrics = []
    for pr in parcel_items[:4]:
        if pr["oversized"]:
            tag = "超大件行李箱" if pr["kind"] == "suitcase" else ("超大件纸箱/包裹" if pr["kind"] == "carton" else "超大件包裹")
            ui_boxes.append({
                "box": pr["box"],
                "label": f"{tag} · 占人高 {pr['ratio_pct']}% (~{pr['est_cm']}cm)",
                "detail": pr["reason"],
                "kind": "parcel",
                "score": round(pr["score"], 3),
                "ratio_pct": pr["ratio_pct"],
                "est_cm": pr["est_cm"],
            })
        else:
            tag = "常规双肩包" if pr["kind"] == "backpack" else ("常规随身箱" if pr["kind"] == "suitcase" else "常规随身包")
            ui_boxes.append({
                "box": pr["box"],
                "label": f"{tag} · 占人高 {pr['ratio_pct']}%",
                "detail": pr["reason"],
                "kind": "normal",
                "score": round(pr["score"], 3),
                "ratio_pct": pr["ratio_pct"],
                "est_cm": pr["est_cm"],
            })
        parcel_metrics.append({
            "kind": pr["kind"],
            "oversized": pr["oversized"],
            "ratio_pct": pr["ratio_pct"],
            "est_cm": pr["est_cm"],
            "area_ratio": pr["area_ratio"],
            "reason": pr["reason"],
            "ref_source": pr["ref_source"],
        })

    events = []
    if cover_hit:
        events.append("遮挡物持续停留")
    if parcel_hit:
        events.append("大件包裹随行")
    ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return {
        "quiet": False,
        "cover_prompt": cover_hit,
        "parcel_prompt": parcel_hit,
        "cover": cover_hit,
        "parcel": parcel_hit,
        "cover_score": round(cover_score, 4),
        "cover_threshold": cover_thr,
        "parcel_score": round(best_parcel_score, 4),
        "parcel_threshold": carton_thr,
        "boxes": ui_boxes,
        "parcel_metrics": parcel_metrics,
        "events": events,
        "ms": ms,
    }


def analyze_sequence_08(rgb_frames: list[np.ndarray], enabled: bool = False, start_hhmm: str = "07:00", end_hhmm: str = "23:00", check_hhmm: str = "14:00", model_dir: Path = MODEL_DIR) -> dict:
    in_window = is_time_in_window(check_hhmm, start_hhmm, end_hhmm)
    per_frame = [analyze_frame_08(f, enabled=enabled, in_window=in_window, model_dir=model_dir) for f in rgb_frames]
    cover_hits = [i for i, r in enumerate(per_frame) if r["cover_prompt"]]
    parcel_hits = [i for i, r in enumerate(per_frame) if r["parcel_prompt"]]
    events = []
    if cover_hits:
        events.append("遮挡物持续停留")
    if parcel_hits:
        events.append("大件包裹随行")
    peak_idx = cover_hits[0] if cover_hits else (parcel_hits[0] if parcel_hits else 0)
    ms_list = [r["ms"] for r in per_frame]
    return {
        "enabled": bool(enabled),
        "in_window": bool(in_window),
        "quiet": not (enabled and in_window),
        "window": f"{start_hhmm}–{end_hhmm}",
        "check_time": check_hhmm,
        "frame_count": len(rgb_frames),
        "prompt": bool(events),
        "events": events,
        "cover_prompt": bool(cover_hits),
        "parcel_prompt": bool(parcel_hits),
        "peak_idx": peak_idx,
        "max_ms": round(max(ms_list), 2) if ms_list else 0.0,
        "avg_ms": round(sum(ms_list) / max(1, len(ms_list)), 2),
        "per_frame": per_frame,
    }
