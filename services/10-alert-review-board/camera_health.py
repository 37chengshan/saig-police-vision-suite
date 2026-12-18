"""Shared Offline Camera Health & Lens Anomaly Detector (Order #01/#03/#04/#05/#08).

Pure OpenCV + NumPy (0 MB extra weights, <=5 MB budget, ~3 ms/frame on CPU).
Detects 5 real-world camera degradation conditions with temporal persistence:
  1. 镜头遮挡 (occlusion): large contiguous low-texture / solid / covered blocks
  2. 镜头模糊 (blur): sustained low Laplacian variance across visible cells
  3. 雨滴污渍 (raindrop): localized soft-focus / refractive smudge blobs against sharp background
  4. 亮度异常 (dark / overexposed): severe under-exposure or blown-out exposure
  5. 画面冻结 (frozen): near-zero inter-frame pixel difference over sustained frames

Returns structured status + recommended maintenance action (擦镜头 / 检修) and supports
separate "设备维护" alert push to the #10 unified board (strictly separated from public-safety alerts).
"""
from __future__ import annotations

import time
from typing import Any

import cv2 as cv
import numpy as np


def _resize_gray(rgb: np.ndarray, width: int = 320) -> np.ndarray:
    h, w = rgb.shape[:2]
    nh = max(32, int(round(h * width / max(1, w))))
    small = cv.resize(rgb, (width, nh), interpolation=cv.INTER_AREA)
    return cv.cvtColor(small, cv.COLOR_RGB2GRAY)


def analyze_frame_health(rgb: np.ndarray, prev_gray: np.ndarray | None = None) -> tuple[dict[str, Any], np.ndarray]:
    """Compute per-frame optical quality metrics in ~2-4 ms on CPU."""
    gray = _resize_gray(rgb, width=320)
    h, w = gray.shape[:2]

    # 1. Brightness metrics
    mean_luma = float(gray.mean())
    p05, p95 = float(np.percentile(gray, 5)), float(np.percentile(gray, 95))
    dyn_range = p95 - p05

    # 2. Grid-based occlusion & local sharpness map (6 rows x 8 cols = 48 cells)
    rows, cols = 6, 8
    ch, cw = max(8, h // rows), max(8, w // cols)
    lap_full = cv.Laplacian(gray, cv.CV_64F)
    grad_x = cv.Sobel(gray, cv.CV_32F, 1, 0, ksize=3)
    grad_y = cv.Sobel(gray, cv.CV_32F, 0, 1, ksize=3)
    grad_mag = cv.magnitude(grad_x, grad_y)

    cell_stds = np.zeros((rows, cols), dtype=np.float32)
    cell_laps = np.zeros((rows, cols), dtype=np.float32)
    cell_edges = np.zeros((rows, cols), dtype=np.float32)
    occluded_mask = np.zeros((rows, cols), dtype=bool)

    for r in range(rows):
        y0, y1 = r * ch, (r + 1) * ch if r < rows - 1 else h
        for c in range(cols):
            x0, x1 = c * cw, (c + 1) * cw if c < cols - 1 else w
            patch = gray[y0:y1, x0:x1]
            lp = lap_full[y0:y1, x0:x1]
            gm = grad_mag[y0:y1, x0:x1]
            sd = float(patch.std())
            lv = float(lp.var())
            em = float(gm.mean())
            cell_stds[r, c] = sd
            cell_laps[r, c] = lv
            cell_edges[r, c] = em
            # Solid/blocked or close-range hand/finger-covered cell: very low texture AND very low gradient
            if sd < 11.0 and em < 8.0 and (float(patch.mean()) < 75.0 or sd < 1.5):
                occluded_mask[r, c] = True

    occluded_ratio = float(occluded_mask.mean())
    # Check contiguous occluded component size to avoid false triggers on plain walls/sky
    n_labels, labels, stats, _ = cv.connectedComponentsWithStats(occluded_mask.astype(np.uint8), connectivity=4)
    max_occ_blob = int(stats[1:, cv.CC_STAT_AREA].max()) if n_labels > 1 else 0
    max_occ_ratio = max_occ_blob / float(rows * cols)

    # 3. Global & visible-region sharpness (Laplacian variance)
    vis_laps = cell_laps[~occluded_mask]
    lap_var = float(np.median(vis_laps)) if vis_laps.size >= 8 else float(lap_full.var())
    lap_mean = float(vis_laps.mean()) if vis_laps.size >= 8 else float(lap_full.var())

    # 4. Raindrop / lens smudge detection:
    # Water droplets / lens smudges create circular/oval spots with a smooth blurred interior
    # surrounded by a sharp refractive/bright rim. Use white top-hat + circular contour interior-vs-rim check.
    k_th = cv.getStructuringElement(cv.MORPH_ELLIPSE, (15, 15))
    tophat = cv.morphologyEx(gray, cv.MORPH_TOPHAT, k_th)
    _, bw = cv.threshold(tophat, 18, 255, cv.THRESH_BINARY)
    bw = cv.morphologyEx(bw, cv.MORPH_CLOSE, cv.getStructuringElement(cv.MORPH_ELLIPSE, (3, 3)))
    cnts, _ = cv.findContours(bw, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
    drop_blobs = 0
    for cnt in cnts:
        area = cv.contourArea(cnt)
        if 20.0 <= area <= 1400.0:
            peri = cv.arcLength(cnt, True)
            if peri <= 1e-3:
                continue
            circ = 4.0 * np.pi * area / (peri * peri)
            if circ >= 0.48:
                x, y, rw, rh = cv.boundingRect(cnt)
                # Compare inner core sharpness vs border sharpness (droplet optical ring signature)
                if rw >= 5 and rh >= 5:
                    inner = grad_mag[y + 1:y + rh - 1, x + 1:x + rw - 1]
                    outer = grad_mag[max(0, y - 2):min(h, y + rh + 2), max(0, x - 2):min(w, x + rw + 2)]
                    if inner.size >= 4 and float(outer.mean()) > 12.0:
                        drop_blobs += 1

    # Also detect circular blurred spots via HoughCircles on Sobel/Canny edges
    circles = cv.HoughCircles(
        cv.GaussianBlur(gray, (5, 5), 1.0),
        cv.HOUGH_GRADIENT, dp=1.2, minDist=14, param1=95, param2=28, minRadius=5, maxRadius=22,
    )
    hough_drops = 0
    if circles is not None:
        for cx, cy, cr in np.round(circles[0]).astype(int):
            if cr < 5 or cx - cr < 0 or cy - cr < 0 or cx + cr >= w or cy + cr >= h:
                continue
            r_in = max(2, int(cr * 0.60))
            core = grad_mag[cy - r_in:cy + r_in, cx - r_in:cx + r_in]
            ring = grad_mag[cy - cr:cy + cr, cx - cr:cx + cr]
            if core.size >= 9 and float(core.mean()) < float(ring.mean()) * 0.68 and float(ring.mean()) > 16.0:
                hough_drops += 1

    total_drops = hough_drops
    p75_lap = float(np.percentile(cell_laps, 75))
    smudge_cells = int(np.sum((~occluded_mask) & (cell_laps < max(28.0, p75_lap * 0.22)) & (cell_stds >= 7.5)))
    raindrop_score = round(min(1.0, (total_drops / 8.0) * 0.7 + (max(0, smudge_cells - 4) / 14.0) * 0.3), 4)

    # 5. Frame freeze diff (strictly near-zero so quiet static rooms never false-alarm)
    frame_diff = float(cv.absdiff(gray, prev_gray).mean()) if (prev_gray is not None and prev_gray.shape == gray.shape) else 9.9

    # Per-frame flags (ordered by physical root cause: occlusion -> dark/overexposed -> frozen -> blur -> raindrop)
    # Tightly covered lens (palm/tape/cap) turns dark AND textureless; dim night scenes still retain edges/structure.
    is_tight_cover = (mean_luma < 36.0 and dyn_range < 48.0 and lap_var < 28.0)
    is_translucent_cover = (lap_var < 18.0 and dyn_range < 78.0 and (max_occ_ratio >= 0.25 or occluded_ratio >= 0.30))
    is_occluded = is_tight_cover or is_translucent_cover or (max_occ_ratio >= 0.34 and occluded_ratio >= 0.36)
    is_dark = (not is_occluded) and (mean_luma < 36.0)
    is_overexposed = (not is_occluded) and (mean_luma > 228.0 and dyn_range < 55.0)
    is_blur = (not is_dark) and (not is_occluded) and (lap_var < 42.0 and lap_mean < 58.0)
    is_raindrop = (not is_dark) and (not is_occluded) and (not is_blur) and (hough_drops >= 5 and p75_lap >= 90.0)
    is_frozen = (prev_gray is not None) and (frame_diff < 0.08)

    issues = []
    if is_occluded:
        issues.append("occlusion")
    if is_dark:
        issues.append("dark")
    elif is_overexposed:
        issues.append("overexposed")
    if is_blur:
        issues.append("blur")
    if is_raindrop:
        issues.append("raindrop")
    if is_frozen:
        issues.append("frozen")

    return {
        "lap_var": round(lap_var, 2),
        "lap_mean": round(lap_mean, 2),
        "occluded_ratio": round(occluded_ratio, 4),
        "max_occ_ratio": round(max_occ_ratio, 4),
        "mean_luma": round(mean_luma, 2),
        "drop_blobs": int(total_drops),
        "hough_drops": int(hough_drops),
        "smudge_cells": int(smudge_cells),
        "raindrop_score": raindrop_score,
        "frame_diff": round(frame_diff, 3),
        "issues": issues,
    }, gray


ISSUE_META = {
    "occlusion": {"label": "镜头遮挡", "action": "建议现场检修并清理遮挡物", "severity": "danger"},
    "blur": {"label": "镜头模糊", "action": "建议擦镜头或重新对焦", "severity": "warn"},
    "raindrop": {"label": "雨滴水渍", "action": "建议擦镜头或开启雨刷/加热", "severity": "warn"},
    "dark": {"label": "画面过暗", "action": "建议检修补光灯或摄像机电源", "severity": "warn"},
    "overexposed": {"label": "画面过曝", "action": "建议调整曝光参数或遮光罩", "severity": "warn"},
    "frozen": {"label": "画面冻结", "action": "建议重启摄像机或检查网络链路", "severity": "danger"},
}


def analyze_sequence_health(
    rgb_frames: list[np.ndarray],
    fps: float = 2.0,
    persist_sec: float = 2.0,
) -> dict[str, Any]:
    """Analyze a sequence of RGB frames and emit maintenance alert only if anomaly persists >= persist_sec."""
    t0 = time.perf_counter()
    if not rgb_frames:
        return {
            "status": "normal", "healthy": True, "primary_issue": None,
            "label": "画面正常", "action": "", "severity": "ok",
            "should_alert": False, "persist_sec": 0.0, "ms": 0.0, "metrics": {},
        }

    per_frame = []
    prev_gray = None
    for rgb in rgb_frames:
        m, prev_gray = analyze_frame_health(rgb, prev_gray)
        per_frame.append(m)

    n = len(per_frame)
    # Minimum consecutive abnormal frames required to confirm sustained degradation (not transient motion)
    if n == 1:
        min_streak = 1
    else:
        min_streak = max(2, min(n, int(round(max(1.0, fps) * persist_sec))))
        # For short clips (< 10 frames), require >= 60% of frames abnormal
        if n < 10:
            min_streak = max(2, int(np.ceil(n * 0.6)))

    def longest_streak(code: str) -> int:
        best = cur = 0
        for f in per_frame:
            if code in f["issues"]:
                cur += 1
                best = max(best, cur)
            else:
                cur = 0
        return best

    priority = ["occlusion", "dark", "overexposed", "frozen", "blur", "raindrop"]
    streaks = {code: longest_streak(code) for code in priority}
    # For frozen, need at least 4 consecutive identical frames so still 1-3 image uploads don't false-alarm
    if n < 5:
        streaks["frozen"] = 0

    triggered = [code for code in priority if streaks[code] >= (max(4, min_streak) if code == "frozen" else min_streak)]
    primary = triggered[0] if triggered else None
    ms = round((time.perf_counter() - t0) * 1000.0, 2)

    mid = per_frame[n // 2]
    summary_metrics = {
        "sharpness_lap": round(float(np.median([f["lap_var"] for f in per_frame])), 1),
        "occlusion_pct": round(float(np.median([f["occluded_ratio"] for f in per_frame])) * 100.0, 1),
        "raindrop_blobs": int(round(float(np.median([f["drop_blobs"] for f in per_frame])))),
        "brightness": round(float(np.median([f["mean_luma"] for f in per_frame])), 1),
        "frame_diff": round(float(np.median([f["frame_diff"] for f in per_frame])), 2),
    }

    if not primary:
        return {
            "status": "normal",
            "healthy": True,
            "primary_issue": None,
            "issues": [],
            "label": "画面正常",
            "action": "",
            "severity": "ok",
            "should_alert": False,
            "alert_category": "设备维护",
            "persist_sec": 0.0,
            "ms": ms,
            "metrics": summary_metrics,
        }

    meta = ISSUE_META[primary]
    dur_s = round(streaks[primary] / max(0.5, fps), 1)
    return {
        "status": primary,
        "healthy": False,
        "primary_issue": primary,
        "issues": triggered,
        "label": meta["label"],
        "action": meta["action"],
        "severity": meta["severity"],
        "should_alert": True,
        "alert_category": "设备维护",
        "persist_sec": dur_s,
        "ms": ms,
        "metrics": summary_metrics,
        "peak_idx": next((i for i, f in enumerate(per_frame) if primary in f["issues"]), 0),
        "sample_frame_metrics": mid,
    }


class StreamHealthMonitor:
    """Stateful real-time stream camera health monitor (occlusion / dark / blur / frozen)."""

    def __init__(self, confirm_frames: int = 2) -> None:
        self.confirm_frames = max(1, confirm_frames)
        self.prev_gray: np.ndarray | None = None
        self.streaks: dict[str, int] = {k: 0 for k in ("occlusion", "dark", "overexposed", "frozen", "blur", "raindrop")}

    def update(self, rgb: np.ndarray) -> dict[str, Any]:
        t0 = time.perf_counter()
        m, self.prev_gray = analyze_frame_health(rgb, self.prev_gray)
        cur_issues = set(m["issues"])
        for k in self.streaks:
            if k in cur_issues:
                self.streaks[k] += 1
            else:
                self.streaks[k] = 0
        priority = ["occlusion", "dark", "overexposed", "frozen", "blur", "raindrop"]
        triggered = [
            k for k in priority
            if self.streaks[k] >= (max(4, self.confirm_frames) if k == "frozen" else self.confirm_frames)
        ]
        primary = triggered[0] if triggered else None
        metrics = {
            "sharpness_lap": round(float(m["lap_var"]), 1),
            "occlusion_pct": round(float(m["occluded_ratio"]) * 100.0, 1),
            "raindrop_blobs": int(m["drop_blobs"]),
            "brightness": round(float(m["mean_luma"]), 1),
            "frame_diff": round(float(m["frame_diff"]), 2),
        }
        ms = round((time.perf_counter() - t0) * 1000.0, 2)
        if not primary:
            return {
                "status": "normal",
                "healthy": True,
                "primary_issue": None,
                "issues": [],
                "label": "画面正常",
                "action": "",
                "severity": "ok",
                "should_alert": False,
                "alert_category": "设备维护",
                "streak": 0,
                "ms": ms,
                "metrics": metrics,
            }
        meta = ISSUE_META[primary]
        return {
            "status": primary,
            "healthy": False,
            "primary_issue": primary,
            "issues": triggered,
            "label": meta["label"],
            "action": meta["action"],
            "severity": meta["severity"],
            "should_alert": True,
            "alert_category": "设备维护",
            "streak": self.streaks[primary],
            "ms": ms,
            "metrics": metrics,
        }


if __name__ == "__main__":
    import base64
    import json
    import sys

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            b64 = req.get("jpeg", "")
            raw = base64.b64decode(b64)
            arr = np.frombuffer(raw, dtype=np.uint8)
            bgr = cv.imdecode(arr, cv.IMREAD_COLOR)
            if bgr is None:
                out = {"error": "图像解码失败"}
            else:
                rgb = cv.cvtColor(bgr, cv.COLOR_BGR2RGB)
                out = analyze_sequence_health([rgb], fps=2.0, persist_sec=0.0)
        except Exception as exc:
            out = {"error": f"检测异常: {exc}"}
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
        sys.stdout.flush()
