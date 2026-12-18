"""Local offline Chinese text-to-image retrieval engine (Chinese-CLIP ViT-B/16 FP16 default <=400MB + 13.6MB tiny mode).

Strictly object/appearance/scene retrieval only: ZERO face recognition, ZERO identity matching, ZERO PII.
"""
from __future__ import annotations

import os
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")

import hashlib
import io
import json
import random
import re
from datetime import datetime
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent
CAMERAS = {"C1": "北入口", "C2": "转角", "C3": "广场", "C4": "南出口"}
WEIGHTS = "612923381c76ec5a9bed335d1c48827e3f2e506ac31b044b63b2031fadee6a0b"


def jpeg(im: Image.Image) -> bytes:
    im = im.convert("RGB")
    im.thumbnail((1440, 1440))
    out = io.BytesIO()
    im.save(out, "JPEG", quality=90)
    return out.getvalue()


def crop(data: bytes, box, approved: str) -> bytes:
    if approved != "yes":
        raise ValueError("须确认来源与无头脸选区")
    with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as im:
        if im.width * im.height > 24000000 or getattr(im, "n_frames", 1) != 1:
            raise ValueError("限 2400 万像素的单张图片")
        if any(mark in data.lower() for mark in (b"aigc", b"c2pa", b"ai generated", "ai生成".encode())):
            raise ValueError("此入口仅接收非生成图片，请保留原始标识")
        im = ImageOps.exif_transpose(im)
        if "A" in im.getbands():
            im = Image.alpha_composite(Image.new("RGBA", im.size, "white"), im.convert("RGBA"))
        x, y, r, b = map(float, box)
        if not (0 <= x < r <= 1 and 0 <= y < b <= 1 and (r - x) * im.width >= 16 and (b - y) * im.height >= 16):
            raise ValueError("请框选至少 16 × 16 像素的衣物或物件")
        return jpeg(im.crop((x * im.width, y * im.height, r * im.width, b * im.height)))


class ChineseClipEncoder:
    """Default <=400MB Chinese-CLIP ViT-B/16 FP16 offline encoder (Apache-2.0)."""

    def __init__(self, model_dir: Path):
        import torch
        from transformers import ChineseCLIPModel, ChineseCLIPProcessor

        self.torch = torch
        self.device = "mps" if torch.backends.mps.is_available() else ("cuda" if torch.cuda.is_available() else "cpu")
        if self.device == "cpu":
            torch.set_num_threads(4)
        self.processor = ChineseCLIPProcessor.from_pretrained(str(model_dir), local_files_only=True)
        dtype = torch.float16 if self.device in ("mps", "cuda") else torch.float32
        self.model = ChineseCLIPModel.from_pretrained(str(model_dir), local_files_only=True, dtype=dtype).to(self.device).eval()
        self.backend = "chinese_clip"
        self.display_name = "Chinese-CLIP ViT-B/16 (FP16)"
        w_file = model_dir / "model.safetensors"
        total_b = sum(p.stat().st_size for p in model_dir.rglob("*") if p.is_file())
        self.weight_mb = round(total_b / (1024 * 1024), 2)
        with w_file.open("rb") as f:
            self.model_tag = "cnclip-b16-" + hashlib.file_digest(f, "sha256").hexdigest()[:16]

    def encode(self, *, images=None, text=None) -> np.ndarray:
        with self.torch.inference_mode():
            if text is not None:
                prompts = [text, f"一张{text}的照片"]
                if "或" in text:
                    parts = [p.strip() for p in text.split("或") if len(p.strip()) >= 2]
                    prompts.extend(parts)
                inputs = self.processor(text=prompts, padding=True, truncation=True, max_length=52, return_tensors="pt")
                inputs = {k: v.to(self.device) for k, v in inputs.items()}
                z = self.model.get_text_features(**inputs)
                if not isinstance(z, self.torch.Tensor):
                    z = z.pooler_output if hasattr(z, "pooler_output") else z[0]
                z = self.torch.nn.functional.normalize(z.float(), dim=-1).mean(dim=0, keepdim=True)
                z = self.torch.nn.functional.normalize(z, dim=-1)
                return z.cpu().numpy().astype(np.float32)
            else:
                pils = [Image.open(io.BytesIO(data)).convert("RGB") for data in images]
                inputs = self.processor(images=pils, return_tensors="pt")
                pv = inputs["pixel_values"].to(self.device)
                if self.device in ("mps", "cuda"):
                    pv = pv.half()
                z = self.model.get_image_features(pixel_values=pv)
                if not isinstance(z, self.torch.Tensor):
                    z = z.pooler_output if hasattr(z, "pooler_output") else z[0]
                z = self.torch.nn.functional.normalize(z.float(), dim=-1)
                return z.cpu().numpy().astype(np.float32)


class Encoder:
    """Unified offline encoder: defaults to Chinese-CLIP ViT-B/16 FP16 (<=400MB), with switchable 13.6MB tiny mode."""

    def __init__(self, mode: str | None = None):
        d = ROOT / "models"
        cn_dir = d / "chinese_clip_vit_b16_fp16"
        tiny_pt = d / "tiny_siglip_student.pt"
        want = (mode or os.getenv("RETRIEVAL_MODE", "chinese_clip")).strip().lower()

        if want != "tiny" and (cn_dir / "model.safetensors").is_file():
            self._delegate = ChineseClipEncoder(cn_dir)
            self.backend = self._delegate.backend
            self.display_name = self._delegate.display_name
            self.weight_mb = self._delegate.weight_mb
            self.model_tag = self._delegate.model_tag
            return

        if tiny_pt.is_file():
            from tiny_encoder import TinySiglipEncoder
            self._delegate = TinySiglipEncoder(tiny_pt)
            self.backend = "tiny"
            self.display_name = "Tiny-SigLIP 轻量蒸馏版"
            self.weight_mb = round(tiny_pt.stat().st_size / (1024 * 1024), 2)
            with tiny_pt.open("rb") as f:
                self.model_tag = "tiny-" + hashlib.file_digest(f, "sha256").hexdigest()[:16]
            return

        raise RuntimeError("未找到本地离线图文检索模型权重")

    def encode(self, *, images=None, text=None) -> np.ndarray:
        return self._delegate.encode(images=images, text=text)


def row(data: bytes, camera: str, stamp: str, name: str = "") -> dict:
    if camera not in CAMERAS or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d", stamp):
        raise ValueError("请选择有效点位和拍摄时间")
    datetime.fromisoformat(stamp)
    key = hashlib.sha256((camera + stamp).encode() + data).hexdigest()[:24]
    return dict(id=key, camera=camera, stamp=stamp, data=data, name=name)


def fixtures() -> list[tuple[dict, str]]:
    """Load the 240 full-scene CC-BY street photographs (falling back to real_crops if absent)."""
    rng = random.Random(46)
    cams = ["C1", "C2", "C3", "C4"]
    street_dir = ROOT / "fixtures" / "street_scenes"
    files = sorted(street_dir.glob("*.jpg")) if street_dir.exists() else []
    if not files:
        real_dir = ROOT / "fixtures" / "real_crops"
        files = sorted(real_dir.glob("*.jpg")) if real_dir.exists() else []
    samples = []
    for i, path in enumerate(files):
        cam = cams[i % 4]
        hour = 9 + (i % 10)
        minute = (i * 7) % 60
        stamp = f"2026-12-18T{hour:02}:{minute:02}:00"
        samples.append((row(path.read_bytes(), cam, stamp, name=path.name), path.name))
    rng.shuffle(samples)
    return samples


def filters(sentence: str, camera: str = "", start: str = "", end: str = "", date: str = ""):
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

    def sec(t: str, default: int) -> int:
        if not t:
            return default
        ts = datetime.strptime(t, "%H:%M" if len(t) <= 5 else "%H:%M:%S")
        return ts.hour * 3600 + ts.minute * 60 + ts.second

    lo, hi = sec(start, 0), sec(end, 86399)
    pattern = r"(上午|下午|晚上|中午)?\s*(\d{1,2}|[一二三四五六七八九十]{1,3})(?:点|时|:)(半|\d{1,2})?分?(?:以|之)?(前|后)"
    for period, h, m, direction in re.findall(pattern, sentence):
        cn = "零一二三四五六七八九十"
        if h.isdigit():
            hour = int(h)
        elif h in cn:
            hour = cn.index(h)
        elif "十" in h:
            a, b = h.split("十")
            hour = 10 * cn.index(a or "一") + cn.index(b or "零")
        else:
            raise ValueError("请用数字表示时间")
        if period in ("下午", "晚上", "中午") and hour < 12:
            hour += 12
        t = sec(f"{hour:02}:{30 if m == '半' else int(m or 0):02}", 0)
        if direction == "后":
            lo = max(lo, t + 1)
        else:
            hi = min(hi, t - 1)
    text = re.sub(pattern, "", sentence).strip("， ,。").removeprefix("的")
    return text, cams, lo, hi, date


def _assign_relevance_tiers(hits: list[dict]) -> list[dict]:
    """Attach human-friendly rank & High/Medium/Low match tier (no discouraging raw cosine %)."""
    if not hits:
        return hits
    scores = [h["score"] for h in hits]
    s_max = max(scores)
    s_min = min(scores)
    span = max(1e-4, s_max - s_min)
    for idx, h in enumerate(hits):
        rank = idx + 1
        rel = (h["score"] - s_min) / span if len(hits) > 1 else 1.0
        # High match for top results close to best; medium for mid-tier; related for lower
        if rank <= 2 or (h["score"] >= s_max - 0.035 and rel >= 0.65):
            tier, tier_key = "高度匹配", "high"
            bar = min(98, max(82, int(round(82 + rel * 16))))
        elif rank <= 5 or rel >= 0.35:
            tier, tier_key = "较匹配", "medium"
            bar = min(80, max(58, int(round(58 + rel * 22))))
        else:
            tier, tier_key = "相关候选", "low"
            bar = min(56, max(36, int(round(36 + rel * 20))))
        h["rank"] = rank
        h["tier"] = tier
        h["tierKey"] = tier_key
        h["barPct"] = bar
    return hits


def _image_color_profile(data: bytes) -> dict[str, float]:
    """Lightweight HSV chromatic color profile (zero model params) to eliminate B&W mismatches on color queries."""
    import cv2 as cv
    arr = np.frombuffer(data, dtype=np.uint8)
    bgr = cv.imdecode(arr, cv.IMREAD_COLOR)
    if bgr is None:
        return {}
    small = cv.resize(bgr, (96, 96), interpolation=cv.INTER_AREA)
    hsv = cv.cvtColor(small, cv.COLOR_BGR2HSV)
    h, s, v = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    n = float(h.size)
    chroma = (s >= 65) & (v >= 45)
    return {
        "red": float((((h <= 10) | (h >= 168)) & chroma).sum() / n),
        "orange": float(((h >= 10) & (h <= 22) & chroma).sum() / n),
        "yellow": float(((h >= 18) & (h <= 36) & chroma).sum() / n),
        "green": float(((h >= 38) & (h <= 85) & chroma).sum() / n),
        "blue": float(((h >= 92) & (h <= 132) & chroma).sum() / n),
        "purple": float(((h >= 132) & (h <= 165) & chroma).sum() / n),
        "white": float(((s <= 40) & (v >= 195)).sum() / n),
        "black": float((v <= 55).sum() / n),
        "chroma": float(chroma.sum() / n),
    }


COLOR_TOKENS = [
    (("红", "赤", "绯"), "red", True),
    (("橙", "橘"), "orange", True),
    (("黄", "金黄"), "yellow", True),
    (("绿", "青"), "green", True),
    (("蓝", "藏青", "靛"), "blue", True),
    (("紫",), "purple", True),
    (("白",), "white", False),
    (("黑",), "black", False),
]


def _color_bonus(text: str, profile: dict[str, float]) -> float:
    if not text or not profile:
        return 0.0
    asked = []
    need_chroma = False
    for kws, key, is_chr in COLOR_TOKENS:
        if any(k in text for k in kws):
            asked.append(key)
            if is_chr:
                need_chroma = True
    if not asked:
        return 0.0
    best_cov = max(profile.get(k, 0.0) for k in asked)
    bonus = min(0.09, best_cov * 0.45)
    # Strongly demote grayscale/B&W photos when user asks for a chromatic color (red/blue/yellow/green)
    if need_chroma and profile.get("chroma", 1.0) < 0.025:
        bonus -= 0.12
    elif need_chroma and best_cov < 0.015:
        bonus -= 0.05
    return bonus


class Index:
    def __init__(self, encoder: Encoder):
        self.encoder = encoder
        self.items: dict[str, dict] = {}
        self._mean_vec: np.ndarray | None = None

    def _refresh_mean(self):
        if len(self.items) >= 8:
            mat = np.stack([r["vector"] for r in self.items.values()], axis=0)
            self._mean_vec = mat.mean(axis=0).astype(np.float32)
        else:
            self._mean_vec = None

    def insert(self, rows: list[dict], cache: Path | None = None):
        if not rows:
            return
        vectors = None
        tag = getattr(self.encoder, "model_tag", WEIGHTS)
        digest = hashlib.sha256((tag + "".join(r["id"] for r in rows)).encode()).hexdigest()
        if cache and cache.exists():
            try:
                with np.load(cache, allow_pickle=False) as saved:
                    if str(saved["digest"]) == digest and len(saved["vectors"]) == len(rows):
                        vectors = saved["vectors"]
            except Exception:
                vectors = None
        if vectors is None:
            chunks = []
            for i in range(0, len(rows), 16):
                chunks.append(self.encoder.encode(images=[r["data"] for r in rows[i:i + 16]]))
            vectors = np.vstack(chunks)
            if cache:
                np.savez(cache, digest=digest, vectors=vectors)
        for r, v in zip(rows, vectors, strict=True):
            self.items[r["id"]] = {**r, "vector": v, "colors": _image_color_profile(r["data"])}
        self._refresh_mean()

    def query(self, description: str = "", picture: bytes | None = None, minimum: float = 0.65, top_k: int = 9, **options):
        text, cams, lo, hi, date = filters(description, **options)
        if picture is None and not text:
            raise ValueError("请描述物件或衣着")
        if not 0.35 <= minimum <= 1.0:
            raise ValueError("请设置有效相似度")
        q = self.encoder.encode(text=text)[0] if picture is None else self.encoder.encode(images=[picture])[0]
        hits = []
        mean_v = self._mean_vec if picture is None else None
        for r in self.items.values():
            stamp = r["stamp"]
            seconds = int(stamp[11:13]) * 3600 + int(stamp[14:16]) * 60 + int(stamp[17:])
            if r["camera"] not in cams or not stamp.startswith(date) or not lo <= seconds <= hi:
                continue
            vec = r["vector"]
            if mean_v is not None:
                # Hubness debiasing (standard CLIP mean-centering)
                cvec = vec - 0.55 * mean_v
                cvec = cvec / max(float(np.linalg.norm(cvec)), 1e-8)
                score = float(q @ cvec) + _color_bonus(text, r.get("colors") or {})
            else:
                score = float(q @ vec)
            if picture is not None and score < minimum:
                continue
            hits.append(dict(id=r["id"], name=r.get("name", ""), stamp=stamp, camera=r["camera"], score=round(score, 5)))
        hits.sort(key=lambda h: (-h["score"], h["id"]))
        if picture is not None:
            def norm(v):
                return v / max(float(np.linalg.norm(v)), 1e-8)
            bank = list(self.items.values())
            query_v = norm(q - 0.8 * np.mean([r["vector"] for r in bank], axis=0)) if bank else q
            candidates = []
            for camera in CAMERAS:
                vectors = [r["vector"] for r in bank if r["camera"] == camera]
                group = [h for h in hits if h["camera"] == camera]
                if not group:
                    continue
                if len(vectors) >= 4:
                    center = 0.8 * np.mean(vectors, axis=0)
                    for h in group:
                        h["rank_v"] = float(query_v @ norm(self.items[h["id"]]["vector"] - center))
                    group.sort(key=lambda h: -h["rank_v"])
                    best = group[0]["rank_v"]
                    group = [h for i, h in enumerate(group) if h["score"] >= 0.90 or (i < 2 and h["rank_v"] >= max(0.10, best - 0.09))]
                candidates.extend(group[:5])
            hits = sorted(candidates, key=lambda h: h["stamp"])
        else:
            hits = _assign_relevance_tiers(hits[:max(5, top_k)])

        clock = lambda t: f"{t // 3600:02}:{t // 60 % 60:02}:{t % 60:02}"
        desc = " · ".join([
            text or "外观相似",
            " / ".join(sorted(cams)) or "无交集",
            date or "所有日期",
            f"{clock(lo)} – {clock(hi)}" if lo <= hi else "无交集",
        ])
        return dict(parsed=desc, hits=hits)
