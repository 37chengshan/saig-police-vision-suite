#!/usr/bin/env python3
"""Verify upgraded 8-condition optical/weather diagnostics, self-healing enhancement & ONVIF payloads."""
from __future__ import annotations

import sys
from pathlib import Path
import cv2 as cv
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services" / "01-crowd-flow"))

from camera_health import (
    analyze_frame_health,
    analyze_sequence_health,
    enhance_frame_for_weather,
    build_onvif_self_heal_command,
)

rng = np.random.default_rng(42)


def make_clean_street(h=360, w=640) -> np.ndarray:
    img = np.full((h, w, 3), 120, dtype=np.uint8)
    cv.rectangle(img, (0, 0), (w, 120), (140, 185, 225), -1)
    for x in range(20, w, 45):
        cv.rectangle(img, (x, 90), (x + 28, 250), (int(rng.integers(50, 180)), int(rng.integers(50, 170)), int(rng.integers(60, 190))), -1)
        cv.rectangle(img, (x + 4, 110), (x + 22, 145), (30, 40, 55), -1)
    cv.rectangle(img, (0, 250), (w, h), (75, 78, 84), -1)
    for x in range(10, w, 50):
        cv.line(img, (x, 305), (x + 28, 305), (235, 235, 235), 4)
    return img


def main() -> int:
    clean = make_clean_street()
    h_clean, _ = analyze_frame_health(clean)
    assert not h_clean["issues"], f"Clean street should have 0 issues, got: {h_clean}"

    # 1. Dense Fog / Haze (DCP)
    fog = np.clip(clean.astype(np.float32) * 0.28 + 205.0 * 0.72, 0, 255).astype(np.uint8)
    seq_fog = analyze_sequence_health([fog, fog, fog], fps=2.0, persist_sec=1.0)
    assert seq_fog["primary_issue"] == "fog_haze", f"Expected fog_haze, got {seq_fog}"
    enh_fog, meta_fog = enhance_frame_for_weather(fog, seq_fog)
    assert meta_fog["applied"] == "dcp_dehaze_clahe"
    assert float(enh_fog.std()) > float(fog.std()) * 1.8, "Dehaze must recover contrast"
    assert seq_fog["self_heal"]["command"] == "tt:Defog|On"

    # 2. Heavy Rain Streaks
    rain = clean.copy()
    for _ in range(900):
        rx = int(rng.integers(2, 636))
        ry = int(rng.integers(2, 330))
        length = int(rng.integers(14, 34))
        cv.line(rain, (rx, ry), (rx + 1, min(358, ry + length)), (228, 234, 242), 1)
    seq_rain = analyze_sequence_health([rain, rain, rain], fps=2.0, persist_sec=1.0)
    assert "heavy_rain" in seq_rain["issues"], f"Expected heavy_rain, got {seq_rain}"
    assert seq_rain["self_heal"]["command"] == "tt:Wiper|On"

    # 3. Nighttime Headlight Glare
    glare = np.clip(clean.astype(np.float32) * 0.22, 0, 255).astype(np.uint8)
    cv.circle(glare, (230, 210), 42, (255, 255, 255), -1)
    cv.circle(glare, (410, 210), 42, (255, 255, 255), -1)
    glare = cv.GaussianBlur(glare, (11, 11), 0)
    cv.circle(glare, (230, 210), 28, (255, 255, 255), -1)
    cv.circle(glare, (410, 210), 28, (255, 255, 255), -1)
    seq_glare = analyze_sequence_health([glare, glare, glare], fps=2.0, persist_sec=1.0)
    assert seq_glare["primary_issue"] == "glare", f"Expected glare, got {seq_glare}"
    enh_glare, meta_glare = enhance_frame_for_weather(glare, seq_glare)
    assert meta_glare["applied"] == "soft_knee_glare_wdr"
    assert seq_glare["self_heal"]["command"] == "tt:WideDynamicRange|ON"

    # 4. Low Light Dark
    dark = np.clip(clean.astype(np.float32) * 0.16, 0, 255).astype(np.uint8)
    seq_dark = analyze_sequence_health([dark, dark, dark], fps=2.0, persist_sec=1.0)
    assert seq_dark["primary_issue"] == "dark", f"Expected dark, got {seq_dark}"
    enh_dark, meta_dark = enhance_frame_for_weather(dark, seq_dark)
    assert meta_dark["applied"] == "adaptive_night_gamma_clahe"
    assert float(enh_dark.mean()) > float(dark.mean()) * 2.5

    # 5. Tight Occlusion
    occ = np.full((360, 640, 3), 14, dtype=np.uint8)
    seq_occ = analyze_sequence_health([occ, occ, occ], fps=2.0, persist_sec=1.0)
    assert seq_occ["primary_issue"] == "occlusion", f"Expected occlusion, got {seq_occ}"
    cmd_occ = build_onvif_self_heal_command(seq_occ, "CAM-01")
    assert cmd_occ and cmd_occ["command"] == "GotoPreset:1"

    print(
        "ALL_WEATHER_SELF_HEAL_TESTS_PASSED | "
        f"fog_std: {fog.std():.1f}->{enh_fog.std():.1f} ({meta_fog['ms']}ms) | "
        f"dark_mean: {dark.mean():.1f}->{enh_dark.mean():.1f} ({meta_dark['ms']}ms) | "
        f"rain_streak: {seq_rain['metrics']['rain_streak_score']} | "
        f"glare: {seq_glare['metrics']['glare_score']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
