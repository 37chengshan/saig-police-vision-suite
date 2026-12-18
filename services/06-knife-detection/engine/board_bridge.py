"""#06 对接 #10 统一预警看板（严格遵循 astra-a police-vision/INTERFACE.md v1 协议）。"""

from __future__ import annotations

import hashlib
import json
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any

from .zoom_crop import to_base64_jpeg

DEFAULT_BOARD_URL = "http://127.0.0.1:3047"
TZ_CN = timezone(timedelta(hours=8))


def build_board_alert_payload(
    jpeg_bytes: bytes,
    camera_id: str = "C2",
    captured_at: str | None = None,
    event_id: str | None = None,
) -> dict[str, Any]:
    """
    构造严格符合 INTERFACE.md 的 POST /api/alerts 载荷：
    - eventId 以大写 L 起始（L06-<12位摘要>）
    - orderId="06"
    - 仅发送去 EXIF 的 JPEG Base64，不附带个人信息、检索词、向量、路径或 URL
    """
    digest = hashlib.sha256(jpeg_bytes).hexdigest()[:12]
    eid = event_id or f"L06-{digest}"
    ts = captured_at or datetime.now(TZ_CN).isoformat(timespec="seconds")
    if len(jpeg_bytes) > 5 * 1024 * 1024:
        raise ValueError("单张证据 JPEG 超过 INTERFACE.md 5MB 上限")
    return {
        "schemaVersion": 1,
        "source": "local",
        "eventId": eid,
        "orderId": "06",
        "cameraId": camera_id,
        "capturedAt": ts,
        "jpeg": to_base64_jpeg(jpeg_bytes),
    }


def submit_to_alert_board(
    jpeg_bytes: bytes,
    camera_id: str = "C2",
    captured_at: str | None = None,
    event_id: str | None = None,
    board_url: str = DEFAULT_BOARD_URL,
) -> dict[str, Any]:
    """仅在人工主动点击「送人工复核」后调用本机 127.0.0.1:3047/api/alerts。"""
    if not (board_url.startswith("http://127.0.0.1") or board_url.startswith("http://localhost")):
        raise ValueError("红线拦截：只允许连接本机回环地址的 #10 预警看板")

    payload = build_board_alert_payload(
        jpeg_bytes=jpeg_bytes,
        camera_id=camera_id,
        captured_at=captured_at,
        event_id=event_id,
    )
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{board_url.rstrip('/')}/api/alerts",
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            body = json.loads(resp.read().decode("utf-8"))
            return {"ok": True, "status": resp.status, "eventId": payload["eventId"], "board_response": body}
    except urllib.error.HTTPError as exc:
        err_text = exc.read().decode("utf-8", errors="ignore")
        return {"ok": False, "status": exc.code, "eventId": payload["eventId"], "error": err_text}
    except Exception as exc:
        return {"ok": False, "status": 0, "eventId": payload["eventId"], "error": f"本机 #10 看板未启动或不可达: {exc}"}
