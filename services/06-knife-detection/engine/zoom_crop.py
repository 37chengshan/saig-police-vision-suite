"""#06 局部放大图与原图标注渲染器（强制清除 EXIF、零身份信息、支持 2.2x 高清放大与比例标尺）。"""

from __future__ import annotations

import base64
import io
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont, ImageOps


def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path in (
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        "/System/Library/Fonts/PingFang.ttc",
    ):
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def strip_exif_and_normalize(raw_bytes: bytes, max_side: int = 1440) -> tuple[Image.Image, bytes]:
    """按 EXIF 方向矫正后剥离全部元数据并限长边 <=1440，返回 (RGB PIL Image, clean JPEG bytes)。"""
    with Image.open(io.BytesIO(raw_bytes)) as raw:
        img = ImageOps.exif_transpose(raw).convert("RGB")
    w, h = img.size
    if max(w, h) > max_side:
        scale = max_side / float(max(w, h))
        img = img.resize((max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=88, optimize=True)
    return img, buf.getvalue()


def render_zoom_crop(
    img: Image.Image,
    box_norm: list[float],
    score: float,
    label_zh: str = "疑似刀具提示（待人工复核）",
    pad_ratio: float = 0.65,
    min_out_size: int = 360,
) -> tuple[bytes, dict[str, Any]]:
    """
    截取目标周围扩展裁片并放大至高清局部放大图（>=360px），叠加细框与置信度角标，返回去 EXIF JPEG。
    """
    W, H = img.size
    x1 = max(0.0, min(1.0, float(box_norm[0]))) * W
    y1 = max(0.0, min(1.0, float(box_norm[1]))) * H
    x2 = max(0.0, min(1.0, float(box_norm[2]))) * W
    y2 = max(0.0, min(1.0, float(box_norm[3]))) * H

    bw = max(4.0, x2 - x1)
    bh = max(4.0, y2 - y1)
    side = max(bw, bh) * (1.0 + 2.0 * pad_ratio)
    cx = (x1 + x2) / 2.0
    cy = (y1 + y2) / 2.0

    crop_x1 = max(0, int(round(cx - side / 2.0)))
    crop_y1 = max(0, int(round(cy - side / 2.0)))
    crop_x2 = min(W, int(round(cx + side / 2.0)))
    crop_y2 = min(H, int(round(cy + side / 2.0)))

    crop = img.crop((crop_x1, crop_y1, max(crop_x1 + 2, crop_x2), max(crop_y1 + 2, crop_y2)))
    cw, ch = crop.size
    scale = max(1.0, min(4.0, min_out_size / float(max(1, min(cw, ch)))))
    out_w = int(round(cw * scale))
    out_h = int(round(ch * scale))
    zoomed = crop.resize((out_w, out_h), Image.Resampling.LANCZOS)

    draw = ImageDraw.Draw(zoomed)
    # 框出裁片内的精确目标框
    rx1 = int(round((x1 - crop_x1) * scale))
    ry1 = int(round((y1 - crop_y1) * scale))
    rx2 = int(round((x2 - crop_x1) * scale))
    ry2 = int(round((y2 - crop_y1) * scale))
    draw.rectangle([rx1, ry1, rx2, ry2], outline=(217, 119, 6), width=3)

    # 顶部简洁置信度与人工复核提示条
    bar_h = 30
    draw.rectangle([0, 0, out_w, bar_h], fill=(24, 24, 27))
    font = _load_font(14)
    draw.text((10, 7), f"{label_zh} · 置信度 {score:.1%} · {scale:.1f}×放大", fill=(255, 255, 255), font=font)

    buf = io.BytesIO()
    zoomed.save(buf, format="JPEG", quality=90, optimize=True)
    return buf.getvalue(), {
        "crop_box_px": [crop_x1, crop_y1, crop_x2, crop_y2],
        "zoom_size_px": [out_w, out_h],
        "zoom_scale": round(scale, 2),
    }


def render_annotated_overview(
    img: Image.Image,
    detections: list[dict[str, Any]],
    excluded_long_objects: list[dict[str, Any]] | None = None,
) -> bytes:
    """在原图副本上绘制候选刀具提示框（琥珀色）与已排除常见长条物框（浅灰虚意），返回去 EXIF JPEG。"""
    canvas = img.copy()
    draw = ImageDraw.Draw(canvas)
    W, H = canvas.size
    font = _load_font(max(13, min(18, W // 52)))

    for ex in excluded_long_objects or []:
        bx = ex["box"]
        p = [int(bx[0] * W), int(bx[1] * H), int(bx[2] * W), int(bx[3] * H)]
        draw.rectangle(p, outline=(100, 116, 139), width=2)
        draw.text((p[0] + 4, max(2, p[1] - 20)), f"已排除:{ex['label_zh']} {ex['score']:.0%}", fill=(71, 85, 105), font=font)

    for idx, det in enumerate(detections, start=1):
        bx = det["box"]
        p = [int(bx[0] * W), int(bx[1] * H), int(bx[2] * W), int(bx[3] * H)]
        draw.rectangle(p, outline=(217, 119, 6), width=3)
        tag = f"提示#{idx} 疑似刀具 {det['score']:.0%}（待复核）"
        ty = max(2, p[1] - 24)
        tw = min(W - p[0], len(tag) * 12 + 16)
        draw.rectangle([p[0], ty, p[0] + tw, ty + 22], fill=(217, 119, 6))
        draw.text((p[0] + 6, ty + 3), tag, fill=(255, 255, 255), font=font)

    buf = io.BytesIO()
    canvas.save(buf, format="JPEG", quality=88, optimize=True)
    return buf.getvalue()


def to_base64_jpeg(jpeg_bytes: bytes) -> str:
    return base64.b64encode(jpeg_bytes).decode("ascii")
