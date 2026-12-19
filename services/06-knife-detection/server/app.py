"""#06 管制刀具类物品识别本地离线服务（端口 3046，兼容 INTERFACE.md 与 #10 统一预警看板）。"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import socket
import struct
import subprocess
import sys
import threading
import time
from contextlib import asynccontextmanager
from io import BytesIO
from pathlib import Path
from typing import Any

import torch
from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from engine.board_bridge import DEFAULT_BOARD_URL, submit_to_alert_board
from engine.camera_health import StreamHealthMonitor, analyze_frame_health, analyze_sequence_health
from engine.detector import _box_iou
from engine.fp_guard import KnifeAdvisoryDetectorV2 as KnifeAdvisoryDetector
from engine.zoom_crop import render_zoom_crop, to_base64_jpeg

WEB_DIR = ROOT / "web"
DATASETS = Path(os.environ.get("SAIG_DATASETS", str(ROOT / "datasets")))

_DETECTOR: KnifeAdvisoryDetector | None = None
_INIT_LOCK = threading.Lock()
_INFER_LOCK = threading.Lock()
_STARTED_AT = time.time()
_INFER_COUNT = 0
_LAST_ELAPSED_MS = 0.0
_INFER_BUSY = False

# 小米手机 USB 有线双流共享态（25 FPS 二进制视频流 + 10+ FPS 后台异步稳框跟踪数据流）
USB_TCP_PORT = int(os.getenv("USB_TCP_PORT", "3049"))
_STREAM_LOCK = threading.Lock()
_VIDEO_COND = threading.Condition(_STREAM_LOCK)
_EVENT_COND = threading.Condition(_STREAM_LOCK)
_INFER_WAKE = threading.Event()
_BG_WORKER_STARTED = False
_TCP_SERVER_STARTED = False
_STREAM_STATE: dict[str, Any] = {
    "video_seq": 0,
    "infer_seq": 0,
    "last_video_ts": 0.0,
    "last_infer_ts": 0.0,
    "video_fps": 0.0,
    "infer_fps": 0.0,
    "video_ts_window": [],
    "infer_ts_window": [],
    "device_name": "",
    "camera_id": "USB-MI",
    "threshold": 0.55,
    "raw_jpeg_bytes": b"",
    "overview_jpeg_bytes": b"",
    "last_result": None,
    "latest_event": None,
}


class _StreamTracker:
    """视频流双阈值滞后稳框跟踪器：快速锁定 + 低阈值防丢跟踪 + EMA 平滑 + 550ms 瞬时记忆。"""

    def __init__(self) -> None:
        self.tracks: list[dict[str, Any]] = []
        self.next_id = 1

    @staticmethod
    def _center_dist(a: list[float], b: list[float]) -> float:
        ax, ay = (a[0] + a[2]) * 0.5, (a[1] + a[3]) * 0.5
        bx, by = (b[0] + b[2]) * 0.5, (b[1] + b[3]) * 0.5
        return ((ax - bx) ** 2 + (ay - by) ** 2) ** 0.5

    def update(self, candidates: list[dict[str, Any]], now: float, confirm_th: float = 0.55) -> list[dict[str, Any]]:
        keep_th = max(0.28, confirm_th - 0.22)
        pair_th = max(0.36, confirm_th - 0.11)
        hold_sec = 0.55

        used_cand: set[int] = set()
        next_tracks: list[dict[str, Any]] = []

        # 1) 优先匹配已有跟踪目标（低保持阈值 keep_th，防止晃动掉分导致丢框）
        for tr in self.tracks:
            best_i = -1
            best_cost = 999.0
            for i, c in enumerate(candidates):
                if i in used_cand or c["score"] < keep_th:
                    continue
                iou = _box_iou(tr["box"], c["box"])
                dist = self._center_dist(tr["box"], c["box"])
                if iou >= 0.10 or dist <= 0.24:
                    cost = dist - iou * 0.5
                    if cost < best_cost:
                        best_cost = cost
                        best_i = i
            if best_i >= 0:
                used_cand.add(best_i)
                c = candidates[best_i]
                alpha = 0.68
                smooth_box = [
                    round(alpha * c["box"][k] + (1.0 - alpha) * tr["box"][k], 4)
                    for k in range(4)
                ]
                tr["box"] = smooth_box
                tr["score"] = round(max(c["score"], 0.72 * c["score"] + 0.28 * tr["score"]), 4)
                tr["hits"] += 1
                tr["last_seen"] = now
                tr["stale"] = False
                if c["score"] >= confirm_th or (tr["hits"] >= 2 and c["score"] >= pair_th):
                    tr["confirmed"] = True
                next_tracks.append(tr)
            elif tr["confirmed"] and (now - tr["last_seen"] <= hold_sec):
                # 瞬时遮挡/手抖记忆：550ms 内保留稳框，不闪烁消失
                tr["stale"] = True
                next_tracks.append(tr)

        # 2) 未匹配的高分候选建立新轨迹
        for i, c in enumerate(candidates):
            if i in used_cand or c["score"] < pair_th:
                continue
            confirmed = c["score"] >= confirm_th
            next_tracks.append({
                "id": self.next_id,
                "box": c["box"],
                "score": c["score"],
                "label_zh": c["label_zh"],
                "hits": 1,
                "confirmed": confirmed,
                "stale": False,
                "last_seen": now,
            })
            self.next_id += 1

        self.tracks = next_tracks
        confirmed_out = [
            {
                "track_id": t["id"],
                "box": t["box"],
                "score": t["score"],
                "label_zh": t["label_zh"],
                "stale": t["stale"],
            }
            for t in self.tracks
            if t["confirmed"]
        ]
        confirmed_out.sort(key=lambda x: x["score"], reverse=True)
        return confirmed_out


_STREAM_TRACKER = _StreamTracker()


def _ingest_video_frame(raw: bytes, device_name: str, camera_id: str, threshold: float | None) -> dict[str, Any]:
    """零阻塞写入最新视频帧，立刻唤醒所有视频观众与后台异步识别线程。"""
    _ensure_bg_worker()
    now = time.time()
    with _VIDEO_COND:
        _STREAM_STATE["video_seq"] += 1
        _STREAM_STATE["last_video_ts"] = now
        win = [t for t in _STREAM_STATE["video_ts_window"] if now - t <= 2.0]
        win.append(now)
        _STREAM_STATE["video_ts_window"] = win
        span = max(0.15, win[-1] - win[0]) if len(win) > 1 else 1.0
        vfps = round((len(win) - 1) / span, 1) if len(win) > 1 else 1.0
        _STREAM_STATE["video_fps"] = vfps
        if device_name:
            _STREAM_STATE["device_name"] = device_name
        if camera_id:
            _STREAM_STATE["camera_id"] = camera_id
        if threshold is not None:
            _STREAM_STATE["threshold"] = float(threshold)
        _STREAM_STATE["raw_jpeg_bytes"] = raw
        seq = _STREAM_STATE["video_seq"]
        ifps = _STREAM_STATE["infer_fps"]
        ev = _STREAM_STATE["latest_event"]
        _VIDEO_COND.notify_all()

    _INFER_WAKE.set()
    return {
        "ok": True,
        "seq": seq,
        "fps": vfps,
        "infer_fps": ifps,
        "triggered": bool(ev and ev.get("triggered")),
        "max_score": float(ev.get("max_score", 0.0)) if ev else 0.0,
        "elapsed_ms": float(ev.get("elapsed_ms", 0.0)) if ev else 0.0,
        "detections": ev.get("detections", []) if ev else [],
        "excluded_long_objects": ev.get("excluded_long_objects", []) if ev else [],
    }


def _usb_tcp_client_loop(conn: socket.socket) -> None:
    """持久 USB TCP 二进制推流协议：[4B jpeg_len][jpeg bytes] -> [4B json_len][json bytes]。"""
    conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    conn.settimeout(10.0)
    try:
        while True:
            hdr = b""
            while len(hdr) < 4:
                chunk = conn.recv(4 - len(hdr))
                if not chunk:
                    return
                hdr += chunk
            frame_len = struct.unpack("!I", hdr)[0]
            if frame_len == 0 or frame_len > 6 * 1024 * 1024:
                return
            buf = bytearray(frame_len)
            view = memoryview(buf)
            got = 0
            while got < frame_len:
                n = conn.recv_into(view[got:], frame_len - got)
                if n <= 0:
                    return
                got += n
            ack = _ingest_video_frame(bytes(buf), "Xiaomi USB 高速通道", "USB-MI", None)
            ack_bytes = json.dumps(ack, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            conn.sendall(struct.pack("!I", len(ack_bytes)) + ack_bytes)
    except Exception:
        pass
    finally:
        try:
            conn.close()
        except Exception:
            pass


def _usb_tcp_server_loop() -> None:
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("0.0.0.0", USB_TCP_PORT))
    srv.listen(8)
    while True:
        try:
            conn, _addr = srv.accept()
            threading.Thread(target=_usb_tcp_client_loop, args=(conn,), daemon=True).start()
        except Exception:
            time.sleep(0.1)


def _eval_bytes_health(raw: bytes) -> dict[str, Any]:
    import numpy as np
    try:
        rgb = np.asarray(Image.open(BytesIO(raw)).convert("RGB"))
        return analyze_sequence_health([rgb], fps=2.0, persist_sec=0.0)
    except Exception:
        return {"status": "normal", "healthy": True, "label": "画面正常", "action": "", "severity": "ok", "should_alert": False, "metrics": {}}


def _bg_stream_infer_loop() -> None:
    """独立后台高速 fp16 识别 + 稳框跟踪 + 实时镜头遮挡/异常监测线程。"""
    import numpy as np
    global _INFER_BUSY
    last_processed_seq = -1
    health_mon = StreamHealthMonitor(confirm_frames=2)
    while True:
        _INFER_WAKE.wait(timeout=0.5)
        _INFER_WAKE.clear()
        while True:
            with _STREAM_LOCK:
                vseq = _STREAM_STATE["video_seq"]
                raw = _STREAM_STATE["raw_jpeg_bytes"]
                th = _STREAM_STATE["threshold"] or 0.55
                cam = _STREAM_STATE["camera_id"]
                dev = _STREAM_STATE["device_name"]
            if not raw or vseq == last_processed_seq:
                break
            last_processed_seq = vseq
            try:
                img = Image.open(BytesIO(raw)).convert("RGB")
                cam_health = health_mon.update(np.asarray(img))
                det = get_detector()
                with _INFER_LOCK:
                    _INFER_BUSY = True
                    try:
                        fast = det.detect_stream_fast(img, min_knife_score=0.28)
                    finally:
                        _INFER_BUSY = False

                now = time.time()
                tracked = _STREAM_TRACKER.update(fast["knives"], now, confirm_th=float(th))
                triggered = len(tracked) > 0
                max_score = max((d["score"] for d in tracked), default=0.0)
                _record_infer(fast["elapsed_ms"])

                zoom_b64 = ""
                if triggered:
                    try:
                        zb, _ = render_zoom_crop(img, tracked[0]["box"], tracked[0]["score"])
                        zoom_b64 = to_base64_jpeg(zb)
                    except Exception:
                        pass

                with _EVENT_COND:
                    _STREAM_STATE["infer_seq"] += 1
                    _STREAM_STATE["last_infer_ts"] = now
                    iwin = [t for t in _STREAM_STATE["infer_ts_window"] if now - t <= 3.0]
                    iwin.append(now)
                    _STREAM_STATE["infer_ts_window"] = iwin
                    ispan = max(0.2, iwin[-1] - iwin[0]) if len(iwin) > 1 else 1.0
                    ifps = round((len(iwin) - 1) / ispan, 1) if len(iwin) > 1 else 1.0
                    _STREAM_STATE["infer_fps"] = ifps
                    _STREAM_STATE["last_result"] = {
                        "triggered": triggered,
                        "max_score": max_score,
                        "detections": [{**d, "zoom_crop_jpeg": zoom_b64 if i == 0 else ""} for i, d in enumerate(tracked)],
                        "excluded_long_objects": fast["excluded_long_objects"],
                        "clean_jpeg": base64.b64encode(raw).decode("ascii"),
                        "camera_health": cam_health,
                    }
                    _STREAM_STATE["latest_event"] = {
                        "type": "inference",
                        "ts": round(now, 3),
                        "video_seq": vseq,
                        "infer_seq": _STREAM_STATE["infer_seq"],
                        "video_fps": _STREAM_STATE["video_fps"],
                        "infer_fps": ifps,
                        "device_name": dev or "Xiaomi USB",
                        "camera_id": cam,
                        "triggered": triggered,
                        "max_score": round(max_score, 4),
                        "elapsed_ms": fast["elapsed_ms"],
                        "threshold": float(th),
                        "detections": tracked,
                        "excluded_long_objects": fast["excluded_long_objects"][:4],
                        "top_zoom_jpeg": zoom_b64,
                        "camera_health": cam_health,
                    }
                    _EVENT_COND.notify_all()
            except Exception:
                time.sleep(0.05)


def _ensure_bg_worker() -> None:
    global _BG_WORKER_STARTED, _TCP_SERVER_STARTED
    if not _BG_WORKER_STARTED:
        _BG_WORKER_STARTED = True
        threading.Thread(target=_bg_stream_infer_loop, name="usb-bg-infer", daemon=True).start()
    if not _TCP_SERVER_STARTED:
        _TCP_SERVER_STARTED = True
        threading.Thread(target=_usb_tcp_server_loop, name="usb-tcp-3048", daemon=True).start()


def _record_infer(elapsed_ms: float) -> None:
    global _INFER_COUNT, _LAST_ELAPSED_MS
    _INFER_COUNT += 1
    _LAST_ELAPSED_MS = float(elapsed_ms or 0.0)


def _read_system_memory() -> dict[str, Any]:
    """纯本地读取当前推理进程常驻内存、Apple MPS 显存与主机内存占用（无任何外部调用）。"""
    pid = os.getpid()
    rss_mb = 0.0
    try:
        out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True, timeout=1.0).strip()
        if out:
            rss_mb = round(int(out) / 1024.0, 1)
    except Exception:
        pass

    host_total_gb = 0.0
    host_used_pct = 0.0
    try:
        mem_bytes = int(subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=1.0).strip())
        host_total_gb = round(mem_bytes / (1024.0 ** 3), 1)
        vm_out = subprocess.check_output(["vm_stat"], text=True, timeout=1.0)
        page_size = 16384
        pages: dict[str, int] = {}
        for line in vm_out.splitlines():
            if "page size of" in line:
                for tok in line.split():
                    if tok.isdigit():
                        page_size = int(tok)
                        break
            elif ":" in line:
                k, v = line.split(":", 1)
                v_clean = v.strip().rstrip(".")
                if v_clean.isdigit():
                    pages[k.strip()] = int(v_clean)
        active = pages.get("Pages active", 0)
        wired = pages.get("Pages wired down", 0)
        compressed = pages.get("Pages occupied by compressor", 0)
        used_bytes = (active + wired + compressed) * page_size
        if mem_bytes > 0 and used_bytes > 0:
            host_used_pct = round(min(99.0, (used_bytes / mem_bytes) * 100.0), 1)
    except Exception:
        pass

    mps_alloc_mb = 0.0
    mps_driver_mb = 0.0
    if torch.backends.mps.is_available():
        try:
            mps_alloc_mb = round(torch.mps.current_allocated_memory() / (1024.0 ** 2), 1)
            mps_driver_mb = round(torch.mps.driver_allocated_memory() / (1024.0 ** 2), 1)
        except Exception:
            pass

    active_dir = _DETECTOR.model_dir if _DETECTOR is not None else (
        ROOT / "models" / "dfine_nano_knife"
        if (ROOT / "models" / "dfine_nano_knife" / "model.safetensors").exists()
        else ROOT / "models" / "rtdetr_knife"
    )
    weights_bytes = 0
    for cand in [active_dir / "model.safetensors", active_dir / "knife_crop_verifier.pt", ROOT / "models" / "knife_crop_verifier.pt"]:
        if cand.exists():
            weights_bytes += cand.stat().st_size
            if cand.name == "knife_crop_verifier.pt":
                break
    weights_mb = round(weights_bytes / (1024.0 ** 2), 1)

    return {
        "pid": pid,
        "process_rss_mb": rss_mb,
        "mps_allocated_mb": mps_alloc_mb,
        "mps_driver_mb": mps_driver_mb,
        "model_weights_mb": weights_mb,
        "host_total_gb": host_total_gb,
        "host_used_pct": host_used_pct,
    }


def get_detector() -> KnifeAdvisoryDetector:
    global _DETECTOR
    if _DETECTOR is None:
        with _INIT_LOCK:
            if _DETECTOR is None:
                _DETECTOR = KnifeAdvisoryDetector()
    return _DETECTOR


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # 启动阶段单线程完成模型加载与完整管线预热（含 JPEG 解码与缩放渲染），消除首帧冷启动高延迟
    det = get_detector()
    try:
        from io import BytesIO
        from PIL import Image
        buf = BytesIO()
        Image.new("RGB", (640, 480), (140, 145, 152)).save(buf, format="JPEG", quality=80)
        raw = buf.getvalue()
        with _INFER_LOCK:
            for _ in range(2):
                det.detect_bytes(raw)
    except Exception:
        pass
    _ensure_bg_worker()
    yield


app = FastAPI(title="平安街区 · 管制刀具类物品识别提示 (#06)", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class AnalyzeReq(BaseModel):
    data: str  # Base64 JPEG/PNG（无 data URL 前缀）
    cameraId: str = "C2"
    threshold: float | None = None


class BoardSubmitReq(BaseModel):
    jpeg_base64: str
    cameraId: str = "C2"
    capturedAt: str | None = None
    eventId: str | None = None
    boardUrl: str = DEFAULT_BOARD_URL


class EdgeCaptureReq(BaseModel):
    sourceType: str = "usb"  # usb | rtsp | mock_edge
    sourceUri: str = "0"
    cameraId: str = "E1"
    threshold: float | None = None


def _is_private_lan_uri(uri: str) -> bool:
    import ipaddress
    from urllib.parse import urlparse
    parsed = urlparse(uri)
    if parsed.scheme not in ("rtsp", "http", "https"):
        return False
    host = parsed.hostname or ""
    if host in ("localhost", "127.0.0.1"):
        return True
    try:
        ip = ipaddress.ip_address(host)
        return ip.is_private or ip.is_loopback or ip.is_link_local
    except ValueError:
        return host.endswith(".local")


@app.get("/api/edge/devices")
def api_edge_devices() -> dict[str, Any]:
    """返回支持的边缘设备接入方式（优先读取真实 Wi-Fi en0/en1 局域网地址，避开虚拟 TUN 网卡）。"""
    lan_ip = "127.0.0.1"
    for iface in ("en0", "en1"):
        try:
            ip = subprocess.check_output(["ipconfig", "getifaddr", iface], text=True, timeout=0.6).strip()
            if ip and not ip.startswith("198.18."):
                lan_ip = ip
                break
        except Exception:
            pass
    return {
        "lan_url": f"http://{lan_ip}:3046",
        "analyze_endpoint": f"http://{lan_ip}:3046/api/analyze",
        "supported_modes": [
            {"id": "phone_usb", "name": "小米手机 USB 有线高速视频流（3048 长连接）", "status": "ready"},
            {"id": "phone_camera", "name": "手机浏览器后置拍照（LAN HTTP 直连）", "status": "ready"},
            {"id": "usb_camera", "name": "边缘主机 USB / 内置摄像头（OpenCV 抓帧）", "status": "ready"},
            {"id": "rtsp_lan", "name": "局域网 RTSP / IPC 摄像头（仅私有网段）", "status": "ready"},
        ],
    }


@app.post("/api/edge/capture-frame")
def api_edge_capture_frame(req: EdgeCaptureReq) -> dict[str, Any]:
    """从本机 USB 摄像头、局域网 RTSP 摄像头或模拟边缘设备抓取单帧并执行离线刀具提示识别。"""
    import cv2

    if req.sourceType == "mock_edge":
        pos_dir = DATASETS / "sohas-knife/test/knife/images"
        sample = pos_dir / "DefenseKnifeAttack0476.jpg"
        if not sample.exists():
            sample = next(iter(sorted(pos_dir.glob("*.jpg"))), None)
        if not sample:
            raise HTTPException(status_code=404, detail="未找到本地公开演练帧")
        det = get_detector()
        with _INFER_LOCK:
            res = det.detect_bytes(sample.read_bytes(), threshold=req.threshold)
        res["camera_id"] = req.cameraId
        res["edge_source"] = "mock_edge_box (公开非监控演练帧)"
        return res

    if req.sourceType == "usb":
        try:
            cam_idx = int(req.sourceUri)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="USB 摄像头索引需为整数（如 0）") from exc
        cap = cv2.VideoCapture(cam_idx)
    elif req.sourceType == "rtsp":
        if not _is_private_lan_uri(req.sourceUri):
            raise HTTPException(status_code=400, detail="合规限制：RTSP/IPC 流仅允许局域网私有 IP（10.x / 172.16-31.x / 192.168.x / 127.0.0.1），禁止连接公网地址")
        cap = cv2.VideoCapture(req.sourceUri)
    else:
        raise HTTPException(status_code=400, detail="未知边缘设备类型")

    try:
        if not cap.isOpened():
            raise HTTPException(status_code=503, detail=f"未检测到可用边缘视频源（{req.sourceType}:{req.sourceUri}），请确认摄像头已连接或改用手机拍照/模拟推帧")
        ok, frame = cap.read()
        if not ok or frame is None:
            raise HTTPException(status_code=503, detail="读取边缘摄像头画面失败，请检查设备权限或流地址")
        ok_enc, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        if not ok_enc:
            raise HTTPException(status_code=500, detail="帧编码失败")
        raw_jpg = buf.tobytes()
    finally:
        cap.release()

    det = get_detector()
    with _INFER_LOCK:
        res = det.detect_bytes(raw_jpg, threshold=req.threshold)
    res["camera_id"] = req.cameraId
    res["edge_source"] = f"{req.sourceType}:{req.sourceUri}"
    res["camera_health"] = _eval_bytes_health(raw_jpg)
    return res


@app.get("/api/health")
def health() -> dict[str, Any]:
    det = get_detector()
    w = det.model_dir / "model.safetensors"
    v = det.model_dir / "knife_crop_verifier.pt"
    total_mb = round(((w.stat().st_size if w.exists() else 0) + (v.stat().st_size if v.exists() else 0)) / (1024 * 1024), 2)
    return {
        "ok": True,
        "order_id": "06",
        "offline": True,
        "advisory_only": True,
        "object_only": True,
        "device": det.device,
        "model_dir": det.model_dir.name,
        "weights_mb": total_mb,
        "tiny_verifier_enabled": det.tiny_verifier is not None,
        "model_finetuned": det.is_finetuned,
        "default_threshold": det.default_threshold,
    }


@app.get("/api/system-status")
def api_system_status() -> dict[str, Any]:
    """返回本地推理进程的实时内存/显存占用、模型状态与累计检测统计。"""
    det = get_detector()
    mem = _read_system_memory()
    w = det.model_dir / "model.safetensors"
    v = det.model_dir / "knife_crop_verifier.pt"
    total_mb = round(((w.stat().st_size if w.exists() else 0) + (v.stat().st_size if v.exists() else 0)) / (1024 * 1024), 2)
    mname = f"D-FINE-Nano ({total_mb} MiB)" if det.is_nano else ("RT-DETR R50VD (微调)" if det.is_finetuned else "RT-DETR 基座")
    return {
        "ok": True,
        "offline": True,
        "device": det.device,
        "model_dir": det.model_dir.name,
        "weights_mb": total_mb,
        "model_name": mname,
        "model_finetuned": det.is_finetuned,
        "default_threshold": det.default_threshold,
        "uptime_sec": int(time.time() - _STARTED_AT),
        "infer_count": _INFER_COUNT,
        "last_elapsed_ms": round(_LAST_ELAPSED_MS, 1),
        "infer_busy": _INFER_BUSY,
        **mem,
    }


@app.get("/api/calibration")
def api_calibration() -> dict[str, Any]:
    import json
    det = get_detector()
    cal_path = det.model_dir / "calibration.json"
    if not cal_path.exists():
        cal_path = ROOT / "models" / "rtdetr_knife" / "calibration.json"
    if not cal_path.exists():
        return {"available": False}
    data = json.loads(cal_path.read_text(encoding="utf-8"))
    return {"available": True, **data}


@app.get("/api/board-status")
def api_board_status() -> dict[str, Any]:
    import urllib.request
    try:
        with urllib.request.urlopen("http://127.0.0.1:3047/api/health", timeout=0.6) as resp:
            return {"reachable": resp.status == 200, "url": "http://127.0.0.1:3047"}
    except Exception:
        try:
            with urllib.request.urlopen("http://127.0.0.1:3047/", timeout=0.6) as resp:
                return {"reachable": resp.status == 200, "url": "http://127.0.0.1:3047"}
        except Exception:
            return {"reachable": False, "url": "http://127.0.0.1:3047"}


@app.post("/api/analyze")
def api_analyze(req: AnalyzeReq) -> dict[str, Any]:
    """兼容 astra-a INTERFACE.md /api/analyze 协议的本地图片检测入口。"""
    try:
        raw = base64.b64decode(req.data)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"无效的 Base64 图像数据: {exc}") from exc
    if len(raw) > 12 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="单张图片超过 12 MiB 上限")
    det = get_detector()
    with _INFER_LOCK:
        res = det.detect_bytes(raw, threshold=req.threshold)
    return {
        "orderId": "06",
        "cameraId": req.cameraId,
        "advisoryOnly": True,
        "objects": [
            {"kind": "knife", "score": d["score"], "box": d["box"], "inside": True}
            for d in res["detections"]
        ],
        "ms": res["elapsed_ms"],
        "jpeg": res["clean_jpeg"],
        "detail": res,
    }


@app.post("/api/detect-upload")
async def api_detect_upload(
    file: UploadFile = File(...),
    threshold: float | None = Form(None),
    camera_id: str = Form("C2"),
) -> dict[str, Any]:
    raw = await file.read()
    if not raw or len(raw) > 12 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="请上传 ≤12MB 的 JPEG/PNG 图片")
    det = get_detector()
    global _INFER_BUSY
    with _INFER_LOCK:
        _INFER_BUSY = True
        try:
            res = det.detect_bytes(raw, threshold=threshold)
        finally:
            _INFER_BUSY = False
    _record_infer(res.get("elapsed_ms", 0.0))
    res["camera_id"] = camera_id
    res["camera_health"] = _eval_bytes_health(raw)
    return res


_CLASS_ZH = {
    "umbrella": "雨伞",
    "baseball bat": "球棒",
    "tennis racket": "球拍",
    "bottle": "瓶子",
    "fork": "餐叉",
    "spoon": "勺子",
    "toothbrush": "长条小件",
    "skateboard": "滑板",
    "skis": "滑雪板",
    "surfboard": "冲浪板",
    "wine glass": "杯具",
}


def _resolve_sample_path(sample_id: str) -> Path:
    if sample_id.startswith("pos:"):
        target = DATASETS / "sohas-knife/test/knife/images" / Path(sample_id[4:]).name
    elif sample_id.startswith("neg:"):
        target = DATASETS / "coco-2017-val/subsets/06-knife/images" / Path(sample_id[4:]).name
    elif sample_id.startswith("hneg:"):
        target = DATASETS / "sohas-knife/test/negatives/images" / Path(sample_id[5:]).name
    else:
        raise HTTPException(status_code=400, detail="未知样例编号")
    if not target.exists():
        raise HTTPException(status_code=404, detail="样例图片不存在")
    return target


@app.get("/api/sample-gallery")
def api_sample_gallery() -> dict[str, Any]:
    """列出本地公开非监控示例图（仅导师席本地测试，不含真实监控图片）。"""
    samples = []
    pos_dir = DATASETS / "sohas-knife/test/knife/images"
    neg_dir = DATASETS / "coco-2017-val/subsets/06-knife/images"
    hneg_dir = DATASETS / "sohas-knife/test/negatives/images"
    if pos_dir.exists():
        preferred = [
            "DefenseKnifeAttack0476.jpg",
            "DefenseKnifeAttack0218.jpg",
            "DefenseKnifeAttack0451.jpg",
            "DefenseKnifeAttack0399.jpg",
            "knife_8.jpg",
            "DefenseKnifeAttack0690.jpg",
        ]
        picked: list[Path] = [pos_dir / n for n in preferred if (pos_dir / n).exists()]
        for p in sorted(pos_dir.glob("*.jpg")):
            if p not in picked:
                picked.append(p)
            if len(picked) >= 6:
                break
        for idx, p in enumerate(picked[:6], start=1):
            samples.append({
                "id": f"pos:{p.name}",
                "label": f"道具刀具样例 #{idx:02d}",
                "group": "positive",
                "tag": "道具测试",
                "thumb_url": f"/api/sample-thumb/pos:{p.name}",
            })
    if neg_dir.exists():
        curated_negs = [
            ("000000007088.jpg", "雨伞"),
            ("000000016451.jpg", "雨伞 / 冲浪板"),
            ("000000001000.jpg", "球拍"),
            ("000000035279.jpg", "瓶子 / 手机"),
            ("000000037988.jpg", "球拍"),
        ]
        for fn, zh_tag in curated_negs:
            p = neg_dir / fn
            if p.exists():
                samples.append({
                    "id": f"neg:{fn}",
                    "label": f"长条物对照 · {zh_tag}",
                    "group": "negative",
                    "tag": zh_tag,
                    "thumb_url": f"/api/sample-thumb/neg:{fn}",
                })
    if hneg_dir.exists():
        for idx, p in enumerate(sorted(hneg_dir.glob("*.jpg"))[:2], start=1):
            samples.append({
                "id": f"hneg:{p.name}",
                "label": f"手持日常物对照 #{idx:02d}",
                "group": "negative",
                "tag": "手持非刀",
                "thumb_url": f"/api/sample-thumb/hneg:{p.name}",
            })
    return {"samples": samples}


@app.get("/api/sample-thumb/{sample_id:path}")
def api_sample_thumb(sample_id: str) -> Response:
    from io import BytesIO
    from PIL import Image, ImageOps

    target = _resolve_sample_path(sample_id)
    with Image.open(target) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        im.thumbnail((240, 180))
        buf = BytesIO()
        im.save(buf, format="JPEG", quality=78)
    return Response(content=buf.getvalue(), media_type="image/jpeg")


@app.get("/api/sample-image/{sample_id:path}")
def api_sample_image(sample_id: str) -> Response:
    """返回剥离 EXIF 后的公开样例原图，用于在点击「开始检测」前先做画布预览。"""
    from io import BytesIO
    from PIL import Image, ImageOps

    target = _resolve_sample_path(sample_id)
    with Image.open(target) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        im.thumbnail((1280, 960))
        buf = BytesIO()
        im.save(buf, format="JPEG", quality=86)
    return Response(content=buf.getvalue(), media_type="image/jpeg")


@app.post("/api/detect-sample")
def api_detect_sample(sample_id: str, threshold: float | None = None, camera_id: str = "C2") -> dict[str, Any]:
    target = _resolve_sample_path(sample_id)
    det = get_detector()
    global _INFER_BUSY
    with _INFER_LOCK:
        _INFER_BUSY = True
        try:
            res = det.detect_bytes(target.read_bytes(), threshold=threshold)
        finally:
            _INFER_BUSY = False
    _record_infer(res.get("elapsed_ms", 0.0))
    res["camera_id"] = camera_id
    res["sample_id"] = sample_id
    return res


@app.post("/api/stream/push")
async def api_stream_push(
    file: UploadFile = File(...),
    device_name: str = Form("Xiaomi USB Camera"),
    camera_id: str = Form("USB-MI"),
    threshold: float | None = Form(None),
) -> dict[str, Any]:
    """HTTP 兼容推流入口，内部走同一套零阻塞双流管线。"""
    raw = await file.read()
    if not raw or len(raw) > 8 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="视频帧无效或超过 8MB")
    return _ingest_video_frame(raw, device_name, camera_id, threshold)


@app.websocket("/ws/monitor")
async def ws_monitor(websocket: WebSocket) -> None:
    """高帧率低延迟双工 WebSocket：二进制消息推 25 FPS 视频帧，文本消息推 10+ FPS 后台识别数据流。"""
    await websocket.accept()
    last_vseq = -1
    last_iseq = -1
    last_hb = 0.0
    try:
        while True:
            now = time.time()
            send_bytes: bytes | None = None
            send_json: dict[str, Any] | None = None
            with _STREAM_LOCK:
                connected = (_STREAM_STATE["last_video_ts"] > 0) and (now - _STREAM_STATE["last_video_ts"] <= 4.0)
                vseq = _STREAM_STATE["video_seq"]
                iseq = _STREAM_STATE["infer_seq"]
                if connected and vseq != last_vseq and _STREAM_STATE["raw_jpeg_bytes"]:
                    last_vseq = vseq
                    send_bytes = _STREAM_STATE["raw_jpeg_bytes"]
                if connected and iseq != last_iseq and _STREAM_STATE["latest_event"]:
                    last_iseq = iseq
                    send_json = {
                        **_STREAM_STATE["latest_event"],
                        "connected": True,
                        "video_fps": _STREAM_STATE["video_fps"],
                        "infer_fps": _STREAM_STATE["infer_fps"],
                        "video_seq": vseq,
                    }
                elif now - last_hb >= 0.8:
                    last_hb = now
                    send_json = {
                        "type": "heartbeat",
                        "connected": connected,
                        "video_seq": vseq,
                        "infer_seq": iseq,
                        "video_fps": _STREAM_STATE["video_fps"] if connected else 0.0,
                        "infer_fps": _STREAM_STATE["infer_fps"] if connected else 0.0,
                        "device_name": _STREAM_STATE["device_name"] or "未连接 USB 手机",
                    }
            if send_bytes is not None:
                await websocket.send_bytes(send_bytes)
            if send_json is not None:
                await websocket.send_text(json.dumps(send_json, ensure_ascii=False))
            if send_bytes is None and send_json is None:
                await asyncio.sleep(0.015)
            else:
                await asyncio.sleep(0.005)
    except WebSocketDisconnect:
        return
    except Exception:
        return


@app.get("/api/stream/status")
def api_stream_status() -> dict[str, Any]:
    """返回小米手机 USB 有线双流状态（视频流 FPS + 后台识别数据流 FPS）。"""
    now = time.time()
    with _STREAM_LOCK:
        age = now - _STREAM_STATE["last_video_ts"] if _STREAM_STATE["last_video_ts"] > 0 else 9999.0
        connected = age <= 4.0
        ev = _STREAM_STATE["latest_event"]
        return {
            "connected": connected,
            "age_sec": round(age, 1) if age < 999 else None,
            "seq": _STREAM_STATE["video_seq"],
            "infer_seq": _STREAM_STATE["infer_seq"],
            "fps": _STREAM_STATE["video_fps"] if connected else 0.0,
            "infer_fps": _STREAM_STATE["infer_fps"] if connected else 0.0,
            "device_name": _STREAM_STATE["device_name"] or "未连接 USB 手机",
            "camera_id": _STREAM_STATE["camera_id"],
            "triggered": bool(ev and ev.get("triggered")) if connected else False,
            "max_score": float(ev.get("max_score", 0.0)) if (connected and ev) else 0.0,
            "elapsed_ms": float(ev.get("elapsed_ms", 0.0)) if (connected and ev) else 0.0,
            "detections": ev.get("detections", []) if (connected and ev) else [],
            "detections_count": len(ev.get("detections", [])) if (connected and ev) else 0,
            "top_zoom_jpeg": (ev.get("top_zoom_jpeg", "") if (connected and ev) else ""),
            "excluded_long_objects": (ev.get("excluded_long_objects", []) if (connected and ev) else []),
        }


@app.get("/api/stream/latest.jpg")
def api_stream_latest_jpg() -> Response:
    with _STREAM_LOCK:
        buf = _STREAM_STATE["raw_jpeg_bytes"] or _STREAM_STATE["overview_jpeg_bytes"]
    if not buf:
        raise HTTPException(status_code=404, detail="尚未收到 USB 手机视频帧")
    return Response(content=buf, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@app.get("/api/stream/mjpeg")
def api_stream_mjpeg() -> StreamingResponse:
    """高帧率纯视频流（15-20 FPS）：直接转发小米手机原始视频帧，不被后台推理阻塞。"""
    def gen():
        last_seq = -1
        while True:
            with _VIDEO_COND:
                if _STREAM_STATE["video_seq"] == last_seq or not _STREAM_STATE["raw_jpeg_bytes"]:
                    _VIDEO_COND.wait(timeout=1.5)
                seq = _STREAM_STATE["video_seq"]
                buf = _STREAM_STATE["raw_jpeg_bytes"]
            if not buf:
                continue
            last_seq = seq
            yield (
                b"--frame\r\n"
                b"Content-Type: image/jpeg\r\n"
                + f"Content-Length: {len(buf)}\r\n\r\n".encode("ascii")
                + buf
                + b"\r\n"
            )

    return StreamingResponse(
        gen(),
        media_type="multipart/x-mixed-replace; boundary=frame",
        headers={"Cache-Control": "no-store, no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/stream/events")
def api_stream_events() -> StreamingResponse:
    """SSE 实时识别数据流：后台算法每完成一帧推理即毫秒级推送框坐标、置信度、放大图与耗时。"""
    import json

    def gen():
        last_iseq = -1
        while True:
            with _EVENT_COND:
                if _STREAM_STATE["infer_seq"] == last_iseq:
                    _EVENT_COND.wait(timeout=1.2)
                now = time.time()
                connected = (_STREAM_STATE["last_video_ts"] > 0) and (now - _STREAM_STATE["last_video_ts"] <= 4.0)
                iseq = _STREAM_STATE["infer_seq"]
                ev = _STREAM_STATE["latest_event"]
                vfps = _STREAM_STATE["video_fps"] if connected else 0.0
                ifps = _STREAM_STATE["infer_fps"] if connected else 0.0
                vseq = _STREAM_STATE["video_seq"]
                dev = _STREAM_STATE["device_name"] or "未连接 USB 手机"
            if connected and ev and iseq != last_iseq:
                last_iseq = iseq
                payload = {**ev, "connected": True, "video_fps": vfps, "infer_fps": ifps, "video_seq": vseq}
                yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
            else:
                hb = {
                    "type": "heartbeat",
                    "connected": connected,
                    "video_seq": vseq,
                    "infer_seq": iseq,
                    "video_fps": vfps,
                    "infer_fps": ifps,
                    "device_name": dev,
                }
                yield f"data: {json.dumps(hb, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store, no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


@app.post("/api/stream/send-latest-to-board")
def api_stream_send_latest_to_board() -> dict[str, Any]:
    """人工点击将当前小米 USB 监控最新一帧送入 #10 预警看板人工复核。"""
    with _STREAM_LOCK:
        res = _STREAM_STATE["last_result"]
        cam = _STREAM_STATE["camera_id"]
    if not res:
        raise HTTPException(status_code=400, detail="当前没有可推送的 USB 视频帧")
    top = (res.get("detections") or [None])[0]
    jpeg_b64 = (top and top.get("zoom_crop_jpeg")) or res.get("overview_jpeg") or res.get("clean_jpeg")
    if not jpeg_b64:
        raise HTTPException(status_code=400, detail="缺少有效图像数据")
    return submit_to_alert_board(
        jpeg_bytes=base64.b64decode(jpeg_b64),
        camera_id=cam,
        board_url=DEFAULT_BOARD_URL,
    )


@app.post("/api/stream/setup-adb")
def api_stream_setup_adb() -> dict[str, Any]:
    """一键检测 USB 连接的安卓手机并绑定 adb reverse tcp:3046 tcp:3046。"""
    try:
        devs = subprocess.check_output(["adb", "devices", "-l"], text=True, timeout=4.0)
        lines = [ln.strip() for ln in devs.splitlines()[1:] if ln.strip() and "device " in ln]
        if not lines:
            return {"ok": False, "devices": [], "detail": "未检测到 USB 调试已授权的安卓手机，请插紧数据线并允许 USB 调试"}
        subprocess.check_call(["adb", "reverse", "tcp:3046", "tcp:3046"], timeout=4.0)
        subprocess.check_call(["adb", "reverse", "tcp:3048", "tcp:3048"], timeout=4.0)
        subprocess.run(
            ["adb", "shell", "am", "start", "-n", "com.saig.knifeusbcam/.MainActivity"],
            timeout=4.0,
            check=False,
        )
        return {"ok": True, "devices": lines, "detail": "USB 高速双通道已建立并唤起小米监控端"}
    except Exception as exc:
        return {"ok": False, "devices": [], "detail": f"ADB 绑定失败: {exc}"}


@app.post("/api/camera-health")
async def api_camera_health(file: UploadFile = File(...)) -> dict[str, Any]:
    """摄像头画面异常检测（遮挡 / 模糊 / 雨滴水渍 / 过暗 / 过曝，0 MB 额外权重，纯 OpenCV）。"""
    import numpy as np
    data = await file.read()
    try:
        rgb = np.asarray(Image.open(BytesIO(data)).convert("RGB"))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"无法解码图像: {exc}") from exc
    return analyze_sequence_health([rgb], fps=2.0, persist_sec=0.0)


@app.post("/api/send-to-board")
def api_send_to_board(req: BoardSubmitReq) -> dict[str, Any]:
    """仅由操作者在界面人工点击「送人工复核」后触发，向本机 #10 看板提交提示与去 EXIF 证据图。"""
    try:
        jpeg_bytes = base64.b64decode(req.jpeg_base64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"无效证据图: {exc}") from exc
    return submit_to_alert_board(
        jpeg_bytes=jpeg_bytes,
        camera_id=req.cameraId,
        captured_at=req.capturedAt,
        event_id=req.eventId,
        board_url=req.boardUrl,
    )


if WEB_DIR.exists():
    app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")
