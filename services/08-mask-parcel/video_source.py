"""统一多源视频与摄像头接入模块（纯本地离线，支持断流自动重连、多路并发、ONVIF 发现与画面健康监测）。

支持输入源：
- USB / 本机摄像头：0、1、/dev/video0
- RTSP / RTSPS / RTMP / HLS 网络摄像头流：rtsp://user:pass@ip:554/...、rtmp://...、http://.../live.m3u8
- HTTP / MJPEG 流与 HTTP 快照：http://ip:port/video.mjpg、http://ip/ISAPI/Streaming/channels/101/picture
- 本地视频文件：.mp4 / .mov / .webm / .avi / .mkv
- 静态图片与图片目录：.jpg / .png / .webp / 目录路径
- 局域网 ONVIF WS-Discovery 自动发现（零额外依赖 UDP 组播探针）
"""
from __future__ import annotations

import base64
import os
import socket
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Iterator

import cv2
import numpy as np
from PIL import Image

from camera_health import analyze_frame_health

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
VIDEO_EXTS = {".mp4", ".mov", ".webm", ".avi", ".mkv", ".ts", ".flv"}
STREAM_PREFIXES = ("rtsp://", "rtsps://", "rtmp://", "rtmps://", "udp://")


@dataclass
class FramePacket:
    source_id: str
    frame_index: int
    timestamp: float
    rgb: np.ndarray
    label: str = ""

    @property
    def pil(self) -> Image.Image:
        return Image.fromarray(self.rgb)


def classify_source(source: str) -> str:
    s = str(source).strip()
    if not s:
        raise ValueError("请输入摄像头索引、RTSP/HTTP 流地址或本地视频路径")
    if s.isdigit() or s.startswith("/dev/video"):
        return "usb"
    low = s.lower()
    if low.startswith(STREAM_PREFIXES) or low.endswith(".m3u8"):
        return "stream"
    if low.startswith(("http://", "https://")):
        if any(tok in low for tok in ("mjpg", "mjpeg", "stream", "video", ".mp4", ".flv", ".ts")):
            return "http_stream"
        return "http_snapshot"
    p = Path(s)
    if p.is_dir():
        return "image_dir"
    if p.is_file():
        return "image_file" if p.suffix.lower() in IMAGE_EXTS else "video_file"
    raise FileNotFoundError(f"无法识别或打开输入源: {source}")


def discover_onvif_cameras(timeout: float = 2.0) -> list[dict[str, str]]:
    """局域网 ONVIF WS-Discovery 自动发现（零额外依赖 UDP 组播探针）。"""
    probe = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"'
        ' xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"'
        ' xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"'
        ' xmlns:dn="http://www.onvif.org/ver10/network/wsdl">'
        '<e:Header><w:MessageID>uuid:saig-onvif-probe</w:MessageID>'
        '<w:To>urn:schemas-xmlsoap-org:ws:2005:04/discovery</w:To>'
        '<w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>'
        '<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>'
    ).encode("utf-8")
    found: dict[str, dict[str, str]] = {}
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    sock.settimeout(timeout)
    try:
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        sock.sendto(probe, ("239.255.255.250", 3702))
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                data, (ip, _port) = sock.recvfrom(8192)
            except socket.timeout:
                break
            text = data.decode("utf-8", errors="ignore")
            xaddr = ""
            if "XAddrs>" in text:
                part = text.split("XAddrs>", 1)[1].split("<", 1)[0].strip()
                xaddr = part.split()[0] if part else ""
            found[ip] = {
                "ip": ip,
                "xaddr": xaddr,
                "protocol": "ONVIF",
                "suggestedRtsp": f"rtsp://{ip}:554/Streaming/Channels/101",
            }
    except OSError:
        pass
    finally:
        sock.close()
    return list(found.values())


class UnifiedVideoSource:
    """统一摄像头/RTSP/HTTP-MJPEG/本地文件读取器，内置断流指数退避自动重连。"""

    def __init__(
        self,
        source: str,
        source_id: str = "CAM-01",
        fps: float = 2.0,
        max_frames: int = 0,
        reconnect_backoff: float = 2.0,
        max_reconnects: int = 0,
        stop_event: threading.Event | None = None,
    ):
        self.source = str(source).strip()
        self.source_id = source_id
        self.kind = classify_source(self.source)
        self.fps = max(0.2, float(fps))
        self.min_interval = 1.0 / self.fps
        self.max_frames = int(max_frames)
        self.reconnect_backoff = max(0.5, float(reconnect_backoff))
        self.max_reconnects = int(max_reconnects)
        self.stop_event = stop_event or threading.Event()

    def _open_capture(self) -> cv2.VideoCapture:
        if self.kind == "usb":
            idx = int(self.source) if self.source.isdigit() else self.source
            cap = cv2.VideoCapture(idx)
        else:
            os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp|stimeout;5000000")
            cap = cv2.VideoCapture(self.source, cv2.CAP_FFMPEG)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        return cap

    def _iter_http_snapshot(self) -> Iterator[FramePacket]:
        idx = 0
        while not self.stop_event.is_set():
            t0 = time.monotonic()
            try:
                req = urllib.request.Request(self.source, headers={"User-Agent": "saig-offline-vision/2.0"})
                with urllib.request.urlopen(req, timeout=5) as resp:
                    raw = resp.read()
                arr = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
                if arr is not None:
                    idx += 1
                    rgb = cv2.cvtColor(arr, cv2.COLOR_BGR2RGB)
                    yield FramePacket(self.source_id, idx, time.time(), rgb, f"snapshot-{idx}")
                    if self.max_frames and idx >= self.max_frames:
                        return
            except Exception:
                pass
            sleep_s = max(0.05, self.min_interval - (time.monotonic() - t0))
            if self.stop_event.wait(sleep_s):
                return

    def __iter__(self) -> Iterator[FramePacket]:
        if self.kind == "image_file":
            img = Image.open(self.source).convert("RGB")
            yield FramePacket(self.source_id, 1, time.time(), np.asarray(img), Path(self.source).name)
            return

        if self.kind == "image_dir":
            files = sorted(p for p in Path(self.source).iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS)
            for idx, fp in enumerate(files, start=1):
                if self.stop_event.is_set() or (self.max_frames and idx > self.max_frames):
                    break
                img = Image.open(fp).convert("RGB")
                yield FramePacket(self.source_id, idx, time.time(), np.asarray(img), fp.name)
            return

        if self.kind == "http_snapshot":
            yield from self._iter_http_snapshot()
            return

        emitted = 0
        reconnects = 0
        while not self.stop_event.is_set():
            cap = self._open_capture()
            if not cap.isOpened():
                if self.kind == "http_stream":
                    # Fallback to HTTP snapshot polling if endpoint serves single JPEGs
                    yield from self._iter_http_snapshot()
                    return
                if self.kind == "video_file":
                    raise RuntimeError(f"无法打开视频文件: {self.source}")
                reconnects += 1
                if self.max_reconnects and reconnects > self.max_reconnects:
                    break
                delay = min(15.0, self.reconnect_backoff * (1.5 ** min(reconnects - 1, 4)))
                if self.stop_event.wait(delay):
                    break
                continue

            reconnects = 0
            src_fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
            step = max(1, int(round(src_fps / self.fps))) if self.kind == "video_file" else 1
            raw_idx = 0
            last_emit_ts = 0.0
            try:
                while not self.stop_event.is_set():
                    ok, bgr = cap.read()
                    if not ok or bgr is None:
                        break
                    raw_idx += 1
                    now = time.monotonic()
                    if self.kind == "video_file":
                        if (raw_idx - 1) % step != 0:
                            continue
                    else:
                        if now - last_emit_ts < self.min_interval:
                            continue
                        last_emit_ts = now
                    emitted += 1
                    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
                    yield FramePacket(self.source_id, emitted, time.time(), rgb, f"frame-{raw_idx}")
                    if self.max_frames and emitted >= self.max_frames:
                        return
            finally:
                cap.release()

            if self.kind == "video_file":
                break
            reconnects += 1
            if self.max_reconnects and reconnects > self.max_reconnects:
                break
            if self.stop_event.wait(self.reconnect_backoff):
                break


class WebStreamManager:
    """网页端外接流（USB/RTSP/ONVIF/HTTP-MJPEG/本地文件）后台拉流与实时帧缓存。"""

    def __init__(self, analyze_fn: Callable[[np.ndarray, dict[str, Any]], dict[str, Any]]):
        self._analyze_fn = analyze_fn
        self._lock = threading.Lock()
        self._stop_event: threading.Event | None = None
        self._thread: threading.Thread | None = None
        self._state: dict[str, Any] = {"active": False, "source": "", "kind": "", "frameIndex": 0, "error": ""}

    def connect(self, source: str, fps: float = 2.0, camera_id: str = "C3", extra: dict[str, Any] | None = None) -> dict[str, Any]:
        kind = classify_source(source)
        self.disconnect()
        stop_ev = threading.Event()
        with self._lock:
            self._stop_event = stop_ev
            self._state = {
                "active": True,
                "source": source,
                "kind": kind,
                "cameraId": camera_id,
                "fps": fps,
                "frameIndex": 0,
                "error": "",
                "jpeg": "",
                "result": None,
                "health": None,
                "updatedAt": time.time(),
            }

        def _worker() -> None:
            prev_gray = None
            try:
                src = UnifiedVideoSource(
                    source=source,
                    source_id=camera_id,
                    fps=fps,
                    reconnect_backoff=2.0,
                    max_reconnects=10,
                    stop_event=stop_ev,
                )
                for pkt in src:
                    if stop_ev.is_set():
                        break
                    rgb = pkt.rgb
                    h, w = rgb.shape[:2]
                    if w > 720:
                        nh = max(1, int(round(h * 720.0 / w)))
                        rgb = cv2.resize(rgb, (720, nh), interpolation=cv2.INTER_AREA)
                    hm, prev_gray = analyze_frame_health(rgb, prev_gray)
                    det = self._analyze_fn(rgb, extra or {})
                    ok, enc = cv2.imencode(".jpg", cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), 82])
                    b64 = base64.b64encode(enc.tobytes()).decode("ascii") if ok else ""
                    with self._lock:
                        if stop_ev.is_set():
                            break
                        self._state.update({
                            "frameIndex": pkt.frame_index,
                            "jpeg": b64,
                            "result": det,
                            "health": hm,
                            "error": "",
                            "updatedAt": time.time(),
                        })
            except Exception as exc:
                with self._lock:
                    self._state["error"] = str(exc)
                    self._state["active"] = False

        th = threading.Thread(target=_worker, daemon=True)
        self._thread = th
        th.start()
        return {"ok": True, "source": source, "kind": kind, "cameraId": camera_id}

    def disconnect(self) -> dict[str, Any]:
        with self._lock:
            ev = self._stop_event
            self._stop_event = None
            self._state["active"] = False
        if ev is not None:
            ev.set()
        return {"ok": True, "active": False}

    def latest(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._state)


class MultiStreamRunner:
    """命令行多路摄像头并发调度器（支持 YAML/JSON 多路配置 + camera_health）。"""

    def __init__(
        self,
        streams: list[dict[str, Any]],
        analyze_fn: Callable[[np.ndarray, dict[str, Any]], dict[str, Any]],
        on_result: Callable[[dict[str, Any]], None] | None = None,
        check_health: bool = True,
    ):
        self.streams = streams
        self.analyze_fn = analyze_fn
        self.on_result = on_result
        self.check_health = check_health
        self.stop_event = threading.Event()
        self._infer_lock = threading.Lock()

    def _run_one(self, cfg: dict[str, Any]) -> list[dict[str, Any]]:
        src = UnifiedVideoSource(
            source=str(cfg["source"]),
            source_id=str(cfg.get("id", "CAM-01")),
            fps=float(cfg.get("fps", 2.0)),
            max_frames=int(cfg.get("max_frames", 0)),
            reconnect_backoff=float(cfg.get("reconnect_backoff", 2.0)),
            max_reconnects=int(cfg.get("max_reconnects", 0)),
            stop_event=self.stop_event,
        )
        prev_gray = None
        results: list[dict[str, Any]] = []
        for pkt in src:
            if self.stop_event.is_set():
                break
            health = None
            if self.check_health:
                health, prev_gray = analyze_frame_health(pkt.rgb, prev_gray)
            with self._infer_lock:
                det = self.analyze_fn(pkt.rgb, cfg)
            rec = {
                "source_id": pkt.source_id,
                "frame_index": pkt.frame_index,
                "timestamp": pkt.timestamp,
                "label": pkt.label,
                "camera_health": health,
                **det,
            }
            results.append(rec)
            if self.on_result:
                self.on_result(rec)
        return results

    def run(self) -> dict[str, list[dict[str, Any]]]:
        out: dict[str, list[dict[str, Any]]] = {}
        with ThreadPoolExecutor(max_workers=max(1, len(self.streams))) as pool:
            futs = {pool.submit(self._run_one, s): str(s.get("id", f"CAM-{i+1}")) for i, s in enumerate(self.streams)}
            for fut, sid in futs.items():
                out[sid] = fut.result()
        return out
