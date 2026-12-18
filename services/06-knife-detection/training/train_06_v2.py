{
  "nbformat": 4,
  "nbformat_minor": 5,
  "metadata": {
    "jupytext": {
      "notebook_metadata_filter": "-all",
      "cell_metadata_filter": "-all",
      "text_representation": {
        "extension": ".py",
        "format_name": "light"
      }
    },
    "kernelspec": {
      "name": "python3",
      "language": "python",
      "display_name": "Python 3 (ipykernel)"
    }
  },
  "cells": [
    {
      "id": "a54f9294",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "\"\"\"#06 <=20MB \u8f7b\u91cf\u53cc\u6bb5\u6a21\u578b\u4e91\u7aef\u8bad\u7ec3\u811a\u672c\uff08\u4ec5\u9650\u4e91\u7aef Colab CUDA GPU\uff0c\u7981\u6b62\u672c\u673a\u8bad\u7ec3\uff09\u3002\n\u603b\u4ea4\u4ed8\u4f53\u79ef\u76ee\u6807\uff1a~10.3 MB\uff08\u8fdc\u4f4e\u4e8e 20 MB \u4e0a\u9650\uff09\n  1) dfine_nano_knife (~7.33 MB FP16, Apache-2.0): \u5728 SOHAS train + COCO train2017 \u5200\u6b63\u4f8b + COCO train2017 \u957f\u6761\u786c\u8d1f\u6837\u672c\u4e0a\u5fae\u8c03\n  2) knife_crop_verifier.pt (~3.0 MB FP16, MobileNetV3-Small, BSD-3-Clause): \u9488\u5bf9 Stage-1 \u5019\u9009\u6846\uff081.6x \u4e0a\u4e0b\u6587\u88c1\u526a\uff09\u7684\u8f7b\u91cf\u4e8c\u5206\u7c7b\u771f\u4f2a\u590d\u6838\u5934\n\u6570\u636e\u5408\u89c4\uff1a\u4ec5\u4f7f\u7528\u516c\u5f00\u975e\u76d1\u63a7\u8bad\u7ec3\u5212\u5206\uff08SOHAS train + COCO train2017\uff09\uff0c\u4e25\u7981\u89e6\u78b0\u4efb\u4f55 val2017 / SOHAS test / OpenImages \u7559\u51fa\u96c6\u3002\n\"\"\"",
      "outputs": []
    },
    {
      "id": "96a805d5",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "from __future__ import annotations",
      "outputs": []
    },
    {
      "id": "1cd32ba7",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "import concurrent.futures\nimport json\nimport os\nimport random\nimport time\nimport urllib.request\nimport zipfile\nfrom collections import defaultdict\nfrom pathlib import Path\nfrom typing import Any",
      "outputs": []
    },
    {
      "id": "f1f6c3b9",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "import torch\nimport torch.nn as nn\nfrom PIL import Image, ImageEnhance\nfrom torch.utils.data import DataLoader, Dataset\nfrom torchvision import models, transforms\nfrom transformers import AutoImageProcessor, AutoModelForObjectDetection",
      "outputs": []
    },
    {
      "id": "56143a17",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "WORK = Path(\"/content/t01_06_v2\")\nSOHAS_DIR = Path(\"/content/t01_06/data\")\nBASE_INIT = Path(\"/content/t01_06/nano\")\nCOCO_DIR = WORK / \"coco_train2017\"\nOUT_DET = WORK / \"dfine_nano_knife\"\nOUT_VER = WORK / \"knife_crop_verifier.pt\"",
      "outputs": []
    },
    {
      "id": "a066ae11",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "KNIFE_COCO_ID = 43\nPHONE_COCO_ID = 67\nSOHAS_PISTOL = 0\nSOHAS_PHONE = 1\nSOHAS_KNIFE = 2",
      "outputs": []
    },
    {
      "id": "a8f2a7dc",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "# COCO category_id -> 0-based contiguous label id (for D-FINE / RT-DETR 80-class COCO)\nCOCO_CAT_TO_IDX: dict[int, int] = {}\nHARD_NEG_NAMES = {\n    \"umbrella\", \"baseball bat\", \"tennis racket\", \"bottle\", \"fork\", \"spoon\",\n    \"cell phone\", \"remote\", \"toothbrush\", \"scissors\", \"handbag\", \"skateboard\",\n    \"hair drier\", \"skis\", \"surfboard\",\n}",
      "outputs": []
    },
    {
      "id": "3be77325",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "def download_coco_train_subset(max_pos: int = 650, max_neg: int = 950) -> list[dict[str, Any]]:\n    COCO_DIR.mkdir(parents=True, exist_ok=True)\n    ann_json = COCO_DIR / \"instances_train2017.json\"\n    if not ann_json.exists():\n        ann_zip = COCO_DIR / \"annotations_trainval2017.zip\"\n        if not ann_zip.exists():\n            print(\"[COCO] Downloading annotations_trainval2017.zip ...\", flush=True)\n            urllib.request.urlretrieve(\n                \"http://images.cocodataset.org/annotations/annotations_trainval2017.zip\",\n                ann_zip,\n            )\n        with zipfile.ZipFile(ann_zip) as zf:\n            with zf.open(\"annotations/instances_train2017.json\") as src, open(ann_json, \"wb\") as dst:\n                dst.write(src.read())\n        ann_zip.unlink(missing_ok=True)\n\n    print(\"[COCO] Parsing instances_train2017.json ...\", flush=True)\n    raw = json.loads(ann_json.read_text(encoding=\"utf-8\"))\n    cats = sorted(raw[\"categories\"], key=lambda c: c[\"id\"])\n    cat_to_idx = {c[\"id\"]: i for i, c in enumerate(cats)}\n    name_to_cat = {c[\"name\"]: c[\"id\"] for c in cats}\n    knife_cat = name_to_cat[\"knife\"]\n    hard_neg_cats = {name_to_cat[n] for n in HARD_NEG_NAMES if n in name_to_cat}\n\n    imgs_by_id = {im[\"id\"]: im for im in raw[\"images\"]}\n    anns_by_img: dict[int, list[dict[str, Any]]] = defaultdict(list)\n    for a in raw[\"annotations\"]:\n        if a.get(\"iscrowd\"):\n            continue\n        anns_by_img[a[\"image_id\"]].append(a)\n\n    pos_ids, neg_ids = [], []\n    for iid, anns in anns_by_img.items():\n        cids = {a[\"category_id\"] for a in anns}\n        if knife_cat in cids:\n            # Prefer knives with reasonable visible area (>= 0.15% of image)\n            im = imgs_by_id[iid]\n            area_img = max(1, im[\"width\"] * im[\"height\"])\n            k_areas = [a[\"bbox\"][2] * a[\"bbox\"][3] / area_img for a in anns if a[\"category_id\"] == knife_cat]\n            if max(k_areas, default=0.0) >= 0.0015:\n                pos_ids.append(iid)\n        elif cids & hard_neg_cats:\n            neg_ids.append(iid)\n\n    rng = random.Random(2026)\n    rng.shuffle(pos_ids)\n    rng.shuffle(neg_ids)\n    chosen_pos = pos_ids[:max_pos]\n    chosen_neg = neg_ids[:max_neg]\n    chosen = [(iid, True) for iid in chosen_pos] + [(iid, False) for iid in chosen_neg]\n    print(f\"[COCO] Selected train2017 pos={len(chosen_pos)}, hard_neg={len(chosen_neg)}\", flush=True)\n\n    img_dir = COCO_DIR / \"images\"\n    img_dir.mkdir(exist_ok=True)\n\n    def fetch_one(item: tuple[int, bool]) -> dict[str, Any] | None:\n        iid, is_pos = item\n        im = imgs_by_id[iid]\n        fn = im[\"file_name\"]\n        dst = img_dir / fn\n        if not dst.exists() or dst.stat().st_size < 1000:\n            url = f\"http://images.cocodataset.org/train2017/{fn}\"\n            for _ in range(3):\n                try:\n                    urllib.request.urlretrieve(url, dst)\n                    break\n                except Exception:\n                    time.sleep(0.3)\n        if not dst.exists() or dst.stat().st_size < 1000:\n            return None\n        w, h = im[\"width\"], im[\"height\"]\n        boxes, labels = [], []\n        for a in anns_by_img[iid]:\n            x, y, bw, bh = a[\"bbox\"]\n            if bw < 4 or bh < 4:\n                continue\n            cx = max(0.001, min(0.999, (x + bw / 2.0) / max(1, w)))\n            cy = max(0.001, min(0.999, (y + bh / 2.0) / max(1, h)))\n            nw = max(0.004, min(0.999, bw / max(1, w)))\n            nh = max(0.004, min(0.999, bh / max(1, h)))\n            boxes.append([cx, cy, nw, nh])\n            labels.append(cat_to_idx[a[\"category_id\"]])\n        return {\n            \"image_path\": str(dst),\n            \"boxes\": boxes[:25],\n            \"class_labels\": labels[:25],\n            \"is_positive\": is_pos,\n            \"source\": \"coco_train2017\",\n        }\n\n    records = []\n    with concurrent.futures.ThreadPoolExecutor(max_workers=24) as pool:\n        for r in pool.map(fetch_one, chosen):\n            if r is not None:\n                records.append(r)\n    print(f\"[COCO] Downloaded train2017 records={len(records)}\", flush=True)\n    return records",
      "outputs": []
    },
    {
      "id": "9c0114c0",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "def load_sohas_train() -> list[dict[str, Any]]:\n    img_dir = SOHAS_DIR / \"images\" / \"train\"\n    lbl_dir = SOHAS_DIR / \"labels\" / \"train\"\n    pseudo_cache_path = Path(\"/content/t01_06/pseudo_coco.json\")\n    pseudo_cache = json.loads(pseudo_cache_path.read_text(encoding=\"utf-8\")) if pseudo_cache_path.exists() else {}\n\n    out = []\n    for p in sorted(img_dir.glob(\"*.jpg\")):\n        lf = lbl_dir / f\"{p.stem}.txt\"\n        if not lf.exists():\n            continue\n        classes = set()\n        boxes, labels = [], []\n        for ln in lf.read_text(encoding=\"utf-8\").splitlines():\n            parts = ln.strip().split()\n            if len(parts) < 5:\n                continue\n            cid = int(float(parts[0]))\n            cx, cy, w, h = [float(x) for x in parts[1:5]]\n            classes.add(cid)\n            if cid == SOHAS_KNIFE:\n                boxes.append([max(0.001, min(0.999, cx)), max(0.001, min(0.999, cy)), max(0.004, min(0.999, w)), max(0.004, min(0.999, h))])\n                labels.append(KNIFE_COCO_ID)\n            elif cid == SOHAS_PHONE:\n                boxes.append([max(0.001, min(0.999, cx)), max(0.001, min(0.999, cy)), max(0.004, min(0.999, w)), max(0.004, min(0.999, h))])\n                labels.append(PHONE_COCO_ID)\n        if SOHAS_PISTOL in classes and SOHAS_KNIFE not in classes:\n            continue\n        if p.name in pseudo_cache:\n            boxes.extend(pseudo_cache[p.name].get(\"boxes\", []))\n            labels.extend(pseudo_cache[p.name].get(\"class_labels\", []))\n        out.append({\n            \"image_path\": str(p),\n            \"boxes\": boxes,\n            \"class_labels\": labels,\n            \"is_positive\": SOHAS_KNIFE in classes,\n            \"source\": \"sohas_train\",\n        })\n    print(f\"[SOHAS] Loaded train records={len(out)} (pos={sum(r['is_positive'] for r in out)})\", flush=True)\n    return out",
      "outputs": []
    },
    {
      "id": "140524db",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "class DetDataset(Dataset):\n    def __init__(self, samples: list[dict[str, Any]], processor: AutoImageProcessor, augment: bool = True):\n        self.samples = samples\n        self.processor = processor\n        self.augment = augment\n\n    def __len__(self) -> int:\n        return len(self.samples)\n\n    def __getitem__(self, idx: int):\n        rec = self.samples[idx]\n        img = Image.open(rec[\"image_path\"]).convert(\"RGB\")\n        boxes = [list(b) for b in rec[\"boxes\"]]\n        labels = list(rec[\"class_labels\"])\n        if self.augment:\n            if random.random() < 0.5:\n                img = img.transpose(Image.Transpose.FLIP_LEFT_RIGHT)\n                for b in boxes:\n                    b[0] = 1.0 - b[0]\n            if random.random() < 0.4:\n                img = ImageEnhance.Brightness(img).enhance(random.uniform(0.78, 1.22))\n            if random.random() < 0.4:\n                img = ImageEnhance.Contrast(img).enhance(random.uniform(0.82, 1.20))\n        pv = self.processor(images=img, return_tensors=\"pt\")[\"pixel_values\"].squeeze(0)\n        if boxes:\n            return pv, {\"class_labels\": torch.tensor(labels, dtype=torch.int64), \"boxes\": torch.tensor(boxes, dtype=torch.float32)}\n        return pv, {\"class_labels\": torch.zeros((0,), dtype=torch.int64), \"boxes\": torch.zeros((0, 4), dtype=torch.float32)}",
      "outputs": []
    },
    {
      "id": "e48005c6",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "def det_collate(batch):\n    return torch.stack([b[0] for b in batch]), [b[1] for b in batch]",
      "outputs": []
    },
    {
      "id": "5cbf3f0f",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "@torch.inference_mode()\ndef eval_val(model, processor, device: str, val_recs: list[dict[str, Any]], th: float = 0.45):\n    model.eval()\n    tp = fn = fp = tn = 0\n    for i in range(0, len(val_recs), 16):\n        chunk = val_recs[i:i + 16]\n        imgs = [Image.open(r[\"image_path\"]).convert(\"RGB\") for r in chunk]\n        inp = processor(images=imgs, return_tensors=\"pt\").to(device)\n        preds = processor.post_process_object_detection(model(**inp), threshold=th)\n        for r, pred in zip(chunk, preds):\n            has_k = KNIFE_COCO_ID in pred[\"labels\"].tolist()\n            if r[\"is_positive\"]:\n                tp += int(has_k); fn += int(not has_k)\n            else:\n                fp += int(has_k); tn += int(not has_k)\n    rec = tp / max(1, tp + fn)\n    fpr = fp / max(1, fp + tn)\n    return rec, fpr",
      "outputs": []
    },
    {
      "id": "0628dae1",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "def crop_with_context(img: Image.Image, box_xyxy: list[float], pad_scale: float = 1.65) -> Image.Image:\n    W, H = img.size\n    x1, y1, x2, y2 = box_xyxy\n    cx, cy = (x1 + x2) * 0.5, (y1 + y2) * 0.5\n    side = max((x2 - x1) * W, (y2 - y1) * H) * pad_scale\n    side = max(48.0, min(max(W, H), side))\n    px1 = max(0, int(cx * W - side * 0.5))\n    py1 = max(0, int(cy * H - side * 0.5))\n    px2 = min(W, int(cx * W + side * 0.5))\n    py2 = min(H, int(cy * H + side * 0.5))\n    if px2 - px1 < 8 or py2 - py1 < 8:\n        return img\n    return img.crop((px1, py1, px2, py2))",
      "outputs": []
    },
    {
      "id": "b890befa",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "def iou_xyxy(a: list[float], b: list[float]) -> float:\n    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])\n    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])\n    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)\n    if inter <= 0:\n        return 0.0\n    aa = max(1e-6, (a[2] - a[0]) * (a[3] - a[1]))\n    ab = max(1e-6, (b[2] - b[0]) * (b[3] - b[1]))\n    return inter / (aa + ab - inter + 1e-6)",
      "outputs": []
    },
    {
      "id": "12a8a0e6",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "class CropDataset(Dataset):\n    def __init__(self, items: list[tuple[str, list[float], int]], tfm):\n        self.items = items\n        self.tfm = tfm\n\n    def __len__(self) -> int:\n        return len(self.items)\n\n    def __getitem__(self, idx: int):\n        p, box, y = self.items[idx]\n        img = Image.open(p).convert(\"RGB\")\n        crop = crop_with_context(img, box, pad_scale=1.65)\n        return self.tfm(crop), torch.tensor(float(y), dtype=torch.float32)",
      "outputs": []
    },
    {
      "id": "f362cc85",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "def train_stage2_verifier(det_model, processor, train_recs: list[dict[str, Any]], val_recs: list[dict[str, Any]], device: str):\n    print(\"\\n=== STAGE B: Mining crops & training 3MB MobileNetV3-Small crop verifier ===\", flush=True)\n    det_model.eval()\n    SAFE_IDS = {25, 26, 30, 34, 36, 37, 38, 39, 42, 44, 65, 67, 76, 78, 79}\n\n    def collect_crops(recs: list[dict[str, Any]], max_neg_per_img: int = 3):\n        pos_items, neg_items = [], []\n        for i in range(0, len(recs), 16):\n            chunk = recs[i:i + 16]\n            imgs = [Image.open(r[\"image_path\"]).convert(\"RGB\") for r in chunk]\n            inp = processor(images=imgs, return_tensors=\"pt\").to(device)\n            with torch.inference_mode():\n                preds = processor.post_process_object_detection(det_model(**inp), threshold=0.22)\n            for r, im, pred in zip(chunk, imgs, preds):\n                W, H = im.size\n                gt_knives = []\n                gt_safes = []\n                for b, c in zip(r[\"boxes\"], r[\"class_labels\"]):\n                    xyxy = [max(0.0, b[0] - b[2] / 2), max(0.0, b[1] - b[3] / 2), min(1.0, b[0] + b[2] / 2), min(1.0, b[1] + b[3] / 2)]\n                    if c == KNIFE_COCO_ID:\n                        gt_knives.append(xyxy)\n                    elif c in SAFE_IDS:\n                        gt_safes.append(xyxy)\n                for kb in gt_knives:\n                    pos_items.append((r[\"image_path\"], kb, 1))\n                neg_added = 0\n                for cid, sc, bx in zip(pred[\"labels\"].tolist(), pred[\"scores\"].tolist(), pred[\"boxes\"].tolist()):\n                    if int(cid) != KNIFE_COCO_ID:\n                        continue\n                    x1, y1, x2, y2 = [float(v) for v in bx]\n                    if max(x1, y1, x2, y2) > 1.5:\n                        x1, x2 = x1 / max(1, W), x2 / max(1, W)\n                        y1, y2 = y1 / max(1, H), y2 / max(1, H)\n                    cbox = [max(0.0, min(1.0, x1)), max(0.0, min(1.0, y1)), max(0.0, min(1.0, x2)), max(0.0, min(1.0, y2))]\n                    if r[\"is_positive\"] and any(iou_xyxy(cbox, kb) >= 0.25 for kb in gt_knives):\n                        pos_items.append((r[\"image_path\"], cbox, 1))\n                    elif not r[\"is_positive\"]:\n                        neg_items.append((r[\"image_path\"], cbox, 0))\n                        neg_added += 1\n                        if neg_added >= max_neg_per_img:\n                            break\n                if not r[\"is_positive\"] and neg_added < 2:\n                    for sb in gt_safes[:2]:\n                        neg_items.append((r[\"image_path\"], sb, 0))\n        return pos_items, neg_items\n\n    tr_pos, tr_neg = collect_crops(train_recs)\n    va_pos, va_neg = collect_crops(val_recs)\n    print(f\"[VERIFIER] Mined train crops pos={len(tr_pos)}, neg={len(tr_neg)} | val pos={len(va_pos)}, neg={len(va_neg)}\", flush=True)\n\n    train_tfm = transforms.Compose([\n        transforms.Resize((224, 224)),\n        transforms.RandomHorizontalFlip(0.5),\n        transforms.ColorJitter(brightness=0.22, contrast=0.20, saturation=0.15),\n        transforms.ToTensor(),\n        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),\n    ])\n    val_tfm = transforms.Compose([\n        transforms.Resize((224, 224)),\n        transforms.ToTensor(),\n        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),\n    ])\n\n    tr_all = tr_pos + tr_neg\n    random.Random(42).shuffle(tr_all)\n    tr_loader = DataLoader(CropDataset(tr_all, train_tfm), batch_size=64, shuffle=True, num_workers=2)\n    va_loader = DataLoader(CropDataset(va_pos + va_neg, val_tfm), batch_size=64, shuffle=False, num_workers=2)\n\n    clf = models.mobilenet_v3_small(weights=models.MobileNet_V3_Small_Weights.DEFAULT)\n    clf.classifier[3] = nn.Linear(clf.classifier[3].in_features, 1)\n    clf.to(device)\n\n    pos_weight = torch.tensor([len(tr_neg) / max(1, len(tr_pos))], device=device)\n    criterion = nn.BCEWithLogitsLoss(pos_weight=pos_weight)\n    opt = torch.optim.AdamW(clf.parameters(), lr=3e-4, weight_decay=1e-4)\n    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=10 * max(1, len(tr_loader)))\n\n    best_f1 = -1.0\n    best_sd = None\n    for ep in range(1, 11):\n        clf.train()\n        loss_sum = 0.0\n        for x, y in tr_loader:\n            x, y = x.to(device), y.to(device)\n            opt.zero_grad(set_to_none=True)\n            logits = clf(x).squeeze(-1)\n            loss = criterion(logits, y)\n            loss.backward()\n            opt.step()\n            sched.step()\n            loss_sum += float(loss.item())\n\n        clf.eval()\n        tp = fp = fn = tn = 0\n        with torch.inference_mode():\n            for x, y in va_loader:\n                probs = torch.sigmoid(clf(x.to(device)).squeeze(-1)).cpu()\n                pred = (probs >= 0.5).float()\n                tp += int(((pred == 1) & (y == 1)).sum())\n                fp += int(((pred == 1) & (y == 0)).sum())\n                fn += int(((pred == 0) & (y == 1)).sum())\n                tn += int(((pred == 0) & (y == 0)).sum())\n        rec = tp / max(1, tp + fn)\n        fpr = fp / max(1, fp + tn)\n        score = rec - 1.5 * fpr\n        print(f\"[VERIFIER EP {ep:02d}/10] loss={loss_sum/max(1,len(tr_loader)):.4f} | val_rec={rec:.1%} | val_fpr={fpr:.1%} | score={score:.3f}\", flush=True)\n        if score > best_f1:\n            best_f1 = score\n            best_sd = {k: v.detach().cpu().half() for k, v in clf.state_dict().items()}\n\n    torch.save({\"arch\": \"mobilenet_v3_small\", \"input_size\": 224, \"pad_scale\": 1.65, \"state_dict\": best_sd}, OUT_VER)\n    ver_mb = OUT_VER.stat().st_size / (1024 * 1024)\n    print(f\"[VERIFIER] Saved {OUT_VER} ({ver_mb:.2f} MB FP16)\", flush=True)",
      "outputs": []
    },
    {
      "id": "9d426cd1",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "def main() -> None:\n    if not torch.cuda.is_available():\n        raise RuntimeError(\"\u4e91\u7aef CUDA GPU \u4e13\u7528\u811a\u672c\uff0c\u7981\u6b62\u672c\u673a\u8fd0\u884c\")\n    device = \"cuda\"\n    WORK.mkdir(parents=True, exist_ok=True)\n\n    sohas_recs = load_sohas_train()\n    coco_recs = download_coco_train_subset(max_pos=650, max_neg=950)\n    all_recs = sohas_recs + coco_recs\n\n    # 90/10 stratified split\n    pos_all = [r for r in all_recs if r[\"is_positive\"]]\n    neg_all = [r for r in all_recs if not r[\"is_positive\"]]\n    random.Random(42).shuffle(pos_all)\n    random.Random(42).shuffle(neg_all)\n    val_recs = pos_all[::10] + neg_all[::10]\n    train_recs = [r for i, r in enumerate(pos_all) if i % 10 != 0] + [r for i, r in enumerate(neg_all) if i % 10 != 0]\n    random.Random(42).shuffle(train_recs)\n    print(f\"[SPLIT] train={len(train_recs)} (pos={sum(r['is_positive'] for r in train_recs)}), val={len(val_recs)}\", flush=True)\n\n    base = str(BASE_INIT) if (BASE_INIT / \"model.safetensors\").exists() else \"ustc-community/dfine-nano-obj2coco\"\n    print(f\"[INIT] Loading detector from {base}\", flush=True)\n    processor = AutoImageProcessor.from_pretrained(base)\n    model = AutoModelForObjectDetection.from_pretrained(base, torch_dtype=torch.float32).float().to(device)\n\n    backbone_p, head_p = [], []\n    for n, p in model.named_parameters():\n        if p.requires_grad:\n            (backbone_p if \"backbone\" in n else head_p).append(p)\n\n    loader = DataLoader(DetDataset(train_recs, processor, augment=True), batch_size=12, shuffle=True, num_workers=2, collate_fn=det_collate)\n    epochs = 8\n    opt = torch.optim.AdamW([{\"params\": backbone_p, \"lr\": 2.5e-5}, {\"params\": head_p, \"lr\": 1.0e-4}], weight_decay=1e-4)\n    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs * max(1, len(loader)))\n    amp_dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16\n\n    best_score = -9.0\n    OUT_DET.mkdir(parents=True, exist_ok=True)\n    for ep in range(1, epochs + 1):\n        model.train()\n        t0 = time.perf_counter()\n        lsum = 0.0\n        for pv, labels in loader:\n            pv = pv.to(device, non_blocking=True)\n            ldev = [{k: v.to(device, non_blocking=True) for k, v in t.items()} for t in labels]\n            with torch.amp.autocast(\"cuda\", dtype=amp_dtype):\n                loss = model(pixel_values=pv, labels=ldev).loss\n            if not torch.isfinite(loss):\n                opt.zero_grad(set_to_none=True)\n                continue\n            opt.zero_grad(set_to_none=True)\n            loss.backward()\n            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)\n            opt.step()\n            sched.step()\n            lsum += float(loss.item())\n\n        rec, fpr = eval_val(model, processor, device, val_recs, th=0.45)\n        score = rec - 2.2 * fpr\n        print(f\"[DET EP {ep:02d}/{epochs}] loss={lsum/max(1,len(loader)):.4f} | val_rec={rec:.1%} | val_fpr={fpr:.1%} | score={score:.3f} | {time.perf_counter()-t0:.1f}s\", flush=True)\n        if score > best_score:\n            best_score = score\n            fp16 = AutoModelForObjectDetection.from_config(model.config)\n            fp16.load_state_dict({k: v.detach().cpu().half() for k, v in model.state_dict().items()})\n            fp16.half().save_pretrained(OUT_DET)\n            processor.save_pretrained(OUT_DET)\n            det_mb = sum(f.stat().st_size for f in OUT_DET.rglob(\"*\") if f.is_file()) / (1024 * 1024)\n            print(f\"[SAVE] Best D-FINE-Nano v2 ({det_mb:.2f} MB FP16, score={score:.3f})\", flush=True)\n\n    # Reload best detector for Stage B crop mining\n    best_det = AutoModelForObjectDetection.from_pretrained(OUT_DET, torch_dtype=torch.float32).float().to(device)\n    train_stage2_verifier(best_det, processor, train_recs, val_recs, device)\n\n    # Package bundle_v2.zip\n    bundle = WORK / \"bundle_v2.zip\"\n    with zipfile.ZipFile(bundle, \"w\", compression=zipfile.ZIP_DEFLATED) as zf:\n        for f in OUT_DET.glob(\"*\"):\n            zf.write(f, f\"dfine_nano_knife/{f.name}\")\n        zf.write(OUT_VER, \"knife_crop_verifier.pt\")\n    tot_mb = (sum(f.stat().st_size for f in OUT_DET.glob(\"*\")) + OUT_VER.stat().st_size) / (1024 * 1024)\n    print(f\"\\n[DONE] bundle_v2.zip ready! Total uncompressed weights = {tot_mb:.2f} MB (<= 20 MB!)\", flush=True)\n    (WORK / \"DONE\").write_text(json.dumps({\"total_mb\": round(tot_mb, 2), \"best_det_score\": round(best_score, 4)}), encoding=\"utf-8\")",
      "outputs": []
    },
    {
      "id": "56abd26a",
      "cell_type": "code",
      "metadata": {},
      "execution_count": null,
      "source": "if __name__ == \"__main__\":\n    main()",
      "outputs": []
    }
  ]
}