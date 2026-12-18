"""Order #07 (Cross-Camera Appearance Trajectory Tracing) local offline backend.

Models (total 11.74 MiB <= 20 MB):
- appearance_shufflenet_fp16.safetensors (2.45 MiB, BSD-3-Clause): cross-camera appearance embedding
- yolox_s_int8bq.onnx (9.29 MiB, Apache-2.0): headless clothing & object auto-extraction (upper 38% head masked)

Zero face recognition, zero identity comparison, zero cloud uploads.
All matches are advisory prompts for manual review.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import time
from datetime import datetime, timedelta, timezone
from http.client import HTTPConnection, HTTPException
from pathlib import Path

import cv2 as cv
import numpy as np
import csv
from flask import Flask, request, send_file, abort, Response
from PIL import UnidentifiedImageError, Image, ImageOps

from camera_health import analyze_sequence_health
from engine import ROOT, CAMERAS, Encoder, Index, fixtures, row, crop, jpeg

TZ_CN = timezone(timedelta(hours=8))
DEMO_VIDEOS = ("intel_people.mp4", "intel_street.mp4", "02_lens_blur.mp4")

DEFAULT_PINS = {
    "C1": {"name": "巴公房子入口", "short": "入口", "zone": "南侧通道", "x": 148, "y": 420},
    "C2": {"name": "黎黄陂路转角", "short": "转角", "zone": "东段路口", "x": 680, "y": 400},
    "C3": {"name": "江岸中心广场", "short": "广场", "zone": "北侧广场", "x": 310, "y": 148},
    "C4": {"name": "老街东侧出口", "short": "出口", "zone": "东门通道", "x": 545, "y": 270},
}


class HeadlessExtractor:
    """Uses local 9.29 MiB yolox_s_int8bq.onnx to strip head/face (upper 38%) when uploading full person photos."""

    def __init__(self, model_path: Path):
        self.net = cv.dnn.readNetFromONNX(str(model_path))
        grid = []
        for stride in (8, 16, 32):
            n = 640 // stride
            grid.extend((x, y, stride) for y in range(n) for x in range(n))
        self.grid = np.asarray(grid, np.float32)

    def extract_headless_if_person(self, img_bytes: bytes) -> tuple[bytes, bool]:
        with Image.open(io.BytesIO(img_bytes)) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            rgb = np.array(im)
        h, w = rgb.shape[:2]
        scale = 640.0 / max(h, w)
        rw, rh = max(1, int(w * scale)), max(1, int(h * scale))
        canvas = np.full((640, 640, 3), 114, np.uint8)
        canvas[:rh, :rw] = cv.resize(rgb, (rw, rh))
        self.net.setInput(cv.dnn.blobFromImage(canvas))
        raw = self.net.forward()[0]
        cls = raw[:, 5:].argmax(1)
        scores = raw[:, 4] * raw[np.arange(len(raw)), cls + 5]
        keep = (scores >= 0.48) & (cls == 0)
        if not keep.any():
            return jpeg(Image.fromarray(rgb)), False
        v, g, sc = raw[keep], self.grid[keep], scores[keep]
        wh = np.exp(v[:, 2:4]) * g[:, 2:]
        xy = (v[:, :2] + g[:, :2]) * g[:, 2:] - wh / 2
        rects = np.hstack([xy, wh])
        ids = cv.dnn.NMSBoxes(rects.tolist(), sc.tolist(), 0.48, 0.55)
        if len(ids) == 0:
            return jpeg(Image.fromarray(rgb)), False
        ids = np.array(ids).reshape(-1)
        bounds = np.clip(np.hstack([xy, xy + wh]) / [rw, rh, rw, rh], 0, 1)
        # Pick largest person box; if person fills >= 25% height, crop strictly lower 62% (remove upper 38% head/face!)
        best_i = max(ids, key=lambda i: (bounds[i, 2] - bounds[i, 0]) * (bounds[i, 3] - bounds[i, 1]))
        x1, y1, x2, y2 = bounds[best_i]
        if (y2 - y1) >= 0.25 and (x2 - x1) >= 0.12:
            cy1 = y1 + (y2 - y1) * 0.38
            crop_rgb = rgb[int(cy1 * h):int(y2 * h), int(x1 * w):int(x2 * w)]
            if crop_rgb.shape[0] >= 32 and crop_rgb.shape[1] >= 24:
                return jpeg(Image.fromarray(crop_rgb)), True
        return jpeg(Image.fromarray(rgb)), False


def forward_to_board(item: dict) -> bool:
    event = f"L07-{item['id']}"
    body = {
        "schemaVersion": 1,
        "source": "local",
        "eventId": event,
        "orderId": "07",
        "cameraId": item["camera"],
        "capturedAt": item["stamp"] + "+08:00",
        "jpeg": base64.b64encode(item["data"]).decode(),
    }
    conn = HTTPConnection("127.0.0.1", int(os.getenv("BOARD_PORT", "3047")), timeout=1.5)
    try:
        conn.request("POST", "/api/alerts", json.dumps(body), {"Content-Type": "application/json"})
        res = conn.getresponse()
        return res.status in (200, 201)
    except (OSError, HTTPException):
        return False
    finally:
        conn.close()


def _eval_image_health(raw_bytes: bytes) -> dict:
    with Image.open(io.BytesIO(raw_bytes)) as im:
        rgb = np.asarray(ImageOps.exif_transpose(im).convert("RGB"))
    return analyze_sequence_health([rgb], fps=2.0, persist_sec=0.0)


def forward_camera_health_to_board(jpeg_bytes: bytes, camera_id: str, health: dict) -> tuple[bool, str]:
    cam = camera_id if camera_id in CAMERAS else "C3"
    digest = hashlib.sha256(jpeg_bytes).hexdigest()[:10]
    event = f"L07-CH-{cam}-{digest}"
    body = {
        "schemaVersion": 1,
        "source": "local",
        "eventId": event,
        "orderId": "07",
        "cameraId": cam,
        "capturedAt": datetime.now(TZ_CN).isoformat(timespec="seconds"),
        "jpeg": base64.b64encode(jpeg_bytes).decode(),
        "alertType": "camera_health",
        "healthIssue": health.get("primary_issue") or health.get("status") or "blur",
        "healthLabel": health.get("label") or "镜头异常",
        "healthAction": health.get("action") or "建议现场检修擦洗",
        "metrics": health.get("metrics") or {},
    }
    conn = HTTPConnection("127.0.0.1", int(os.getenv("BOARD_PORT", "3047")), timeout=2.5)
    try:
        conn.request("POST", "/api/alerts", json.dumps(body), {"Content-Type": "application/json"})
        res = conn.getresponse()
        return res.status in (200, 201), event
    except (OSError, HTTPException):
        return False, event
    finally:
        conn.close()


def create(index: Index) -> Flask:
    app = Flask(__name__)
    app.config.update(MAX_CONTENT_LENGTH=16 * 1024 * 1024, TRUSTED_HOSTS=["127.0.0.1"])
    cameras = {k: dict(v) for k, v in DEFAULT_PINS.items()}
    reviews: dict[str, dict] = {}
    extractor = HeadlessExtractor(ROOT / "models" / "yolox_s_int8bq.onnx")
    data_dir = ROOT / "data"
    ing_dir = data_dir / "ingested"
    ing_dir.mkdir(parents=True, exist_ok=True)
    state_file = data_dir / "state.json"
    ingested_meta: list[dict] = []

    def save_state():
        state_file.write_text(json.dumps({"reviews": reviews, "ingested": ingested_meta}, ensure_ascii=False), encoding="utf-8")

    if state_file.is_file():
        try:
            saved = json.loads(state_file.read_text(encoding="utf-8"))
            if isinstance(saved.get("reviews"), dict):
                reviews.update(saved["reviews"])
            if isinstance(saved.get("ingested"), list):
                restored_rows = []
                for imeta in saved["ingested"]:
                    p = ing_dir / imeta["file"]
                    if p.is_file():
                        ingested_meta.append(imeta)
                        restored_rows.append(row(p.read_bytes(), imeta["camera"], imeta["stamp"]))
                if restored_rows:
                    index.insert(restored_rows)
        except Exception:
            pass

    manifest_path = ROOT / "fixtures" / "real_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else []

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
                "Content-Security-Policy": "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
            }
        )
        return response

    @app.errorhandler(ValueError)
    @app.errorhandler(UnidentifiedImageError)
    @app.errorhandler(Image.DecompressionBombError)
    def invalid(error):
        return {"error": str(error) if type(error) is ValueError else "请检查图片和参数"}, 400

    @app.get("/")
    def home():
        return app.send_static_file("index.html")

    @app.get("/health")
    def health():
        return {"status": "ok", "order": "07", "modelsMb": 11.74, "indexed": len(index.items)}

    @app.get("/count")
    def count():
        return {"count": len(index.items)}

    @app.get("/api/samples")
    def samples():
        # Return curated real-photo query targets (YCB real objects + COCO headless clothing)
        featured = [m for m in manifest if m["id"] in ("003_cracker_box", "006_mustard_bottle", "002_master_chef_can", "coco_clothing_01", "coco_clothing_02")]
        if not featured:
            featured = manifest[:5]
        return {
            "samples": [{"file": m["query"], "label": m["label"], "tag": m["tag"], "id": m["id"]} for m in featured]
        }

    @app.get("/sample/<name>")
    def sample_file(name: str):
        if "/" in name or "\\" in name or not name.lower().endswith((".jpg", ".jpeg", ".png")):
            abort(404)
        p = ROOT / "fixtures" / "real_queries" / name
        if not p.is_file():
            abort(404)
        return send_file(p, mimetype="image/jpeg")

    @app.get("/image/<key>")
    def picture(key: str):
        if key not in index.items:
            abort(404)
        return send_file(io.BytesIO(index.items[key]["data"]), mimetype="image/jpeg", download_name=key + ".jpg")

    @app.get("/demos/<name>")
    def demo_video(name: str):
        if name not in DEMO_VIDEOS:
            abort(404)
        p = ROOT / "demos" / name
        if not p.is_file():
            abort(404)
        return send_file(p, mimetype="video/mp4", conditional=True)

    @app.post("/api/camera-health")
    def api_camera_health():
        if "file" not in request.files:
            return {"error": "缺少图像文件"}, 400
        raw = request.files["file"].read()
        if len(raw) > 12 * 1024 * 1024:
            abort(413)
        return _eval_image_health(raw)

    @app.post("/api/report-camera-health")
    def api_report_camera_health():
        if "file" not in request.files:
            return {"error": "缺少异常画面"}, 400
        raw = request.files["file"].read()
        if len(raw) > 12 * 1024 * 1024:
            abort(413)
        cam = request.form.get("camera", "C3")
        with Image.open(io.BytesIO(raw)) as im:
            clean_im = ImageOps.exif_transpose(im).convert("RGB")
            health = analyze_sequence_health([np.asarray(clean_im)], fps=2.0, persist_sec=0.0)
            clean_jpg = jpeg(clean_im)
        if health.get("healthy", True):
            return {"ok": False, "error": "当前画面检测正常，无需上报镜头异常", "cameraHealth": health}, 400
        forwarded, event = forward_camera_health_to_board(clean_jpg, cam, health)
        return {"ok": True, "eventId": event, "forwarded": forwarded, "cameraHealth": health}

    @app.post("/api/rtsp/snapshot")
    def api_rtsp_snapshot():
        payload = request.get_json(silent=True) or {}
        url = str(payload.get("url", "")).strip()
        if not (url.startswith("rtsp://") or url.startswith("http://")):
            return {"error": "请输入有效的 rtsp:// 或 http:// 视频流地址"}, 400
        cap = cv.VideoCapture(url)
        try:
            cap.set(cv.CAP_PROP_OPEN_TIMEOUT_MSEC, 3000)
            cap.set(cv.CAP_PROP_READ_TIMEOUT_MSEC, 3000)
            ok, bgr = cap.read()
        finally:
            cap.release()
        if not ok or bgr is None:
            return {"error": "无法从该流地址读取实时帧，请核对摄像头网络与认证"}, 400
        rgb = cv.cvtColor(bgr, cv.COLOR_BGR2RGB)
        health = analyze_sequence_health([rgb], fps=2.0, persist_sec=0.0)
        pic = jpeg(Image.fromarray(rgb))
        return {"ok": True, "jpegBase64": base64.b64encode(pic).decode(), "cameraHealth": health}

    @app.get("/api/cameras")
    def get_cameras():
        counts = {k: 0 for k in CAMERAS}
        for it in index.items.values():
            if it["camera"] in counts:
                counts[it["camera"]] += 1
        return {"cameras": [{"id": cid, **meta, "count": counts.get(cid, 0)} for cid, meta in cameras.items()]}

    @app.post("/search")
    def search():
        t0 = time.perf_counter()
        f = request.form
        opts = {k: f.get(k, "") for k in ("date", "start", "end", "camera")}
        raw = request.files["file"].read()
        if len(raw) > 12 * 1024 * 1024:
            abort(413)
        cam_health = _eval_image_health(raw)
        headless_applied = False
        if f.get("autoHeadless", "yes") == "yes":
            pic, headless_applied = extractor.extract_headless_if_person(raw)
        else:
            pic = crop(raw, [f.get("x", "0"), f.get("y", "0"), f.get("r", "1"), f.get("b", "1")], f.get("approved", "yes"))
        result = index.query(picture=pic, minimum=float(f.get("minimum", "0.38")), **opts)
        ms = round((time.perf_counter() - t0) * 1000, 1)
        return {
            **result,
            "ms": ms,
            "headlessApplied": headless_applied,
            "cameraHealth": cam_health,
            "queryPreview": base64.b64encode(pic).decode(),
        }

    @app.post("/api/ingest")
    def ingest():
        """Import a real cross-camera photo into the live local index (auto headless strip if person)."""
        f = request.form
        cam = f.get("camera", "C1")
        stamp = f.get("stamp", datetime.now().strftime("%Y-%m-%dT%H:%M:%S"))
        raw = request.files["file"].read()
        pic, stripped = extractor.extract_headless_if_person(raw)
        item = row(pic, cam, stamp)
        index.insert([item])
        fname = f"{item['id']}.jpg"
        (ing_dir / fname).write_bytes(pic)
        ingested_meta.append({"id": item["id"], "file": fname, "camera": cam, "stamp": stamp})
        save_state()
        return {"ok": True, "id": item["id"], "camera": cam, "stamp": stamp, "headlessApplied": stripped, "total": len(index.items)}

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
        item_id = payload.get("itemId", "")
        if item_id not in index.items:
            return {"error": "未找到抓拍记录"}, 404
        it = index.items[item_id]
        ev = f"L07-{item_id[:8]}"
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        fwd = forward_to_board(it)
        rec = {
            "event": ev,
            "itemId": item_id,
            "camera": it["camera"],
            "cameraName": cameras[it["camera"]]["name"],
            "stamp": it["stamp"],
            "score": float(payload.get("score", 0.0)),
            "state": "pending",
            "operator": "",
            "note": "",
            "forwarded": fwd,
            "logs": [{"time": now[11:], "action": f"轨迹候选送审（{'已推送看板' if fwd else '已入本机复核台'}）", "by": "值班席 A"}],
        }
        reviews[ev] = rec
        save_state()
        return {"ok": True, "event": ev, "forwarded": fwd}

    @app.get("/api/export/csv")
    def export_csv():
        buf = io.StringIO()
        buf.write("\ufeff")
        w = csv.writer(buf)
        w.writerow(["事件编号", "点位", "点位名称", "相似度", "抓拍时间", "复核状态", "备注"])
        st_map = {"pending": "待复核", "confirmed": "已确认", "dismissed": "已排除"}
        for r in reviews.values():
            w.writerow([r["event"], r["camera"], r["cameraName"], f"{round(r['score']*100)}%", r["stamp"], st_map.get(r["state"], r["state"]), r["note"]])
        return Response(
            buf.getvalue(),
            mimetype="text/csv; charset=utf-8",
            headers={"Content-Disposition": "attachment; filename=trace_reviews.csv"},
        )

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
        rec["logs"].append({"time": now, "action": "人工确认" if st == "confirmed" else "排除干扰", "by": "值班席 A", "note": note})
        save_state()
        return {"ok": True, "item": rec}

    return app


if __name__ == "__main__":
    idx = Index(Encoder())
    idx.insert([r for r, _ in fixtures()])
    create(idx).run(host="127.0.0.1", port=int(os.getenv("PORT", "3057")), threaded=True)
