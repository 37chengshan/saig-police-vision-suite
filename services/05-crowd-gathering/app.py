"""Order #05 (Abnormal Crowd Gathering) real-time video playback + local quantized detection + heatmap + admin review."""
from __future__ import annotations

import base64
import math
import os
import time
from collections import deque
from datetime import datetime
from pathlib import Path

import cv2 as cv
import numpy as np
from flask import Flask, request, abort, send_file, Response
import csv, io, json

from camera_health import StreamHealthMonitor, analyze_sequence_health
from engine import ROOT, FULL, PersonDetector, GatheringTracker, foot, inside_poly, overlap
from video_ops import topdown_grid, forward_to_board

DEMOS = {
    "crowd": {
        "file": "crowd_gathering.mp4",
        "label": "聚集实景",
        "source": "Supervisely Pedestrian Crowd Tracking (MIT)",
        "minPeople": 5,
        "minDwellSec": 5,
    },
    "normal": {
        "file": "normal_walk.mp4",
        "label": "日常实景",
        "source": "Intel IoT DevKit people-detection (Apache-2.0)",
        "minPeople": 5,
        "minDwellSec": 5,
    },
    "lens_occluded": {
        "file": "lens_occluded_half.mp4",
        "label": "镜头半遮挡",
        "source": "公开街景镜头半遮挡异常工况（CC BY）",
        "minPeople": 5,
        "minDwellSec": 5,
    },
}


def find_clusters(
    boxes: list[list[float]],
    dwells: list[float] | None = None,
    min_pts: int = 5,
    min_dwell_sec: float = 5.0,
) -> tuple[list[dict], set[int], set[int]]:
    """Perspective-normalized spatial clustering for slow/staying people only.
    Returns (clusters, confirmed_member_indices, observing_member_indices).
    A cluster is confirmed ONLY when its sustained dwell >= min_dwell_sec AND count >= min_pts.
    """
    pts = [((b[0] + b[2]) / 2.0, b[3]) for b in boxes]
    heights = [max(0.045, b[3] - b[1]) for b in boxes]
    n = len(pts)
    visited = [False] * n
    clusters = []
    confirmed_members: set[int] = set()
    observing_members: set[int] = set()
    for i in range(n):
        if visited[i]:
            continue
        comp = []
        stack = [i]
        visited[i] = True
        while stack:
            u = stack.pop()
            comp.append(u)
            ux, uy = pts[u]
            uh = heights[u]
            for v in range(n):
                if visited[v]:
                    continue
                vx, vy = pts[v]
                vh = heights[v]
                h_avg = 0.5 * (uh + vh)
                # Normalized horizontal & ground-plane vertical proximity eliminates perspective scale bias
                if abs(ux - vx) <= h_avg * 1.45 and abs(uy - vy) <= h_avg * 0.75:
                    visited[v] = True
                    stack.append(v)
        if len(comp) >= min_pts:
            x1 = min(boxes[k][0] for k in comp)
            y1 = min(boxes[k][1] for k in comp)
            x2 = max(boxes[k][2] for k in comp)
            y2 = max(boxes[k][3] for k in comp)
            cx = (x1 + x2) / 2.0
            cy = (y1 + y2) / 2.0
            rx = max(0.055, (x2 - x1) * 0.56 + 0.020)
            ry = max(0.072, (y2 - y1) * 0.56 + 0.022)
            m_dwells = sorted((dwells[k] for k in comp), reverse=True) if dwells else [0.0] * len(comp)
            kth_dwell = round(float(m_dwells[min_pts - 1]), 1)
            still_cnt = sum(1 for d in m_dwells if d >= min_dwell_sec)
            confirmed = bool(still_cnt >= min_pts and kth_dwell >= min_dwell_sec)
            clusters.append({
                "cx": round(cx, 4),
                "cy": round(cy, 4),
                "rx": round(rx, 4),
                "ry": round(ry, 4),
                "topY": round(max(0.01, cy - ry), 4),
                "count": len(comp),
                "stillCount": still_cnt,
                "dwellSec": kth_dwell,
                "minDwellSec": round(float(min_dwell_sec), 1),
                "progress": round(min(1.0, kth_dwell / max(0.5, min_dwell_sec)), 2),
                "confirmed": confirmed,
                "state": "confirmed" if confirmed else "observing",
                "indices": comp,
            })
            if confirmed:
                confirmed_members.update(comp)
            else:
                observing_members.update(comp)
    clusters.sort(key=lambda c: (not c["confirmed"], -c["dwellSec"], -c["count"]))
    return clusters, confirmed_members, observing_members


def create(detector: PersonDetector | None = None) -> Flask:
    app = Flask(__name__)
    app.config.update(MAX_CONTENT_LENGTH=64 * 1024 * 1024, TRUSTED_HOSTS=["127.0.0.1"])
    det = detector
    whitelists = {
        "C1": {"name": "巴公房子入口", "exclude": [[0.72, 0.25], [0.98, 0.25], [0.98, 0.80], [0.72, 0.80]], "quietStart": "18:30", "quietEnd": "20:00", "label": "东侧排队购票区", "enabled": False},
        "C2": {"name": "黎黄陂路转角", "exclude": [[0.06, 0.55], [0.34, 0.55], [0.34, 0.88], [0.06, 0.88]], "quietStart": "19:00", "quietEnd": "21:00", "label": "拍照打卡区", "enabled": False},
        "C3": {"name": "江岸中心广场", "exclude": [[0.75, 0.02], [0.99, 0.02], [0.99, 0.35], [0.75, 0.35]], "quietStart": "14:50", "quietEnd": "15:00", "label": "广场演艺白名单区", "enabled": True},
        "C4": {"name": "老街东侧出口", "exclude": [], "quietStart": "23:30", "quietEnd": "01:30", "label": "跨午夜保洁时段", "enabled": False},
    }
    reviews: dict[str, dict] = {}
    seq_counter = {"n": 0}
    demo_dir = ROOT / "demos"
    health_mon = StreamHealthMonitor(confirm_frames=2)
    live_track_state = {
        "prev": [],
        "next_id": 0,
        "stay": {},
        "clusters": [],
        "next_cid": 0,
        "last_ts": 0.0,
        "last_video_ts": None,
        "eff_hist": deque(maxlen=40),
    }
    data_dir = ROOT / "data"
    data_dir.mkdir(exist_ok=True)
    state_file = data_dir / "state.json"

    def save_state():
        payload = {"whitelists": whitelists, "reviews": reviews, "seq": seq_counter["n"]}
        state_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    if state_file.is_file():
        try:
            saved = json.loads(state_file.read_text(encoding="utf-8"))
            if isinstance(saved.get("whitelists"), dict):
                whitelists.update(saved["whitelists"])
            if isinstance(saved.get("reviews"), dict):
                reviews.update(saved["reviews"])
            seq_counter["n"] = int(saved.get("seq", len(reviews)))
        except Exception:
            pass

    def get_detector() -> PersonDetector:
        nonlocal det
        if det is None:
            det = PersonDetector()
        return det

    def add_review(camera: str, kind: str, effective: int, baseline: int, curve: list[int], image_b64: str) -> dict:
        seq_counter["n"] += 1
        now_dt = datetime.now()
        ev = f"EV-{now_dt.strftime('%H%M%S')}-{seq_counter['n']:02d}"
        now = now_dt.strftime("%Y-%m-%d %H:%M:%S")
        fwd = forward_to_board(ev, "05", camera, now_dt.strftime("%Y-%m-%dT%H:%M:%S+08:00"), image_b64)
        rec = {
            "event": ev,
            "camera": camera,
            "kind": kind,
            "stamp": now,
            "effective": int(effective),
            "baseline": int(baseline),
            "state": "pending",
            "operator": "",
            "note": "",
            "forwarded": fwd,
            "curve": curve[-16:],
            "image": image_b64,
            "logs": [{"time": now[11:], "action": f"触发{kind}提示（{'已推送看板' if fwd else '已入本机复核台'}）", "by": "实时监测"}],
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
        d = get_detector()
        return {"status": "ok", "order": "05", "model": d.model_path.name, "sizeMb": d.size_mb}

    @app.get("/api/meta")
    def meta():
        d = get_detector()
        avail = {k: {**v, "exists": (demo_dir / v["file"]).is_file()} for k, v in DEMOS.items()}
        return {
            "demos": avail,
            "whitelists": whitelists,
            "model": {"file": d.model_path.name, "sizeMb": d.size_mb, "license": "Apache-2.0"},
        }

    @app.get("/api/demo-video/<key>")
    def demo_video(key: str):
        if key not in DEMOS:
            abort(404)
        p = demo_dir / DEMOS[key]["file"]
        if not p.is_file():
            abort(404)
        return send_file(p, mimetype="video/mp4", conditional=True)

    def _analyze_rgb(
        rgb: np.ndarray,
        min_people: int = 5,
        min_dwell_sec: float = 5.0,
        reset_stream: bool = False,
        video_time: float | None = None,
    ) -> dict:
        min_people = max(2, min(50, int(min_people)))
        min_dwell_sec = max(1.0, min(120.0, float(min_dwell_sec)))

        # Use monotonic video playback clock when available; reset cleanly on loop/seek-back or stream gap
        if video_time is not None:
            last_vt = live_track_state["last_video_ts"]
            if last_vt is not None and (video_time < last_vt - 0.5 or video_time - last_vt > 4.0):
                reset_stream = True
            now = float(video_time)
            live_track_state["last_video_ts"] = now
        else:
            now = time.time()
            if live_track_state["last_video_ts"] is not None:
                reset_stream = True
                live_track_state["last_video_ts"] = None
            elif live_track_state["last_ts"] and now - live_track_state["last_ts"] > 4.0:
                reset_stream = True

        if reset_stream:
            live_track_state["prev"] = []
            live_track_state["stay"].clear()
            live_track_state["clusters"] = []
            live_track_state["eff_hist"].clear()
            health_mon.prev_gray = None
            for k in health_mon.streaks:
                health_mon.streaks[k] = 0
        prev_ts = live_track_state["last_ts"]
        dt = max(0.05, min(2.0, now - prev_ts)) if (prev_ts and not reset_stream and now > prev_ts) else 0.4
        live_track_state["last_ts"] = now

        cam_health = health_mon.update(rgb)
        use_wl = whitelists["C3"].get("enabled", True)
        exclude_poly = whitelists["C3"].get("exclude") if use_wl else None

        t0 = time.perf_counter()
        boxes = get_detector().detect(rgb, threshold=0.22, nms=0.62)
        ms = round((time.perf_counter() - t0) * 1000, 1)

        people = [b for b in boxes if b.get("kind") == "person"]

        # 1. Track individuals across frames to compute step speed & low-displacement stay time
        #    Fast walkers/passersby (> 0.95 bh/s step speed) are excluded from gathering clustering!
        prev_list = [p for p in live_track_state["prev"] if now - float(p.get("seen_ts", now)) <= 1.0]
        cands = []
        for i, d in enumerate(people):
            fx, fy = foot(d["box"])
            bh = max(0.04, d["box"][3] - d["box"][1])
            for j, p in enumerate(prev_list):
                iou = overlap(d["box"], p["box"])
                px, py = foot(p["box"])
                dist = math.hypot(fx - px, fy - py)
                if iou >= 0.20 or dist <= bh * 0.72:
                    cands.append((iou * 2.0 + max(0.0, 1.0 - dist / max(0.05, bh * 0.72)), i, j))
        cands.sort(reverse=True)
        used, matched = set(), set()
        prev_pt_map = {}
        for _sc, i, j in cands:
            if i in matched or j in used:
                continue
            people[i]["track"] = prev_list[j]["track"]
            prev_pt_map[i] = (foot(prev_list[j]["box"]), float(prev_list[j].get("seen_ts", now - dt)))
            used.add(j)
            matched.add(i)
        for i, d in enumerate(people):
            if i not in matched:
                live_track_state["next_id"] += 1
                d["track"] = live_track_state["next_id"]
            d["seen_ts"] = now

        new_stay = {}
        active_tids = set()
        for i, d in enumerate(people):
            tid = d["track"]
            active_tids.add(tid)
            pt = foot(d["box"])
            bh = max(0.04, d["box"][3] - d["box"][1])
            step_speed = 0.0
            if i in prev_pt_map:
                p_pt, p_ts = prev_pt_map[i]
                step_dt = max(0.05, now - p_ts)
                step_speed = (math.hypot(pt[0] - p_pt[0], pt[1] - p_pt[1]) / bh) / step_dt
            orig, since = live_track_state["stay"].get(tid, (pt, now))
            # Moving past (> 1.05 box height from anchor) or brisk walking (> 0.95 bh/s) resets individual timer
            if step_speed > 0.95 or math.hypot(pt[0] - orig[0], pt[1] - orig[1]) > bh * 1.05:
                orig, since = pt, now
            new_stay[tid] = (orig, since)
            d["stillSec"] = round(max(0.0, now - since), 1)
            d["speed"] = round(step_speed, 2)

        carried_prev = list(people)
        for j, p in enumerate(prev_list):
            if j not in used and now - float(p.get("seen_ts", now)) <= 0.9:
                tid = p["track"]
                if tid in live_track_state["stay"] and tid not in active_tids:
                    new_stay[tid] = live_track_state["stay"][tid]
                    carried_prev.append(p)
        live_track_state["stay"] = new_stay
        live_track_state["prev"] = carried_prev

        valid_pts = []
        slow_boxes = []
        slow_dwells = []
        slow_out_indices = []
        out_boxes = []
        wl_count = 0

        for idx, b in enumerate(people):
            wl = bool(exclude_poly and inside_poly(b, exclude_poly))
            still_sec = float(b.get("stillSec", 0.0))
            spd = float(b.get("speed", 0.0))
            if wl:
                wl_count += 1
            else:
                valid_pts.append(foot(b["box"]))
                # Exclude brisk walkers (> 0.90 bh/s); slow/standing people enter spatial cluster tracking
                if spd <= 0.90:
                    slow_boxes.append(b["box"])
                    slow_dwells.append(still_sec)
                    slow_out_indices.append(idx)
            out_boxes.append({
                "box": [round(float(v), 4) for v in b["box"]],
                "score": round(float(b.get("score", 0.5)), 2),
                "wl": wl,
                "cluster": False,
                "state": "wl" if wl else "walk",
                "stillSec": still_sec,
            })

        # 2. Spatial clustering + persistent zone tracking across frames:
        #    A crowd zone must maintain >= min_people slow/milling people in the SAME ground area
        #    continuously for >= min_dwell_sec to trigger 异常聚集!
        #    Passing groups either dissolve < min_dwell_sec OR drift out of the zone, so they NEVER alarm!
        raw_clusters, _, _ = find_clusters(
            slow_boxes,
            dwells=slow_dwells,
            min_pts=min_people,
            min_dwell_sec=min_dwell_sec,
        )
        prev_ct = [ct for ct in live_track_state["clusters"] if now - ct["lastSeen"] <= 1.2]
        used_ct = set()
        next_ct = []
        clusters = []
        for c in raw_clusters:
            best_j = -1
            best_d = 9.9
            for j, ct in enumerate(prev_ct):
                if j in used_ct:
                    continue
                d_center = math.hypot(c["cx"] - ct["cx"], c["cy"] - ct["cy"])
                match_rad = max(0.11, (c["rx"] + ct["rx"]) * 0.65)
                if d_center <= match_rad and d_center < best_d:
                    best_d = d_center
                    best_j = j
            if best_j >= 0:
                used_ct.add(best_j)
                ct = prev_ct[best_j]
                # If the cluster's center drifted far from its origin (marching group passing through), reset timer!
                drift = math.hypot(c["cx"] - ct["origCx"], c["cy"] - ct["origCy"])
                max_drift = max(0.14, max(c["rx"], ct["rx"]) * 0.85)
                if drift > max_drift:
                    since = now
                    orig_cx, orig_cy = c["cx"], c["cy"]
                else:
                    since = ct["since"]
                    orig_cx, orig_cy = ct["origCx"], ct["origCy"]
                cid = ct["id"]
            else:
                live_track_state["next_cid"] += 1
                cid = live_track_state["next_cid"]
                since = now
                orig_cx, orig_cy = c["cx"], c["cy"]

            zone_dwell = round(max(0.0, now - since), 1)
            # Sustained gathering dwell = zone persistence (anchored in place with >= min_people)
            eff_dwell = round(max(zone_dwell, float(c["dwellSec"])), 1)
            confirmed = bool(c["count"] >= min_people and eff_dwell >= min_dwell_sec)
            c["id"] = cid
            c["dwellSec"] = eff_dwell
            c["minDwellSec"] = round(min_dwell_sec, 1)
            c["progress"] = round(min(1.0, eff_dwell / max(0.5, min_dwell_sec)), 2)
            c["confirmed"] = confirmed
            c["state"] = "confirmed" if confirmed else "observing"
            next_ct.append({
                "id": cid,
                "cx": c["cx"],
                "cy": c["cy"],
                "rx": c["rx"],
                "ry": c["ry"],
                "origCx": orig_cx,
                "origCy": orig_cy,
                "since": since,
                "lastSeen": now,
            })
            for vi in c["indices"]:
                out_idx = slow_out_indices[vi]
                if confirmed:
                    out_boxes[out_idx]["cluster"] = True
                    out_boxes[out_idx]["state"] = "gather"
                else:
                    out_boxes[out_idx]["state"] = "observe"
            clusters.append(c)

        # Keep briefly occluded clusters for <= 1.0s grace window
        for j, ct in enumerate(prev_ct):
            if j not in used_ct and now - ct["lastSeen"] <= 1.0:
                next_ct.append(ct)
        live_track_state["clusters"] = next_ct
        clusters.sort(key=lambda c: (not c["confirmed"], -c["dwellSec"], -c["count"]))

        effective = len(valid_pts)
        clustered_people = sum(c["count"] for c in clusters)
        staying_people = sum(1 for b in out_boxes if not b["wl"] and (b["state"] in ("gather", "observe") or b["stillSec"] >= 1.0))
        passing_people = max(0, effective - staying_people)
        confirmed_clusters = [c for c in clusters if c["confirmed"]]
        observing_clusters = [c for c in clusters if not c["confirmed"]]

        hist = live_track_state["eff_hist"]
        hist.append((now, effective))
        win = [(t, n) for t, n in hist if now - t <= 15.0]
        base_n = min((n for _, n in win[:3]), default=effective)
        surge_delta = effective - base_n
        surge_pct = round((surge_delta / max(1, base_n)) * 100.0, 1) if len(win) >= 3 else 0.0
        max_dwell = max((c["dwellSec"] for c in clusters), default=0.0)
        max_cluster_size = max((c["count"] for c in clusters), default=0)

        # Strict dual-threshold verdict: NEVER trigger on transient walking crowds
        has_confirmed_gathering = len(confirmed_clusters) > 0
        has_observing = (not has_confirmed_gathering) and (len(observing_clusters) > 0)
        has_surge = (
            len(win) >= 6
            and base_n >= 1
            and surge_delta >= max(6, min_people)
            and surge_pct >= 80.0
            and clustered_people >= min_people
            and max_dwell >= min(3.0, min_dwell_sec)
        )
        alert = bool(has_confirmed_gathering or has_surge)
        alert_kind = "异常聚集" if has_confirmed_gathering else ("人数突增" if has_surge else "")
        verdict_state = "alert" if alert else ("observing" if has_observing else "normal")
        td = topdown_grid(valid_pts, rows=6, cols=10)

        return {
            "people": len(people),
            "effective": effective,
            "stayingPeople": staying_people,
            "passingPeople": passing_people,
            "whitelisted": wl_count,
            "threshold": min_people,
            "minPeople": min_people,
            "minDwellSec": round(min_dwell_sec, 1),
            "alert": alert,
            "observing": has_observing,
            "verdictState": verdict_state,
            "alertKind": alert_kind,
            "confirmedClusters": len(confirmed_clusters),
            "observingClusters": len(observing_clusters),
            "maxDwellSec": round(max_dwell, 1),
            "maxClusterSize": max_cluster_size,
            "surgeDelta": surge_delta,
            "surgePct": surge_pct,
            "ms": ms,
            "boxes": out_boxes,
            "clusters": [{k: v for k, v in c.items() if k != "indices"} for c in clusters],
            "points": [[round(x, 4), round(y, 4)] for x, y in valid_pts],
            "topdown": td,
            "exclude": exclude_poly if use_wl else [],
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
            return {"error": "缺少抓拍画面"}, 400
        cam = payload.get("camera", "C3")
        label = str(payload.get("label", "镜头异常"))[:24]
        now_dt = datetime.now()
        ev = f"L05-CH-{now_dt.strftime('%H%M%S')}"
        fwd = forward_to_board(ev, "05", cam, now_dt.strftime("%Y-%m-%dT%H:%M:%S+08:00"), img_b64, alert_type="camera_health")
        rec = add_review(camera=cam, kind=f"镜头维护·{label}", effective=0, baseline=0, curve=[], image_b64=img_b64)
        return {"ok": True, "event": rec["event"], "forwarded": fwd}

    @app.post("/api/rtsp-frame")
    def rtsp_frame():
        payload = request.get_json(silent=True) or {}
        uri = str(payload.get("uri") or "").strip()
        min_people = int(payload.get("minPeople", payload.get("threshold", 5)))
        min_dwell_sec = float(payload.get("minDwellSec", 5.0))
        import re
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
        res = _analyze_rgb(
            cv.cvtColor(bgr, cv.COLOR_BGR2RGB),
            min_people=min_people,
            min_dwell_sec=min_dwell_sec,
        )
        res["jpeg"] = jpg_b64
        return res

    @app.post("/api/detect-frame")
    def detect_frame():
        """Real-time single-frame local inference called continuously while <video> plays."""
        f = request.files.get("frame")
        if not f:
            return {"error": "缺少视频帧"}, 400
        raw = f.read()
        arr = np.frombuffer(raw, np.uint8)
        bgr = cv.imdecode(arr, cv.IMREAD_COLOR)
        if bgr is None:
            return {"error": "无效帧图像"}, 400
        rgb = cv.cvtColor(bgr, cv.COLOR_BGR2RGB)
        min_people = int(request.form.get("minPeople") or request.form.get("threshold") or "5")
        min_dwell_sec = float(request.form.get("minDwellSec") or "5.0")
        reset_stream = request.form.get("reset", "0") == "1"
        vt_raw = request.form.get("videoTime")
        video_time = float(vt_raw) if vt_raw not in (None, "") else None
        return _analyze_rgb(
            rgb,
            min_people=min_people,
            min_dwell_sec=min_dwell_sec,
            reset_stream=reset_stream,
            video_time=video_time,
        )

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
            return {"error": "缺少实时抓拍画面"}, 400
        rec = add_review(
            camera=payload.get("camera", "C3"),
            kind=payload.get("kind", "异常聚集"),
            effective=int(payload.get("effective", 0)),
            baseline=int(payload.get("baseline", 0)),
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
        rec["logs"].append({"time": now, "action": "人工确认" if st == "confirmed" else "排除误报", "by": "值班席 A", "note": note})
        save_state()
        return {"ok": True, "item": rec}

    @app.get("/api/export/csv")
    def export_csv():
        buf = io.StringIO()
        buf.write("\ufeff")
        w = csv.writer(buf)
        w.writerow(["事件编号", "点位", "预警类型", "有效人数", "触发时间", "复核状态", "复核人", "备注"])
        st_map = {"pending": "待复核", "confirmed": "已确认", "dismissed": "已排除"}
        for r in reviews.values():
            w.writerow([r["event"], r["camera"], r["kind"], r["effective"], r["stamp"], st_map.get(r["state"], r["state"]), r["operator"], r["note"]])
        return Response(
            buf.getvalue(),
            mimetype="text/csv; charset=utf-8",
            headers={"Content-Disposition": "attachment; filename=gathering_alerts.csv"},
        )

    @app.post("/api/whitelists")
    def save_whitelist():
        payload = request.get_json(silent=True) or {}
        cam = payload.get("camera", "")
        if cam not in whitelists:
            return {"error": "无效点位"}, 400
        whitelists[cam]["label"] = str(payload.get("label", whitelists[cam]["label"]))[:28]
        whitelists[cam]["quietStart"] = str(payload.get("quietStart", ""))[:5]
        whitelists[cam]["quietEnd"] = str(payload.get("quietEnd", ""))[:5]
        if "enabled" in payload:
            whitelists[cam]["enabled"] = bool(payload["enabled"])
        save_state()
        return {"ok": True, "whitelist": whitelists[cam]}

    return app


if __name__ == "__main__":
    create().run(host="127.0.0.1", port=int(os.getenv("PORT", "3055")), threaded=True)
