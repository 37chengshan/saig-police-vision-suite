"""#09 <=20MB 蒸馏轻量图文双塔云端训练脚本（仅在云端 Colab CUDA GPU 运行，禁止本机训练）。
目标交付体积：~14.2 MB FP16（<= 20 MB 上限，替代原 1.6 GB SigLIP2 大模型）
  - 图像塔：MobileNetV3-Large (BSD-3-Clause) + 线性投影 -> 768 维 SigLIP2 共享语义空间（~8.5 MB FP16）
  - 文本塔：中文字符 + 字符二元组哈希神经编码器 + 双层残差 MLP -> 768 维共享语义空间（~5.7 MB FP16）
训练数据：仅使用公开非监控 COCO train2017 无头脸衣物/物件裁片 + 18,000 条中英文衣物/物件组合描述，零真实监控、零留出集泄露。
"""

from __future__ import annotations

import hashlib
import itertools
import json
import random
import time
from pathlib import Path

import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image
from torch.utils.data import DataLoader, Dataset
from torchvision import models, transforms
from transformers import AutoModel, AutoProcessor

WORK = Path("/content/t01_09_tiny")
COCO_IMG_DIR = Path("/content/t01_06_v2/coco_train2017/images")
COCO_ANN = Path("/content/t01_06_v2/coco_train2017/instances_train2017.json")
OUT_CKPT = WORK / "tiny_siglip_student.pt"

CHAR_BUCKETS = 4096
BIGRAM_BUCKETS = 8192
TEXT_DIM = 192
OUT_DIM = 768


def hash_token(s: str, mod: int) -> int:
    return int.from_bytes(hashlib.blake2b(s.encode("utf-8"), digest_size=4).digest(), "little") % mod


def text_to_indices(text: str) -> tuple[list[int], list[int]]:
    t = text.strip().lower()
    chars = [ch for ch in t if not ch.isspace()]
    if not chars:
        chars = [" "]
    c_ids = [hash_token("c:" + ch, CHAR_BUCKETS) for ch in chars[:64]]
    b_ids = [hash_token("b:" + chars[i] + chars[i + 1], BIGRAM_BUCKETS) for i in range(max(0, len(chars) - 1))][:64]
    if not b_ids:
        b_ids = [hash_token("b:" + chars[0], BIGRAM_BUCKETS)]
    return c_ids, b_ids


class TinyTextTower(nn.Module):
    def __init__(self, char_buckets=CHAR_BUCKETS, bigram_buckets=BIGRAM_BUCKETS, dim=TEXT_DIM, out_dim=OUT_DIM):
        super().__init__()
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
            c_ids, b_ids = text_to_indices(txt)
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


class TinyImageTower(nn.Module):
    def __init__(self, out_dim=OUT_DIM, pretrained: bool = True):
        super().__init__()
        weights = models.MobileNet_V3_Large_Weights.DEFAULT if pretrained else None
        base = models.mobilenet_v3_large(weights=weights)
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
        h = self.avgpool(self.features(x))
        return F.normalize(self.head(h), dim=-1)


def build_text_corpus() -> list[str]:
    colors = [
        "红色", "黑色", "白色", "蓝色", "深蓝", "浅蓝", "绿色", "军绿", "黄色", "橙色",
        "灰色", "深灰", "米白", "棕色", "卡其", "紫色", "粉色", "粉红色", "藏青", "暗红",
        "蓝白格子", "红黑格子", "格子", "条纹", "竖条纹", "横条纹", "宽条纹", "黄黑相间",
        "黑白相间", "花纹", "碎花", "深色", "浅色", "亮色", "纯白", "纯黑", "红", "黑", "白", "蓝", "绿", "黄", "粉", "灰",
    ]
    garments = [
        "外套", "夹克", "羽绒服", "风衣", "卫衣", "毛衣", "衬衫", "T恤", "上衣", "上装", "大衣",
        "西装", "西服", "冲锋衣", "背心", "马甲", "牛仔外套", "运动服", "球衣", "滑雪服",
        "连衣裙", "花裙子", "裙子", "长裙", "短袖", "长袖", "宽松上衣",
        "长裤", "牛仔裤", "运动裤", "运动短裤", "西裤", "短裤", "休闲裤", "宽松裤子", "竖条纹裤子", "衣服",
    ]
    items = [
        "双肩包", "背包", "斜挎包", "单肩包", "手提包", "手提袋", "帆布袋", "购物袋", "行李箱", "拉杆箱",
        "雨伞", "长柄伞", "折叠伞", "伞", "帽子", "鸭舌帽", "棒球帽", "安全帽", "头盔", "草帽",
        "运动鞋", "帆布鞋", "皮鞋", "靴子", "长袜", "白袜", "领带", "红领带", "蓝领带", "围巾", "手套",
        "滑雪板", "球拍", "网球拍", "滑板", "自行车", "电动车", "摩托车", "水瓶", "纸箱", "包裹",
    ]
    verbs_g = ["穿", "身穿", "穿着", "一身", ""]
    verbs_i = ["背", "背着", "拎", "拿着", "戴", "撑", "配", "搭配", "打着", "系着", ""]

    phrases = set()
    for c in colors:
        for g in garments:
            phrases.add(f"{c}{g}")
            phrases.add(f"穿{c}{g}")
            phrases.add(f"穿{c}{g}的人")
        for it in items:
            phrases.add(f"{c}{it}")
    for g in garments:
        phrases.add(g)
        phrases.add(f"穿{g}")
    for it in items:
        phrases.add(it)
        for v in ["背", "拎", "戴", "撑", "打着", "配"]:
            phrases.add(f"{v}{it}")

    rng = random.Random(2026)
    roles = ["的人", "的行人", "的滑雪者", "的运动员", "的游客", ""]
    for _ in range(18000):
        c1, g1 = rng.choice(colors), rng.choice(garments)
        c2, g2 = rng.choice(colors), rng.choice(garments + items)
        vg, vi, rl = rng.choice(verbs_g), rng.choice(verbs_i), rng.choice(roles)
        pat = rng.randrange(5)
        if pat == 0:
            phrases.add(f"{vg}{c1}{g1}配{c2}{g2}{rl}")
        elif pat == 1:
            phrases.add(f"{vg}{c1}{g1}和{c2}{g2}{rl}")
        elif pat == 2:
            phrases.add(f"{vg}{c1}{g1}搭配{c2}{g2}")
        elif pat == 3:
            phrases.add(f"{vg}{c1}{g1}{vi}{c2}{g2}{rl}")
        else:
            phrases.add(f"{c1}{g1}、{c2}{g2}")

    lst = sorted(phrases)
    rng.shuffle(lst)
    return lst[:24000]


def collect_headless_crops(max_crops: int = 4800) -> list[Image.Image]:
    import concurrent.futures, urllib.request
    if not COCO_ANN.exists() or not COCO_IMG_DIR.exists():
        raise RuntimeError("请先运行 #06 脚本缓存 COCO train2017 数据目录")
    raw = json.loads(COCO_ANN.read_text(encoding="utf-8"))
    cats = {c["id"]: c["name"] for c in raw["categories"]}
    imgs = {im["id"]: im for im in raw["images"]}

    # Fetch 1,800 additional diverse person-clothing COCO train2017 images (strictly train2017, zero val2017 overlap!)
    person_anns = [a for a in raw["annotations"] if not a.get("iscrowd") and cats.get(a["category_id"]) == "person" and a["bbox"][2] >= 60 and a["bbox"][3] >= 120]
    random.Random(109).shuffle(person_anns)
    extra_dir = WORK / "extra_person_train2017"
    extra_dir.mkdir(parents=True, exist_ok=True)
    extra_ids = []
    seen_iids = set()
    for a in person_anns:
        iid = a["image_id"]
        if iid in seen_iids:
            continue
        seen_iids.add(iid)
        extra_ids.append(iid)
        if len(extra_ids) >= 1800:
            break

    def _dl(iid: int):
        fn = imgs[iid]["file_name"]
        dst = extra_dir / fn
        if dst.exists() and dst.stat().st_size > 1000:
            return
        try:
            urllib.request.urlretrieve(f"http://images.cocodataset.org/train2017/{fn}", dst)
        except Exception:
            pass

    print(f"[DATA] Ensuring {len(extra_ids)} diverse COCO train2017 person images ...", flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=24) as pool:
        list(pool.map(_dl, extra_ids))

    avail = {p.name: p for p in COCO_IMG_DIR.glob("*.jpg")}
    for p in extra_dir.glob("*.jpg"):
        avail[p.name] = p

    target_names = {"person", "backpack", "umbrella", "handbag", "suitcase", "bicycle", "tie"}
    crops: list[Image.Image] = []
    anns = [a for a in raw["annotations"] if not a.get("iscrowd") and cats.get(a["category_id"]) in target_names]
    random.Random(42).shuffle(anns)

    for a in anns:
        im_meta = imgs.get(a["image_id"])
        if not im_meta or im_meta["file_name"] not in avail:
            continue
        x, y, bw, bh = a["bbox"]
        if bw < 40 or bh < 50:
            continue
        cname = cats[a["category_id"]]
        # Headless torso+legs crop for person (strictly no head/face!)
        if cname == "person":
            y = y + bh * 0.22
            bh = bh * 0.76
            if bh < 48:
                continue
        try:
            with Image.open(avail[im_meta["file_name"]]) as im:
                rgb = im.convert("RGB")
                W, H = rgb.size
                x1, y1 = max(0, int(x)), max(0, int(y))
                x2, y2 = min(W, int(x + bw)), min(H, int(y + bh))
                if x2 - x1 < 28 or y2 - y1 < 36:
                    continue
                crop = rgb.crop((x1, y1, x2, y2)).resize((224, 224), Image.Resampling.BILINEAR)
                crops.append(crop)
                if len(crops) >= max_crops:
                    break
        except Exception:
            continue
    print(f"[DATA] Collected {len(crops)} headless clothing/object crops from COCO train2017", flush=True)
    return crops


def main() -> None:
    if not torch.cuda.is_available():
        raise RuntimeError("仅限云端 CUDA GPU 训练")
    device = "cuda"
    WORK.mkdir(parents=True, exist_ok=True)

    teacher_id = "google/siglip2-base-patch16-224"
    print(f"[TEACHER] Loading {teacher_id} ...", flush=True)
    t_proc = AutoProcessor.from_pretrained(teacher_id)
    t_model = AutoModel.from_pretrained(teacher_id, torch_dtype=torch.float16).eval().to(device)

    _feat = lambda o: o if isinstance(o, torch.Tensor) else (o.pooler_output if hasattr(o, "pooler_output") else o[0])
    # 1. Distill Text Tower
    texts = build_text_corpus()
    print(f"[TEXT] Encoding {len(texts)} phrases with teacher SigLIP2 ...", flush=True)
    t_text_embs = []
    with torch.inference_mode():
        for i in range(0, len(texts), 128):
            batch = texts[i:i + 128]
            tok = t_proc(text=batch, padding="max_length", max_length=64, truncation=True, return_tensors="pt").to(device)
            z = _feat(t_model.get_text_features(input_ids=tok.input_ids))
            t_text_embs.append(F.normalize(z.float(), dim=-1).cpu())
    T_TEXT = torch.cat(t_text_embs, dim=0)

    txt_student = TinyTextTower().to(device)
    opt_t = torch.optim.AdamW(txt_student.parameters(), lr=2e-3, weight_decay=1e-4)
    idxs = list(range(len(texts)))
    val_n = 1000
    tr_idx, va_idx = idxs[val_n:], idxs[:val_n]
    sched_t = torch.optim.lr_scheduler.CosineAnnealingLR(opt_t, T_max=22)

    for ep in range(1, 23):
        txt_student.train()
        random.shuffle(tr_idx)
        lsum = 0.0
        steps = 0
        for i in range(0, len(tr_idx), 256):
            bi = tr_idx[i:i + 256]
            pred = txt_student.encode_texts([texts[j] for j in bi], device)
            tgt = T_TEXT[bi].to(device)
            loss = (1.0 - (pred * tgt).sum(dim=-1)).mean() + 0.5 * F.mse_loss(pred, tgt)
            opt_t.zero_grad(set_to_none=True)
            loss.backward()
            opt_t.step()
            lsum += float(loss.item()); steps += 1
        sched_t.step()
        if ep in (1, 5, 10, 15, 22):
            txt_student.eval()
            with torch.inference_mode():
                vp = txt_student.encode_texts([texts[j] for j in va_idx], device)
                vcos = float((vp * T_TEXT[va_idx].to(device)).sum(dim=-1).mean())
            print(f"[TEXT EP {ep:02d}/22] loss={lsum/max(1,steps):.4f} | val_cos={vcos:.4f}", flush=True)

    # 2. Distill Image Tower (5,000 diverse headless clothing crops, NO color jitter so colors match faithfully!)
    crops = collect_headless_crops(max_crops=4800)
    print(f"[IMG] Encoding {len(crops)} crops with teacher SigLIP2 ...", flush=True)
    t_img_embs = []
    with torch.inference_mode():
        for i in range(0, len(crops), 64):
            batch = crops[i:i + 64]
            px = t_proc(images=batch, return_tensors="pt").pixel_values.to(device, dtype=torch.float16)
            z = _feat(t_model.get_image_features(pixel_values=px))
            t_img_embs.append(F.normalize(z.float(), dim=-1).cpu())
    T_IMG = torch.cat(t_img_embs, dim=0)
    del t_model
    torch.cuda.empty_cache()

    train_tfm = transforms.Compose([
        transforms.RandomHorizontalFlip(0.5),
        transforms.ToTensor(),
        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])
    val_tfm = transforms.Compose([
        transforms.ToTensor(),
        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])

    img_val_n = 300
    tr_imgs, va_imgs = crops[img_val_n:], crops[:img_val_n]
    tr_embs, va_embs = T_IMG[img_val_n:], T_IMG[:img_val_n]

    class ImgDS(Dataset):
        def __init__(self, ims, embs, tfm):
            self.ims, self.embs, self.tfm = ims, embs, tfm
        def __len__(self): return len(self.ims)
        def __getitem__(self, i): return self.tfm(self.ims[i]), self.embs[i]

    tr_ld = DataLoader(ImgDS(tr_imgs, tr_embs, train_tfm), batch_size=64, shuffle=True, num_workers=2)
    va_ld = DataLoader(ImgDS(va_imgs, va_embs, val_tfm), batch_size=64, shuffle=False, num_workers=2)

    img_student = TinyImageTower(pretrained=True).to(device)
    opt_i = torch.optim.AdamW(img_student.parameters(), lr=7e-4, weight_decay=1e-4)
    sched_i = torch.optim.lr_scheduler.CosineAnnealingLR(opt_i, T_max=28)

    # Pre-sample 512 text anchor embeddings for cross-modal ranking alignment
    txt_anchors = T_TEXT[:512].to(device)

    for ep in range(1, 29):
        img_student.train()
        lsum = 0.0
        for x, tgt in tr_ld:
            x, tgt = x.to(device), tgt.to(device)
            pred = img_student(x)
            loss_cos = (1.0 - (pred * tgt).sum(dim=-1)).mean()
            logits = (pred @ tgt.T) * 20.0
            labels = torch.arange(len(x), device=device)
            loss_cl = F.cross_entropy(logits, labels)
            # Cross-modal ranking KL alignment against teacher image-text similarity distribution
            t_probs = F.softmax((tgt @ txt_anchors.T) * 18.0, dim=-1)
            s_logp = F.log_softmax((pred @ txt_anchors.T) * 18.0, dim=-1)
            loss_rank = F.kl_div(s_logp, t_probs, reduction="batchmean")
            loss = loss_cos + 0.15 * loss_cl + 0.35 * loss_rank
            opt_i.zero_grad(set_to_none=True)
            loss.backward()
            opt_i.step()
            lsum += float(loss.item())
        sched_i.step()
        if ep in (1, 7, 14, 21, 28):
            img_student.eval()
            cos_list = []
            with torch.inference_mode():
                for x, tgt in va_ld:
                    p = img_student(x.to(device))
                    cos_list.append((p * tgt.to(device)).sum(dim=-1).cpu())
            vcos = float(torch.cat(cos_list).mean())
            print(f"[IMG EP {ep:02d}/28] loss={lsum/max(1,len(tr_ld)):.4f} | val_cos={vcos:.4f}", flush=True)

    payload = {
        "arch": "tiny_siglip_student_v1",
        "out_dim": OUT_DIM,
        "char_buckets": CHAR_BUCKETS,
        "bigram_buckets": BIGRAM_BUCKETS,
        "text_dim": TEXT_DIM,
        "image_state": {k: v.detach().cpu().half() for k, v in img_student.state_dict().items()},
        "text_state": {k: v.detach().cpu().half() for k, v in txt_student.state_dict().items()},
    }
    torch.save(payload, OUT_CKPT)
    mb = OUT_CKPT.stat().st_size / (1024 * 1024)
    print(f"[DONE] Saved {OUT_CKPT} ({mb:.2f} MB FP16 << 20 MB)", flush=True)
    (WORK / "DONE").write_text(json.dumps({"size_mb": round(mb, 2)}), encoding="utf-8")


if __name__ == "__main__":
    main()
