"""#06 <=20MB 轻量双段模型云端训练脚本（仅限云端 Colab CUDA GPU，禁止本机训练）。
总交付体积目标：~10.3 MB（远低于 20 MB 上限）
  1) dfine_nano_knife (~7.33 MB FP16, Apache-2.0): 在 SOHAS train + COCO train2017 刀正例 + COCO train2017 长条硬负样本上微调
  2) knife_crop_verifier.pt (~3.0 MB FP16, MobileNetV3-Small, BSD-3-Clause): 针对 Stage-1 候选框（1.6x 上下文裁剪）的轻量二分类真伪复核头
数据合规：仅使用公开非监控训练划分（SOHAS train + COCO train2017），严禁触碰任何 val2017 / SOHAS test / OpenImages 留出集。
"""

from __future__ import annotations

import concurrent.futures
import json
import os
import random
import time
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any

import torch
import torch.nn as nn
from PIL import Image, ImageEnhance
from torch.utils.data import DataLoader, Dataset
from torchvision import models, transforms
from transformers import AutoImageProcessor, AutoModelForObjectDetection

WORK = Path("/content/t01_06_v2")
SOHAS_DIR = Path("/content/t01_06/data")
BASE_INIT = Path("/content/t01_06/nano")
COCO_DIR = WORK / "coco_train2017"
OUT_DET = WORK / "dfine_nano_knife"
OUT_VER = WORK / "knife_crop_verifier.pt"

KNIFE_COCO_ID = 43
PHONE_COCO_ID = 67
SOHAS_PISTOL = 0
SOHAS_PHONE = 1
SOHAS_KNIFE = 2

# COCO category_id -> 0-based contiguous label id (for D-FINE / RT-DETR 80-class COCO)
COCO_CAT_TO_IDX: dict[int, int] = {}
HARD_NEG_NAMES = {
    "umbrella", "baseball bat", "tennis racket", "bottle", "fork", "spoon",
    "cell phone", "remote", "toothbrush", "scissors", "handbag", "skateboard",
    "hair drier", "skis", "surfboard",
}


def download_coco_train_subset(max_pos: int = 650, max_neg: int = 950) -> list[dict[str, Any]]:
    COCO_DIR.mkdir(parents=True, exist_ok=True)
    ann_json = COCO_DIR / "instances_train2017.json"
    if not ann_json.exists():
        ann_zip = COCO_DIR / "annotations_trainval2017.zip"
        if not ann_zip.exists():
            print("[COCO] Downloading annotations_trainval2017.zip ...", flush=True)
            urllib.request.urlretrieve(
                "http://images.cocodataset.org/annotations/annotations_trainval2017.zip",
                ann_zip,
            )
        with zipfile.ZipFile(ann_zip) as zf:
            with zf.open("annotations/instances_train2017.json") as src, open(ann_json, "wb") as dst:
                dst.write(src.read())
        ann_zip.unlink(missing_ok=True)

    print("[COCO] Parsing instances_train2017.json ...", flush=True)
    raw = json.loads(ann_json.read_text(encoding="utf-8"))
    cats = sorted(raw["categories"], key=lambda c: c["id"])
    cat_to_idx = {c["id"]: i for i, c in enumerate(cats)}
    name_to_cat = {c["name"]: c["id"] for c in cats}
    knife_cat = name_to_cat["knife"]
    hard_neg_cats = {name_to_cat[n] for n in HARD_NEG_NAMES if n in name_to_cat}

    imgs_by_id = {im["id"]: im for im in raw["images"]}
    anns_by_img: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for a in raw["annotations"]:
        if a.get("iscrowd"):
            continue
        anns_by_img[a["image_id"]].append(a)

    pos_ids, neg_ids = [], []
    for iid, anns in anns_by_img.items():
        cids = {a["category_id"] for a in anns}
        if knife_cat in cids:
            # Prefer knives with reasonable visible area (>= 0.15% of image)
            im = imgs_by_id[iid]
            area_img = max(1, im["width"] * im["height"])
            k_areas = [a["bbox"][2] * a["bbox"][3] / area_img for a in anns if a["category_id"] == knife_cat]
            if max(k_areas, default=0.0) >= 0.0015:
                pos_ids.append(iid)
        elif cids & hard_neg_cats:
            neg_ids.append(iid)

    rng = random.Random(2026)
    rng.shuffle(pos_ids)
    rng.shuffle(neg_ids)
    chosen_pos = pos_ids[:max_pos]
    chosen_neg = neg_ids[:max_neg]
    chosen = [(iid, True) for iid in chosen_pos] + [(iid, False) for iid in chosen_neg]
    print(f"[COCO] Selected train2017 pos={len(chosen_pos)}, hard_neg={len(chosen_neg)}", flush=True)

    img_dir = COCO_DIR / "images"
    img_dir.mkdir(exist_ok=True)

    def fetch_one(item: tuple[int, bool]) -> dict[str, Any] | None:
        iid, is_pos = item
        im = imgs_by_id[iid]
        fn = im["file_name"]
        dst = img_dir / fn
        if not dst.exists() or dst.stat().st_size < 1000:
            url = f"http://images.cocodataset.org/train2017/{fn}"
            for _ in range(3):
                try:
                    urllib.request.urlretrieve(url, dst)
                    break
                except Exception:
                    time.sleep(0.3)
        if not dst.exists() or dst.stat().st_size < 1000:
            return None
        w, h = im["width"], im["height"]
        boxes, labels = [], []
        for a in anns_by_img[iid]:
            x, y, bw, bh = a["bbox"]
            if bw < 4 or bh < 4:
                continue
            cx = max(0.001, min(0.999, (x + bw / 2.0) / max(1, w)))
            cy = max(0.001, min(0.999, (y + bh / 2.0) / max(1, h)))
            nw = max(0.004, min(0.999, bw / max(1, w)))
            nh = max(0.004, min(0.999, bh / max(1, h)))
            boxes.append([cx, cy, nw, nh])
            labels.append(cat_to_idx[a["category_id"]])
        return {
            "image_path": str(dst),
            "boxes": boxes[:25],
            "class_labels": labels[:25],
            "is_positive": is_pos,
            "source": "coco_train2017",
        }

    records = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=24) as pool:
        for r in pool.map(fetch_one, chosen):
            if r is not None:
                records.append(r)
    print(f"[COCO] Downloaded train2017 records={len(records)}", flush=True)
    return records


def load_sohas_train() -> list[dict[str, Any]]:
    img_dir = SOHAS_DIR / "images" / "train"
    lbl_dir = SOHAS_DIR / "labels" / "train"
    pseudo_cache_path = Path("/content/t01_06/pseudo_coco.json")
    pseudo_cache = json.loads(pseudo_cache_path.read_text(encoding="utf-8")) if pseudo_cache_path.exists() else {}

    out = []
    for p in sorted(img_dir.glob("*.jpg")):
        lf = lbl_dir / f"{p.stem}.txt"
        if not lf.exists():
            continue
        classes = set()
        boxes, labels = [], []
        for ln in lf.read_text(encoding="utf-8").splitlines():
            parts = ln.strip().split()
            if len(parts) < 5:
                continue
            cid = int(float(parts[0]))
            cx, cy, w, h = [float(x) for x in parts[1:5]]
            classes.add(cid)
            if cid == SOHAS_KNIFE:
                boxes.append([max(0.001, min(0.999, cx)), max(0.001, min(0.999, cy)), max(0.004, min(0.999, w)), max(0.004, min(0.999, h))])
                labels.append(KNIFE_COCO_ID)
            elif cid == SOHAS_PHONE:
                boxes.append([max(0.001, min(0.999, cx)), max(0.001, min(0.999, cy)), max(0.004, min(0.999, w)), max(0.004, min(0.999, h))])
                labels.append(PHONE_COCO_ID)
        if SOHAS_PISTOL in classes and SOHAS_KNIFE not in classes:
            continue
        if p.name in pseudo_cache:
            boxes.extend(pseudo_cache[p.name].get("boxes", []))
            labels.extend(pseudo_cache[p.name].get("class_labels", []))
        out.append({
            "image_path": str(p),
            "boxes": boxes,
            "class_labels": labels,
            "is_positive": SOHAS_KNIFE in classes,
            "source": "sohas_train",
        })
    print(f"[SOHAS] Loaded train records={len(out)} (pos={sum(r['is_positive'] for r in out)})", flush=True)
    return out


class DetDataset(Dataset):
    def __init__(self, samples: list[dict[str, Any]], processor: AutoImageProcessor, augment: bool = True):
        self.samples = samples
        self.processor = processor
        self.augment = augment

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, idx: int):
        rec = self.samples[idx]
        img = Image.open(rec["image_path"]).convert("RGB")
        boxes = [list(b) for b in rec["boxes"]]
        labels = list(rec["class_labels"])
        if self.augment:
            if random.random() < 0.5:
                img = img.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
                for b in boxes:
                    b[0] = 1.0 - b[0]
            if random.random() < 0.4:
                img = ImageEnhance.Brightness(img).enhance(random.uniform(0.78, 1.22))
            if random.random() < 0.4:
                img = ImageEnhance.Contrast(img).enhance(random.uniform(0.82, 1.20))
        pv = self.processor(images=img, return_tensors="pt")["pixel_values"].squeeze(0)
        if boxes:
            return pv, {"class_labels": torch.tensor(labels, dtype=torch.int64), "boxes": torch.tensor(boxes, dtype=torch.float32)}
        return pv, {"class_labels": torch.zeros((0,), dtype=torch.int64), "boxes": torch.zeros((0, 4), dtype=torch.float32)}


def det_collate(batch):
    return torch.stack([b[0] for b in batch]), [b[1] for b in batch]


@torch.inference_mode()
def eval_val(model, processor, device: str, val_recs: list[dict[str, Any]], th: float = 0.45):
    model.eval()
    tp = fn = fp = tn = 0
    for i in range(0, len(val_recs), 16):
        chunk = val_recs[i:i + 16]
        imgs = [Image.open(r["image_path"]).convert("RGB") for r in chunk]
        inp = processor(images=imgs, return_tensors="pt").to(device)
        preds = processor.post_process_object_detection(model(**inp), threshold=th)
        for r, pred in zip(chunk, preds):
            has_k = KNIFE_COCO_ID in pred["labels"].tolist()
            if r["is_positive"]:
                tp += int(has_k); fn += int(not has_k)
            else:
                fp += int(has_k); tn += int(not has_k)
    rec = tp / max(1, tp + fn)
    fpr = fp / max(1, fp + tn)
    return rec, fpr


def crop_with_context(img: Image.Image, box_xyxy: list[float], pad_scale: float = 1.65) -> Image.Image:
    W, H = img.size
    x1, y1, x2, y2 = box_xyxy
    cx, cy = (x1 + x2) * 0.5, (y1 + y2) * 0.5
    side = max((x2 - x1) * W, (y2 - y1) * H) * pad_scale
    side = max(48.0, min(max(W, H), side))
    px1 = max(0, int(cx * W - side * 0.5))
    py1 = max(0, int(cy * H - side * 0.5))
    px2 = min(W, int(cx * W + side * 0.5))
    py2 = min(H, int(cy * H + side * 0.5))
    if px2 - px1 < 8 or py2 - py1 < 8:
        return img
    return img.crop((px1, py1, px2, py2))


def iou_xyxy(a: list[float], b: list[float]) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    if inter <= 0:
        return 0.0
    aa = max(1e-6, (a[2] - a[0]) * (a[3] - a[1]))
    ab = max(1e-6, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / (aa + ab - inter + 1e-6)


class CropDataset(Dataset):
    def __init__(self, items: list[tuple[str, list[float], int]], tfm):
        self.items = items
        self.tfm = tfm

    def __len__(self) -> int:
        return len(self.items)

    def __getitem__(self, idx: int):
        p, box, y = self.items[idx]
        img = Image.open(p).convert("RGB")
        crop = crop_with_context(img, box, pad_scale=1.65)
        return self.tfm(crop), torch.tensor(float(y), dtype=torch.float32)


def train_stage2_verifier(det_model, processor, train_recs: list[dict[str, Any]], val_recs: list[dict[str, Any]], device: str):
    print("\n=== STAGE B: Mining crops & training 3MB MobileNetV3-Small crop verifier ===", flush=True)
    det_model.eval()
    SAFE_IDS = {25, 26, 30, 34, 36, 37, 38, 39, 42, 44, 65, 67, 76, 78, 79}

    def collect_crops(recs: list[dict[str, Any]], max_neg_per_img: int = 3):
        pos_items, neg_items = [], []
        for i in range(0, len(recs), 16):
            chunk = recs[i:i + 16]
            imgs = [Image.open(r["image_path"]).convert("RGB") for r in chunk]
            inp = processor(images=imgs, return_tensors="pt").to(device)
            with torch.inference_mode():
                preds = processor.post_process_object_detection(det_model(**inp), threshold=0.22)
            for r, im, pred in zip(chunk, imgs, preds):
                W, H = im.size
                gt_knives = []
                gt_safes = []
                for b, c in zip(r["boxes"], r["class_labels"]):
                    xyxy = [max(0.0, b[0] - b[2] / 2), max(0.0, b[1] - b[3] / 2), min(1.0, b[0] + b[2] / 2), min(1.0, b[1] + b[3] / 2)]
                    if c == KNIFE_COCO_ID:
                        gt_knives.append(xyxy)
                    elif c in SAFE_IDS:
                        gt_safes.append(xyxy)
                for kb in gt_knives:
                    pos_items.append((r["image_path"], kb, 1))
                neg_added = 0
                for cid, sc, bx in zip(pred["labels"].tolist(), pred["scores"].tolist(), pred["boxes"].tolist()):
                    if int(cid) != KNIFE_COCO_ID:
                        continue
                    x1, y1, x2, y2 = [float(v) for v in bx]
                    if max(x1, y1, x2, y2) > 1.5:
                        x1, x2 = x1 / max(1, W), x2 / max(1, W)
                        y1, y2 = y1 / max(1, H), y2 / max(1, H)
                    cbox = [max(0.0, min(1.0, x1)), max(0.0, min(1.0, y1)), max(0.0, min(1.0, x2)), max(0.0, min(1.0, y2))]
                    if r["is_positive"] and any(iou_xyxy(cbox, kb) >= 0.25 for kb in gt_knives):
                        pos_items.append((r["image_path"], cbox, 1))
                    elif not r["is_positive"]:
                        neg_items.append((r["image_path"], cbox, 0))
                        neg_added += 1
                        if neg_added >= max_neg_per_img:
                            break
                if not r["is_positive"] and neg_added < 2:
                    for sb in gt_safes[:2]:
                        neg_items.append((r["image_path"], sb, 0))
        return pos_items, neg_items

    tr_pos, tr_neg = collect_crops(train_recs)
    va_pos, va_neg = collect_crops(val_recs)
    print(f"[VERIFIER] Mined train crops pos={len(tr_pos)}, neg={len(tr_neg)} | val pos={len(va_pos)}, neg={len(va_neg)}", flush=True)

    train_tfm = transforms.Compose([
        transforms.Resize((224, 224)),
        transforms.RandomHorizontalFlip(0.5),
        transforms.ColorJitter(brightness=0.22, contrast=0.20, saturation=0.15),
        transforms.ToTensor(),
        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])
    val_tfm = transforms.Compose([
        transforms.Resize((224, 224)),
        transforms.ToTensor(),
        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])

    tr_all = tr_pos + tr_neg
    random.Random(42).shuffle(tr_all)
    tr_loader = DataLoader(CropDataset(tr_all, train_tfm), batch_size=64, shuffle=True, num_workers=2)
    va_loader = DataLoader(CropDataset(va_pos + va_neg, val_tfm), batch_size=64, shuffle=False, num_workers=2)

    clf = models.mobilenet_v3_small(weights=models.MobileNet_V3_Small_Weights.DEFAULT)
    clf.classifier[3] = nn.Linear(clf.classifier[3].in_features, 1)
    clf.to(device)

    pos_weight = torch.tensor([len(tr_neg) / max(1, len(tr_pos))], device=device)
    criterion = nn.BCEWithLogitsLoss(pos_weight=pos_weight)
    opt = torch.optim.AdamW(clf.parameters(), lr=3e-4, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=10 * max(1, len(tr_loader)))

    best_f1 = -1.0
    best_sd = None
    for ep in range(1, 11):
        clf.train()
        loss_sum = 0.0
        for x, y in tr_loader:
            x, y = x.to(device), y.to(device)
            opt.zero_grad(set_to_none=True)
            logits = clf(x).squeeze(-1)
            loss = criterion(logits, y)
            loss.backward()
            opt.step()
            sched.step()
            loss_sum += float(loss.item())

        clf.eval()
        tp = fp = fn = tn = 0
        with torch.inference_mode():
            for x, y in va_loader:
                probs = torch.sigmoid(clf(x.to(device)).squeeze(-1)).cpu()
                pred = (probs >= 0.5).float()
                tp += int(((pred == 1) & (y == 1)).sum())
                fp += int(((pred == 1) & (y == 0)).sum())
                fn += int(((pred == 0) & (y == 1)).sum())
                tn += int(((pred == 0) & (y == 0)).sum())
        rec = tp / max(1, tp + fn)
        fpr = fp / max(1, fp + tn)
        score = rec - 1.5 * fpr
        print(f"[VERIFIER EP {ep:02d}/10] loss={loss_sum/max(1,len(tr_loader)):.4f} | val_rec={rec:.1%} | val_fpr={fpr:.1%} | score={score:.3f}", flush=True)
        if score > best_f1:
            best_f1 = score
            best_sd = {k: v.detach().cpu().half() for k, v in clf.state_dict().items()}

    torch.save({"arch": "mobilenet_v3_small", "input_size": 224, "pad_scale": 1.65, "state_dict": best_sd}, OUT_VER)
    ver_mb = OUT_VER.stat().st_size / (1024 * 1024)
    print(f"[VERIFIER] Saved {OUT_VER} ({ver_mb:.2f} MB FP16)", flush=True)


def main() -> None:
    if not torch.cuda.is_available():
        raise RuntimeError("云端 CUDA GPU 专用脚本，禁止本机运行")
    device = "cuda"
    WORK.mkdir(parents=True, exist_ok=True)

    sohas_recs = load_sohas_train()
    coco_recs = download_coco_train_subset(max_pos=650, max_neg=950)
    all_recs = sohas_recs + coco_recs

    # 90/10 stratified split
    pos_all = [r for r in all_recs if r["is_positive"]]
    neg_all = [r for r in all_recs if not r["is_positive"]]
    random.Random(42).shuffle(pos_all)
    random.Random(42).shuffle(neg_all)
    val_recs = pos_all[::10] + neg_all[::10]
    train_recs = [r for i, r in enumerate(pos_all) if i % 10 != 0] + [r for i, r in enumerate(neg_all) if i % 10 != 0]
    random.Random(42).shuffle(train_recs)
    print(f"[SPLIT] train={len(train_recs)} (pos={sum(r['is_positive'] for r in train_recs)}), val={len(val_recs)}", flush=True)

    base = str(BASE_INIT) if (BASE_INIT / "model.safetensors").exists() else "ustc-community/dfine-nano-obj2coco"
    print(f"[INIT] Loading detector from {base}", flush=True)
    processor = AutoImageProcessor.from_pretrained(base)
    model = AutoModelForObjectDetection.from_pretrained(base, torch_dtype=torch.float32).float().to(device)

    backbone_p, head_p = [], []
    for n, p in model.named_parameters():
        if p.requires_grad:
            (backbone_p if "backbone" in n else head_p).append(p)

    loader = DataLoader(DetDataset(train_recs, processor, augment=True), batch_size=12, shuffle=True, num_workers=2, collate_fn=det_collate)
    epochs = 8
    opt = torch.optim.AdamW([{"params": backbone_p, "lr": 2.5e-5}, {"params": head_p, "lr": 1.0e-4}], weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs * max(1, len(loader)))
    amp_dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16

    best_score = -9.0
    OUT_DET.mkdir(parents=True, exist_ok=True)
    for ep in range(1, epochs + 1):
        model.train()
        t0 = time.perf_counter()
        lsum = 0.0
        for pv, labels in loader:
            pv = pv.to(device, non_blocking=True)
            ldev = [{k: v.to(device, non_blocking=True) for k, v in t.items()} for t in labels]
            with torch.amp.autocast("cuda", dtype=amp_dtype):
                loss = model(pixel_values=pv, labels=ldev).loss
            if not torch.isfinite(loss):
                opt.zero_grad(set_to_none=True)
                continue
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            sched.step()
            lsum += float(loss.item())

        rec, fpr = eval_val(model, processor, device, val_recs, th=0.45)
        score = rec - 2.2 * fpr
        print(f"[DET EP {ep:02d}/{epochs}] loss={lsum/max(1,len(loader)):.4f} | val_rec={rec:.1%} | val_fpr={fpr:.1%} | score={score:.3f} | {time.perf_counter()-t0:.1f}s", flush=True)
        if score > best_score:
            best_score = score
            fp16 = AutoModelForObjectDetection.from_config(model.config)
            fp16.load_state_dict({k: v.detach().cpu().half() for k, v in model.state_dict().items()})
            fp16.half().save_pretrained(OUT_DET)
            processor.save_pretrained(OUT_DET)
            det_mb = sum(f.stat().st_size for f in OUT_DET.rglob("*") if f.is_file()) / (1024 * 1024)
            print(f"[SAVE] Best D-FINE-Nano v2 ({det_mb:.2f} MB FP16, score={score:.3f})", flush=True)

    # Reload best detector for Stage B crop mining
    best_det = AutoModelForObjectDetection.from_pretrained(OUT_DET, torch_dtype=torch.float32).float().to(device)
    train_stage2_verifier(best_det, processor, train_recs, val_recs, device)

    # Package bundle_v2.zip
    bundle = WORK / "bundle_v2.zip"
    with zipfile.ZipFile(bundle, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for f in OUT_DET.glob("*"):
            zf.write(f, f"dfine_nano_knife/{f.name}")
        zf.write(OUT_VER, "knife_crop_verifier.pt")
    tot_mb = (sum(f.stat().st_size for f in OUT_DET.glob("*")) + OUT_VER.stat().st_size) / (1024 * 1024)
    print(f"\n[DONE] bundle_v2.zip ready! Total uncompressed weights = {tot_mb:.2f} MB (<= 20 MB!)", flush=True)
    (WORK / "DONE").write_text(json.dumps({"total_mb": round(tot_mb, 2), "best_det_score": round(best_score, 4)}), encoding="utf-8")


if __name__ == "__main__":
    main()
