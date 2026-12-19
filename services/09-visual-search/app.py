import base64
import hashlib
import io
import json
import os
import threading
import time
import zipfile
from datetime import datetime, timedelta, timezone
from http.client import HTTPConnection, HTTPException
import cv2 as cv
import numpy as np
from flask import Flask, request, send_file, abort
from PIL import UnidentifiedImageError, Image, ImageOps
from camera_health import ISSUE_META, analyze_frame_health, analyze_sequence_health
from engine import ROOT, CAMERAS, Encoder, Index, fixtures, row, crop, jpeg, filters, _image_color_profile, _color_bonus

TZ_CN = timezone(timedelta(hours=8))
DEMO_VIDEOS = ("intel_street.mp4", "supervisely_crowd.mp4", "04_lens_raindrops.mp4")


def submit(item, order):
    if order not in ("07", "09"):
        raise ValueError("订单号无效")
    event = f"L{order}-{item['id']}"
    body = dict(
        schemaVersion=1, source="local", eventId=event, orderId=order,
        cameraId=item["camera"], capturedAt=item["stamp"] + "+08:00",
        jpeg=base64.b64encode(item["data"]).decode(),
    )
    conn = HTTPConnection("127.0.0.1", int(os.getenv("BOARD_PORT", "3047")), timeout=4)
    try:
        conn.request("POST", "/api/alerts", json.dumps(body), {"Content-Type": "application/json"})
        res = conn.getresponse()
        if res.status not in (200, 201) or json.load(res).get("eventId") != event:
            raise ValueError("请查看本机看板，送审未确认")
        return {"event": event}
    except (OSError, HTTPException):
        raise ValueError("复核看板未连接，未确认送达")
    finally:
        conn.close()


def _eval_image_health(raw_bytes: bytes) -> dict:
    with Image.open(io.BytesIO(raw_bytes)) as im:
        rgb = np.asarray(ImageOps.exif_transpose(im).convert("RGB"))
    return analyze_sequence_health([rgb], fps=2.0, persist_sec=0.0)


def forward_camera_health_to_board(jpeg_bytes: bytes, camera_id: str, health: dict) -> tuple[bool, str]:
    cam = camera_id if camera_id in CAMERAS else "C4"
    digest = hashlib.sha256(jpeg_bytes).hexdigest()[:10]
    event = f"L09-CH-{cam}-{digest}"
    body = {
        "schemaVersion": 1,
        "source": "local",
        "eventId": event,
        "orderId": "09",
        "cameraId": cam,
        "capturedAt": datetime.now(TZ_CN).isoformat(timespec="seconds"),
        "jpeg": base64.b64encode(jpeg_bytes).decode(),
        "alertType": "camera_health",
        "healthIssue": health.get("primary_issue") or health.get("status") or "raindrop",
        "healthLabel": health.get("label") or "镜头异常",
        "healthAction": health.get("action") or "建议擦镜头或开启雨刷/加热",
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


def create(index: Index):
    app = Flask(__name__)
    app.config.update(MAX_CONTENT_LENGTH=13 * 1024 * 1024, TRUSTED_HOSTS=["127.0.0.1"])
    encoders = {getattr(index.encoder, "backend", "chinese_clip"): index.encoder}
    raw_library = [dict(r) for r in index.items.values()]
    infer_lock = threading.Lock()
    text_cache: dict[tuple[str, str], np.ndarray] = {}

    @app.before_request
    def guard():
        if request.method == "POST" and (
            request.headers.get("Origin") != "http://" + request.host
            or request.headers.get("X-Desk") != "1"
        ):
            abort(403)

    @app.after_request
    def headers(response):
        response.headers.update({
            "Content-Security-Policy": "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        })
        return response

    @app.errorhandler(ValueError)
    @app.errorhandler(UnidentifiedImageError)
    @app.errorhandler(Image.DecompressionBombError)
    def invalid(error):
        return {"error": str(error) if type(error) == ValueError and str(error)[:1] > "\u3000" else "请检查图片和参数"}, 400

    @app.get("/")
    def home():
        return app.send_static_file("index.html")

    @app.get("/health")
    def health():
        return {
            "ok": True,
            "service": "saig-09-retrieval",
            "product": "语图快搜",
            "offline": True,
            "advisory_only": True,
            "backend": getattr(index.encoder, "backend", "chinese_clip"),
            "model_name": getattr(index.encoder, "display_name", "本地图文语义高精引擎（离线半精度）"),
            "weight_mb": getattr(index.encoder, "weight_mb", 0),
            "count": len(index.items),
        }

    @app.get("/count")
    def count():
        return {"count": len(index.items)}

    @app.get("/image/<key>")
    def picture(key):
        if key not in index.items:
            abort(404)
        return send_file(io.BytesIO(index.items[key]["data"]), mimetype="image/jpeg", download_name=key + ".jpg")

    @app.get("/demos/<name>")
    def demo_video(name):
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
        cam = request.form.get("camera", "C4")
        with Image.open(io.BytesIO(raw)) as im:
            clean_im = ImageOps.exif_transpose(im).convert("RGB")
            health = analyze_sequence_health([np.asarray(clean_im)], fps=2.0, persist_sec=0.0)
            clean_jpg = jpeg(clean_im)
        if health.get("healthy", True):
            return {"ok": False, "error": "当前画面检测正常，无需上报镜头异常", "cameraHealth": health}, 400
        forwarded, event = forward_camera_health_to_board(clean_jpg, cam, health)
        return {"ok": True, "eventId": event, "forwarded": forwarded, "cameraHealth": health}

    @app.post("/api/live-match")
    def api_live_match():
        t0 = time.perf_counter()
        if "file" not in request.files:
            return {"error": "缺少实时画面帧"}, 400
        raw = request.files["file"].read()
        if len(raw) > 12 * 1024 * 1024:
            abort(413)
        query_text = request.form.get("text", "").strip()[:128]
        with Image.open(io.BytesIO(raw)) as im:
            clean_im = ImageOps.exif_transpose(im).convert("RGB")
            rgb = np.asarray(clean_im)
            clean_jpg = jpeg(clean_im)
        cam_health = analyze_sequence_health([rgb], fps=2.0, persist_sec=0.0)
        if not query_text:
            return {
                "matched": False, "tier": "仅监测画质", "tierKey": "low", "barPct": 0,
                "score": 0.0, "rankInLibrary": None, "totalLibrary": len(index.items),
                "cameraHealth": cam_health, "ms": round((time.perf_counter() - t0) * 1000, 1),
                "backend": getattr(index.encoder, "backend", "chinese_clip"),
            }
        clean_text, _, _, _, _ = filters(query_text)
        if not clean_text:
            clean_text = query_text
        backend = getattr(index.encoder, "backend", "chinese_clip")
        with infer_lock:
            ckey = (backend, clean_text)
            q_vec = text_cache.get(ckey)
            if q_vec is None:
                q_vec = index.encoder.encode(text=clean_text)[0]
                if len(text_cache) > 64:
                    text_cache.clear()
                text_cache[ckey] = q_vec
            f_vec = index.encoder.encode(images=[clean_jpg])[0]
            mean_v = index._mean_vec
            if mean_v is not None:
                cvec = f_vec - 0.55 * mean_v
                cvec = cvec / max(float(np.linalg.norm(cvec)), 1e-8)
                score = float(q_vec @ cvec) + _color_bonus(clean_text, _image_color_profile(clean_jpg))
                lib_scores = []
                for r in index.items.values():
                    rv = r["vector"] - 0.55 * mean_v
                    rv = rv / max(float(np.linalg.norm(rv)), 1e-8)
                    lib_scores.append(float(q_vec @ rv) + _color_bonus(clean_text, r.get("colors") or {}))
            else:
                score = float(q_vec @ f_vec)
                lib_scores = [float(q_vec @ r["vector"]) for r in index.items.values()]
        total = len(lib_scores)
        higher = sum(1 for s in lib_scores if s > score)
        rank = higher + 1
        s_max = max(lib_scores) if lib_scores else score
        s_min = min(lib_scores) if lib_scores else 0.0
        span = max(1e-4, s_max - s_min)
        rel = max(0.0, min(1.0, (score - s_min) / span)) if total else max(0.0, min(1.0, score))
        top_ratio = rank / max(1, total + 1)
        if top_ratio <= 0.12 or score >= s_max - 0.025:
            matched, tier, tier_key, bar = True, "高度匹配", "high", min(98, max(82, int(round(82 + rel * 16))))
        elif top_ratio <= 0.30 or rel >= 0.62:
            matched, tier, tier_key, bar = True, "较匹配", "medium", min(81, max(62, int(round(62 + rel * 19))))
        else:
            matched, tier, tier_key, bar = False, "未命中", "low", min(56, max(20, int(round(20 + rel * 36))))
        return {
            "query": clean_text,
            "score": round(score, 4),
            "rankInLibrary": rank,
            "totalLibrary": total,
            "matched": matched,
            "tier": tier,
            "tierKey": tier_key,
            "barPct": bar,
            "cameraHealth": cam_health,
            "ms": round((time.perf_counter() - t0) * 1000, 1),
            "backend": backend,
        }

    @app.post("/api/library/health-scan")
    def api_library_health_scan():
        t0 = time.perf_counter()
        issues_list = []
        by_issue: dict[str, int] = {}
        total = len(index.items)
        for item in index.items.values():
            try:
                arr = np.frombuffer(item["data"], dtype=np.uint8)
                bgr = cv.imdecode(arr, cv.IMREAD_COLOR)
                if bgr is None:
                    continue
                rgb = cv.cvtColor(bgr, cv.COLOR_BGR2RGB)
                m, _ = analyze_frame_health(rgb, None)
                if m["issues"]:
                    code = m["issues"][0]
                    meta = ISSUE_META.get(code, {"label": "画质异常", "action": "建议人工复查", "severity": "warn"})
                    by_issue[code] = by_issue.get(code, 0) + 1
                    issues_list.append({
                        "id": item["id"],
                        "camera": item["camera"],
                        "stamp": item["stamp"],
                        "issue": code,
                        "label": meta["label"],
                        "action": meta["action"],
                        "severity": meta["severity"],
                        "metrics": {
                            "sharpness_lap": round(float(m["lap_var"]), 1),
                            "occlusion_pct": round(float(m["occluded_ratio"]) * 100.0, 1),
                            "raindrop_blobs": int(m["drop_blobs"]),
                            "brightness": round(float(m["mean_luma"]), 1),
                        },
                    })
            except Exception:
                continue
        issues_list.sort(key=lambda x: (x["severity"] != "danger", x["metrics"]["sharpness_lap"]))
        return {
            "summary": {
                "total": total,
                "healthy": max(0, total - len(issues_list)),
                "abnormal": len(issues_list),
                "byIssue": by_issue,
                "ms": round((time.perf_counter() - t0) * 1000, 1),
            },
            "items": issues_list[:48],
        }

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

    @app.post("/model")
    def switch_model():
        mode = request.form.get("mode", "chinese_clip").strip().lower()
        if mode not in ("chinese_clip", "tiny"):
            abort(400)
        if mode not in encoders:
            encoders[mode] = Encoder(mode=mode)
        enc = encoders[mode]
        cache_file = ROOT / f"demo_{enc.backend}.npz"
        fresh = Index(enc)
        cur_rows = [{k: v for k, v in r.items() if k != "vector"} for r in index.items.values()]
        fresh.insert(cur_rows, cache_file)
        index.encoder = enc
        index.items = fresh.items
        return health()

    @app.post("/search")
    def search():
        t = time.perf_counter()
        f = request.form
        opts = {k: f.get(k, "") for k in ("date", "start", "end", "camera")}
        with infer_lock:
            if f.get("mode") == "07":
                result = index.query(picture=selection(), minimum=float(f.get("minimum", ".65")), **opts)
            elif f.get("mode") == "09":
                top_k = int(f.get("top_k", "9"))
                result = index.query(description=f.get("text", "").strip()[:128], top_k=top_k, **opts)
            else:
                abort(400)
        return {**result, "ms": round((time.perf_counter() - t) * 1000), "backend": getattr(index.encoder, "backend", "chinese_clip")}

    def selection():
        data = request.files["file"].read()
        if len(data) > 12 * 1024 * 1024:
            abort(413)
        return crop(data, request.form.get("box", "").split(","), request.form.get("approved"))

    regions = None

    @app.post("/auto")
    def auto():
        nonlocal regions
        f = request.form
        if f.get("approved") != "yes":
            raise ValueError("请先核验素材授权和来源")
        data = request.files["file"].read()
        if len(data) > 12 * 1024 * 1024:
            abort(413)
        if any(mark in data.lower() for mark in (b"aigc", b"c2pa", b"ai generated", "ai生成".encode())):
            raise ValueError("请勿使用生成素材")
        cam_health = _eval_image_health(data)
        site = f.get("site") if f.get("site") in CAMERAS else "C3"
        stamp = f.get("stamp") or datetime.now(TZ_CN).strftime("%Y-%m-%dT%H:%M:%S")
        extracted = []
        try:
            if regions is None:
                from regions import Regions
                regions = Regions()
            extracted = [pic for _, pic in regions.extract(data)]
        except Exception:
            extracted = []
        if not extracted:
            with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as im:
                clean_im = ImageOps.exif_transpose(im).convert("RGB")
                top = int(clean_im.height * 0.25) if clean_im.height >= 32 else 0
                cropped = clean_im.crop((0, top, clean_im.width, clean_im.height))
                extracted = [jpeg(cropped)]
        rows = [row(pic, site, stamp) for pic in extracted]
        if rows:
            with infer_lock:
                index.insert(rows)
        return {"count": len(index.items), "ids": [r["id"] for r in rows], "cameraHealth": cam_health}

    @app.post("/insert")
    def insert():
        f = request.form
        item = row(selection(), f["site"], f["stamp"])
        index.insert([item])
        return {"count": len(index.items), "id": item["id"]}

    @app.post("/library")
    def switch():
        mode = request.form.get("library")
        if mode not in ["empty", "demo"]:
            abort(400)
        fresh = Index(index.encoder)
        if mode == "demo":
            fresh.insert([r for r, _ in fixtures()], ROOT / f"demo_{getattr(index.encoder, 'backend', 'chinese_clip')}.npz")
        index.items = fresh.items
        return count()

    @app.post("/remove")
    def remove():
        index.items.pop(request.form["id"], None)
        return count()

    @app.post("/review")
    def review():
        key = request.form["id"]
        if key not in index.items:
            abort(404)
        return submit(index.items[key], request.form["mode"])

    @app.post("/export")
    def export():
        keys = list(dict.fromkeys(request.form.getlist("id")))
        if not 1 <= len(keys) <= 20 or not all(k in index.items for k in keys):
            abort(400)
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w") as z:
            for k in keys:
                r = index.items[k]
                z.writestr(f"{r['camera']}_{r['stamp'].replace(':', '-')}_{k}.jpg", r["data"])
            z.writestr("说明.txt", "外观相似提示，仅供人工复核。\n" + (ROOT / "fixtures/README.md").read_text(encoding="utf-8"))
        out.seek(0)
        return send_file(out, mimetype="application/zip", download_name="candidates.zip", as_attachment=True)

    return app


if __name__ == "__main__":
    enc = Encoder()
    idx = Index(enc)
    idx.insert([r for r, _ in fixtures()], ROOT / f"demo_{enc.backend}.npz")
    create(idx).run(host="127.0.0.1", port=int(os.getenv("PORT", "3146")), threaded=True)
