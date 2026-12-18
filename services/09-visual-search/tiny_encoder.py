"""#09 超轻量 <=20MB 离线图文双塔推理器（MobileNetV3-Large 图像塔 + 字符/二元组哈希神经文本塔，零外网依赖）。"""

from __future__ import annotations

import hashlib
import io
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image
from torchvision import models, transforms


def _hash_token(s: str, mod: int) -> int:
    return int.from_bytes(hashlib.blake2b(s.encode("utf-8"), digest_size=4).digest(), "little") % mod


def _text_to_indices(text: str, char_buckets: int, bigram_buckets: int) -> tuple[list[int], list[int]]:
    t = text.strip().lower()
    chars = [ch for ch in t if not ch.isspace()]
    if not chars:
        chars = [" "]
    c_ids = [_hash_token("c:" + ch, char_buckets) for ch in chars[:64]]
    b_ids = [_hash_token("b:" + chars[i] + chars[i + 1], bigram_buckets) for i in range(max(0, len(chars) - 1))][:64]
    if not b_ids:
        b_ids = [_hash_token("b:" + chars[0], bigram_buckets)]
    return c_ids, b_ids


class _TinyTextTower(nn.Module):
    def __init__(self, char_buckets: int, bigram_buckets: int, dim: int, out_dim: int):
        super().__init__()
        self.char_buckets = char_buckets
        self.bigram_buckets = bigram_buckets
        self.char_emb = nn.EmbeddingBag(char_buckets, dim, mode="mean")
        self.bigram_emb = nn.EmbeddingBag(bigram_buckets, dim, mode="mean")
        self.norm_in = nn.LayerNorm(dim * 2)
        self.fc1 = nn.Linear(dim * 2, 512)
        self.norm1 = nn.LayerNorm(512)
        self.fc2 = nn.Linear(512, 512)
        self.norm2 = nn.LayerNorm(512)
        self.proj = nn.Linear(512, out_dim)

    def encode_texts(self, texts: list[str], device: str) -> torch.Tensor:
        c_flat, c_off = [], []
        b_flat, b_off = [], []
        for txt in texts:
            c_ids, b_ids = _text_to_indices(txt, self.char_buckets, self.bigram_buckets)
            c_off.append(len(c_flat))
            c_flat.extend(c_ids)
            b_off.append(len(b_flat))
            b_flat.extend(b_ids)
        c_t = torch.tensor(c_flat, dtype=torch.long, device=device)
        c_o = torch.tensor(c_off, dtype=torch.long, device=device)
        b_t = torch.tensor(b_flat, dtype=torch.long, device=device)
        b_o = torch.tensor(b_off, dtype=torch.long, device=device)
        x = torch.cat([self.char_emb(c_t, c_o), self.bigram_emb(b_t, b_o)], dim=-1)
        h = F.gelu(self.norm1(self.fc1(self.norm_in(x))))
        h = h + F.gelu(self.norm2(self.fc2(h)))
        return F.normalize(self.proj(h), dim=-1)


class _TinyImageTower(nn.Module):
    def __init__(self, out_dim: int):
        super().__init__()
        base = models.mobilenet_v3_large(weights=None)
        self.features = base.features
        self.avgpool = base.avgpool
        self.head = nn.Sequential(
            nn.Flatten(),
            nn.Linear(960, 512),
            nn.LayerNorm(512),
            nn.GELU(),
            nn.Linear(512, out_dim),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return F.normalize(self.head(self.avgpool(self.features(x))), dim=-1)


class TinySiglipEncoder:
    """与 engine.Encoder 完全同接口（<=16 MB 纯本地离线 CPU 毫秒级推理）。"""

    def __init__(self, ckpt_path: str | Path, expected_sha256: str | None = None):
        self.ckpt_path = Path(ckpt_path)
        if expected_sha256:
            with self.ckpt_path.open("rb") as f:
                if hashlib.file_digest(f, "sha256").hexdigest() != expected_sha256:
                    raise RuntimeError("轻量检索模型校验失败")
        torch.set_num_threads(4)
        self.device = "cpu"
        raw = torch.load(self.ckpt_path, map_location="cpu", weights_only=True)
        out_dim = int(raw["out_dim"])
        self.img_tower = _TinyImageTower(out_dim)
        self.img_tower.load_state_dict({k: v.float() if v.is_floating_point() else v for k, v in raw["image_state"].items()}, strict=True)
        self.img_tower.eval()

        self.txt_tower = _TinyTextTower(int(raw["char_buckets"]), int(raw["bigram_buckets"]), int(raw["text_dim"]), out_dim)
        self.txt_tower.load_state_dict({k: v.float() if v.is_floating_point() else v for k, v in raw["text_state"].items()}, strict=True)
        self.txt_tower.eval()

        self.tfm = transforms.Compose([
            transforms.Resize((224, 224)),
            transforms.ToTensor(),
            transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
        ])

    @torch.inference_mode()
    def encode(self, *, images=None, text=None) -> np.ndarray:
        if text is not None:
            z = self.txt_tower.encode_texts([text], self.device)
            return z.cpu().numpy().astype(np.float32)
        batch = torch.stack([self.tfm(Image.open(io.BytesIO(data)).convert("RGB")) for data in images])
        z = self.img_tower(batch)
        return z.cpu().numpy().astype(np.float32)
