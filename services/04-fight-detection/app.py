"""Order #04 Standalone Offline Server: Real Conflict Video/Image Detection + Human Review Board.

100% local offline execution (no cloud APIs, no face recognition, no PII).
Uses the frozen 15.91 MB FP16 S3D-Kinetics400 model (`models/conflict04/conflict04_model.safetensors`).
Starts in a clean blank workspace (zero pre-seeded fake records). Accepts any uploaded video
(.mp4/.mov/.webm) or image batch (.jpg/.png), runs real offline inference, computes motion boxes,
heatmap & warning timeline, saves a 11-frame evidence chain (-5..+5) into SQLite, pushes live to
the #10 review board, and exports real CSV logs & ZIP evidence bundles.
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
from PIL import Image, ImageOps

from camera_health import StreamHealthMonitor, analyze_frame_health, analyze_sequence_health
from order04_conflict import analyze_sequence_full, load_conflict_model, score_clip
from video_source import WebStreamManager, discover_onvif_cameras

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = BASE_DIR / "public"
DEMOS_DIR = BASE_DIR / "demos"
SCENES_DIR = PUBLIC_DIR / "scenes"
MODEL_DIR = BASE_DIR / "models" / "conflict04"
TZ_CN = timezone(timedelta(hours=8))

DEMOS = {
    "conflict": {
        "file": "conflict_demo.mp4",
        "label": "激烈冲突演示",
        "license": "AIRTLab Violent Flows Dataset (MIT / Academic Open)",
    },
    "normal": {
        "file": "normal_demo.mp4",
        "label": "日常街景干扰",
        "license": "AIRTLab Non-Violent Dataset (MIT / Academic Open)",
    },
    "lens_raindrops": {
        "file": "lens_raindrops_demo.mp4",
        "label": "镜头雨滴水渍",
        "license": "真实镜头工况测试素材（雨滴/水渍退化）",
    },
}

SITES = {"C1": "北入口广场", "C2": "步行街转角", "C3": "中心广场", "C4": "南出口通道"}
TRANSITIONS = {
    "pending": {"confirm": "confirmed", "falseAlarm": "falseAlarm"},
    "confirmed": {"resolve": "resolved"},
}


def now_ms() -> int:
    return int(time.time() * 1000)


def day_str(ms: int | None = None) -> str:
    dt = datetime.fromtimestamp((ms if ms is not None else now_ms()) / 1000.0, tz=TZ_CN)
    return dt.strftime("%Y-%m-%d")


def parse_iso_ms(text: str) -> int:
    if not isinstance(text, str) or not re.search(r"(?:Z|[+-]\d\d:\d\d)$", text):
        raise ValueError("时间格式需包含时区")
    dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    return int(dt.timestamp() * 1000)


def decode_clean_rgb(raw: bytes) -> np.ndarray:
    """Decode upright still JPEG/PNG while rejecting GPS EXIF metadata."""
    if not raw or len(raw) > 12 * 1024 * 1024:
        raise ValueError("请提供 12MB 以内的静态图片")
    if b"GPSLatitude" in raw or b"GPSLongitude" in raw:
        raise ValueError("请先移除图片中的 GPS 定位信息")
    with Image.open(io.BytesIO(raw), formats=["JPEG", "PNG"]) as im:
        if im.getexif().get(0x8825):
            raise ValueError("请先移除图片中的 GPS 定位信息")
        return np.array(ImageOps.exif_transpose(im).convert("RGB"))


def encode_preview_jpeg(rgb: np.ndarray, max_w: int = 720, quality: int = 84) -> bytes:
    h, w = rgb.shape[:2]
    if w > max_w:
        nh = max(1, int(h * max_w / w))
        rgb = cv.resize(rgb, (max_w, nh), interpolation=cv.INTER_AREA)
    ok, buf = cv.imencode(".jpg", cv.cvtColor(rgb, cv.COLOR_RGB2BGR), [int(cv.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise ValueError("图像编码失败")
    return buf.tobytes()


def decode_video_frames(video_bytes: bytes, target_fps: float = 4.0, max_frames: int = 28) -> tuple[list[np.ndarray], float]:
    """Decode an uploaded video file into RGB frames using OpenCV VideoCapture."""
    if not video_bytes or len(video_bytes) > 64 * 1024 * 1024:
        raise ValueError("视频文件需在 64MB 以内")
    with tempfile.NamedTemporaryFile(suffix=".mp4", delete=True) as tf:
        tf.write(video_bytes)
        tf.flush()
        cap = cv.VideoCapture(tf.name)
        if not cap.isOpened():
            raise ValueError("无法解析上传的视频文件，请使用常见 MP4 / MOV / WebM 格式")
        fps = float(cap.get(cv.CAP_PROP_FPS) or 4.0)
        if fps <= 0.1 or fps > 120.0:
            fps = 4.0
        total = int(cap.get(cv.CAP_PROP_FRAME_COUNT) or 0)
        step = max(1, int(round(fps / max(1.0, target_fps))))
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
        raise ValueError("视频未解码出有效画面帧")
    eff_fps = round(fps / step, 2)
    return frames, eff_fps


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
                CREATE TABLE IF NOT EXISTS alerts(
                    id TEXT PRIMARY KEY,
                    source TEXT NOT NULL,
                    at INTEGER NOT NULL,
                    payload TEXT NOT NULL,
                    state TEXT DEFAULT 'pending',
                    version INTEGER DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS daily_idx ON alerts(source, at);
                CREATE TABLE IF NOT EXISTS assets(
                    id TEXT PRIMARY KEY,
                    data BLOB NOT NULL
                );
                CREATE TABLE IF NOT EXISTS reviews(
                    requestId TEXT PRIMARY KEY,
                    id TEXT REFERENCES alerts(id),
                    at INTEGER,
                    actor TEXT,
                    action TEXT,
                    reason TEXT,
                    before TEXT,
                    after TEXT,
                    version INTEGER,
                    UNIQUE(id, version)
                );
                """
            )
            self.conn.commit()

    def daily(self, date_s: str, source: str = "local") -> dict:
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", date_s):
            date_s = day_str()
        if source not in ("local", "mock"):
            source = "local"
        dt0 = datetime.fromisoformat(f"{date_s}T00:00:00+08:00")
        t_from = int(dt0.timestamp() * 1000)
        t_to = t_from + 86_400_000
        counts = {"pending": 0, "confirmed": 0, "falseAlarm": 0, "resolved": 0}
        points = {"C1": 0, "C2": 0, "C3": 0, "C4": 0}
        types: dict[str, int] = {}
        with self.lock:
            rows = self.conn.execute(
                "SELECT * FROM alerts WHERE source=? AND at>=? AND at<? ORDER BY at DESC, id",
                (source, t_from, t_to),
            ).fetchall()
            act_row = self.conn.execute(
                "SELECT count(*) AS n FROM reviews JOIN alerts USING(id) WHERE source=? AND reviews.at>=? AND reviews.at<?",
                (source, t_from, t_to),
            ).fetchone()
        out_list = []
        for r in rows:
            p = json.loads(r["payload"])
            st = r["state"] or "pending"
            counts[st] = counts.get(st, 0) + 1
            cam = p.get("cameraId", "C3")
            points[cam] = points.get(cam, 0) + 1
            k = p.get("kind", "疑似肢体冲突")
            types[k] = types.get(k, 0) + 1
            out_list.append({**p, "state": st, "version": r["version"]})
        return {
            "date": date_s,
            "source": source,
            "counts": counts,
            "actions": int(act_row["n"]) if act_row else 0,
            "points": points,
            "types": types,
            "list": out_list,
            "screen": False,
            "generatedAt": now_ms(),
        }

    def detail(self, event_id: str) -> dict | None:
        with self.lock:
            row = self.conn.execute("SELECT * FROM alerts WHERE id=?", (event_id,)).fetchone()
            if not row:
                return None
            revs = self.conn.execute("SELECT * FROM reviews WHERE id=? ORDER BY version", (event_id,)).fetchall()
        payload = json.loads(row["payload"])
        return {
            **payload,
            "state": row["state"],
            "version": row["version"],
            "reviews": [dict(r) for r in revs],
        }

    def get_asset(self, asset_id: str) -> bytes | None:
        with self.lock:
            row = self.conn.execute("SELECT data FROM assets WHERE id=?", (asset_id,)).fetchone()
        return bytes(row["data"]) if row else None

    def export_csv(self, date_s: str, source: str = "local") -> bytes:
        report = self.daily(date_s, source)
        st_cn = {"pending": "待复核", "confirmed": "已确认", "falseAlarm": "已排除误报", "resolved": "已处置"}
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["事件编号", "触发时间", "点位编号", "点位名称", "提示类型", "风险评分", "证据帧数", "复核状态", "来源", "最新复核说明"])
        for item in report["list"]:
            det = self.detail(item["eventId"]) or {}
            revs = det.get("reviews") or []
            last_note = revs[-1].get("reason", "") if revs else ""
            cam = item.get("cameraId", "C3")
            writer.writerow([
                item.get("eventId", ""),
                item.get("capturedAt", ""),
                cam,
                SITES.get(cam, ""),
                item.get("kind", "疑似肢体冲突"),
                f"{float(item.get('score', 0.0)) * 100:.1f}%",
                len(item.get("evidence") or []),
                st_cn.get(item.get("state", "pending"), item.get("state", "")),
                item.get("sourceLabel", ""),
                last_note,
            ])
        return ("\ufeff" + buf.getvalue()).encode("utf-8")

    def export_zip(self, event_id: str) -> bytes | None:
        det = self.detail(event_id)
        if not det:
            return None
        mem = io.BytesIO()
        with zipfile.ZipFile(mem, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            summary = {k: v for k, v in det.items() if k != "evidence"}
            summary["evidenceCount"] = len(det.get("evidence") or [])
            zf.writestr("summary.json", json.dumps(summary, ensure_ascii=False, indent=2))
            for ev in det.get("evidence") or []:
                raw = self.get_asset(ev["assetId"])
                if not raw:
                    continue
                r = int(ev.get("role", 0))
                tag = "00_trigger" if r == 0 else (f"pre_{abs(r):02d}" if r < 0 else f"post_{r:02d}")
                zf.writestr(f"frames/{tag}.jpg", raw)
        return mem.getvalue()

    def ingest(self, body: dict) -> dict:
        event_id = str(body.get("eventId", ""))
        cam = str(body.get("cameraId", "C3"))
        cap = str(body.get("capturedAt", ""))
        raw = base64.b64decode(body.get("jpeg", ""))
        decode_clean_rgb(raw)
        at_ms = parse_iso_ms(cap)
        if not re.match(r"^L[\w-]{1,64}$", event_id) or cam not in SITES:
            raise ValueError("提示编号或点位不合法")
        aid = hashlib.sha256(raw).hexdigest()
        ev_names = body.get("events") or ["疑似肢体冲突"]
        payload = {
            "schemaVersion": 1,
            "eventId": event_id,
            "orderId": "04",
            "cameraId": cam,
            "source": "local",
            "capturedAt": cap,
            "kind": "、".join(ev_names),
            "score": float(body.get("score", 0.0)),
            "people": int(body.get("people", 2)),
            "sourceLabel": str(body.get("sourceLabel", "本地离线分析")),
            "evidence": [{"assetId": aid, "role": 0, "capturedAt": cap, "sha256": aid}],
        }
        with self.lock:
            prior = self.conn.execute("SELECT 1 FROM alerts WHERE id=?", (event_id,)).fetchone()
            if prior:
                return {"eventId": event_id, "duplicate": True}
            self.conn.execute("INSERT OR IGNORE INTO assets(id, data) VALUES(?, ?)", (aid, raw))
            self.conn.execute(
                "INSERT INTO alerts(id, source, at, payload) VALUES(?, 'local', ?, ?)",
                (event_id, at_ms, json.dumps(payload, ensure_ascii=False)),
            )
            self.conn.commit()
        return {"eventId": event_id}

    def append_evidence(self, event_id: str, body: dict) -> dict:
        role = int(body.get("role", 0))
        if role == 0 or abs(role) > 5:
            raise ValueError("证据序号需在 -5 到 +5 且不为 0")
        cap = str(body.get("capturedAt", ""))
        parse_iso_ms(cap)
        raw = base64.b64decode(body.get("jpeg", ""))
        decode_clean_rgb(raw)
        aid = hashlib.sha256(raw).hexdigest()
        with self.lock:
            row = self.conn.execute("SELECT payload FROM alerts WHERE id=?", (event_id,)).fetchone()
            if not row:
                raise KeyError("找不到提示")
            payload = json.loads(row["payload"])
            ev = payload.get("evidence", [])
            if any(a["role"] == role for a in ev):
                return {"count": len(ev), "duplicate": True}
            ev.append({"assetId": aid, "role": role, "capturedAt": cap, "sha256": aid})
            ev.sort(key=lambda a: a["role"])
            payload["evidence"] = ev
            self.conn.execute("INSERT OR IGNORE INTO assets(id, data) VALUES(?, ?)", (aid, raw))
            self.conn.execute("UPDATE alerts SET payload=? WHERE id=?", (json.dumps(payload, ensure_ascii=False), event_id))
            self.conn.commit()
        return {"count": len(ev)}

    def review(self, event_id: str, body: dict, actor: str = "值班席 A") -> dict:
        action = str(body.get("action", ""))
        req_id = str(body.get("requestId", ""))
        expected_ver = int(body.get("expectedVersion", -1))
        reason = str(body.get("reason", "")).strip()
        if not re.match(r"^[\w-]{8,80}$", req_id):
            raise ValueError("请求编号无效")
        if action not in ("confirm", "falseAlarm", "resolve", "confirmResolve", "reopen"):
            raise ValueError("不支持的复核操作")
        if action != "confirm" and not reason:
            raise ValueError("请填写复核备注或处置结果")
        with self.lock:
            prior = self.conn.execute("SELECT * FROM reviews WHERE requestId=?", (req_id,)).fetchone()
            if prior:
                return dict(prior)
            row = self.conn.execute("SELECT * FROM alerts WHERE id=?", (event_id,)).fetchone()
            if not row:
                raise KeyError("找不到提示")
            state, ver = row["state"], int(row["version"])
            if ver != expected_ver:
                raise RuntimeError("记录已变更，请刷新后重试")
            combined = action == "confirmResolve" and state == "pending"
            reopen = action == "reopen" and state in ("resolved", "falseAlarm")
            nxt = "resolved" if combined else ("pending" if reopen else TRANSITIONS.get(state, {}).get(action))
            if not nxt:
                raise RuntimeError("当前状态不允许该操作")
            ts = now_ms()
            if combined:
                ver += 1
                self.conn.execute(
                    "INSERT INTO reviews VALUES(?,?,?,?,?,?,?,?,?)",
                    (f"confirm:{req_id}", event_id, ts, actor, "confirm", "人工确认并处置", state, "confirmed", ver),
                )
                state = "confirmed"
            ver += 1
            self.conn.execute(
                "INSERT INTO reviews VALUES(?,?,?,?,?,?,?,?,?)",
                (req_id, event_id, ts, actor, "resolve" if combined else action, reason, state, nxt, ver),
            )
            self.conn.execute("UPDATE alerts SET state=?, version=? WHERE id=?", (nxt, ver, event_id))
            self.conn.commit()
            res = self.conn.execute("SELECT * FROM reviews WHERE requestId=?", (req_id,)).fetchone()
        return dict(res)


class Order04Server:
    def __init__(self, db_path: Path, model_dir: Path = MODEL_DIR):
        self.store = BoardStore(db_path)
        self.model_dir = model_dir
        self.board_push_url = os.environ.get("BOARD_PUSH_URL", "http://127.0.0.1:3047").rstrip("/")
        load_conflict_model(self.model_dir)
        self._stream_ring: list[np.ndarray] = []
        self._health_lock = threading.Lock()
        self.health_monitor = StreamHealthMonitor(confirm_frames=2)
        self._stream_health = StreamHealthMonitor(confirm_frames=2)
        self.stream_mgr = WebStreamManager(self._analyze_stream_frame)

    def _analyze_stream_frame(self, rgb: np.ndarray, _extra: dict) -> dict:
        self._stream_ring.append(rgb)
        if len(self._stream_ring) > 16:
            self._stream_ring = self._stream_ring[-16:]
        rgbs = self._stream_ring if len(self._stream_ring) >= 4 else [rgb] * 4
        analysis = analyze_sequence_full(rgbs, self.model_dir)
        cam_h = self._stream_health.update(rgb)
        last_idx = len(rgbs) - 1
        chosen = last_idx
        if analysis["boxes"] and not analysis["boxes"][last_idx]:
            for cand in range(last_idx - 1, max(-1, last_idx - 5), -1):
                if analysis["boxes"][cand]:
                    chosen = cand
                    break
        return {
            "score": analysis["score"],
            "threshold": analysis["threshold"],
            "prompt": analysis["prompt"],
            "ms": analysis["ms"],
            "boxes": analysis["boxes"][chosen] if analysis["boxes"] else [],
            "heat": analysis["heats"][chosen] if analysis["heats"] else [],
            "camera_health": cam_h,
            "health": cam_h,
        }

    def _maybe_push_board10(self, event_payload: dict, evidence_items: list[dict]) -> bool:
        if not self.board_push_url:
            return False
        try:
            req = urllib.request.Request(
                f"{self.board_push_url}/api/alerts",
                data=json.dumps(event_payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=3.0) as resp:
                if resp.status >= 400:
                    return False
            ev_id = event_payload["eventId"]
            for item in evidence_items:
                req2 = urllib.request.Request(
                    f"{self.board_push_url}/api/alerts/{ev_id}/evidence",
                    data=json.dumps(item).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                try:
                    with urllib.request.urlopen(req2, timeout=3.0):
                        pass
                except Exception:
                    pass
            return True
        except Exception:
            return False

    def run_real_sequence(self, rgb_frames: list[np.ndarray], camera_id: str, source_label: str, fps: float = 4.0) -> dict:
        if camera_id not in SITES:
            camera_id = "C3"
        analysis = analyze_sequence_full(rgb_frames, self.model_dir)
        frame_b64s = [base64.b64encode(encode_preview_jpeg(f)).decode("ascii") for f in rgb_frames]
        step_ms = int(round(1000.0 / max(1.0, fps)))
        base_ms = now_ms() - len(rgb_frames) * step_ms
        timestamps = [
            datetime.fromtimestamp((base_ms + i * step_ms) / 1000.0, tz=TZ_CN).isoformat(timespec="milliseconds")
            for i in range(len(rgb_frames))
        ]

        event_id = None
        pushed_board10 = False
        if analysis["prompt"]:
            event_id = f"L04-{int(time.time() * 1000) % 100000000:08d}"
            peak = analysis["peak_idx"]
            trig_b64 = frame_b64s[peak]
            trig_ts = timestamps[peak]
            ing_payload = {
                "eventId": event_id,
                "orderId": "04",
                "cameraId": camera_id,
                "schemaVersion": 1,
                "source": "local",
                "capturedAt": trig_ts,
                "score": analysis["score"],
                "people": max(2, len(analysis["boxes"][peak])),
                "sourceLabel": source_label,
                "jpeg": trig_b64,
                "events": ["疑似肢体冲突"],
            }
            self.store.ingest(ing_payload)
            extra_ev = []
            for item in analysis["evidence_window"]:
                role = item["role"]
                if role == 0:
                    continue
                fi = item["frame_idx"]
                ev_ts = datetime.fromtimestamp((base_ms + peak * step_ms + role * step_ms) / 1000.0, tz=TZ_CN).isoformat(timespec="milliseconds")
                ev_body = {"role": role, "capturedAt": ev_ts, "jpeg": frame_b64s[fi]}
                self.store.append_evidence(event_id, ev_body)
                extra_ev.append(ev_body)
            pushed_board10 = self._maybe_push_board10(ing_payload, extra_ev)

        cam_health = analyze_sequence_health(rgb_frames, fps=fps, persist_sec=1.5)
        pushed_maint = False
        if cam_health.get("should_alert"):
            m_idx = int(cam_health.get("peak_idx", 0))
            maint_payload = {
                "eventId": f"L04-CH-{int(time.time() * 1000) % 100000000:08d}",
                "orderId": "04",
                "cameraId": camera_id,
                "schemaVersion": 1,
                "source": "local",
                "alertType": "camera_health",
                "category": "设备维护",
                "capturedAt": timestamps[m_idx],
                "people": 0,
                "sourceLabel": source_label,
                "jpeg": frame_b64s[m_idx],
                "events": [f"设备维护·{cam_health['label']}（{cam_health['action']}）"],
            }
            pushed_maint = self._maybe_push_board10(maint_payload, [])

        return {
            **analysis,
            "cameraId": camera_id,
            "cameraName": SITES[camera_id],
            "sourceLabel": source_label,
            "fps": fps,
            "timestamps": timestamps,
            "frames": [f"data:image/jpeg;base64,{b}" for b in frame_b64s],
            "eventId": event_id,
            "pushedBoard10": pushed_board10,
            "cameraHealth": {**cam_health, "pushedBoard10": pushed_maint},
        }

    def analyze_live_window(self, body: dict) -> dict:
        items = body.get("frames") or []
        if not isinstance(items, list) or not items:
            raise ValueError("缺少视频帧")
        rgbs = [decode_clean_rgb(base64.b64decode(b)) for b in items[-16:]]
        analysis = analyze_sequence_full(rgbs, self.model_dir)
        with self._health_lock:
            if body.get("resetHealth"):
                self.health_monitor = StreamHealthMonitor(confirm_frames=2)
            cam_h = self.health_monitor.update(rgbs[-1])
        if cam_h.get("healthy") and len(rgbs) >= 4:
            seq_h = analyze_sequence_health(rgbs[-6:], fps=4.0, persist_sec=0.6)
            if seq_h.get("should_alert") and seq_h.get("primary_issue") != "frozen":
                cam_h = seq_h
        last_idx = len(rgbs) - 1
        # Avoid zero-diff frame when sampling interval (~180ms) lands on same frame of a 5fps clip
        chosen_idx = last_idx
        if analysis["boxes"] and not analysis["boxes"][last_idx]:
            # Pick nearest active frame in the 16-frame S3D window so alarm state ALWAYS shows its real motion region
            for cand in range(last_idx - 1, -1, -1):
                if analysis["boxes"][cand]:
                    chosen_idx = cand
                    break
        return {
            "score": analysis["score"],
            "threshold": analysis["threshold"],
            "prompt": analysis["prompt"],
            "ms": analysis["ms"],
            "frame_scores": analysis["frame_scores"],
            "boxes": analysis["boxes"][chosen_idx] if analysis["boxes"] else [],
            "heat": analysis["heats"][chosen_idx] if analysis["heats"] else [],
            "camera_health": cam_h,
            "health": cam_h,
        }

    def check_camera_health(self, body: dict) -> dict:
        raw = base64.b64decode(body.get("jpeg", ""))
        rgb = decode_clean_rgb(raw)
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
        rgb = decode_clean_rgb(raw)
        clean_jpg = encode_preview_jpeg(rgb, max_w=720, quality=84)
        label = str(body.get("label", "镜头画质异常")).strip() or "镜头画质异常"
        action = str(body.get("action", "建议现场擦拭或检修镜头")).strip() or "建议现场擦拭或检修镜头"
        eid = f"L04-CH-{int(time.time() * 1000) % 100000000:08d}"
        cap_ts = datetime.now(tz=TZ_CN).isoformat(timespec="milliseconds")
        payload = {
            "eventId": eid,
            "orderId": "04",
            "cameraId": cam,
            "schemaVersion": 1,
            "source": "local",
            "alertType": "camera_health",
            "category": "设备维护",
            "capturedAt": cap_ts,
            "people": 0,
            "sourceLabel": f"街区安盾·镜头健康({label})",
            "jpeg": base64.b64encode(clean_jpg).decode("ascii"),
            "events": [f"设备维护·{label}（{action}）"],
        }
        ok = self._maybe_push_board10(payload, [])
        return {"ok": ok, "eventId": eid, "pushedBoard10": ok, "alertType": "camera_health", "label": label, "action": action}

    def push_alert_to_board10(self, event_id: str) -> dict:
        det = self.store.detail(event_id)
        if not det:
            raise KeyError("找不到预警记录")
        ev_list = det.get("evidence") or []
        trig = next((a for a in ev_list if a.get("role") == 0), ev_list[0] if ev_list else None)
        if not trig:
            raise ValueError("缺少触发抓拍图")
        trig_raw = self.store.get_asset(trig["assetId"])
        ing_payload = {
            "eventId": det["eventId"], "orderId": "04", "cameraId": det.get("cameraId", "C3"),
            "schemaVersion": 1, "source": "local", "capturedAt": trig["capturedAt"],
            "score": det.get("score", 0.95), "people": det.get("people", 2),
            "sourceLabel": det.get("sourceLabel", "街区安盾"),
            "jpeg": base64.b64encode(trig_raw).decode("ascii"), "events": [det.get("kind", "疑似肢体冲突")],
        }
        extra = []
        for a in ev_list:
            if a.get("role") == 0:
                continue
            raw = self.store.get_asset(a["assetId"])
            if raw:
                extra.append({"role": a["role"], "capturedAt": a["capturedAt"], "jpeg": base64.b64encode(raw).decode("ascii")})
        ok = self._maybe_push_board10(ing_payload, extra)
        return {"eventId": event_id, "pushedBoard10": ok}

    def analyze_video_request(self, body: dict) -> dict:
        raw = base64.b64decode(body.get("videoBase64", ""))
        cam = str(body.get("cameraId", "C3"))
        name = str(body.get("filename", "上传视频"))
        frames, eff_fps = decode_video_frames(raw, target_fps=4.0, max_frames=28)
        return self.run_real_sequence(frames, cam, f"视频分析 · {name}", fps=eff_fps)

    def analyze_images_request(self, body: dict) -> dict:
        items = body.get("frames") or []
        if not isinstance(items, list) or not items:
            raise ValueError("请上传至少 1 张静态抓拍图")
        cam = str(body.get("cameraId", "C3"))
        name = str(body.get("sourceLabel", f"批量图片（{len(items)} 张）"))
        rgbs = [decode_clean_rgb(base64.b64decode(b)) for b in items[:32]]
        return self.run_real_sequence(rgbs, cam, name, fps=4.0)

    def analyze_clip_compat(self, body: dict) -> dict:
        items = body.get("frames") or []
        rgbs = [decode_clean_rgb(base64.b64decode(b)) for b in items[:32]]
        res = score_clip(rgbs, self.model_dir, tta=True)
        return {
            "orderId": "04",
            "score": res["score"],
            "threshold": res["threshold"],
            "prompt": res["prompt"],
            "events": ["疑似肢体冲突"] if res["prompt"] else [],
            "ms": res["ms"],
            "frameCount": len(rgbs),
            "arch": res["arch"],
        }


def make_handler(app_ctx: Order04Server):
    MIME = {
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".png": "image/png",
        ".jpg": "image/jpeg",
    }

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            return

        def _send(self, code: int, body: bytes, ctype: str):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, code: int, obj: dict | list):
            self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

        def _read_json(self) -> dict:
            length = int(self.headers.get("Content-Length", "0"))
            if length > 90 * 1024 * 1024:
                raise ValueError("上传内容超过 90MB 上限")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def do_GET(self):
            u = urlparse(self.path)
            path = u.path
            qs = parse_qs(u.query)
            try:
                if path == "/api/health":
                    self._json(200, {"ok": True, "order": "04", "product": "街区安盾", "model": "s3d_kinetics400_fp16", "size_mb": 15.91, "offline": True})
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
                    src = (qs.get("source") or ["local"])[0] or "local"
                    csv_bytes = app_ctx.store.export_csv(dt, src)
                    self.send_response(200)
                    self.send_header("Content-Type", "text/csv; charset=utf-8")
                    self.send_header("Content-Disposition", f'attachment; filename="conflict-daily-{dt}.csv"')
                    self.send_header("Content-Length", str(len(csv_bytes)))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    self.wfile.write(csv_bytes)
                    return
                if path == "/api/reports/daily":
                    dt = (qs.get("date") or [day_str()])[0] or day_str()
                    src = (qs.get("source") or ["local"])[0] or "local"
                    self._json(200, app_ctx.store.daily(dt, src))
                    return
                if path == "/api/alerts":
                    dt = (qs.get("date") or [day_str()])[0] or day_str()
                    src = (qs.get("source") or ["local"])[0] or "local"
                    self._json(200, app_ctx.store.daily(dt, src)["list"])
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
                    ev_id = path[len("/api/alerts/"):].strip("/")
                    item = app_ctx.store.detail(ev_id)
                    if not item:
                        self._json(404, {"error": "找不到提示"})
                    else:
                        self._json(200, item)
                    return
                if path.startswith("/api/assets/"):
                    aid = path[len("/api/assets/"):].strip("/")
                    data = app_ctx.store.get_asset(aid)
                    if not data:
                        self._json(404, {"error": "证据缺失"})
                    else:
                        ct = "image/png" if data[:8] == b"\x89PNG\r\n\x1a\n" else "image/jpeg"
                        self._send(200, data, ct)
                    return
                if path in ("/", "/studio", "/order-studio.html"):
                    path = "/index.html"
                rel = path.lstrip("/")
                fp = (PUBLIC_DIR / rel).resolve()
                if not str(fp).startswith(str(PUBLIC_DIR.resolve())) or not fp.is_file():
                    self._json(404, {"error": "页面不存在"})
                    return
                self._send(200, fp.read_bytes(), MIME.get(fp.suffix.lower(), "application/octet-stream"))
            except Exception as exc:
                self._json(500, {"error": str(exc)})

        def do_POST(self):
            u = urlparse(self.path)
            path = u.path
            try:
                body = self._read_json()
                if path == "/api/detect-frame":
                    self._json(200, app_ctx.analyze_live_window(body))
                    return
                if path == "/api/stream/connect":
                    app_ctx._stream_ring = []
                    self._json(200, app_ctx.stream_mgr.connect(
                        source=str(body.get("source", "")),
                        fps=float(body.get("fps", 3.0)),
                        camera_id=str(body.get("cameraId", "C3")),
                    ))
                    return
                if path == "/api/stream/disconnect":
                    app_ctx._stream_ring = []
                    self._json(200, app_ctx.stream_mgr.disconnect())
                    return
                if path == "/api/camera-health":
                    self._json(200, app_ctx.check_camera_health(body))
                    return
                if path == "/api/camera-health/push-board10":
                    self._json(200, app_ctx.push_camera_health_board10(body))
                    return
                if path == "/api/analyze-video":
                    self._json(200, app_ctx.analyze_video_request(body))
                    return
                m_push = re.match(r"^/api/alerts/([^/]+)/push-board10$", path)
                if m_push:
                    self._json(200, app_ctx.push_alert_to_board10(m_push.group(1)))
                    return
                if path == "/api/analyze-images":
                    self._json(200, app_ctx.analyze_images_request(body))
                    return
                if path == "/api/analyze-clip":
                    self._json(200, app_ctx.analyze_clip_compat(body))
                    return
                if path == "/api/alerts":
                    self._json(200, app_ctx.store.ingest(body))
                    return
                m_ev = re.match(r"^/api/alerts/([^/]+)/evidence$", path)
                if m_ev:
                    self._json(200, app_ctx.store.append_evidence(m_ev.group(1), body))
                    return
                m_rev = re.match(r"^/api/alerts/([^/]+)/reviews$", path)
                if m_rev:
                    self._json(200, app_ctx.store.review(m_rev.group(1), body))
                    return
                self._json(404, {"error": "接口不存在"})
            except KeyError as exc:
                self._json(404, {"error": str(exc)})
            except RuntimeError as exc:
                self._json(409, {"error": str(exc)})
            except ValueError as exc:
                self._json(400, {"error": str(exc)})
            except Exception as exc:
                self._json(500, {"error": str(exc)})

    return Handler


def main() -> None:
    port = int(os.environ.get("PORT", "4304"))
    data_dir = Path(os.environ.get("BOARD_DIR", str(BASE_DIR / "data")))
    ctx = Order04Server(data_dir / "board.sqlite", MODEL_DIR)
    srv = ThreadingHTTPServer(("127.0.0.1", port), make_handler(ctx))
    print(f"[Conflict Detection] Offline server listening on http://127.0.0.1:{port}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
