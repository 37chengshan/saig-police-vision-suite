"""Local, still-image-only inference. Coordinates are fractions of the upright image."""
import hashlib
import io
import json
import sys
import time
from collections import Counter, deque
from datetime import datetime
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image, ImageOps
from camera_health import StreamHealthMonitor, analyze_sequence_health

MODEL = Path(__file__).parent / 'models' / 'traffic.onnx'
AUX_MODEL = Path(__file__).parent / 'models' / 'traffic_aux.onnx'
PROFILE = json.loads(MODEL.with_suffix('.json').read_bytes())
TYPES = {0:"person", 1:"bicycle", 2:"car", 3:"motorcycle", 5:"bus", 7:"truck",
         24:"backpack", 25:"umbrella", 28:"suitcase", 43:"knife"}
FULL = [[0,0],[1,0],[1,1],[0,1]]


def image_with_meta(data):
    with Image.open(io.BytesIO(data), formats=["JPEG","PNG"]) as im:
        if im.width * im.height > 24000000 or getattr(im,"n_frames",1) != 1:
            raise ValueError("请使用 2400 万像素以内的单张图片")
        exif_stripped = bool(im.getexif().get(0x8825) or b'GPSLatitude' in data or b'GPSLongitude' in data)
        if im.format=='JPEG':
            im.draft('RGB',(960,960))
        return np.array(ImageOps.exif_transpose(im).convert("RGB")), exif_stripped


def image(data):
    rgb, _ = image_with_meta(data)
    return rgb


class DfineTrafficDetector:
    """High-accuracy 240 MB D-FINE-XL (HGNetv2-XL FP16 on MPS/CUDA) 6-class traffic detector."""

    TRAFFIC_IDS = {0: "person", 1: "bicycle", 2: "car", 3: "motorcycle", 5: "bus", 7: "truck"}
    GROUP_MAP = {"person": "person", "bicycle": "bike", "car": "motor", "motorcycle": "motor", "bus": "motor", "truck": "motor"}

    def __init__(self, model_dir: Path, device: str = "mps", fp16: bool = True):
        import torch
        from transformers import AutoImageProcessor, DFineForObjectDetection
        self._torch = torch
        self.device = device
        self.fp16 = fp16
        self.proc = AutoImageProcessor.from_pretrained(str(model_dir), local_files_only=True)
        self.model = DFineForObjectDetection.from_pretrained(str(model_dir), local_files_only=True)
        self.model = self.model.to(device, dtype=torch.float16 if fp16 else torch.float32).eval()
        self.model_name = "D-FINE-XL (HGNetv2-XL FP16)"
        self.model_bytes = int((model_dir / "model.safetensors").stat().st_size)
        # Warm up MPS/CUDA kernels once
        self.detect(np.zeros((480, 640, 3), dtype=np.uint8), threshold=0.5, fast=True)

    def detect(self, rgb: np.ndarray, threshold: float = 0.22, fast: bool = False) -> list[dict]:
        torch = self._torch
        h, w = rgb.shape[:2]
        base = max(0.18, min(0.90, float(threshold)))
        per_grp = {
            "person": max(0.24, base * 1.05),
            "motor": max(0.22, base * 0.95),
            "bike": max(0.20, base * 0.90),
        }
        floor_thr = min(per_grp.values())
        pil_img = Image.fromarray(rgb)
        inp = self.proc(images=pil_img, return_tensors="pt")
        if self.fp16:
            inp = {k: (v.to(self.device, dtype=torch.float16) if v.is_floating_point() else v.to(self.device)) for k, v in inp.items()}
        else:
            inp = {k: v.to(self.device) for k, v in inp.items()}
        with torch.inference_mode():
            out = self.model(**inp)
        out.logits = out.logits.float().cpu()
        out.pred_boxes = out.pred_boxes.float().cpu()
        res = self.proc.post_process_object_detection(out, threshold=floor_thr, target_sizes=[(h, w)])[0]
        cands = []
        for sc, lb, bx in zip(res["scores"].numpy(), res["labels"].numpy(), res["boxes"].numpy()):
            kind = self.TRAFFIC_IDS.get(int(lb))
            if not kind:
                continue
            grp = self.GROUP_MAP[kind]
            sc_f = float(sc)
            if sc_f < per_grp[grp]:
                continue
            x1 = float(np.clip(bx[0] / w, 0.0, 1.0))
            y1 = float(np.clip(bx[1] / h, 0.0, 1.0))
            x2 = float(np.clip(bx[2] / w, 0.0, 1.0))
            y2 = float(np.clip(bx[3] / h, 0.0, 1.0))
            if x2 > x1 and y2 > y1:
                cands.append((sc_f, grp, kind, [round(x1, 5), round(y1, 5), round(x2, 5), round(y2, 5)]))
        cands.sort(key=lambda x: -x[0])
        kept = []
        for sc_f, grp, kind, bx in cands:
            if all(self.GROUP_MAP[k["kind"]] != grp or overlap(bx, k["box"]) < 0.62 for k in kept):
                kept.append(dict(kind=kind, score=round(sc_f, 5), box=bx))
        return kept


def Detector():
    import os
    _p = Path(__file__).resolve()
    _cands = [
        Path(os.environ["DFINE_XL_DIR"]) if os.getenv("DFINE_XL_DIR") else None,
        _p.parents[2] / "models" / "dfine-xl",
        _p.parents[3] / "models" / "dfine-xl",
        _p.parents[3] / "saig-police-vision-suite-publish" / "models" / "dfine-xl",
        _p.parents[4] / "delivery" / "item46" / "02" / "best8",
    ]
    dfine_dir = next((c for c in _cands if c is not None and (c / "model.safetensors").is_file()), _p.parents[3] / "models" / "dfine-xl")
    if os.getenv("USE_TINY_ONNX", "0") != "1" and (dfine_dir / "model.safetensors").is_file():
        try:
            import site as _site
            for _sp in (*_site.getsitepackages(), _site.getusersitepackages(), "/opt/homebrew/lib/python3.12/site-packages"):
                if _sp and os.path.isdir(_sp) and _sp not in sys.path:
                    sys.path.append(_sp)
            import torch
            if torch.cuda.is_available():
                d = DfineTrafficDetector(dfine_dir, device="cuda", fp16=True)
                print("[#02] Loaded D-FINE-XL (240 MB, FP16) on cuda", file=sys.stderr, flush=True)
                return d
            if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
                d = DfineTrafficDetector(dfine_dir, device="mps", fp16=True)
                print("[#02] Loaded D-FINE-XL (240 MB, FP16) on mps", file=sys.stderr, flush=True)
                return d
        except Exception as exc:
            print(f"[#02] D-FINE-XL init fallback to TrafficDetector ONNX: {exc}", file=sys.stderr, flush=True)

    from traffic_onnx import TrafficDetector
    if not MODEL.is_file() or hashlib.sha256(MODEL.read_bytes()).hexdigest() != PROFILE['sha256']:
        raise ValueError('请核对本地车辆识别模型及其校验值')
    aux_path = None
    if PROFILE.get('aux_sha256') and AUX_MODEL.is_file():
        if hashlib.sha256(AUX_MODEL.read_bytes()).hexdigest() != PROFILE['aux_sha256']:
            raise ValueError('请核对辅助车辆识别模型及其校验值')
        aux_path = AUX_MODEL
    cv.setNumThreads(2)
    return TrafficDetector(
        MODEL,
        aux_path=aux_path,
        flip_aux=True,
        class_thresholds=PROFILE.get('class_thresholds'),
        wbf_weights=tuple(PROFILE.get('wbf_weights', (1.0, 1.15, 0.9))),
    )


def foot(box):
    x,y,r,b = box
    return ((x+r)/2,b)


def overlap(a,b):
    x,y,r,s = a
    u,v,w,z = b
    intersect = max(0,min(r,w)-max(x,u))*max(0,min(s,z)-max(y,v))
    return intersect/max(1e-9,(r-x)*(s-y)+(w-u)*(z-v)-intersect)


class Sequence:
    """Short adjacent-frame overlap tracks, isolated per point and batch."""
    def __init__(self):
        self.last = None
        self.prev = []
        self.index = 0
        self.counts = Counter()
        self.history = deque(maxlen=600)
        self.frames = deque(maxlen=11)
        self.seen = set()
        self.level = 0
        self.flags = set()
        self.stationary = {}
        self.tracks = {}
        self.speed_ema = {}
        self.health_mon = StreamHealthMonitor(confirm_frames=2)

    def update(self, boxes, zone=FULL, limits=(5,10,15), stamp=None, frame="", density=None, road_width_m=8.0):
        contour = np.asarray(zone,np.float32)
        if (contour.ndim!=2 or contour.shape[1]!=2 or len(contour)<3
                or not np.isfinite(contour).all() or (contour<0).any()
                or (contour>1).any() or abs(cv.contourArea(contour)) < .001):
            raise ValueError("区域需要至少三个有效顶点")
        if len(limits)!=3 or not 0<limits[0]<limits[1]<limits[2]:
            raise ValueError("阈值须为递增正数")
        if stamp is not None:
            if frame in self.seen or (self.last is not None and stamp<=self.last):
                raise ValueError("请按时间递增添加不同抓拍")
            if self.last is not None and stamp-self.last>2:
                self.prev = []
                self.history.clear()
                self.frames.clear()
                self.level = 0
                self.interactions = {}
                self.falls = {}
                self.cover_pairs = {}
                self.tracks.clear()
                self.speed_ema.clear()
            self.seen.add(frame)
            self.frames.append(frame)
        else:
            self.__init__()
        elapsed = stamp-self.last if stamp is not None and self.last is not None else 0
        if elapsed>2:
            self.stationary.clear()
            self.flags.clear()
        self.last = stamp
        for d in boxes:
            d["margin"] = cv.pointPolygonTest(contour,foot(d["box"]),True)
            d["inside"] = d["margin"]>=0
        # Combined IoU + center-distance matching for stable multi-frame vehicle speed tracking
        def _same_cls(a, b):
            if a == b:
                return True
            motor_set = {"car", "truck", "bus"}
            bike_set = {"bicycle", "motorcycle"}
            return (a in motor_set and b in motor_set) or (a in bike_set and b in bike_set)

        cand = []
        for i, d in enumerate(boxes):
            fx, fy = foot(d["box"])
            bw = max(0.02, d["box"][2] - d["box"][0])
            bh = max(0.02, d["box"][3] - d["box"][1])
            scale = max(bw, bh)
            for j, p in enumerate(self.prev):
                if not _same_cls(d["kind"], p["kind"]):
                    continue
                iou = overlap(d["box"], p["box"])
                px, py = foot(p["box"])
                dist = float(np.hypot(fx - px, fy - py))
                max_dist = max(0.09, scale * 1.45)
                if iou >= 0.15 or dist <= max_dist:
                    score = iou * 2.0 + max(0.0, 1.0 - dist / max_dist)
                    cand.append((score, i, j))
        cand.sort(reverse=True)
        used, matched = set(), set()
        for _score, i, j in cand:
            if i in matched or j in used:
                continue
            d, p = boxes[i], self.prev[j]
            d["track"] = p["track"]
            d["present"] = p.get("present", 0) + elapsed
            if elapsed > 0:
                d["from"] = foot(p["box"])
                d["speed"] = round(float(np.linalg.norm(np.subtract(foot(d["box"]), foot(p["box"])))) / elapsed, 4)
            if abs(d["margin"]) < min(.003, (d["box"][2] - d["box"][0]) * .015):
                d["inside"] = p["inside"]
            if d["inside"] != p["inside"]:
                d["entered"] = d["inside"]
                self.counts[d["kind"] + ("_in" if d["inside"] else "_out")] += 1
            used.add(j)
            matched.add(i)
        for i, d in enumerate(boxes):
            if i not in matched:
                self.index += 1
                d["track"] = self.index

        # Monocular perspective-calibrated speed estimation (km/h) + 10-frame trajectory trails
        road_w = max(3.0, min(30.0, float(road_width_m or 8.0)))
        active_tids = set()
        for d in boxes:
            tid = d["track"]
            active_tids.add(tid)
            fx, fy = foot(d["box"])
            bw = max(0.015, d["box"][2] - d["box"][0])
            bh = max(0.015, d["box"][3] - d["box"][1])
            hist = self.tracks.setdefault(tid, deque(maxlen=12))
            t_cur = float(stamp) if stamp is not None else 0.0
            hist.append((t_cur, fx, fy, bw, bh))
            d["trail"] = [[round(pt[1], 4), round(pt[2], 4)] for pt in list(hist)[-8:]]
            kmh = 0.0
            if stamp is not None and len(hist) >= 2:
                # Use multi-frame span (up to 3 steps back, ~0.6-1.8s) to suppress box jitter
                ref = hist[-min(len(hist), 4)]
                dt = t_cur - ref[0]
                if 0.08 <= dt <= 3.5:
                    dx = fx - ref[1]
                    dy = fy - ref[2]
                    # Perspective depth factor: upper image (far) spans more meters per pixel than lower (near)
                    y_mid = max(0.12, min(0.98, (fy + ref[2]) * 0.5))
                    persp_scale = road_w * (1.42 - 0.72 * y_mid)
                    # Vertical ground displacement suffers foreshortening (~1.8x horizontal)
                    disp_m = float(np.hypot(dx * persp_scale, dy * persp_scale * 1.65))
                    # Blend with physical vehicle length anchor when box is clear
                    ref_len = {"car": 4.5, "bus": 9.0, "truck": 6.8, "motorcycle": 1.85, "bicycle": 1.75, "person": 0.55}.get(d["kind"])
                    if ref_len and bw >= 0.035:
                        m_per_norm = ref_len / max(0.035, (bw + ref[3]) * 0.5)
                        disp_anchor = float(np.hypot(dx, dy * 1.65)) * min(road_w * 2.2, max(road_w * 0.45, m_per_norm))
                        disp_m = 0.60 * disp_m + 0.40 * disp_anchor
                    raw_kmh = (disp_m / dt) * 3.6
                    # Filter static detector jitter (< 1.4 km/h -> 0) and clamp to physically plausible bounds
                    cap_kmh = 18.0 if d["kind"] == "person" else (48.0 if d["kind"] in ("bicycle", "motorcycle") else 88.0)
                    raw_kmh = 0.0 if raw_kmh < 1.4 else min(cap_kmh, raw_kmh)
                    prev_ema = self.speed_ema.get(tid)
                    kmh = raw_kmh if prev_ema is None else (0.48 * raw_kmh + 0.52 * prev_ema)
                    self.speed_ema[tid] = kmh
            d["speed_kmh"] = round(float(kmh), 1)
        # Prune stale tracks
        if len(self.tracks) > 64:
            for k in list(self.tracks):
                if k not in active_tids:
                    self.tracks.pop(k, None)
                    self.speed_ema.pop(k, None)
        anchors = {}
        for d in boxes:
            if d["inside"] and d["kind"]=="person" and stamp is not None:
                point = foot(d["box"])
                origin,since = self.stationary.get(d["track"],(point,stamp))
                if np.linalg.norm(np.subtract(point,origin))>.065:
                    origin,since=point,stamp
                anchors[d["track"]] = origin,since
                d["still"] = stamp-since
        self.stationary = anchors
        self.prev = boxes
        n = density["count"] if density else sum(d["inside"] and d["kind"]=="person" for d in boxes)
        if stamp is not None:
            self.history.append((stamp,n))
        level = sum(n>=v for v in limits)
        trigger = level>self.level
        self.level = level
        curve = list(self.history)
        forecast = None
        if len(curve)>=5:
            recent = np.array([(t-stamp,k) for t,k in curve if stamp-t<=300])
            slope = np.polyfit(recent[:,0],recent[:,1],1)[0]
            scale=min(1,(stamp-curve[0][0])/300)
            forecast = [max(0,round(n+60*i*float(slope)*scale)) for i in range(1,11)]
        veh_speeds = [d["speed_kmh"] for d in boxes if d["kind"] in ("bicycle", "motorcycle", "car", "bus", "truck") and d.get("speed_kmh", 0) >= 1.4]
        avg_speed = round(float(np.mean(veh_speeds)), 1) if veh_speeds else 0.0
        max_speed = round(float(max(veh_speeds)), 1) if veh_speeds else 0.0
        return dict(objects=boxes, people=n, flow=dict(self.counts), level=level,
                    trigger=trigger, curve=curve, forecast=forecast, frames=list(self.frames),
                    avg_speed_kmh=avg_speed, max_speed_kmh=max_speed, road_width_m=round(road_w, 1))


def run():
    import base64, os
    from rules import evaluate
    tier = os.environ.get("VISION_TIER", "cpu").lower()
    gpu_engine = None
    gpu_ready = False
    if tier == "gpu":
        try:
            from gpu_ensemble import GpuEnsembleDetector
            gpu_engine = GpuEnsembleDetector()
            gpu_ready = True
        except Exception:
            gpu_engine = None
            tier = "cpu"
    cpu_engine = Detector()
    sessions = {}
    for line in sys.stdin:
        try:
            start = time.perf_counter()
            req = json.loads(line)
            req_tier = str(req.get("tier") or tier).lower()
            use_gpu = req_tier == "gpu" and gpu_ready and gpu_engine is not None
            engine = gpu_engine if use_gpu else cpu_engine
            if req.get("warmup"):
                dummy = np.random.default_rng(42).integers(0,256,(640,640,3),dtype=np.uint8)
                engine.detect(dummy, PROFILE['threshold'], fast=True) if not use_gpu else engine.detect(dummy, PROFILE['threshold'])
                print(json.dumps(dict(
                    model=getattr(engine, 'model_name', PROFILE['model']),
                    tier='gpu' if use_gpu else 'cpu',
                    gpuAvailable=gpu_ready,
                    bytes=getattr(engine, 'model_bytes', PROFILE.get('bytes', 20140214)),
                    ms=round((time.perf_counter()-start)*1000)
                )), flush=True)
                continue
            if req.get("rtspGrab"):
                uri = str(req.get("uri") or "").strip()
                if not uri:
                    raise ValueError("请输入私有局域网 RTSP/ONVIF 流地址或摄像头编号")
                cap = cv.VideoCapture(int(uri) if uri.isdigit() else uri)
                try:
                    if not cap.isOpened():
                        raise ValueError("无法打开视频流，请检查本机摄像头权限或局域网 RTSP 地址")
                    ok_f, bgr_f = cap.read()
                    if not ok_f or bgr_f is None:
                        raise ValueError("读取流帧失败")
                    ok_e, buf_f = cv.imencode(".jpg", bgr_f, [int(cv.IMWRITE_JPEG_QUALITY), 85])
                    if not ok_e:
                        raise ValueError("帧编码失败")
                    raw_b = buf_f.tobytes()
                finally:
                    cap.release()
                rgb = cv.cvtColor(bgr_f, cv.COLOR_BGR2RGB)
                req["data"] = base64.b64encode(raw_b).decode("ascii")
                data = raw_b
                exif_stripped = False
            else:
                data = base64.b64decode(req["data"], validate=True)
                rgb, exif_stripped = image_with_meta(data)
            if req.get("cameraHealthOnly"):
                res_h = analyze_sequence_health([rgb], fps=2.0, persist_sec=0.0)
                print(json.dumps(res_h), flush=True)
                continue
            if req.get('mode') != '02':
                raise ValueError('仅支持车辆穿行识别')
            threshold = float(req.get('threshold',PROFILE['threshold']))
            if not .05<=threshold<=.95:
                raise ValueError("置信度超出范围")
            fast_mode = bool(req.get('videoFrame') or req.get('fast'))
            objects = engine.detect(rgb, threshold) if use_gpu else engine.detect(rgb, threshold, fast=fast_mode)
            stamp = None
            if req.get('capturedAt'):
                dt = datetime.fromisoformat(req['capturedAt'])
                if dt.tzinfo is None:
                    raise ValueError('抓拍时间需要时区')
                stamp = dt.timestamp()
            key = (req['batch'], req['cameraId'], json.dumps(req['zone']),
                   tuple(req['limits']), threshold, bool(req.get('electric')), json.dumps(req.get('walk')))
            if len(sessions)>=16 and key not in sessions:
                del sessions[next(iter(sessions))]
            seq = sessions.setdefault(key,Sequence()) if stamp is not None else Sequence()
            digest = hashlib.sha256(data).hexdigest()
            # A stationary video can contain identical consecutive decoded frames.
            frame = f'{stamp}:{digest}' if req.get('videoFrame') and stamp is not None else digest
            road_w = float(req.get("roadWidthM", 8.0))
            result = seq.update(objects, req['zone'], req['limits'], stamp, frame, road_width_m=road_w)
            result.update(evaluate(seq,result,req,rgb))
            cam_health = seq.health_mon.update(rgb) if stamp is not None else analyze_sequence_health([rgb], fps=2.0, persist_sec=0.0)
            result["camera_health"] = cam_health
            result["tier"] = "gpu" if use_gpu else "cpu"
            result["gpuAvailable"] = gpu_ready
            if req_tier == "gpu" and not use_gpu:
                result["tierNote"] = "未检测到 ≥6GB NVIDIA GPU，已自动使用 19.21 MiB CPU 轻量档"
            result["exifStripped"] = exif_stripped
            # When GPS EXIF was stripped, re-encode clean RGB preview so location metadata never leaks.
            if not req.get("noPreview"):
                if exif_stripped:
                    ok_clean, clean_buf = cv.imencode(".jpg", cv.cvtColor(rgb, cv.COLOR_RGB2BGR), [int(cv.IMWRITE_JPEG_QUALITY), 88])
                    result["jpeg"] = base64.b64encode(clean_buf.tobytes()).decode("ascii") if ok_clean else ""
                else:
                    result["jpeg"]=req["data"]
            result["ms"] = round((time.perf_counter()-start)*1000)
            print(json.dumps(result),flush=True)
        except Exception as exc:
            print(json.dumps({"error":str(exc) if isinstance(exc,ValueError)
                              else "无法读取图片，请检查格式与参数"}),flush=True)


if __name__=="__main__":
    run()
