"""Shared Offline Camera Health, Extreme Weather & Self-Healing Preprocessor (Orders #01–#10).

Pure OpenCV + NumPy (0 MB extra weights, ~3–6 ms/frame on CPU).
Detects 8 real-world optical & weather degradation conditions with temporal persistence:
  1. 镜头遮挡 (occlusion): large contiguous low-texture / covered blocks
  2. 镜头模糊 (blur): sustained low Laplacian variance across visible cells
  3. 雨滴水渍 (raindrop): localized soft-focus / refractive smudge blobs against sharp background
  4. 亮度异常 (dark / overexposed): severe under-exposure or blown-out exposure
  5. 画面冻结 (frozen): near-zero inter-frame pixel difference over sustained frames
  6. 大雾/团雾 (fog_haze): Dark Channel Prior (DCP) elevated floor + compressed contrast
  7. 暴雨雨幕 (heavy_rain): directional high-frequency vertical/slanted rain-streak anisotropy
  8. 夜间强眩光 (glare): saturated headlight hotspot cores against low-key night background

Also provides:
  - enhance_frame_for_weather(rgb, health): real-time lightweight DCP dehaze / adaptive night gamma / glare suppression
  - build_onvif_self_heal_command(health, camera_id): standard ONVIF Auxiliary/Imaging self-heal command payload (wiper/defog/reset)
"""
from __future__ import annotations

import time
from typing import Any

import cv2 as cv
import numpy as np


def _resize_rgb(rgb: np.ndarray, width: int = 320) -> np.ndarray:
    h, w = rgb.shape[:2]
    nh = max(32, int(round(h * width / max(1, w))))
    return cv.resize(rgb, (width, nh), interpolation=cv.INTER_AREA)


def analyze_frame_health(rgb: np.ndarray, prev_gray: np.ndarray | None = None) -> tuple[dict[str, Any], np.ndarray]:
    """Compute per-frame optical & extreme-weather metrics in ~3-6 ms on CPU."""
    small_rgb = _resize_rgb(rgb, width=320)
    gray = cv.cvtColor(small_rgb, cv.COLOR_RGB2GRAY)
    h, w = gray.shape[:2]

    # 1. Brightness & dynamic range metrics
    mean_luma = float(gray.mean())
    p05, p25, p95, p99 = (
        float(np.percentile(gray, 5)),
        float(np.percentile(gray, 25)),
        float(np.percentile(gray, 95)),
        float(np.percentile(gray, 99)),
    )
    dyn_range = p95 - p05
    peak_range = p99 - p05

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
            if sd < 11.0 and em < 8.0:
                occluded_mask[r, c] = True

    occluded_ratio = float(occluded_mask.mean())
    n_labels, _labels, stats, _ = cv.connectedComponentsWithStats(occluded_mask.astype(np.uint8), connectivity=4)
    max_occ_blob = int(stats[1:, cv.CC_STAT_AREA].max()) if n_labels > 1 else 0
    max_occ_ratio = max_occ_blob / float(rows * cols)

    # 3. Global & visible-region sharpness (Laplacian variance)
    vis_laps = cell_laps[~occluded_mask]
    lap_var = float(np.median(vis_laps)) if vis_laps.size >= 8 else float(lap_full.var())
    lap_mean = float(vis_laps.mean()) if vis_laps.size >= 8 else float(lap_full.var())

    # 4. Raindrop / lens smudge detection (optical refractive ring)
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

    # 5. Dark Channel Prior (DCP) fog / dense haze detection
    min_rgb = small_rgb.min(axis=2)
    dcp_kernel = cv.getStructuringElement(cv.MORPH_RECT, (11, 11))
    dark_channel = cv.erode(min_rgb, dcp_kernel)
    dark_ch_med = float(np.median(dark_channel))
    hsv_sat_mean = float(cv.cvtColor(small_rgb, cv.COLOR_RGB2HSV)[:, :, 1].mean())
    haze_index = round(
        float(
            np.clip(
                ((dark_ch_med - 75.0) / 115.0) * 0.55
                + ((105.0 - min(105.0, dyn_range)) / 105.0) * 0.30
                + ((75.0 - min(75.0, hsv_sat_mean)) / 75.0) * 0.15,
                0.0,
                1.0,
            )
        ),
        4,
    )

    # 6. Heavy rain streak detection (horizontal high-pass vertical-streak anisotropy)
    abs_gx = np.abs(grad_x)
    abs_gy = np.abs(grad_y)
    streak_ratio = float(abs_gx.mean() / (abs_gy.mean() + 1e-3))
    # Bright thin vertical/near-vertical streaks against local horizontal neighborhood
    horiz_med = cv.blur(gray.astype(np.float32), (9, 1))
    rain_hp = gray.astype(np.float32) - horiz_med
    streak_px_ratio = float((rain_hp > 14.0).mean())
    rain_streak_score = round(
        float(np.clip(((streak_ratio - 1.35) / 1.2) * 0.55 + (streak_px_ratio / 0.06) * 0.45, 0.0, 1.0)),
        4,
    )

    # 7. Nighttime strong headlight / backlight glare detection
    glare_px_ratio = float((gray >= 246).mean())
    glare_score = round(
        float(
            np.clip(
                (glare_px_ratio / 0.08) * 0.6 + ((75.0 - min(75.0, p25)) / 75.0) * 0.4,
                0.0,
                1.0,
            )
        )
        if glare_px_ratio >= 0.012
        else 0.0,
        4,
    )

    # 8. Frame freeze diff
    frame_diff = float(cv.absdiff(gray, prev_gray).mean()) if (prev_gray is not None and prev_gray.shape == gray.shape) else 9.9

    # Per-frame anomaly flags (ordered by physical root cause)
    is_tight_cover = (mean_luma < 36.0 and dyn_range < 32.0 and lap_var < 12.0 and occluded_ratio >= 0.85)
    is_translucent_cover = (lap_var < 18.0 and dyn_range < 78.0 and (max_occ_ratio >= 0.25 or occluded_ratio >= 0.30))
    is_occluded = is_tight_cover or ((mean_luma >= 36.0) and (is_translucent_cover or (max_occ_ratio >= 0.34 and occluded_ratio >= 0.36)))
    is_glare = (not is_occluded) and (0.015 <= glare_px_ratio <= 0.42) and (p25 < 68.0) and (peak_range >= 150.0) and (glare_score >= 0.45)
    is_dark = (not is_occluded) and (not is_glare) and (mean_luma < 36.0)
    is_overexposed = (not is_occluded) and (not is_glare) and (mean_luma > 228.0 and dyn_range < 55.0)
    is_fog = (
        (not is_occluded)
        and (not is_overexposed)
        and (not is_dark)
        and (dark_ch_med >= 122.0)
        and (dyn_range < 96.0)
        and (hsv_sat_mean < 58.0)
        and (haze_index >= 0.56)
    )
    is_heavy_rain = (
        (not is_occluded)
        and (not is_dark)
        and (not is_overexposed)
        and (streak_ratio >= 1.68)
        and (streak_px_ratio >= 0.025)
        and (rain_streak_score >= 0.48)
    )
    is_blur = (not is_dark) and (not is_occluded) and (not is_fog) and (lap_var < 42.0 and lap_mean < 58.0)
    is_raindrop = (not is_dark) and (not is_occluded) and (not is_blur) and (hough_drops >= 5 and p75_lap >= 90.0)
    is_frozen = (prev_gray is not None) and (frame_diff < 0.08)

    issues = []
    if is_occluded:
        issues.append("occlusion")
    if is_glare:
        issues.append("glare")
    if is_dark:
        issues.append("dark")
    elif is_overexposed:
        issues.append("overexposed")
    if is_fog:
        issues.append("fog_haze")
    if is_heavy_rain:
        issues.append("heavy_rain")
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
        "haze_index": haze_index,
        "dark_channel_med": round(dark_ch_med, 1),
        "rain_streak_score": rain_streak_score,
        "streak_ratio": round(streak_ratio, 3),
        "glare_score": glare_score,
        "glare_px_ratio": round(glare_px_ratio, 4),
        "frame_diff": round(frame_diff, 3),
        "issues": issues,
    }, gray


ISSUE_META = {
    "occlusion": {"label": "镜头遮挡", "action": "建议现场检修并清理遮挡物", "severity": "danger"},
    "fog_haze": {"label": "大雾/团雾低能见度", "action": "已建议开启实时去雾增强与除雾加热", "severity": "warn"},
    "heavy_rain": {"label": "暴雨雨幕干扰", "action": "建议开启雨刷/防抖降噪并重点关注积水路段", "severity": "warn"},
    "glare": {"label": "夜间强眩光致盲", "action": "已建议开启高光抑制与宽动态 WDR", "severity": "warn"},
    "blur": {"label": "镜头模糊", "action": "建议擦镜头或重新对焦", "severity": "warn"},
    "raindrop": {"label": "雨滴水渍", "action": "建议擦镜头或开启雨刷/加热", "severity": "warn"},
    "dark": {"label": "画面过暗", "action": "建议开启低光自愈增强并检修补光灯", "severity": "warn"},
    "overexposed": {"label": "画面过曝", "action": "建议调整曝光参数或遮光罩", "severity": "warn"},
    "frozen": {"label": "画面冻结", "action": "建议重启摄像机或检查网络链路", "severity": "danger"},
}

ISSUE_PRIORITY = ["occlusion", "frozen", "glare", "dark", "overexposed", "fog_haze", "heavy_rain", "blur", "raindrop"]


def enhance_frame_for_weather(rgb: np.ndarray, health: dict[str, Any]) -> tuple[np.ndarray, dict[str, Any]]:
    """Lightweight real-time self-healing image enhancement (~2-5 ms CPU) for fog/dark/glare frames."""
    t0 = time.perf_counter()
    issue = health.get("primary_issue") or (health.get("issues")[0] if health.get("issues") else None)
    if issue == "fog_haze":
        # Fast Dark Channel Prior transmission recovery + Lab CLAHE
        img_f = rgb.astype(np.float32) / 255.0
        min_c = img_f.min(axis=2)
        dark = cv.erode(min_c, cv.getStructuringElement(cv.MORPH_RECT, (15, 15)))
        atmo = float(np.clip(np.percentile(dark, 98), 0.72, 0.98))
        trans = np.clip(1.0 - 0.82 * (dark / max(atmo, 1e-3)), 0.22, 1.0)
        trans = cv.GaussianBlur(trans, (15, 15), 0)[..., None]
        recovered = np.clip((img_f - atmo) / trans + atmo, 0.0, 1.0)
        out = (recovered * 255.0).astype(np.uint8)
        lab = cv.cvtColor(out, cv.COLOR_RGB2LAB)
        l_ch, a_ch, b_ch = cv.split(lab)
        l_ch = cv.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8)).apply(l_ch)
        out = cv.cvtColor(cv.merge([l_ch, a_ch, b_ch]), cv.COLOR_LAB2RGB)
        return out, {"applied": "dcp_dehaze_clahe", "issue": issue, "ms": round((time.perf_counter() - t0) * 1000.0, 2)}

    if issue == "dark":
        # Adaptive gamma lift + Lab CLAHE for low-light street cameras
        mean_val = max(4.0, float(rgb.mean()))
        gamma = float(np.clip(np.log(0.45) / np.log(max(0.03, mean_val / 255.0)), 0.35, 0.78))
        lut = np.array([min(255, int(((i / 255.0) ** gamma) * 255.0)) for i in range(256)], dtype=np.uint8)
        lifted = cv.LUT(rgb, lut)
        lab = cv.cvtColor(lifted, cv.COLOR_RGB2LAB)
        l_ch, a_ch, b_ch = cv.split(lab)
        l_ch = cv.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8)).apply(l_ch)
        out = cv.cvtColor(cv.merge([l_ch, a_ch, b_ch]), cv.COLOR_LAB2RGB)
        return out, {"applied": "adaptive_night_gamma_clahe", "gamma": round(gamma, 3), "issue": issue, "ms": round((time.perf_counter() - t0) * 1000.0, 2)}

    if issue == "glare":
        # Soft-knee highlight compression + dark-region lift to counter nighttime headlight glare
        lab = cv.cvtColor(rgb, cv.COLOR_RGB2LAB)
        l_ch, a_ch, b_ch = cv.split(lab)
        lf = l_ch.astype(np.float32)
        lf = np.where(lf > 215.0, 215.0 + (lf - 215.0) * 0.45, lf)
        lf = np.where(lf < 95.0, lf * 1.28, lf)
        l_ch = np.clip(lf, 0, 255).astype(np.uint8)
        l_ch = cv.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(l_ch)
        out = cv.cvtColor(cv.merge([l_ch, a_ch, b_ch]), cv.COLOR_LAB2RGB)
        return out, {"applied": "soft_knee_glare_wdr", "issue": issue, "ms": round((time.perf_counter() - t0) * 1000.0, 2)}

    return rgb, {"applied": None, "issue": issue, "ms": round((time.perf_counter() - t0) * 1000.0, 2)}


def build_onvif_self_heal_command(health: dict[str, Any], camera_id: str = "CAM-DEMO-01", dry_run: bool = True) -> dict[str, Any] | None:
    """Build standard ONVIF PTZ / Imaging self-healing command payload for sustained optical/weather issues."""
    if not health or health.get("healthy", True):
        return None
    issue = health.get("primary_issue")
    cmd_map = {
        "raindrop": ("AuxiliaryOperation", "tt:Wiper|On", "触发球机雨刷清洁与镜头加热除水"),
        "heavy_rain": ("AuxiliaryOperation", "tt:Wiper|On", "暴雨工况开启高频雨刷与光学防抖"),
        "fog_haze": ("ImagingSettings", "tt:Defog|On", "开启机内透雾与除雾加热，并联动软件去雾"),
        "glare": ("ImagingSettings", "tt:WideDynamicRange|ON", "开启宽动态 WDR 与强光抑制模式"),
        "dark": ("ImagingSettings", "tt:IrCutFilter|AUTO", "开启红外补光并联动软件低光增强"),
        "occlusion": ("PTZControl", "GotoPreset:1", "尝试云台微动复位并通知运维清理遮挡"),
        "blur": ("ImagingSettings", "AutoFocus:AUTO", "触发镜头自动重新对焦"),
    }
    if issue not in cmd_map:
        return None
    service, command, desc = cmd_map[issue]
    return {
        "cameraId": camera_id,
        "protocol": "ONVIF-Profile-S/T",
        "service": service,
        "command": command,
        "description": desc,
        "dryRun": bool(dry_run),
        "issue": issue,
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
            "should_alert": False, "persist_sec": 0.0, "ms": 0.0, "metrics": {}, "self_heal": None,
        }

    per_frame = []
    prev_gray = None
    for rgb in rgb_frames:
        m, prev_gray = analyze_frame_health(rgb, prev_gray)
        per_frame.append(m)

    n = len(per_frame)
    if n == 1:
        min_streak = 1
    else:
        min_streak = max(2, min(n, int(round(max(1.0, fps) * persist_sec))))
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

    streaks = {code: longest_streak(code) for code in ISSUE_PRIORITY}
    if n < 5:
        streaks["frozen"] = 0

    triggered = [code for code in ISSUE_PRIORITY if streaks[code] >= (max(4, min_streak) if code == "frozen" else min_streak)]
    primary = triggered[0] if triggered else None
    ms = round((time.perf_counter() - t0) * 1000.0, 2)

    mid = per_frame[n // 2]
    summary_metrics = {
        "sharpness_lap": round(float(np.median([f["lap_var"] for f in per_frame])), 1),
        "occlusion_pct": round(float(np.median([f["occluded_ratio"] for f in per_frame])) * 100.0, 1),
        "raindrop_blobs": int(round(float(np.median([f["drop_blobs"] for f in per_frame])))),
        "haze_index": round(float(np.median([f["haze_index"] for f in per_frame])), 3),
        "rain_streak_score": round(float(np.median([f["rain_streak_score"] for f in per_frame])), 3),
        "glare_score": round(float(np.median([f["glare_score"] for f in per_frame])), 3),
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
            "self_heal": None,
        }

    meta = ISSUE_META[primary]
    dur_s = round(streaks[primary] / max(0.5, fps), 1)
    result = {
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
    result["self_heal"] = build_onvif_self_heal_command(result)
    return result


class StreamHealthMonitor:
    """Stateful real-time stream camera health & weather monitor (8 conditions + ONVIF self-heal)."""

    def __init__(self, confirm_frames: int = 2) -> None:
        self.confirm_frames = max(1, confirm_frames)
        self.prev_gray: np.ndarray | None = None
        self.streaks: dict[str, int] = {k: 0 for k in ISSUE_PRIORITY}

    def update(self, rgb: np.ndarray, camera_id: str = "CAM-DEMO-01") -> dict[str, Any]:
        t0 = time.perf_counter()
        m, self.prev_gray = analyze_frame_health(rgb, self.prev_gray)
        cur_issues = set(m["issues"])
        for k in self.streaks:
            if k in cur_issues:
                self.streaks[k] += 1
            else:
                self.streaks[k] = 0
        triggered = [
            k for k in ISSUE_PRIORITY
            if self.streaks[k] >= (max(4, self.confirm_frames) if k == "frozen" else self.confirm_frames)
        ]
        primary = triggered[0] if triggered else None
        metrics = {
            "sharpness_lap": round(float(m["lap_var"]), 1),
            "occlusion_pct": round(float(m["occluded_ratio"]) * 100.0, 1),
            "raindrop_blobs": int(m["drop_blobs"]),
            "haze_index": round(float(m["haze_index"]), 3),
            "rain_streak_score": round(float(m["rain_streak_score"]), 3),
            "glare_score": round(float(m["glare_score"]), 3),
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
                "self_heal": None,
            }
        meta = ISSUE_META[primary]
        res = {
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
        res["self_heal"] = build_onvif_self_heal_command(res, camera_id=camera_id)
        return res
