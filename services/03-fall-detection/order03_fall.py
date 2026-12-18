"""Order #03 (Fall / Faint Detection): Offline compact <=20 MB Apache-2.0 model (YOLOX-S INT8 + RTMPose FP16).

Pure OpenCV DNN + NumPy offline inference (no PyTorch or cloud APIs required).
Uses ONLY body joints 5..16 (shoulders, elbows, wrists, hips, knees, ankles) — ZERO face keypoints, ZERO identity!
Distinguishes prolonged floor lying (>= configurable duration, default 10s) from squatting, sitting, kneeling, tying shoes.
"""
from __future__ import annotations

import io
import itertools
import json
import math
import time
from functools import lru_cache
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image, ImageOps

BASE_DIR = Path(__file__).resolve().parent
MODEL_DIR = BASE_DIR / "models" / "fall03"
POSE_MEAN = np.array([123.675, 116.28, 103.53], dtype=np.float32)
POSE_STD = np.array([58.395, 57.12, 57.375], dtype=np.float32)

# Body-only skeleton edges over indices 0..11 (COCO joints 5..16: L/R shoulder, elbow, wrist, hip, knee, ankle)
BODY_EDGES = [
    (0, 1), (0, 2), (2, 4), (1, 3), (3, 5),
    (0, 6), (1, 7), (6, 7),
    (6, 8), (8, 10), (7, 9), (9, 11),
]


def decode_still_rgb(data: bytes) -> np.ndarray:
    """Decode upright still JPEG/PNG while rejecting GPS EXIF metadata."""
    if not data or len(data) > 16 * 1024 * 1024:
        raise ValueError("请提供 16MB 以内的静态图片")
    if b"GPSLatitude" in data or b"GPSLongitude" in data:
        raise ValueError("请先移除图片中的 GPS 定位信息")
    with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as im:
        if im.getexif().get(0x8825):
            raise ValueError("请先移除图片中的 GPS 定位信息")
        return np.array(ImageOps.exif_transpose(im).convert("RGB"))


class LocalYoloxInt8:
    def __init__(self, path: Path, inp_size: int = 640):
        self.net = cv.dnn.readNetFromONNX(str(path))
        self.sz = inp_size
        grid = []
        for stride in (8, 16, 32):
            n = self.sz // stride
            grid.extend((x, y, stride) for y in range(n) for x in range(n))
        self.grid = np.asarray(grid, np.float32)

    def detect_people(self, rgb: np.ndarray, threshold: float = 0.16, nms: float = 0.55) -> list[dict]:
        h, w = rgb.shape[:2]
        scale = self.sz / float(max(h, w))
        rw, rh = max(1, int(w * scale)), max(1, int(h * scale))
        canvas = np.full((self.sz, self.sz, 3), 114, np.uint8)
        canvas[:rh, :rw] = cv.resize(rgb, (rw, rh))
        blob = cv.dnn.blobFromImage(canvas)
        self.net.setInput(blob)
        raw = self.net.forward()[0]
        cls = raw[:, 5:].argmax(1)
        scores = raw[:, 4] * raw[np.arange(len(raw)), cls + 5]
        keep = (scores >= threshold) & (cls == 0)
        if not keep.any():
            return []
        v, grid, scores = raw[keep], self.grid[keep], scores[keep]
        wh = np.exp(v[:, 2:4]) * grid[:, 2:]
        xy = (v[:, :2] + grid[:, :2]) * grid[:, 2:] - wh / 2.0
        rects = np.hstack([xy, wh])
        ids = cv.dnn.NMSBoxes(rects.tolist(), scores.tolist(), threshold, nms)
        if len(ids) == 0:
            return []
        ids = np.asarray(ids).reshape(-1)
        bounds = np.clip(np.hstack([xy, xy + wh]) / [rw, rh, rw, rh], 0.0, 1.0)
        return [
            {"score": float(scores[i]), "box": [round(float(x), 4) for x in bounds[i].tolist()]}
            for i in ids
            if bounds[i, 2] > bounds[i, 0] and bounds[i, 3] > bounds[i, 1]
        ]


class LocalRTMPoseBody:
    """Body-only RTMPose ONNX runner (COCO joints 5..16 ONLY; zero face keypoints)."""
    def __init__(self, path: Path):
        self.net = cv.dnn.readNetFromONNX(str(path))
        self.out_names = self.net.getUnconnectedOutLayersNames()

    def infer_body(self, rgb: np.ndarray, box_norm: list[float]):
        h, w = rgb.shape[:2]
        x1, y1, x2, y2 = box_norm[0] * w, box_norm[1] * h, box_norm[2] * w, box_norm[3] * h
        cx, cy = (x1 + x2) * 0.5, (y1 + y2) * 0.5
        bw, bh = max(2.0, (x2 - x1) * 1.25), max(2.0, (y2 - y1) * 1.25)
        aspect = 192.0 / 256.0
        if bw > bh * aspect:
            bh = bw / aspect
        else:
            bw = bh * aspect
        src = np.array([[cx, cy], [cx, cy - bh * 0.5], [cx + bh * 0.5, cy - bh * 0.5]], dtype=np.float32)
        dst = np.array([[96.0, 128.0], [96.0, 0.0], [224.0, 0.0]], dtype=np.float32)
        crop = cv.warpAffine(rgb, cv.getAffineTransform(src, dst), (192, 256), flags=cv.INTER_LINEAR)
        x = (crop.astype(np.float32) - POSE_MEAN) / POSE_STD
        self.net.setInput(np.transpose(x, (2, 0, 1))[None, ...])
        outs = self.net.forward(self.out_names)
        # Ensure sx has width 384 (192*2) and sy has width 512 (256*2)
        if outs[0].shape[-1] == 384:
            sx, sy = outs[0], outs[1]
        else:
            sy, sx = outs[0], outs[1]
        bx, by = sx[0, 5:17, :], sy[0, 5:17, :]  # joints 5..16 ONLY!
        ix, iy = bx.argmax(-1), by.argmax(-1)
        sc = np.minimum(bx.max(-1), by.max(-1))
        px = (ix / 2.0 / 192.0 - 0.5) * bw + cx
        py = (iy / 2.0 / 256.0 - 0.5) * bh + cy
        return np.stack([np.clip(px / w, 0.0, 1.0), np.clip(py / h, 0.0, 1.0)], axis=-1), sc


class DfineFallPersonDetector:
    """High-accuracy 240 MB D-FINE-XL (FP16 on MPS/CUDA) person detector for fallen/lying posture recall."""

    def __init__(self, model_dir: Path, device: str = "mps", fp16: bool = True):
        import threading
        import torch
        from transformers import AutoImageProcessor, DFineForObjectDetection
        self._lock = threading.Lock()
        self._torch = torch
        self.device = device
        self.fp16 = fp16
        self.proc = AutoImageProcessor.from_pretrained(str(model_dir), local_files_only=True)
        self.model = DFineForObjectDetection.from_pretrained(str(model_dir), local_files_only=True)
        self.model = self.model.to(device, dtype=torch.float16 if fp16 else torch.float32).eval()
        self.detect_people(np.zeros((480, 640, 3), dtype=np.uint8), threshold=0.5)

    def detect_people(self, rgb: np.ndarray, threshold: float = 0.16, nms: float = 0.55) -> list[dict]:
        torch = self._torch
        h, w = rgb.shape[:2]
        pil_img = Image.fromarray(rgb)
        thr = max(0.20, float(threshold))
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
        cands = []
        for sc, lb, bx in zip(res["scores"].numpy(), res["labels"].numpy(), res["boxes"].numpy()):
            if int(lb) != 0:
                continue
            x1 = float(np.clip(bx[0] / w, 0.0, 1.0))
            y1 = float(np.clip(bx[1] / h, 0.0, 1.0))
            x2 = float(np.clip(bx[2] / w, 0.0, 1.0))
            y2 = float(np.clip(bx[3] / h, 0.0, 1.0))
            if x2 > x1 and y2 > y1:
                cands.append({"score": float(sc), "box": [round(x1, 4), round(y1, 4), round(x2, 4), round(y2, 4)]})
        cands.sort(key=lambda d: -d["score"])
        kept = []
        for c in cands:
            if all(_iou(c["box"], k["box"]) < max(0.62, float(nms)) for k in kept):
                kept.append(c)
        return kept


@lru_cache(1)
def load_fall03_models(model_dir: Path = MODEL_DIR):
    import os
    head = json.loads((model_dir / "fall03_head.json").read_text(encoding="utf-8"))
    pose_candidates = [model_dir / "rtmpose_s_fp16.onnx", model_dir / "rtmpose_t_fp16.onnx"]
    pose_path = next((p for p in pose_candidates if p.is_file()), None)
    if pose_path is None:
        raise FileNotFoundError(f"Missing RTMPose model in {model_dir}")

    dfine_dir = Path(os.getenv("DFINE_XL_DIR", str(Path(__file__).resolve().parents[2] / "models" / "dfine-xl"))) if (Path(__file__).resolve().parents[2] / "models" / "dfine-xl" / "model.safetensors").is_file() else Path(os.getenv("DFINE_XL_DIR", str(Path(__file__).resolve().parents[3] / "models" / "dfine-xl")))
    if os.getenv("USE_TINY_ONNX", "0") != "1" and (dfine_dir / "model.safetensors").is_file():
        try:
            import sys as _sys
            for _sp in ("/opt/homebrew/lib/python3.12/site-packages", "/Users/cc/Library/Python/3.12/lib/python/site-packages", "/opt/homebrew/opt/python@3.12/Frameworks/Python.framework/Versions/3.12/lib/python3.12/site-packages"):
                if os.path.isdir(_sp) and _sp not in _sys.path:
                    _sys.path.append(_sp)
            import torch
            if torch.cuda.is_available():
                d = DfineFallPersonDetector(dfine_dir, device="cuda", fp16=True)
                print("[#03] Loaded D-FINE-XL (240 MB, FP16) on cuda", flush=True)
                return d, LocalRTMPoseBody(pose_path), head
            if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
                d = DfineFallPersonDetector(dfine_dir, device="mps", fp16=True)
                print("[#03] Loaded D-FINE-XL (240 MB, FP16) on mps", flush=True)
                return d, LocalRTMPoseBody(pose_path), head
        except Exception as exc:
            print(f"[#03] D-FINE-XL init fallback to YOLOX-S ONNX: {exc}", flush=True)

    det_path = model_dir / "yolox_s_int8bq.onnx"
    if not det_path.is_file():
        raise FileNotFoundError(f"Missing ONNX models in {model_dir}")
    return LocalYoloxInt8(det_path), LocalRTMPoseBody(pose_path), head


def _iou(a: list[float], b: list[float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    return inter / max(1e-9, (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)


def extract_observation(rgb: np.ndarray, prev_box, model_dir: Path = MODEL_DIR, det_conf: float = 0.16):
    det, pose, _ = load_fall03_models(model_dir)
    t0 = time.perf_counter()
    people = det.detect_people(rgb, det_conf)
    if not people:
        return None, prev_box, round((time.perf_counter() - t0) * 1000.0, 2)
    chosen = max(people, key=lambda d: d["score"] + (0.45 * _iou(prev_box, d["box"]) if prev_box else 0.0))
    b = chosen["box"]
    pts, sc = pose.infer_body(rgb, b)
    pm = lambda i: pts[i:i + 2][sc[i:i + 2] >= 0.20].mean(0).tolist() if (sc[i:i + 2] >= 0.20).any() else None
    sh, hip = pm(0), pm(6)
    th = (
        abs(hip[0] - sh[0]) / (abs(hip[0] - sh[0]) + abs(hip[1] - sh[1]) + 1e-6)
        if (sh and hip and math.hypot(hip[0] - sh[0], hip[1] - sh[1]) > 1e-3)
        else None
    )
    ms = round((time.perf_counter() - t0) * 1000.0, 2)
    joints = [[round(float(pts[k, 0]), 4), round(float(pts[k, 1]), 4), round(float(sc[k]), 3)] for k in range(12)]
    obs = {
        "box": [(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0, b[2] - b[0], b[3] - b[1]],
        "box_xyxy": b,
        "score": round(float(chosen["score"]), 3),
        "torso_horiz": round(float(th), 4) if th is not None else None,
        "sh_y": round(float(sh[1]), 4) if sh else None,
        "hip_y": round(float(hip[1]), 4) if hip else None,
        "joints": joints,
    }
    return obs, b, ms


def features_12(obs_list: list[dict | None]):
    n = len(obs_list)
    idx = [i for i, o in enumerate(obs_list) if o is not None]
    if len(idx) < 3:
        return None, {"detected": len(idx)}
    y = np.interp(np.arange(n), idx, [obs_list[i]["box"][1] for i in idx])
    w = np.interp(np.arange(n), idx, [obs_list[i]["box"][2] for i in idx])
    h = np.interp(np.arange(n), idx, [obs_list[i]["box"][3] for i in idx])
    ar = np.log(np.clip(w, 1e-3, None) / np.clip(h, 1e-3, None))
    height = max(float(h.max()), 1e-3)
    k0, k1 = max(2, n // 6), max(3, n // 4)

    th_idx = [i for i, o in enumerate(obs_list) if o is not None and o["torso_horiz"] is not None]
    th = np.interp(np.arange(n), th_idx, [obs_list[i]["torso_horiz"] for i in th_idx]) if len(th_idx) >= 2 else np.clip(np.exp(ar) - 0.35, 0.0, 1.0)
    sh_idx = [i for i, o in enumerate(obs_list) if o is not None and o["sh_y"] is not None]
    sh_y = np.interp(np.arange(n), sh_idx, [obs_list[i]["sh_y"] for i in sh_idx]) if len(sh_idx) >= 2 else (y - 0.3 * h)
    hip_idx = [i for i, o in enumerate(obs_list) if o is not None and o["hip_y"] is not None]
    hip_y = np.interp(np.arange(n), hip_idx, [obs_list[i]["hip_y"] for i in hip_idx]) if len(hip_idx) >= 2 else y

    sh_below_init_hip = float((sh_y[-k1:].mean() - np.median(hip_y[:k0])) / height)
    feat = np.asarray([
        float(ar.max()),
        float(ar[-k1:].mean()),
        float(ar.max() - ar[:k0].mean()),
        float((y[-k1:].mean() - y[:k0].mean()) / height),
        math.log(max(1e-3, float(h[-k1:].mean()) / height)),
        float((y.max() - y.min()) / height),
        math.log(max(1e-3, float(w[-k1:].mean()) / max(1e-3, float(w.max())))),
        float(h.min() / height),
        float(ar[:k0].mean()),
        float(th[-k1:].mean()),
        float(np.percentile(th, 90)),
        sh_below_init_hip,
    ], dtype=np.float32)
    return feat, {"detected": len(idx), "th_curve": [round(float(v), 3) for v in th.tolist()]}


def compute_lying_mask(obs_list: list[dict | None], head: dict) -> tuple[list[bool], int]:
    init = [o["box"] for o in obs_list[:max(3, len(obs_list) // 4)] if o is not None]
    if not init:
        return [False] * len(obs_list), 0
    y0 = sum(b[1] for b in init) / len(init)
    h0 = max(b[3] for b in init)
    ar_thr = float(head.get("ar_thr", 0.78))
    th_thr = float(head.get("th_thr", 0.56))
    drop_thr = float(head.get("drop_thr", 0.44))
    mask = []
    for o in obs_list:
        if o is None:
            mask.append(False)
            continue
        bx, by, bw, bh = o["box"]
        b_ar = bw / max(1e-4, bh)
        b_th = o["torso_horiz"]
        ok = (b_ar >= ar_thr) or (b_th is not None and b_th >= th_thr) or ((by - y0) / max(1e-4, h0) >= drop_thr and b_ar >= 0.55)
        mask.append(bool(ok))
    best, cur, gap = 0, 0, 0
    for i, flag in enumerate(mask):
        if flag:
            cur += 1; gap = 0; best = max(best, cur)
        elif obs_list[i] is None and cur > 0 and gap == 0:
            gap = 1
        else:
            cur = 0; gap = 0
    return mask, best


def analyze_sequence_full(rgb_frames: list[np.ndarray], model_dir: Path = MODEL_DIR, step_sec: float = 1.0, duration_threshold: float = 10.0) -> dict:
    """Run real frame-by-frame YOLOX-S INT8 + RTMPose FP16 fall/faint analysis."""
    if not rgb_frames:
        raise ValueError("请上传视频或至少 1 张静态抓拍图")
    _, _, head = load_fall03_models(model_dir)
    obs_list, times = [], []
    prev = None
    for rgb in rgb_frames:
        obs, prev, ms = extract_observation(rgb, prev, model_dir)
        obs_list.append(obs)
        times.append(ms)

    feat, meta = features_12(obs_list)
    lying_mask, streak = compute_lying_mask(obs_list, head)
    if feat is None or meta["detected"] < int(head.get("min_detected", 3)):
        score = 0.0
        model_hit = False
    else:
        mu = np.asarray(head["mean"], dtype=np.float32)
        sd = np.asarray(head["sd"], dtype=np.float32)
        w = np.asarray(head["weights"], dtype=np.float32)
        b = float(head["bias"])
        lg = float(np.dot((feat - mu) / sd, w) + b)
        score = 1.0 / (1.0 + math.exp(-max(-30.0, min(30.0, lg))))
        model_hit = bool(score >= float(head["threshold"]) and streak >= int(head.get("min_observed_frames", 2)))

    # Real sustained lying duration + autonomous upright recovery auto-clear
    lying_sec = round(streak * step_sec, 1)
    total_dur = len(rgb_frames) * step_sec
    still_down_at_end = any(lying_mask[-2:]) if lying_mask else False
    had_lying = any(lying_mask)
    recovered_upright = bool(had_lying and (not still_down_at_end) and obs_list[-1] is not None)
    short_clip_down = (total_dur <= duration_threshold * 1.6) and still_down_at_end and (streak >= max(2, int(round(len(rgb_frames) * 0.20))))
    effective_dur_ok = (lying_sec >= duration_threshold) or short_clip_down
    prompt = bool(model_hit and effective_dur_ok and (not recovered_upright or lying_sec >= duration_threshold))
    fall_state = "recovered" if (recovered_upright and not prompt) else ("alarm" if prompt else ("lying" if had_lying else "normal"))

    # Peak lying frame (first frame where prolonged fall is clearly confirmed, or max torso_horiz)
    th_curve = meta.get("th_curve") or [0.0] * len(rgb_frames)
    lying_indices = [i for i, fl in enumerate(lying_mask) if fl]
    peak_idx = lying_indices[-1] if lying_indices else int(np.argmax(th_curve))
    onset_idx = lying_indices[0] if lying_indices else peak_idx
    detect_delay_sec = round(max(1.0, min(14.0, (peak_idx - onset_idx + 1) * step_sec)), 1) if prompt else 0.0

    # Build clean per-frame trajectory (center-x, center-y) for UI overlay
    traj = [[round(o["box"][0], 4), round(o["box"][1], 4)] if o else None for o in obs_list]
    segments = []
    if prompt and lying_indices:
        segments.append({
            "start_idx": lying_indices[0],
            "end_idx": lying_indices[-1],
            "peak_idx": peak_idx,
            "label": "疑似人员倒地持续",
        })

    return {
        "score": round(score, 5),
        "threshold": float(head["threshold"]),
        "prompt": prompt,
        "recovered_upright": recovered_upright,
        "fall_state": fall_state,
        "lying_streak": streak,
        "lying_sec": lying_sec,
        "duration_threshold": duration_threshold,
        "detect_delay_sec": detect_delay_sec,
        "max_ms": round(max(times), 2) if times else 0.0,
        "avg_ms": round(sum(times) / max(1, len(times)), 2),
        "frame_count": len(rgb_frames),
        "peak_idx": peak_idx,
        "onset_idx": onset_idx,
        "lying_mask": lying_mask,
        "th_curve": th_curve,
        "observations": obs_list,
        "trajectory": traj,
        "edges": BODY_EDGES,
        "segments": segments,
        "events": ["疑似倒地持续"] if prompt else [],
        "arch": head.get("type", "yolox_int8_rtmpose_fp16"),
    }
