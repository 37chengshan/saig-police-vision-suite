"""Order #08 Standalone Offline Server: Full-Face Covering & Oversized Parcel Prompt + Human Review Board.

100% local offline execution (no cloud APIs, no face recognition, no PII, no ethnic/religious/clothing-style labels).
Prompt is strictly OFF by default and requires explicit manual enable + active time window.
Uses 10.97 MB FP16 offline models (SSDLite320 7.0 MB + distilled MobileNetV3-Small 3.97 MB) and pushes to #10 board.
"""
from __future__ import annotations

import base64
import csv
import hashlib
import io
import json
import os
import re
import sqlite3
import tempfile
import threading
import time
import urllib.request
import zipfile
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import cv2 as cv
import numpy as np

from camera_health import StreamHealthMonitor, analyze_frame_health, analyze_sequence_health
from order08_mask_parcel import MODEL_DIR, analyze_frame_08, analyze_sequence_08, decode_still_rgb, is_time_in_window, load_mask08_models
from video_source import WebStreamManager, discover_onvif_cameras

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = BASE_DIR / "public"
DEMOS_DIR = BASE_DIR / "demos"
SCENES_DIR = PUBLIC_DIR / "scenes"
TZ_CN = timezone(timedelta(hours=8))

DEMOS = {
    "mask_parcel": {
        "file": "mask_parcel_demo.mp4",
        "label": "遮面与超大件",
        "license": "MS-COCO 2014 (CC-BY 4.0) & Wikimedia Commons (CC-BY)",
    },
    "normal": {
        "file": "normal_demo.mp4",
        "label": "日常通行干扰",
        "license": "AIRTLab Non-Violent Dataset (MIT / Academic Open)",
    },
    "lens_blur": {
        "file": "lens_blur_demo.mp4",
        "label": "镜头模糊脏污",
        "license": "真实镜头工况测试素材（模糊/脏污退化）",
    },
}

SITES = {"C1": "北入口广场", "C2": "步行街转角", "C3": "中心广场", "C4": "南出口通道"}
TRANSITIONS = {"pending": {"confirm": "confirmed", "falseAlarm": "falseAlarm"}, "confirmed": {"resolve": "resolved"}}


def now_ms() -> int:
    return int(time.time() * 1000)


def day_str(ms: int | None = None) -> str:
    return datetime.fromtimestamp((ms if ms is not None else now_ms()) / 1000.0, tz=TZ_CN).strftime("%Y-%m-%d")


def encode_preview_jpeg(rgb: np.ndarray, max_w: int = 720, quality: int = 84) -> bytes:
    h, w = rgb.shape[:2]
    if w > max_w:
        rgb = cv.resize(rgb, (max_w, max(1, int(h * max_w / w))), interpolation=cv.INTER_AREA)
    ok, buf = cv.imencode(".jpg", cv.cvtColor(rgb, cv.COLOR_RGB2BGR), [int(cv.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise ValueError("图像编码失败")
    return buf.tobytes()


def decode_video_frames(video_bytes: bytes, target_fps: float = 2.0, max_frames: int = 16) -> list[np.ndarray]:
    if not video_bytes or len(video_bytes) > 64 * 1024 * 1024:
        raise ValueError("视频文件需在 64MB 以内")
    with tempfile.NamedTemporaryFile(suffix=".mp4", delete=True) as tf:
        tf.write(video_bytes)
        tf.flush()
        cap = cv.VideoCapture(tf.name)
        if not cap.isOpened():
            raise ValueError("无法解析上传的视频文件")
        fps = float(cap.get(cv.CAP_PROP_FPS) or 2.0)
        if fps <= 0.1 or fps > 120.0:
            fps = 2.0
        step = max(1, int(round(fps / max(0.5, target_fps))))
        frames: list[np.ndarray] = []
        idx = 0
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            if idx % step == 0:
                frames.append(cv.cvtColor(bgr, cv.COLOR_BGR2RGB))
                if len(frames) >= max_frames:
                    break
            idx += 1
        cap.release()
    if not frames:
        raise ValueError("视频未解码出有效画面")
    return frames


class BoardStore:
    def __init__(self, db_path: Path):
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.conn = sqlite3.connect(str(db_path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        with self.lock:
            self.conn.executescript(
                """
                PRAGMA journal_mode=WAL;
                PRAGMA foreign_keys=ON;
                CREATE TABLE IF NOT EXISTS alerts(id TEXT PRIMARY KEY, source TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, state TEXT DEFAULT 'pending', version INTEGER DEFAULT 0);
                CREATE INDEX IF NOT EXISTS daily_idx ON alerts(source, at);
                CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, data BLOB NOT NULL);
                CREATE TABLE IF NOT EXISTS reviews(requestId TEXT PRIMARY KEY, id TEXT REFERENCES alerts(id), at INTEGER, actor TEXT, action TEXT, reason TEXT, before TEXT, after TEXT, version INTEGER, UNIQUE(id, version));
                """
            )
            self.conn.commit()

    def daily(self, date_s: str) -> dict:
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", date_s):
            date_s = day_str()
        dt0 = datetime.fromisoformat(f"{date_s}T00:00:00+08:00")
        t_from, t_to = int(dt0.timestamp() * 1000), int(dt0.timestamp() * 1000) + 86_400_000
        counts = {"pending": 0, "confirmed": 0, "falseAlarm": 0, "resolved": 0}
        points = {"C1": 0, "C2": 0, "C3": 0, "C4": 0}
        with self.lock:
            rows = self.conn.execute("SELECT * FROM alerts WHERE source='local' AND at>=? AND at<? ORDER BY at DESC, id", (t_from, t_to)).fetchall()
            act = self.conn.execute("SELECT count(*) AS n FROM reviews JOIN alerts USING(id) WHERE source='local' AND reviews.at>=? AND reviews.at<?", (t_from, t_to)).fetchone()
        out = []
        for r in rows:
            p = json.loads(r["payload"])
            st = r["state"] or "pending"
            counts[st] = counts.get(st, 0) + 1
            cam = p.get("cameraId", "C3")
            points[cam] = points.get(cam, 0) + 1
            out.append({**p, "state": st, "version": r["version"]})
        return {"date": date_s, "source": "local", "counts": counts, "actions": int(act["n"]) if act else 0, "points": points, "list": out, "generatedAt": now_ms()}

    def detail(self, event_id: str) -> dict | None:
        with self.lock:
            row = self.conn.execute("SELECT * FROM alerts WHERE id=?", (event_id,)).fetchone()
            if not row:
                return None
            revs = self.conn.execute("SELECT * FROM reviews WHERE id=? ORDER BY version", (event_id,)).fetchall()
        return {**json.loads(row["payload"]), "state": row["state"], "version": row["version"], "reviews": [dict(r) for r in revs]}

    def get_asset(self, asset_id: str) -> bytes | None:
        with self.lock:
            row = self.conn.execute("SELECT data FROM assets WHERE id=?", (asset_id,)).fetchone()
        return bytes(row["data"]) if row else None

    def export_csv(self, date_s: str) -> bytes:
        report = self.daily(date_s)
        st_cn = {"pending": "待复核", "confirmed": "已确认", "falseAlarm": "已排除误报", "resolved": "已处置"}
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["事件编号", "触发时间", "点位编号", "点位名称", "物体提示类型", "开启时段", "复核状态", "来源", "最新复核说明"])
        for item in report["list"]:
            det = self.detail(item["eventId"]) or {}
            revs = det.get("reviews") or []
            last_note = revs[-1].get("reason", "") if revs else ""
            cam = item.get("cameraId", "C3")
            writer.writerow([
                item.get("eventId", ""), item.get("capturedAt", ""), cam, SITES.get(cam, ""),
                item.get("kind", ""), item.get("window", "07:00–23:00"),
                st_cn.get(item.get("state", "pending"), item.get("state", "")),
                item.get("sourceLabel", ""), last_note,
            ])
        return ("\ufeff" + buf.getvalue()).encode("utf-8")

    def export_zip(self, event_id: str) -> bytes | None:
        det = self.detail(event_id)
        if not det:
            return None
        mem = io.BytesIO()
        with zipfile.ZipFile(mem, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            summary = {k: v for k, v in det.items() if k != "evidence"}
            zf.writestr("summary.json", json.dumps(summary, ensure_ascii=False, indent=2))
            for idx, ev in enumerate(det.get("evidence") or []):
                raw = self.get_asset(ev["assetId"])
                if raw:
                    zf.writestr(f"frames/frame_{idx:02d}.jpg", raw)
        return mem.getvalue()

    def ingest(self, body: dict) -> dict:
        event_id = str(body.get("eventId", ""))
        cam = str(body.get("cameraId", "C3"))
        cap = str(body.get("capturedAt", ""))
        raw = base64.b64decode(body.get("jpeg", ""))
        decode_still_rgb(raw)
        at_ms = int(datetime.fromisoformat(cap.replace("Z", "+00:00")).timestamp() * 1000)
        aid = hashlib.sha256(raw).hexdigest()
        ev_names = body.get("events") or ["遮挡物持续停留"]
        payload = {
            "schemaVersion": 1, "eventId": event_id, "orderId": "08", "cameraId": cam, "source": "local",
            "capturedAt": cap, "kind": "、".join(ev_names), "sourceLabel": str(body.get("sourceLabel", "本地离线分析")),
            "window": str(body.get("window", "07:00–23:00")),
            "evidence": [{"assetId": aid, "role": 0, "capturedAt": cap, "sha256": aid}],
        }
        with self.lock:
            if self.conn.execute("SELECT 1 FROM alerts WHERE id=?", (event_id,)).fetchone():
                return {"eventId": event_id, "duplicate": True}
            self.conn.execute("INSERT OR IGNORE INTO assets(id, data) VALUES(?, ?)", (aid, raw))
            self.conn.execute("INSERT INTO alerts(id, source, at, payload) VALUES(?, 'local', ?, ?)", (event_id, at_ms, json.dumps(payload, ensure_ascii=False)))
            self.conn.commit()
        return {"eventId": event_id}

    def review(self, event_id: str, body: dict, actor: str = "值班席 A") -> dict:
        action = str(body.get("action", ""))
        req_id = str(body.get("requestId", ""))
        expected_ver = int(body.get("expectedVersion", -1))
        reason = str(body.get("reason", "")).strip()
        if action not in ("confirm", "falseAlarm", "resolve"):
            raise ValueError("不支持的复核操作")
        if action != "confirm" and not reason:
            raise ValueError("请填写复核备注")
        with self.lock:
            row = self.conn.execute("SELECT * FROM alerts WHERE id=?", (event_id,)).fetchone()
            if not row:
                raise KeyError("找不到提示")
            state, ver = row["state"], int(row["version"])
            if ver != expected_ver:
                raise RuntimeError("记录已变更，请刷新")
            nxt = TRANSITIONS.get(state, {}).get(action)
            if not nxt:
                raise RuntimeError("当前状态不允许该操作")
            ver += 1
            self.conn.execute("INSERT INTO reviews VALUES(?,?,?,?,?,?,?,?,?)", (req_id, event_id, now_ms(), actor, action, reason, state, nxt, ver))
            self.conn.execute("UPDATE alerts SET state=?, version=? WHERE id=?", (nxt, ver, event_id))
            self.conn.commit()
            res = self.conn.execute("SELECT * FROM reviews WHERE requestId=?", (req_id,)).fetchone()
        return dict(res)


class Order08Server:
    def __init__(self, db_path: Path, model_dir: Path = MODEL_DIR):
        self.store = BoardStore(db_path)
        self.model_dir = model_dir
        self.board_push_url = os.environ.get("BOARD_PUSH_URL", "http://127.0.0.1:3047").rstrip("/")
        load_mask08_models(self.model_dir)
        self._health_lock = threading.Lock()
        self.health_monitor = StreamHealthMonitor(confirm_frames=2)
        self._stream_health = StreamHealthMonitor(confirm_frames=2)
        self.stream_mgr = WebStreamManager(self._analyze_stream_frame)

    def _analyze_stream_frame(self, rgb: np.ndarray, extra: dict) -> dict:
        en = bool(extra.get("enabled", True))
        start = str(extra.get("start", "07:00"))
        end = str(extra.get("end", "23:00"))
        check = str(extra.get("checkTime", "14:00"))
        res = analyze_frame_08(rgb, enabled=en, in_window=is_time_in_window(check, start, end), model_dir=self.model_dir)
        cam_h = self._stream_health.update(rgb)
        return {**res, "camera_health": cam_h, "health": cam_h}

    def _maybe_push_board10(self, payload: dict) -> bool:
        if not self.board_push_url:
            return False
        try:
            req = urllib.request.Request(
                f"{self.board_push_url}/api/alerts",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=3.0) as resp:
                return resp.status < 400
        except Exception:
            return False

    def run_real_sequence(self, rgb_frames: list[np.ndarray], camera_id: str, source_label: str, enabled: bool, start_hhmm: str, end_hhmm: str, check_hhmm: str) -> dict:
        if camera_id not in SITES:
            camera_id = "C3"
        analysis = analyze_sequence_08(rgb_frames, enabled=enabled, start_hhmm=start_hhmm, end_hhmm=end_hhmm, check_hhmm=check_hhmm, model_dir=self.model_dir)
        frame_b64s = [base64.b64encode(encode_preview_jpeg(f)).decode("ascii") for f in rgb_frames]
        cap_ts = datetime.now(tz=TZ_CN).isoformat(timespec="milliseconds")
        event_id = None
        pushed_board10 = False
        if analysis["prompt"]:
            event_id = f"L08-{int(time.time() * 1000) % 100000000:08d}"
            peak = analysis["peak_idx"]
            ing_payload = {
                "eventId": event_id, "orderId": "08", "cameraId": camera_id, "schemaVersion": 1, "source": "local",
                "capturedAt": cap_ts, "people": 1, "sourceLabel": source_label, "window": analysis["window"],
                "jpeg": frame_b64s[peak], "events": analysis["events"],
            }
            self.store.ingest(ing_payload)
            pushed_board10 = self._maybe_push_board10(ing_payload)
        cam_health = analyze_sequence_health(rgb_frames, fps=2.0, persist_sec=1.5)
        pushed_maint = False
        if cam_health.get("should_alert"):
            m_idx = int(cam_health.get("peak_idx", 0))
            maint_payload = {
                "eventId": f"L08-CH-{int(time.time() * 1000) % 100000000:08d}",
                "orderId": "08", "cameraId": camera_id, "schemaVersion": 1, "source": "local",
                "alertType": "camera_health", "category": "设备维护", "capturedAt": cap_ts, "people": 0,
                "sourceLabel": source_label, "jpeg": frame_b64s[m_idx],
                "events": [f"设备维护·{cam_health['label']}（{cam_health['action']}）"],
            }
            pushed_maint = self._maybe_push_board10(maint_payload)
        return {
            **analysis, "cameraId": camera_id, "cameraName": SITES[camera_id], "sourceLabel": source_label,
            "frames": [f"data:image/jpeg;base64,{b}" for b in frame_b64s],
            "eventId": event_id, "pushedBoard10": pushed_board10,
            "cameraHealth": {**cam_health, "pushedBoard10": pushed_maint},
        }

    def analyze_live_frame(self, body: dict) -> dict:
        raw = base64.b64decode(body.get("jpeg", ""))
        rgb = decode_still_rgb(raw)
        enabled = bool(body.get("enabled", False))
        start_s = str(body.get("start", "07:00"))
        end_s = str(body.get("end", "23:00"))
        check_s = str(body.get("checkTime", "14:00"))
        in_win = is_time_in_window(check_s, start_s, end_s)
        res = analyze_frame_08(rgb, enabled=enabled, in_window=in_win, model_dir=self.model_dir)
        with self._health_lock:
            if body.get("resetHealth"):
                self.health_monitor = StreamHealthMonitor(confirm_frames=2)
            cam_h = self.health_monitor.update(rgb)
        return {**res, "enabled": enabled, "inWindow": in_win, "camera_health": cam_h, "health": cam_h}

    def check_camera_health(self, body: dict) -> dict:
        raw = base64.b64decode(body.get("jpeg", ""))
        rgb = decode_still_rgb(raw)
        with self._health_lock:
            if body.get("reset"):
                self.health_monitor = StreamHealthMonitor(confirm_frames=2)
            if body.get("singleFrame"):
                return StreamHealthMonitor(confirm_frames=1).update(rgb)
            return self.health_monitor.update(rgb)

    def push_camera_health_board10(self, body: dict) -> dict:
        cam = str(body.get("cameraId", "C3"))
        if cam not in SITES:
            cam = "C3"
        raw = base64.b64decode(body.get("jpeg", ""))
        rgb = decode_still_rgb(raw)
        clean_jpg = encode_preview_jpeg(rgb, max_w=720, quality=84)
        label = str(body.get("label", "镜头画质异常")).strip() or "镜头画质异常"
        action = str(body.get("action", "建议现场擦拭或检修镜头")).strip() or "建议现场擦拭或检修镜头"
        eid = f"L08-CH-{int(time.time() * 1000) % 100000000:08d}"
        cap_ts = datetime.now(tz=TZ_CN).isoformat(timespec="milliseconds")
        payload = {
            "eventId": eid,
            "orderId": "08",
            "cameraId": cam,
            "schemaVersion": 1,
            "source": "local",
            "alertType": "camera_health",
            "category": "设备维护",
            "capturedAt": cap_ts,
            "people": 0,
            "sourceLabel": f"慧眼巡检·镜头健康({label})",
            "jpeg": base64.b64encode(clean_jpg).decode("ascii"),
            "events": [f"设备维护·{label}（{action}）"],
        }
        ok = self._maybe_push_board10(payload)
        return {"ok": ok, "eventId": eid, "pushedBoard10": ok, "alertType": "camera_health", "label": label, "action": action}

    def push_alert_to_board10(self, event_id: str) -> dict:
        det = self.store.detail(event_id)
        if not det:
            raise KeyError("找不到预警记录")
        ev = (det.get("evidence") or [{}])[0]
        raw = self.store.get_asset(ev.get("assetId", "")) if ev else None
        if not raw:
            raise ValueError("缺少抓拍图片")
        payload = {
            "eventId": det["eventId"], "orderId": "08", "cameraId": det.get("cameraId", "C3"),
            "schemaVersion": 1, "source": "local", "capturedAt": det["capturedAt"],
            "people": 1, "sourceLabel": det.get("sourceLabel", "慧眼巡检"),
            "window": det.get("window", "07:00–23:00"),
            "jpeg": base64.b64encode(raw).decode("ascii"), "events": [det.get("kind", "遮挡物持续停留")],
        }
        ok = self._maybe_push_board10(payload)
        return {"eventId": event_id, "pushedBoard10": ok}

    def analyze_video_request(self, body: dict) -> dict:
        raw = base64.b64decode(body.get("videoBase64", ""))
        frames = decode_video_frames(raw)
        return self.run_real_sequence(
            frames, str(body.get("cameraId", "C3")), f"视频分析 · {body.get('filename', '上传视频')}",
            bool(body.get("enabled", False)), str(body.get("start", "07:00")), str(body.get("end", "23:00")), str(body.get("checkTime", "14:00")),
        )

    def analyze_images_request(self, body: dict) -> dict:
        items = body.get("frames") or []
        if not isinstance(items, list) or not items:
            raise ValueError("请上传至少 1 张静态抓拍图")
        rgbs = [decode_still_rgb(base64.b64decode(b)) for b in items[:16]]
        return self.run_real_sequence(
            rgbs, str(body.get("cameraId", "C3")), str(body.get("sourceLabel", f"抓拍图片（{len(rgbs)} 张）")),
            bool(body.get("enabled", False)), str(body.get("start", "07:00")), str(body.get("end", "23:00")), str(body.get("checkTime", "14:00")),
        )


def make_handler(app_ctx: Order08Server):
    MIME = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg"}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            return

        def _send(self, code: int, body: bytes, ctype: str):
            self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store"); self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers(); self.wfile.write(body)

        def _json(self, code: int, obj):
            self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

        def _read_json(self) -> dict:
            length = int(self.headers.get("Content-Length", "0"))
            return json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}

        def do_GET(self):
            u = urlparse(self.path)
            path, qs = u.path, parse_qs(u.query)
            try:
                if path == "/api/health":
                    self._json(200, {"ok": True, "order": "08", "product": "慧眼巡检", "defaultEnabled": False, "offline": True})
                    return
                if path == "/api/config":
                    self._json(200, {"order": "08", "product": "慧眼巡检", "defaultEnabled": False})
                    return
                if path == "/api/onvif/discover":
                    self._json(200, {"cameras": discover_onvif_cameras(timeout=2.0)})
                    return
                if path == "/api/stream/latest":
                    self._json(200, app_ctx.stream_mgr.latest())
                    return
                if path == "/api/demos":
                    self._json(200, DEMOS)
                    return
                if path.startswith("/api/demo-video/"):
                    key = path[len("/api/demo-video/"):].strip("/")
                    info = DEMOS.get(key)
                    fp = (DEMOS_DIR / info["file"]).resolve() if info else None
                    if not fp or not fp.is_file():
                        self._json(404, {"error": "演示视频不存在"})
                        return
                    size = fp.stat().st_size
                    rng_h = self.headers.get("Range")
                    if rng_h and rng_h.startswith("bytes="):
                        parts = rng_h.replace("bytes=", "").split("-")
                        start = int(parts[0]) if parts[0] else 0
                        end = int(parts[1]) if len(parts) > 1 and parts[1] else size - 1
                        end = min(end, size - 1)
                        length = max(0, end - start + 1)
                        with fp.open("rb") as f:
                            f.seek(start)
                            chunk = f.read(length)
                        self.send_response(206)
                        self.send_header("Content-Type", "video/mp4")
                        self.send_header("Accept-Ranges", "bytes")
                        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                        self.send_header("Content-Length", str(len(chunk)))
                        self.send_header("Cache-Control", "no-store")
                        self.end_headers()
                        self.wfile.write(chunk)
                    else:
                        data = fp.read_bytes()
                        self.send_response(200)
                        self.send_header("Content-Type", "video/mp4")
                        self.send_header("Accept-Ranges", "bytes")
                        self.send_header("Content-Length", str(len(data)))
                        self.send_header("Cache-Control", "no-store")
                        self.end_headers()
                        self.wfile.write(data)
                    return
                if path == "/api/reports/export.csv":
                    dt = (qs.get("date") or [day_str()])[0] or day_str()
                    csv_bytes = app_ctx.store.export_csv(dt)
                    self.send_response(200)
                    self.send_header("Content-Type", "text/csv; charset=utf-8")
                    self.send_header("Content-Disposition", f'attachment; filename="mask-parcel-daily-{dt}.csv"')
                    self.send_header("Content-Length", str(len(csv_bytes)))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    self.wfile.write(csv_bytes)
                    return
                if path == "/api/reports/daily":
                    self._json(200, app_ctx.store.daily((qs.get("date") or [day_str()])[0] or day_str()))
                    return
                m_zip = re.match(r"^/api/alerts/([^/]+)/export\.zip$", path)
                if m_zip:
                    zdata = app_ctx.store.export_zip(m_zip.group(1))
                    if not zdata:
                        self._json(404, {"error": "找不到提示"})
                    else:
                        self.send_response(200)
                        self.send_header("Content-Type", "application/zip")
                        self.send_header("Content-Disposition", f'attachment; filename="{m_zip.group(1)}-evidence.zip"')
                        self.send_header("Content-Length", str(len(zdata)))
                        self.send_header("Cache-Control", "no-store")
                        self.end_headers()
                        self.wfile.write(zdata)
                    return
                if path.startswith("/api/alerts/"):
                    item = app_ctx.store.detail(path[len("/api/alerts/"):].strip("/"))
                    self._json(200 if item else 404, item or {"error": "找不到提示"})
                    return
                if path.startswith("/api/assets/"):
                    data = app_ctx.store.get_asset(path[len("/api/assets/"):].strip("/"))
                    if not data:
                        self._json(404, {"error": "证据缺失"})
                    else:
                        self._send(200, data, "image/png" if data[:8] == b"\x89PNG\r\n\x1a\n" else "image/jpeg")
                    return
                if path in ("/", "/studio", "/order-studio.html"):
                    path = "/index.html"
                fp = (PUBLIC_DIR / path.lstrip("/")).resolve()
                if not str(fp).startswith(str(PUBLIC_DIR.resolve())) or not fp.is_file():
                    self._json(404, {"error": "页面不存在"})
                    return
                self._send(200, fp.read_bytes(), MIME.get(fp.suffix.lower(), "application/octet-stream"))
            except Exception as exc:
                self._json(500, {"error": str(exc)})

        def do_POST(self):
            path = urlparse(self.path).path
            try:
                body = self._read_json()
                if path == "/api/detect-frame":
                    self._json(200, app_ctx.analyze_live_frame(body))
                elif path == "/api/stream/connect":
                    self._json(200, app_ctx.stream_mgr.connect(
                        source=str(body.get("source", "")),
                        fps=float(body.get("fps", 2.0)),
                        camera_id=str(body.get("cameraId", "C3")),
                        extra={
                            "enabled": bool(body.get("enabled", True)),
                            "start": str(body.get("start", "07:00")),
                            "end": str(body.get("end", "23:00")),
                            "checkTime": str(body.get("checkTime", "14:00")),
                        },
                    ))
                elif path == "/api/stream/disconnect":
                    self._json(200, app_ctx.stream_mgr.disconnect())
                elif path == "/api/camera-health":
                    self._json(200, app_ctx.check_camera_health(body))
                elif path == "/api/camera-health/push-board10":
                    self._json(200, app_ctx.push_camera_health_board10(body))
                elif path == "/api/analyze-video":
                    self._json(200, app_ctx.analyze_video_request(body))
                elif path == "/api/analyze-images":
                    self._json(200, app_ctx.analyze_images_request(body))
                elif path == "/api/alerts":
                    self._json(200, app_ctx.store.ingest(body))
                else:
                    m_push = re.match(r"^/api/alerts/([^/]+)/push-board10$", path)
                    if m_push:
                        self._json(200, app_ctx.push_alert_to_board10(m_push.group(1)))
                        return
                    m = re.match(r"^/api/alerts/([^/]+)/reviews$", path)
                    if m:
                        self._json(200, app_ctx.store.review(m.group(1), body))
                    else:
                        self._json(404, {"error": "接口不存在"})
            except ValueError as exc:
                self._json(400, {"error": str(exc)})
            except KeyError as exc:
                self._json(404, {"error": str(exc)})
            except RuntimeError as exc:
                self._json(409, {"error": str(exc)})
            except Exception as exc:
                self._json(500, {"error": str(exc)})

    return Handler


def main() -> None:
    port = int(os.environ.get("PORT", "4308"))
    data_dir = Path(os.environ.get("BOARD_DIR", str(BASE_DIR / "data")))
    ctx = Order08Server(data_dir / "board.sqlite", MODEL_DIR)
    srv = ThreadingHTTPServer(("127.0.0.1", port), make_handler(ctx))
    print(f"[Mask & Oversized Parcel] Offline server listening on http://127.0.0.1:{port}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
