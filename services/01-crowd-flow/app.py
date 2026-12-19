"""Order #01 (Large Crowd Risk & Early Warning) real-time video + high-density single-photo backend.

Models (total 16.1 MiB <= 20 MB):
- crowd01_fp16.safetensors (6.8 MiB, MobileNetV3-Large FPN, BSD-3-Clause): high-density photo counting & density map
- yolox_s_int8bq.onnx (9.29 MiB, OpenCV Zoo, Apache-2.0): real-time video person detection & entrance/exit crossing flow
"""
from __future__ import annotations

import base64
from collections import deque
import os
import re
import time
from datetime import datetime
from pathlib import Path

import cv2 as cv
import numpy as np
from flask import Flask, request, abort, send_file, Response
import csv, io, json

from camera_health import StreamHealthMonitor, analyze_sequence_health
from engine import (
    ROOT,
    FULL,
    LEVEL_NAMES,
    LEVEL_KEYS,
    DensityEstimator,
    LitePersonDetector,
    CrowdMonitor,
    decode_image,
    decode_image_with_meta,
    fuse_photo_count,
    foot,
)
from video_ops import topdown_grid, forward_to_board

DEMOS = {
    "crowd": {
        "file": "crowd_gathering.mp4",
        "label": "大客流实景",
        "source": "Supervisely Pedestrian Crowd Tracking (MIT)",
    },
    "normal": {
        "file": "normal_walk.mp4",
        "label": "日常实景",
        "source": "Intel IoT DevKit people-detection (Apache-2.0)",
    },
    "lens_dark": {
        "file": "lens_dark.mp4",
        "label": "镜头低照度",
        "source": "公开街景镜头阴天低照度异常工况（CC BY）",
    },
}


def classify_tier(count: int, limits: tuple[int, int, int]) -> tuple[int, str, str]:
    y, o, r = limits
    idx = 3 if count >= r else 2 if count >= o else 1 if count >= y else 0
    return idx, LEVEL_KEYS[idx], LEVEL_NAMES[idx]


def forecast_10m(values: list[int]) -> list[dict]:
    """Compute +2m, +5m, +8m, +10m damped linear crowd trend forecast from recent observations."""
    if not values:
        return []
    recent = values[-16:]
    cur = float(recent[-1])
    if len(recent) >= 4:
        xs = np.arange(len(recent), dtype=np.float32)
        slope = float(np.polyfit(xs, np.array(recent, dtype=np.float32), 1)[0])
        # Clamp per-step slope so short jitter never explodes 10-min projection
        slope = max(-0.8, min(1.2, slope))
    else:
        slope = 0.0
    out = []
    for mins, mult in [(2, 1.8), (5, 3.6), (8, 5.0), (10, 6.0)]:
        pred = max(0, int(round(cur + slope * mult)))
        out.append({"min": mins, "count": pred})
    return out


def create(estimator: DensityEstimator | None = None, detector: LitePersonDetector | None = None) -> Flask:
    app = Flask(__name__)
    app.config.update(MAX_CONTENT_LENGTH=64 * 1024 * 1024, TRUSTED_HOSTS=["127.0.0.1"])
    est = estimator
    det = detector
    monitor = CrowdMonitor()
    demo_dir = ROOT / "demos"

    # Editable 4-tier thresholds (Blue < yellow < orange < red) + active ROI & entrance line
    config = {
        "yellow": 12,
        "orange": 22,
        "red": 30,
        "capacity": 40,
        "roi": [[0.06, 0.08], [0.94, 0.08], [0.94, 0.92], [0.06, 0.92]],
        "gateY": 0.52,
    }
    reviews: dict[str, dict] = {}
    seq_counter = {"n": 0}
    prev_tracks: list[tuple[float, float]] = []
    flow_totals = {"in": 0, "out": 0}
    trend_win: deque[tuple[float, int]] = deque(maxlen=60)
    health_mon = StreamHealthMonitor(confirm_frames=2)
    data_dir = ROOT / "data"
    data_dir.mkdir(exist_ok=True)
    state_file = data_dir / "state.json"

    def save_state():
        payload = {"config": config, "reviews": reviews, "seq": seq_counter["n"]}
        state_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    if state_file.is_file():
        try:
            saved = json.loads(state_file.read_text(encoding="utf-8"))
            if isinstance(saved.get("config"), dict):
                config.update(saved["config"])
            if isinstance(saved.get("reviews"), dict):
                reviews.update(saved["reviews"])
            seq_counter["n"] = int(saved.get("seq", len(reviews)))
        except Exception:
            pass

    def get_detector() -> LitePersonDetector:
        nonlocal det
        if det is None:
            det = LitePersonDetector()
        return det

    def get_estimator() -> DensityEstimator:
        nonlocal est
        if est is None:
            est = DensityEstimator()
        return est

    def add_review(kind: str, tier_key: str, count: int, in_n: int, out_n: int, curve: list[int], image_b64: str) -> dict:
        seq_counter["n"] += 1
        now_dt = datetime.now()
        ev = f"CF-{now_dt.strftime('%H%M%S')}-{seq_counter['n']:02d}"
        now = now_dt.strftime("%Y-%m-%d %H:%M:%S")
        fwd = forward_to_board(ev, "01", "C3", now_dt.strftime("%Y-%m-%dT%H:%M:%S+08:00"), image_b64)
        rec = {
            "event": ev,
            "camera": "C3",
            "kind": kind,
            "tier": tier_key,
            "stamp": now,
            "count": int(count),
            "flowIn": int(in_n),
            "flowOut": int(out_n),
            "state": "pending",
            "operator": "",
            "note": "",
            "forwarded": fwd,
            "curve": curve[-16:],
            "image": image_b64,
            "logs": [{"time": now[11:], "action": f"触发{kind}（{'已推送看板' if fwd else '已入本机复核台'}）", "by": "客流监测"}],
        }
        reviews[ev] = rec
        save_state()
        return rec

    @app.before_request
    def guard():
        if request.method == "POST" and (
            request.headers.get("Origin") != "http://" + request.host
            or request.headers.get("X-Desk") != "1"
        ):
            abort(403)

    @app.after_request
    def headers(response):
        response.headers.update(
            {
                "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
            }
        )
        return response

    @app.get("/")
    def home():
        return app.send_static_file("index.html")

    @app.get("/health")
    def health():
        return {"status": "ok", "order": "01", "modelsMb": 16.09}

    @app.get("/api/meta")
    def meta():
        d = get_detector()
        e = get_estimator()
        return {
            "config": config,
            "demos": {k: {**v, "exists": (demo_dir / v["file"]).is_file()} for k, v in DEMOS.items()},
            "models": {
                "density": {"file": e.path.name, "sizeMb": e.size_mb, "license": "BSD-3-Clause"},
                "detector": {"file": d.path.name, "sizeMb": d.size_mb, "license": "Apache-2.0"},
                "totalMb": round(e.size_mb + d.size_mb, 2),
            },
        }

    @app.post("/api/config")
    def save_config():
        payload = request.get_json(silent=True) or {}
        y = int(payload.get("yellow", config["yellow"]))
        o = int(payload.get("orange", config["orange"]))
        r = int(payload.get("red", config["red"]))
        cap = int(payload.get("capacity", config["capacity"]))
        if not (1 <= y < o < r):
            return {"error": "四级阈值须满足 黄 < 橙 < 红"}, 400
        config["yellow"] = y
        config["orange"] = o
        config["red"] = r
        config["capacity"] = max(r, cap)
        if isinstance(payload.get("roi"), list) and len(payload["roi"]) >= 3:
            config["roi"] = payload["roi"]
        if "gateY" in payload:
            config["gateY"] = max(0.15, min(0.85, float(payload["gateY"])))
        save_state()
        return {"ok": True, "config": config}

    @app.post("/api/flow/reset")
    def reset_flow():
        prev_tracks.clear()
        flow_totals["in"] = 0
        flow_totals["out"] = 0
        trend_win.clear()
        health_mon.prev_gray = None
        for k in health_mon.streaks:
            health_mon.streaks[k] = 0
        return {"ok": True}

    @app.get("/api/demo-video/<key>")
    def demo_video(key: str):
        if key not in DEMOS:
            abort(404)
        p = demo_dir / DEMOS[key]["file"]
        if not p.is_file():
            abort(404)
        return send_file(p, mimetype="video/mp4", conditional=True)

    def _compute_trend_10s(now_ts: float, cur_count: int) -> dict:
        trend_win.append((now_ts, cur_count))
        recent = [(t, n) for t, n in trend_win if now_ts - t <= 10.0]
        if len(recent) < 3:
            return {"trend": "平稳", "trendKey": "flat", "trendDelta10s": 0, "trendSlope": 0.0}
        xs = np.array([t - recent[0][0] for t, _ in recent], dtype=np.float32)
        ys = np.array([n for _, n in recent], dtype=np.float32)
        span = float(xs[-1] - xs[0])
        slope = float(np.polyfit(xs, ys, 1)[0]) if span >= 0.4 else 0.0
        delta = int(recent[-1][1] - recent[0][1])
        if slope >= 0.25 or delta >= 3:
            label, key = "上升", "up"
        elif slope <= -0.25 or delta <= -3:
            label, key = "回落", "down"
        else:
            label, key = "平稳", "flat"
        return {
            "trend": label,
            "trendKey": key,
            "trendDelta10s": delta,
            "trendSlope": round(slope, 2),
        }

    def _analyze_rgb(rgb: np.ndarray, reset_stream: bool = False) -> dict:
        if reset_stream:
            prev_tracks.clear()
            trend_win.clear()
            health_mon.prev_gray = None
            for k in health_mon.streaks:
                health_mon.streaks[k] = 0
        cam_health = health_mon.update(rgb)
        t0 = time.perf_counter()
        boxes = get_detector().detect(rgb, threshold=0.26, nms=0.60)
        ms = round((time.perf_counter() - t0) * 1000, 1)

        roi = np.asarray(config["roi"], np.float32)
        gate_y = float(config["gateY"])

        inside_pts = []
        out_boxes = []
        cur_pts = []
        for b in boxes:
            if b.get("kind") != "person":
                continue
            pt = foot(b["box"])
            cur_pts.append(pt)
            inside = cv.pointPolygonTest(roi, pt, False) >= 0
            if inside:
                inside_pts.append(pt)
            out_boxes.append({"box": [round(float(v), 4) for v in b["box"]], "inside": inside})

        if prev_tracks and cur_pts:
            used = set()
            for cx, cy in cur_pts:
                best_j, best_d = -1, 0.08
                for j, (px, py) in enumerate(prev_tracks):
                    if j in used:
                        continue
                    d = float(np.hypot(cx - px, cy - py))
                    if d < best_d:
                        best_d, best_j = d, j
                if best_j >= 0:
                    used.add(best_j)
                    _, py = prev_tracks[best_j]
                    if py < gate_y <= cy:
                        flow_totals["in"] += 1
                    elif py > gate_y >= cy:
                        flow_totals["out"] += 1
        prev_tracks[:] = cur_pts

        count = len(inside_pts)
        limits = (config["yellow"], config["orange"], config["red"])
        tier_idx, tier_key, tier_name = classify_tier(count, limits)
        td = topdown_grid(inside_pts, rows=6, cols=10)
        tr = _compute_trend_10s(time.time(), count)

        return {
            "count": count,
            "total": len(out_boxes),
            "flowIn": flow_totals["in"],
            "flowOut": flow_totals["out"],
            "flowNet": flow_totals["in"] - flow_totals["out"],
            **tr,
            "tierIdx": tier_idx,
            "tier": tier_key,
            "tierName": tier_name,
            "limits": {"yellow": config["yellow"], "orange": config["orange"], "red": config["red"]},
            "roi": config["roi"],
            "gateY": gate_y,
            "ms": ms,
            "boxes": out_boxes,
            "points": [[round(x, 4), round(y, 4)] for x, y in inside_pts],
            "topdown": td,
            "camera_health": cam_health,
        }

    @app.post("/api/camera-health")
    def api_camera_health():
        f = request.files.get("frame") or request.files.get("file")
        if not f:
            return {"error": "缺少图像"}, 400
        bgr = cv.imdecode(np.frombuffer(f.read(), np.uint8), cv.IMREAD_COLOR)
        if bgr is None:
            return {"error": "无效图像"}, 400
        return analyze_sequence_health([cv.cvtColor(bgr, cv.COLOR_BGR2RGB)], fps=2.0, persist_sec=0.0)

    @app.post("/api/camera-health/report")
    def api_report_cam_health():
        payload = request.get_json(silent=True) or {}
        img_b64 = payload.get("image") or ""
        if not img_b64:
            return {"error": "缺少实景抓拍"}, 400
        label = str(payload.get("label", "镜头异常"))[:24]
        cam = payload.get("camera", "C3")
        now_dt = datetime.now()
        ev = f"L01-CH-{now_dt.strftime('%H%M%S')}"
        fwd = forward_to_board(ev, "01", cam, now_dt.strftime("%Y-%m-%dT%H:%M:%S+08:00"), img_b64, alert_type="camera_health")
        rec = add_review(kind=f"镜头维护·{label}", tier_key="orange", count=0, in_n=flow_totals["in"], out_n=flow_totals["out"], curve=[], image_b64=img_b64)
        return {"ok": True, "event": rec["event"], "forwarded": fwd}

    @app.post("/api/rtsp-frame")
    def rtsp_frame():
        payload = request.get_json(silent=True) or {}
        uri = str(payload.get("uri") or "").strip()
        is_idx = bool(re.fullmatch(r"\d{1,2}", uri))
        is_lan = bool(re.match(r"^rtsp://(?:[^@\s]+@)?(?:127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)(?::\d+)?(?:/.*)?$", uri, re.I))
        if not (is_idx or is_lan):
            return {"error": "仅允许本机 USB 索引（如 0）或私有局域网 RTSP/ONVIF 地址"}, 400
        cap = cv.VideoCapture(int(uri) if is_idx else uri)
        try:
            if not cap.isOpened():
                return {"error": "无法打开该摄像头或局域网流地址"}, 503
            ok_f, bgr = cap.read()
            if not ok_f or bgr is None:
                return {"error": "读取实时帧失败"}, 503
            ok_e, buf = cv.imencode(".jpg", bgr, [int(cv.IMWRITE_JPEG_QUALITY), 84])
            jpg_b64 = base64.b64encode(buf.tobytes()).decode("ascii") if ok_e else ""
        finally:
            cap.release()
        res = _analyze_rgb(cv.cvtColor(bgr, cv.COLOR_BGR2RGB))
        res["jpeg"] = jpg_b64
        return res

    @app.post("/api/detect-frame")
    def detect_frame():
        """Real-time video frame detection: ROI count, entrance/exit crossing flow, net flow, 10s trend, camera health."""
        f = request.files.get("frame")
        if not f:
            return {"error": "缺少视频帧"}, 400
        bgr = cv.imdecode(np.frombuffer(f.read(), np.uint8), cv.IMREAD_COLOR)
        if bgr is None:
            return {"error": "无效帧图像"}, 400
        rgb = cv.cvtColor(bgr, cv.COLOR_BGR2RGB)
        reset_stream = request.form.get("reset", "0") == "1"
        return _analyze_rgb(rgb, reset_stream=reset_stream)

    @app.post("/api/analyze-photo")
    def analyze_photo():
        """Single photo inference: adaptive dual-model fusion of D-FINE-XL (<75) + LiteCrowdFPN (>=95) with silent GPS EXIF stripping (<=1s)."""
        f = request.files.get("file")
        if not f:
            return {"error": "请上传 JPG / PNG 图片"}, 400
        try:
            rgb, exif_stripped = decode_image_with_meta(f.read())
        except Exception as e:
            return {"error": str(e)}, 400

        est_inst = get_estimator()
        det = get_detector()
        t0 = time.perf_counter()
        res = est_inst.estimate_region(rgb, zone=config["roi"])
        raw_boxes = det.detect(rgb, threshold=0.26, nms=0.60)
        roi_poly = np.asarray(config["roi"], np.float32)
        out_boxes = []
        inside_pts = []
        for b in raw_boxes:
            if b.get("kind") != "person":
                continue
            pt = foot(b["box"])
            inside = cv.pointPolygonTest(roi_poly, pt, False) >= 0
            if inside:
                inside_pts.append(pt)
            out_boxes.append({"box": [round(float(v), 4) for v in b["box"]], "inside": inside, "score": b.get("score", 0.0)})

        det_count = len(inside_pts)
        is_dfine = det.dfine_model is not None
        count, fused_raw, fusion_mode = fuse_photo_count(det_count, float(res["raw"]), is_dfine=is_dfine)
        ms = round((time.perf_counter() - t0) * 1000, 1)
        limits = (config["yellow"], config["orange"], config["red"])
        tier_idx, tier_key, tier_name = classify_tier(count, limits)

        # Downsample 40x64 density grid into 6x10 top-down venue grid (or point-based grid when sparse)
        g = np.asarray(res["grid"], dtype=np.float32)
        if fusion_mode in ("dfine-xl-roi", "detector-roi") and inside_pts:
            td_list = topdown_grid(inside_pts, rows=6, cols=10)
        else:
            td = cv.resize(g, (10, 6), interpolation=cv.INTER_AREA)
            if g.sum() > 0:
                td = td * (count / max(float(td.sum()), 1e-6))
            td_list = np.round(td, 1).tolist()

        return {
            "count": count,
            "total": len(out_boxes),
            "raw": fused_raw,
            "detCount": det_count,
            "densityRaw": res["raw"],
            "fusionMode": fusion_mode,
            "exifStripped": exif_stripped,
            "boxes": out_boxes,
            "ms": ms,
            "tierIdx": tier_idx,
            "tier": tier_key,
            "tierName": tier_name,
            "limits": {"yellow": config["yellow"], "orange": config["orange"], "red": config["red"]},
            "roi": config["roi"],
            "grid": res["grid"],
            "topdown": td_list,
            "forecast": forecast_10m([max(0, int(count * 0.85)), max(0, int(count * 0.92)), count]),
            "camera_health": analyze_sequence_health([rgb], fps=2.0, persist_sec=0.0),
        }

    @app.post("/api/forecast")
    def api_forecast():
        payload = request.get_json(silent=True) or {}
        vals = [int(v) for v in (payload.get("values") or [])[-24:]]
        return {"forecast": forecast_10m(vals)}

    @app.get("/api/reviews")
    def list_reviews():
        st = request.args.get("state", "")
        items = list(reviews.values())
        items.sort(key=lambda r: (r["state"] != "pending", r["stamp"]), reverse=False)
        filtered = [r for r in items if not st or r["state"] == st]
        return {
            "items": filtered,
            "summary": {
                "pending": sum(1 for r in reviews.values() if r["state"] == "pending"),
                "confirmed": sum(1 for r in reviews.values() if r["state"] == "confirmed"),
                "dismissed": sum(1 for r in reviews.values() if r["state"] == "dismissed"),
            },
        }

    @app.post("/api/reviews")
    def push_review():
        payload = request.get_json(silent=True) or {}
        img_b64 = payload.get("image") or ""
        if not img_b64:
            return {"error": "缺少实景抓拍"}, 400
        rec = add_review(
            kind=payload.get("kind", "橙级预警"),
            tier_key=payload.get("tier", "orange"),
            count=int(payload.get("count", 0)),
            in_n=int(payload.get("flowIn", 0)),
            out_n=int(payload.get("flowOut", 0)),
            curve=payload.get("curve") or [],
            image_b64=img_b64,
        )
        return {"ok": True, "event": rec["event"], "forwarded": rec["forwarded"]}

    @app.post("/api/reviews/<ev>/decide")
    def decide(ev: str):
        if ev not in reviews:
            abort(404)
        payload = request.get_json(silent=True) or {}
        st = payload.get("state", "")
        if st not in ("confirmed", "dismissed"):
            return {"error": "无效结论"}, 400
        note = str(payload.get("note", "")).strip()[:200]
        now = datetime.now().strftime("%H:%M:%S")
        rec = reviews[ev]
        rec["state"] = st
        rec["note"] = note
        rec["operator"] = "值班席 A"
        rec["logs"].append({"time": now, "action": "人工确认" if st == "confirmed" else "解除提示", "by": "值班席 A", "note": note})
        save_state()
        return {"ok": True, "item": rec}

    @app.get("/api/export/csv")
    def export_csv():
        buf = io.StringIO()
        buf.write("\ufeff")
        w = csv.writer(buf)
        w.writerow(["事件编号", "预警级别", "区域人数", "进场人次", "出场人次", "触发时间", "复核状态", "备注"])
        st_map = {"pending": "待复核", "confirmed": "已确认", "dismissed": "已解除"}
        for r in reviews.values():
            w.writerow([r["event"], r["kind"], r["count"], r["flowIn"], r["flowOut"], r["stamp"], st_map.get(r["state"], r["state"]), r["note"]])
        return Response(
            buf.getvalue(),
            mimetype="text/csv; charset=utf-8",
            headers={"Content-Disposition": "attachment; filename=crowd_alerts.csv"},
        )

    return app


if __name__ == "__main__":
    create(estimator=DensityEstimator(), detector=LitePersonDetector()).run(
        host="127.0.0.1",
        port=int(os.getenv("PORT", "3051")),
        threaded=True,
    )
