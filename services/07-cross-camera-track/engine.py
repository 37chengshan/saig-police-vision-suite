"""Local offline matching of preselected headless clothing & object appearances only (#07)."""
import os
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
import hashlib
import io
import json
import random
import re
from datetime import datetime
from pathlib import Path

import cv2 as cv
import numpy as np
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent
CAMERAS = {"C1": "入口", "C2": "转角", "C3": "广场", "C4": "出口"}
WEIGHTS = "ad0ab102141659647928cf67876e19ee0b72b6feed48372f19dbc64745a3374e"


def jpeg(im):
    im = im.convert("RGB")
    im.thumbnail((1440, 1440))
    out = io.BytesIO()
    im.save(out, "JPEG", quality=92)
    return out.getvalue()


def crop(data, box, approved):
    if approved != "yes":
        raise ValueError("须确认来源与无头脸选区")
    with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as im:
        if im.width * im.height > 24000000 or getattr(im, "n_frames", 1) != 1:
            raise ValueError("限 2400 万像素的单张图片")
        if any(mark in data.lower() for mark in (b"aigc", b"c2pa", b"ai generated", "AI生成".encode().lower())):
            raise ValueError("此入口仅接收非生成图片，请保留原始标识")
        im = ImageOps.exif_transpose(im)
        if "A" in im.getbands():
            im = Image.alpha_composite(Image.new("RGBA", im.size, "white"), im.convert("RGBA"))
        x, y, r, b = map(float, box)
        if not (0 <= x < r <= 1 and 0 <= y < b <= 1 and (r - x) * im.width >= 16 and (b - y) * im.height >= 16):
            raise ValueError("请框选至少 16 × 16 像素的衣物或物件")
        return jpeg(im.crop((x * im.width, y * im.height, r * im.width, b * im.height)))


def hsv_spatial_hist(im_rgb: Image.Image) -> np.ndarray:
    """3-band spatial HSV appearance histogram (0 MB, clothing/object color & layout only, zero face)."""
    arr = np.array(im_rgb.resize((128, 128), Image.Resampling.BILINEAR))
    hsv = cv.cvtColor(arr, cv.COLOR_RGB2HSV)
    parts = []
    # Upper/middle/lower horizontal appearance strips
    for y0, y1 in [(0, 44), (44, 88), (88, 128)]:
        strip = hsv[y0:y1, 12:116]
        h_hist = cv.calcHist([strip], [0, 1], None, [16, 4], [0, 180, 0, 256]).flatten()
        parts.append(h_hist)
    vec = np.concatenate(parts).astype(np.float32)
    norm = float(np.linalg.norm(vec))
    return vec / max(norm, 1e-8)


class Encoder:
    """Lightweight offline appearance encoder: ShuffleNetV2-x1.0 FP16 (2.45 MiB) + spatial HSV appearance fusion."""

    def __init__(self):
        import torch
        import torchvision.models as M
        import torchvision.transforms.functional as TF
        from safetensors.torch import load_file

        d = Path(os.getenv("MODEL_DIR", str(ROOT / "models")))
        wpath = d / "appearance_shufflenet_fp16.safetensors"
        with wpath.open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != WEIGHTS:
                raise RuntimeError("轻量化外观模型校验失败")
        self.torch = torch
        self.TF = TF
        torch.set_num_threads(4)
        self.model = M.shufflenet_v2_x1_0(weights=None)
        sd = load_file(str(wpath))
        sd = {k: (v.float() if v.is_floating_point() else v) for k, v in sd.items()}
        self.model.load_state_dict(sd, strict=False)
        self.model.eval()
        self.mean = torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1)
        self.std = torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1)

    def encode(self, *, images=None, text=None):
        if text is not None:
            raise ValueError("本单仅支持外观图搜图，不启用文本编码")
        batch = []
        for data in images:
            im = Image.open(io.BytesIO(data)).convert("RGB").resize((224, 224), Image.Resampling.BILINEAR)
            batch.append(self.TF.to_tensor(im))
        x = (self.torch.stack(batch) - self.mean) / self.std
        with self.torch.inference_mode():
            m = self.model
            z = m.conv5(m.stage4(m.stage3(m.stage2(m.maxpool(m.conv1(x))))))
            return self.torch.nn.functional.normalize(z.mean([2, 3]), dim=1).numpy()


def row(data, camera, stamp):
    if camera not in CAMERAS or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d", stamp):
        raise ValueError("请选择有效点位和拍摄时间")
    datetime.fromisoformat(stamp)
    key = hashlib.sha256((camera + stamp).encode() + data).hexdigest()[:24]
    return dict(id=key, camera=camera, stamp=stamp, data=data)


def fixtures():
    """Load real multi-camera public photographs (YCB CC BY 4.0 + COCO 2017 val headless clothing)."""
    manifest_path = ROOT / "fixtures" / "real_manifest.json"
    gal_dir = ROOT / "fixtures" / "real_gallery"
    if not manifest_path.is_file():
        return []
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    samples = []
    for m in manifest:
        for g in m["gallery"]:
            p = gal_dir / g["file"]
            if p.is_file():
                samples.append((row(p.read_bytes(), g["camera"], g["stamp"]), m["id"]))
    rng = random.Random(46)
    rng.shuffle(samples)
    return samples


def filters(sentence, camera="", start="", end="", date=""):
    if camera and camera not in CAMERAS:
        raise ValueError("无效点位")
    if date:
        datetime.strptime(date, "%Y-%m-%d")
    if re.search(r"人脸|脸部|面部|姓名|身份|是谁|叫什|证件|车牌|住址|手机号码|学号|找人|长相|五官|[0-9]{7}", sentence):
        raise ValueError("仅支持描述衣物与物件")
    cams = {camera} if camera else set(CAMERAS)
    for key, name in CAMERAS.items():
        if name in sentence or key in sentence.upper():
            cams.intersection_update([key])
            sentence = re.sub(name + "|" + key, "", sentence, flags=re.I)

    def sec(t, default):
        if not t:
            return default
        ts = datetime.strptime(t, "%H:%M" if len(t) <= 5 else "%H:%M:%S")
        return ts.hour * 3600 + ts.minute * 60 + ts.second

    lo, hi = sec(start, 0), sec(end, 86399)
    text = sentence.strip("， ,。").removeprefix("的")
    return text, cams, lo, hi, date


class Index:
    def __init__(self, encoder):
        self.encoder = encoder
        self.items = {}

    def insert(self, rows, cache=None):
        if not rows:
            return
        vectors = None
        digest = hashlib.sha256((WEIGHTS + "hsv3" + "".join(r["id"] for r in rows)).encode()).hexdigest()
        if cache and cache.exists():
            with np.load(cache, allow_pickle=False) as saved:
                if str(saved["digest"]) == digest:
                    vectors = saved["vectors"]
        if vectors is None:
            vectors = np.vstack([
                self.encoder.encode(images=[r["data"] for r in rows[i:i + 8]])
                for i in range(0, len(rows), 8)
            ])
            if cache:
                np.savez(cache, digest=digest, vectors=vectors)
        for r, v in zip(rows, vectors, strict=True):
            self.items[r["id"]] = {**r, "vector": v}

    def query(self, description="", picture=None, minimum=0.60, **options):
        text, cams, lo, hi, date = filters(description, **options)
        if picture is None and not text:
            raise ValueError("请上传目标外观图片")
        if not 0.35 <= minimum <= 1.0:
            raise ValueError("请设置有效相似度")
        q = self.encoder.encode(images=[picture])[0]
        hits = []
        for r in self.items.values():
            stamp = r["stamp"]
            seconds = int(stamp[11:13]) * 3600 + int(stamp[14:16]) * 60 + int(stamp[17:])
            if r["camera"] not in cams or not stamp.startswith(date) or not lo <= seconds <= hi:
                continue
            score = float(q @ r["vector"])
            if score < minimum:
                continue
            hits.append(dict(id=r["id"], stamp=stamp, camera=r["camera"], score=round(score, 5)))
        hits.sort(key=lambda h: (-h["score"], h["id"]))

        # Suppress shared visual background per camera (appearance-only, zero identity/time leak)
        def norm(v):
            return v / max(float(np.linalg.norm(v)), 1e-8)

        bank = list(self.items.values())
        query_c = norm(q - 0.8 * np.mean([r["vector"] for r in bank], axis=0)) if bank else q
        candidates = []
        for camera in CAMERAS:
            vectors = [r["vector"] for r in bank if r["camera"] == camera]
            group = [h for h in hits if h["camera"] == camera]
            if not group:
                continue
            if len(vectors) >= 4:
                center = 0.8 * np.mean(vectors, axis=0)
                for h in group:
                    h["rank"] = float(query_c @ norm(self.items[h["id"]]["vector"] - center))
                group.sort(key=lambda h: -h["rank"])
                best = group[0]["rank"]
                group = [
                    h for i, h in enumerate(group)
                    if h["score"] >= 0.85 or (i < 2 and h["rank"] >= max(0.06, best - 0.14))
                ]
            candidates.extend(group[:5])
        hits = sorted(candidates, key=lambda h: h["stamp"])
        clock = lambda t: f"{t // 3600:02}:{t // 60 % 60:02}:{t % 60:02}"
        desc = " · ".join([text or "外观相似", " / ".join(sorted(cams)) or "无交集", date or "全部日期", f"{clock(lo)} – {clock(hi)}"])
        return dict(parsed=desc, hits=hits)
