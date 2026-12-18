"""#06 统一多源视频与摄像头接入模块（纯本地离线，支持断流自动重连、多路并发与画面健康监测）。

支持 `--source` 统一语法：
- USB / UVC 摄像头：0、1、/dev/video0
- RTSP / RTMP / HLS 网络流：rtsp://user:pass@ip:554/...、rtmp://...、http://.../live.m3u8
- 本地视频文件：/path/to/video.mp4（支持 .mp4/.mov/.webm/.avi/.mkv）
- 图片文件夹：/path/to/images/
- HTTP 快照接口：http://ip/ISAPI/Streaming/channels/101/picture（支持定时轮询）
- 可选 ONVIF WS-Discovery 自动发现局域网摄像机（discover_onvif_cameras）
"""
from __future__ import annotations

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

from .camera_health import analyze_frame_health, analyze_sequence_health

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
    if s.isdigit() or s.startswith("/dev/video"):
        return "usb"
    low = s.lower()
    if low.startswith(STREAM_PREFIXES) or low.endswith(".m3u8"):
        return "stream"
    if low.startswith(("http://", "https://")):
        return "http_snapshot"
    p = Path(s)
    if p.is_dir():
        return "image_dir"
    if p.is_file():
        if p.suffix.lower() in IMAGE_EXTS:
            return "image_file"
        return "video_file"
    raise FileNotFoundError(f"无法识别或打开输入源: {source}")


def discover_onvif_cameras(timeout: float = 3.0) -> list[dict[str, str]]:
    """局域网 ONVIF WS-Discovery 自动发现（零强制依赖，纯 UDP 组播探针，兼容可选 wsdiscovery）。"""
    probe = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"'
        ' xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"'
        ' xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"'
        ' xmlns:dn="http://www.onvif.org/ver10/network/wsdl">'
        '<e:Header><w:MessageID>uuid:saig-06-probe</w:MessageID>'
        '<w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>'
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
            found[ip] = {"ip": ip, "xaddr": xaddr, "protocol": "ONVIF"}
    except OSError:
        pass
    finally:
        sock.close()
    return list(found.values())


class UnifiedVideoSource:
    """统一摄像头/流/文件/文件夹/HTTP快照读取器，内置 RTSP 断流指数退避自动重连。"""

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
        self.fps = max(0.1, float(fps))
        self.min_interval = 1.0 / self.fps
        self.max_frames = int(max_frames)
        self.reconnect_backoff = max(0.5, float(reconnect_backoff))
        self.max_reconnects = int(max_reconnects)  # 0 表示无限重连
        self.stop_event = stop_event or threading.Event()

    def _open_capture(self) -> cv2.VideoCapture:
        if self.kind == "usb":
            idx = int(self.source) if self.source.isdigit() else self.source
            cap = cv2.VideoCapture(idx)
        else:
            # 强制 RTSP 走 TCP 降低丢包花屏
            os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp|stimeout;5000000")
            cap = cv2.VideoCapture(self.source, cv2.CAP_FFMPEG)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        return cap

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
            idx = 0
            while not self.stop_event.is_set():
                t0 = time.monotonic()
                try:
                    req = urllib.request.Request(self.source, headers={"User-Agent": "saig-06-offline/2.0"})
                    with urllib.request.urlopen(req, timeout=5) as resp:
                        raw = resp.read()
                    arr = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
                    if arr is not None:
                        idx += 1
                        rgb = cv2.cvtColor(arr, cv2.COLOR_BGR2RGB)
                        yield FramePacket(self.source_id, idx, time.time(), rgb, f"snapshot-{idx}")
                        if self.max_frames and idx >= self.max_frames:
                            break
                except Exception:
                    pass
                sleep_s = max(0.05, self.min_interval - (time.monotonic() - t0))
                if self.stop_event.wait(sleep_s):
                    break
            return

        # USB / RTSP / RTMP / HLS / 本地视频文件
        emitted = 0
        reconnects = 0
        while not self.stop_event.is_set():
            cap = self._open_capture()
            if not cap.isOpened():
                if self.kind == "video_file":
                    raise RuntimeError(f"无法打开视频文件: {self.source}")
                reconnects += 1
                if self.max_reconnects and reconnects > self.max_reconnects:
                    break
                delay = min(30.0, self.reconnect_backoff * (1.5 ** min(reconnects - 1, 5)))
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


class MultiStreamRunner:
    """多路摄像头并发调度器（每路独立拉流 + 共享推理锁 + camera_health 画面健康检测）。"""

    def __init__(
        self,
        streams: list[dict[str, Any]],
        detector: Any,
        on_result: Callable[[dict[str, Any]], None] | None = None,
        check_health: bool = True,
    ):
        self.streams = streams
        self.detector = detector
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
        threshold = float(cfg.get("threshold", getattr(self.detector, "default_threshold", 0.35)))
        health_buf: list[np.ndarray] = []
        prev_gray = None
        records: list[dict[str, Any]] = []

        for pkt in src:
            health_frame = None
            if self.check_health:
                health_frame, prev_gray = analyze_frame_health(pkt.rgb, prev_gray)
                health_buf.append(pkt.rgb)
                if len(health_buf) > 8:
                    health_buf.pop(0)

            with self._infer_lock:
                res = self.detector.detect_image(pkt.pil, threshold=threshold, include_renders=False)

            health_seq = analyze_sequence_health(health_buf, fps=src.fps, persist_sec=2.0) if self.check_health and len(health_buf) >= 3 else None
            rec = {
                "source_id": pkt.source_id,
                "frame_index": pkt.frame_index,
                "label": pkt.label,
                "timestamp": pkt.timestamp,
                "triggered": res["triggered"],
                "max_score": res["max_score"],
                "elapsed_ms": res["elapsed_ms"],
                "detections": res["detections"],
                "camera_health": health_seq or {"status": "normal", "issues": (health_frame or {}).get("issues", [])},
            }
            records.append(rec)
            if self.on_result:
                self.on_result(rec)
        return records

    def run(self) -> dict[str, list[dict[str, Any]]]:
        max_workers = max(1, min(len(self.streams), 8))
        out: dict[str, list[dict[str, Any]]] = {}
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            futs = {pool.submit(self._run_one, cfg): str(cfg.get("id", f"CAM-{i+1}")) for i, cfg in enumerate(self.streams)}
            for fut, sid in futs.items():
                out[sid] = fut.result()
        return out
