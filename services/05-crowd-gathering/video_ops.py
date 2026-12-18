"""Video & stream frame sampler, real-time/cumulative & top-down grid heatmaps, and alert clip buffer.

Shared architecture for #05 (Abnormal Gathering) and #01 (Large Crowd Risk).
Supports:
- Local MP4 / MOV video upload (sampled at 2-5 fps via OpenCV VideoCapture)
- Local camera index (e.g. '0') or RTSP stream URL (rtsp://...)
- Real-time density heatmap + cumulative spatial heatmap + top-down venue grid heatmap
- Alert window clip buffering (before/after several seconds around each advisory alert)
- Advisory alert forwarding to #10 Unified Review Board (http://127.0.0.1:3047/api/alerts)
"""
from __future__ import annotations

import base64
import json
import os
from http.client import HTTPConnection, HTTPException
from pathlib import Path

import cv2 as cv
import numpy as np


def points_to_heatmap(points: list[tuple[float, float]], gh: int = 36, gw: int = 64, sigma: float = 2.4) -> np.ndarray:
    """Convert normalized (x, y) foot-points to a smooth (gh, gw) density heatmap."""
    grid = np.zeros((gh, gw), dtype=np.float32)
    for nx, ny in points:
        x = int(np.clip(round(nx * (gw - 1)), 0, gw - 1))
        y = int(np.clip(round(ny * (gh - 1)), 0, gh - 1))
        grid[y, x] += 1.0
    if grid.sum() > 0:
        grid = cv.GaussianBlur(grid, (0, 0), sigmaX=sigma, sigmaY=sigma)
    return grid


def topdown_grid(points: list[tuple[float, float]], rows: int = 6, cols: int = 10) -> list[list[float]]:
    """Aggregate normalized foot-points into a top-down venue sector grid (rows x cols)."""
    mat = np.zeros((rows, cols), dtype=np.float32)
    for nx, ny in points:
        c = int(np.clip(nx * cols, 0, cols - 1))
        # Perspective proxy: lower image y maps closer to entrance (bottom row)
        r = int(np.clip(ny * rows, 0, rows - 1))
        mat[r, c] += 1.0
    return mat.round(2).tolist()


def zone_counts(points: list[tuple[float, float]]) -> dict[str, int]:
    """Split frame into 4 semantic venue zones for area comparison chart."""
    zones = {"主通道": 0, "中心广场": 0, "东侧出口": 0, "白名单区": 0}
    for nx, ny in points:
        if nx >= 0.68 and 0.25 <= ny <= 0.78:
            zones["白名单区"] += 1
        elif nx < 0.34:
            zones["主通道"] += 1
        elif nx < 0.68:
            zones["中心广场"] += 1
        else:
            zones["东侧出口"] += 1
    return zones


def encode_annotated_frame(rgb: np.ndarray, boxes: list[dict], exclude_rect: tuple[float, float, float, float] | None = None, max_w: int = 720) -> str:
    """Draw person boxes & foot-points onto frame and return base64 JPEG."""
    bgr = cv.cvtColor(rgb, cv.COLOR_RGB2BGR)
    h, w = bgr.shape[:2]
    if w > max_w:
        scale = max_w / w
        bgr = cv.resize(bgr, (max_w, int(h * scale)))
        h, w = bgr.shape[:2]
    if exclude_rect:
        x1, y1, x2, y2 = exclude_rect
        cv.rectangle(bgr, (int(x1 * w), int(y1 * h)), (int(x2 * w), int(y2 * h)), (9, 83, 180), 2)
    for d in boxes:
        x1, y1, x2, y2 = d["box"]
        p1, p2 = (int(x1 * w), int(y1 * h)), (int(x2 * w), int(y2 * h))
        col = (9, 83, 180) if d.get("whitelisted") else (163, 79, 31)
        cv.rectangle(bgr, p1, p2, col, 2)
        fx, fy = int((x1 + x2) / 2 * w), int(y2 * h)
        cv.circle(bgr, (fx, fy), 4, col, -1)
    ok, buf = cv.imencode(".jpg", bgr, [int(cv.IMWRITE_JPEG_QUALITY), 82])
    return base64.b64encode(buf.tobytes()).decode() if ok else ""


def sample_video_frames(video_path: Path, sample_fps: float = 3.0, max_frames: int = 60) -> tuple[list[tuple[float, np.ndarray]], float]:
    """Read local MP4/MOV/RTSP via OpenCV VideoCapture and sample at 2-5 fps."""
    cap = cv.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise ValueError("无法打开视频文件或实时流地址，请检查格式或权限")
    src_fps = cap.get(cv.CAP_PROP_FPS) or 25.0
    if src_fps <= 0 or src_fps > 120:
        src_fps = 25.0
    step = max(1, int(round(src_fps / max(1.0, min(5.0, sample_fps)))))
    frames = []
    idx = 0
    while len(frames) < max_frames:
        ok, bgr = cap.read()
        if not ok:
            break
        if idx % step == 0:
            rgb = cv.cvtColor(bgr, cv.COLOR_BGR2RGB)
            frames.append((round(idx / src_fps, 2), rgb))
        idx += 1
    cap.release()
    if not frames:
        raise ValueError("视频中未读取到有效帧")
    return frames, src_fps


def forward_to_board(
    event_id: str,
    order_id: str,
    camera_id: str,
    captured_iso: str,
    jpeg_b64: str,
    alert_type: str | None = None,
) -> bool:
    """Forward advisory alert to #10 Unified Review Board (127.0.0.1:3047) if online."""
    raw_b64 = jpeg_b64.split(",", 1)[1] if "," in jpeg_b64 else jpeg_b64
    body = {
        "schemaVersion": 1,
        "source": "local",
        "eventId": event_id,
        "orderId": order_id,
        "cameraId": camera_id,
        "capturedAt": captured_iso,
        "jpeg": raw_b64,
    }
    if alert_type:
        body["alertType"] = alert_type
    conn = HTTPConnection("127.0.0.1", int(os.getenv("BOARD_PORT", "3047")), timeout=1.5)
    try:
        conn.request("POST", "/api/alerts", json.dumps(body), {"Content-Type": "application/json"})
        res = conn.getresponse()
        return res.status in (200, 201)
    except (OSError, HTTPException):
        return False
    finally:
        conn.close()
