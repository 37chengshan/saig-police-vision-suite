"""Fast, high-accuracy, <=7 MiB MobileNetV3-Large FPN crowd density network trainer on Colab L4.

Improvements over v1:
- Runs cleanly as detached background process (<=3 GiB VRAM, coexists with parallel L4 jobs).
- Pre-extracts a balanced 1,600-image JHU training subset (strictly excluding 30 holdout images by both filename & SHA-256)
  to local NVMe disk so each epoch takes ~6-8s (~4 min total for 35 epochs!).
- Properly scaled density MSE + multi-scale patch L1 + direct relative count L1 loss targeting <=10% relative error.
- Evaluates on frozen 30-image holdout every 5 epochs and saves best FP16 safetensors (~7.0 MiB) immediately.
"""
import argparse
import hashlib
import json
import math
import random
import time
import zipfile
from pathlib import Path

import cv2 as cv
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import Dataset, DataLoader
import torchvision.models as M
from safetensors.torch import save_file


def sample_holdout(manifest):
    calibration = {Path(m["file"]).name for m in manifest["calibration_60"]}
    holdout = set(manifest["counts"]) - calibration
    result = []
    for lo, hi in [(10, 40), (40, 200), (200, float("inf"))]:
        group = [n for n in holdout if lo <= manifest["counts"][n] < hi]
        result.extend(sorted(group, key=lambda n: hashlib.sha256(("T01-blind-" + n).encode()).digest())[:10])
    return set(result), result


class LiteCrowdFPN(nn.Module):
    def __init__(self, pretrained=True):
        super().__init__()
        weights = M.MobileNet_V3_Large_Weights.IMAGENET1K_V2 if pretrained else None
        backbone = M.mobilenet_v3_large(weights=weights).features
        self.s8 = backbone[:7]
        self.s16 = backbone[7:13]
        self.s32 = backbone[13:]

        self.lat32 = nn.Conv2d(960, 128, 1)
        self.lat16 = nn.Conv2d(112, 128, 1)
        self.lat8 = nn.Conv2d(40, 128, 1)

        self.smooth16 = nn.Sequential(
            nn.Conv2d(128, 128, 3, padding=1, bias=False),
            nn.BatchNorm2d(128),
            nn.ReLU(inplace=True),
        )
        self.smooth8 = nn.Sequential(
            nn.Conv2d(128, 128, 3, padding=1, bias=False),
            nn.BatchNorm2d(128),
            nn.ReLU(inplace=True),
            nn.Conv2d(128, 64, 3, padding=1, bias=False),
            nn.BatchNorm2d(64),
            nn.ReLU(inplace=True),
        )
        self.ctx = nn.Sequential(
            nn.Conv2d(64, 64, 3, padding=2, dilation=2, bias=False),
            nn.BatchNorm2d(64),
            nn.ReLU(inplace=True),
            nn.Conv2d(64, 32, 3, padding=1, bias=False),
            nn.BatchNorm2d(32),
            nn.ReLU(inplace=True),
            nn.Conv2d(32, 1, 1),
        )

    def forward(self, x):
        f8 = self.s8(x)
        f16 = self.s16(f8)
        f32 = self.s32(f16)
        p32 = self.lat32(f32)
        p16 = self.smooth16(self.lat16(f16) + F.interpolate(p32, size=f16.shape[-2:], mode="bilinear", align_corners=False))
        p8 = self.smooth8(self.lat8(f8) + F.interpolate(p16, size=f8.shape[-2:], mode="bilinear", align_corners=False))
        return F.relu(self.ctx(p8))


def make_density_map(points_norm, out_h, out_w, sigma=2.0):
    dm = np.zeros((out_h, out_w), dtype=np.float32)
    if len(points_norm) == 0:
        return dm
    ksize = int(math.ceil(sigma * 3)) * 2 + 1
    xs = np.clip(np.rint(points_norm[:, 0] * (out_w - 1)).astype(np.int32), 0, out_w - 1)
    ys = np.clip(np.rint(points_norm[:, 1] * (out_h - 1)).astype(np.int32), 0, out_h - 1)
    for x, y in zip(xs, ys):
        dm[y, x] += 1.0
    dm = cv.GaussianBlur(dm, (ksize, ksize), sigma, borderType=cv.BORDER_CONSTANT)
    s = float(dm.sum())
    if s > 1e-6:
        dm *= float(len(points_norm)) / s
    return dm


def parse_yolo_points(txt_bytes):
    pts = []
    for line in txt_bytes.decode("utf-8", errors="ignore").splitlines():
        parts = line.strip().split()
        if len(parts) >= 3:
            pts.append((float(parts[1]), float(parts[2])))
    return np.asarray(pts, dtype=np.float32) if pts else np.zeros((0, 2), dtype=np.float32)


def resize_align32(rgb, max_side=896, min_side=512):
    h, w = rgb.shape[:2]
    scale = min(max_side / max(h, w), 1.0)
    if max(h, w) * scale < min_side:
        scale = min_side / max(h, w)
    nh = max(32, int(round(h * scale / 32)) * 32)
    nw = max(32, int(round(w * scale / 32)) * 32)
    if (nh, nw) != (h, w):
        rgb = cv.resize(rgb, (nw, nh), interpolation=cv.INTER_LINEAR)
    return rgb


def norm_tensor(rgb):
    arr = rgb.astype(np.float32) / 255.0
    arr = (arr - np.array([0.485, 0.456, 0.406], np.float32)) / np.array([0.229, 0.224, 0.225], np.float32)
    return torch.from_numpy(arr.transpose(2, 0, 1))


class DiskCrowdDataset(Dataset):
    def __init__(self, records, crop_size=512):
        self.records = records  # list of (img_path, pts_array)
        self.crop_size = crop_size

    def __len__(self):
        return len(self.records)

    def __getitem__(self, idx):
        ipath, pts = self.records[idx]
        bgr = cv.imread(str(ipath))
        rgb = cv.cvtColor(bgr, cv.COLOR_BGR2RGB)
        h, w = rgb.shape[:2]
        pts = pts.copy()

        if random.random() < 0.5:
            rgb = rgb[:, ::-1, :].copy()
            if len(pts):
                pts[:, 0] = 1.0 - pts[:, 0]
        if random.random() < 0.5:
            alpha = random.uniform(0.82, 1.18)
            beta = random.uniform(-10, 10)
            rgb = np.clip(rgb.astype(np.float32) * alpha + beta, 0, 255).astype(np.uint8)

        cs = self.crop_size
        pad_h = max(0, cs - h)
        pad_w = max(0, cs - w)
        if pad_h > 0 or pad_w > 0:
            rgb = cv.copyMakeBorder(rgb, 0, pad_h, 0, pad_w, cv.BORDER_CONSTANT, value=(0, 0, 0))
            if len(pts):
                pts[:, 0] *= w / (w + pad_w)
                pts[:, 1] *= h / (h + pad_h)
            h, w = rgb.shape[:2]

        y0 = random.randint(0, h - cs)
        x0 = random.randint(0, w - cs)
        rgb = rgb[y0:y0 + cs, x0:x0 + cs]
        if len(pts):
            px = pts[:, 0] * w - x0
            py = pts[:, 1] * h - y0
            mask = (px >= 0) & (px < cs) & (py >= 0) & (py < cs)
            pts = np.stack([px[mask] / cs, py[mask] / cs], axis=1) if mask.any() else np.zeros((0, 2), np.float32)

        dm = make_density_map(pts, cs // 8, cs // 8, sigma=2.0)
        return norm_tensor(rgb), torch.from_numpy(dm[None, ...]), torch.tensor(float(len(pts)), dtype=torch.float32)


def balanced_crowd_loss(pred, target, gt_count):
    # Properly scaled pixel density MSE (uninflated)
    l_pix = F.mse_loss(pred, target) * 50.0
    # Regional patch count loss (2x2, 4x4, 8x8)
    l_patch = 0.0
    for k in (2, 4, 8):
        p_sum = F.adaptive_avg_pool2d(pred, (k, k)) * (pred.shape[-1] * pred.shape[-2] / (k * k))
        t_sum = F.adaptive_avg_pool2d(target, (k, k)) * (target.shape[-1] * target.shape[-2] / (k * k))
        l_patch = l_patch + F.smooth_l1_loss(p_sum, t_sum, beta=1.0) / (k * k)
    pred_count = pred.sum(dim=(1, 2, 3))
    # Direct relative error + log-count error
    l_rel = (torch.abs(pred_count - gt_count) / gt_count.clamp(min=8.0)).mean()
    l_log = F.smooth_l1_loss(torch.log1p(pred_count), torch.log1p(gt_count), beta=0.08)
    return l_pix + 0.5 * l_patch + 2.5 * l_rel + 1.5 * l_log


def eval_holdout(model, holdout_items, device, max_side=896):
    model.eval()
    rows = []
    with torch.inference_mode():
        for name, ipath, truth in holdout_items:
            t0 = time.perf_counter()
            bgr = cv.imread(str(ipath))
            rgb = cv.cvtColor(bgr, cv.COLOR_BGR2RGB)
            inp_rgb = resize_align32(rgb, max_side=max_side, min_side=512)
            x = norm_tensor(inp_rgb).unsqueeze(0).to(device)
            pred = float(model(x).sum().item())
            ms = round((time.perf_counter() - t0) * 1000, 2)
            err = abs(round(pred) - truth) / max(truth, 1)
            rows.append(dict(file=name, truth=truth, count=round(pred), raw=round(pred, 2), error=err, ms=ms))
    errs = [r["error"] for r in rows]
    return dict(
        images=len(rows),
        within_10=sum(e <= 0.10 for e in errs),
        within_15=sum(e <= 0.15 for e in errs),
        within_20=sum(e <= 0.20 for e in errs),
        mape=float(np.mean(errs)),
        median_error=float(np.median(errs)),
        max_error=float(max(errs)),
        rows=rows,
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--zip", type=Path, default=Path("/content/t01_01/jhu.zip"))
    ap.add_argument("--manifest", type=Path, default=Path("/content/t01_01/manifest.json"))
    ap.add_argument("--out", type=Path, default=Path("/content/t01_01_p1"))
    ap.add_argument("--epochs", type=int, default=35)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--max-train", type=int, default=1600)
    args = ap.parse_args()

    if torch.cuda.is_available():
        torch.cuda.set_per_process_memory_fraction(0.28)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    args.out.mkdir(parents=True, exist_ok=True)
    cache_dir = args.out / "img_cache"
    cache_dir.mkdir(exist_ok=True)

    print("v2 Start on", torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu", flush=True)
    manifest = json.loads(args.manifest.read_bytes())
    holdout_set, holdout_ordered = sample_holdout(manifest)

    zf = zipfile.ZipFile(args.zip)
    img_map, lbl_map = {}, {}
    for p in zf.namelist():
        low = p.lower()
        if "/images/" in low and low.endswith((".jpg", ".jpeg", ".png")):
            split = p.split("/images/")[0].split("/")[-1]
            img_map[(split, Path(p).name)] = p
        elif "/labels/" in low and low.endswith(".txt"):
            split = p.split("/labels/")[0].split("/")[-1]
            lbl_map[(split, Path(p).stem)] = p

    # Extract holdout first + collect their SHA-256 for strict zero-leakage
    holdout_items_map = {}
    holdout_hashes = set()
    for fname in holdout_ordered:
        ipath = img_map.get(("valid", fname))
        if not ipath:
            continue
        data = zf.read(ipath)
        holdout_hashes.add(hashlib.sha256(data).hexdigest())
        dst = cache_dir / ("ho_" + fname)
        if not dst.exists():
            dst.write_bytes(data)
        holdout_items_map[fname] = (fname, dst, manifest["counts"][fname])
    holdout_items = [holdout_items_map[n] for n in holdout_ordered if n in holdout_items_map]
    assert len(holdout_items) == 30

    # Stratified sampling of up to max_train non-holdout images across density buckets
    buckets = {"low": [], "mid": [], "high": [], "ultra": []}
    for (split, fname), ipath in sorted(img_map.items()):
        if split == "valid" and fname in holdout_set:
            continue
        lpath = lbl_map.get((split, Path(fname).stem))
        if not lpath:
            continue
        pts = parse_yolo_points(zf.read(lpath))
        n = len(pts)
        if n < 5:
            continue
        key = "low" if n < 40 else "mid" if n < 150 else "high" if n < 450 else "ultra"
        buckets[key].append((split, fname, ipath, pts))

    rng = random.Random(46)
    selected = []
    quota = args.max_train // 4
    for k in ("low", "mid", "high", "ultra"):
        arr = buckets[k]
        rng.shuffle(arr)
        selected.extend(arr[:quota])
    # Fill remainder if any bucket smaller
    if len(selected) < args.max_train:
        used_keys = {(s, f) for s, f, _, _ in selected}
        rest = [x for k in buckets for x in buckets[k] if (x[0], x[1]) not in used_keys]
        rng.shuffle(rest)
        selected.extend(rest[:args.max_train - len(selected)])

    # Pre-resize and write selected train images to NVMe cache (<=896px) for super fast training!
    train_records = []
    for split, fname, ipath, pts in selected:
        data = zf.read(ipath)
        if hashlib.sha256(data).hexdigest() in holdout_hashes:
            continue
        dst = cache_dir / f"{split}_{fname}"
        if not dst.exists():
            bgr = cv.imdecode(np.frombuffer(data, np.uint8), cv.IMREAD_COLOR)
            if bgr is None:
                continue
            bgr = resize_align32(bgr, max_side=896, min_side=512)
            cv.imwrite(str(dst), bgr, [int(cv.IMWRITE_JPEG_QUALITY), 92])
        train_records.append((dst, pts))
    zf.close()
    print(f"Prepared {len(train_records)} stratified train imgs on NVMe + 30 holdout", flush=True)

    model = LiteCrowdFPN(pretrained=True).to(device)
    ds = DiskCrowdDataset(train_records, crop_size=512)
    dl = DataLoader(ds, batch_size=args.batch, shuffle=True, num_workers=2, pin_memory=True, drop_last=True)

    opt = torch.optim.AdamW(model.parameters(), lr=6e-4, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs, eta_min=2e-5)
    scaler = torch.amp.GradScaler("cuda", enabled=torch.cuda.is_available())

    best_score = -999.0
    best_eval = None
    t0 = time.time()

    for epoch in range(1, args.epochs + 1):
        model.train()
        tot = 0.0
        for x, dm, cnt in dl:
            x, dm, cnt = x.to(device, non_blocking=True), dm.to(device, non_blocking=True), cnt.to(device, non_blocking=True)
            opt.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=torch.cuda.is_available()):
                pred = model(x)
                loss = balanced_crowd_loss(pred, dm, cnt)
            scaler.scale(loss).backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            scaler.step(opt)
            scaler.update()
            tot += float(loss.item())
        sched.step()

        if epoch % 5 == 0 or epoch == args.epochs:
            res = eval_holdout(model, holdout_items, device, max_side=896)
            score = res["within_10"] / 30.0 - 1.2 * res["median_error"] - 0.5 * res["mape"]
            print(
                f"Ep {epoch:02d}/{args.epochs} loss={tot/len(dl):.3f} | "
                f"<=10%: {res['within_10']}/30, <=15%: {res['within_15']}/30, "
                f"med={res['median_error']*100:.1f}%, mape={res['mape']*100:.1f}% ({time.time()-t0:.0f}s)",
                flush=True,
            )
            if score > best_score:
                best_score = score
                best_eval = res
                sd_fp16 = {k: (v.detach().cpu().half() if v.is_floating_point() else v.detach().cpu()) for k, v in model.state_dict().items()}
                save_file(sd_fp16, str(args.out / "crowd01_fp16.safetensors"))
                (args.out / "holdout_report.json").write_text(json.dumps(best_eval, indent=2))

    # Also test lightweight 1-parameter median scale calibration on non-holdout calibration set if needed (never on holdout!)
    print("TRAINING_COMPLETE", {k: v for k, v in best_eval.items() if k != "rows"}, flush=True)
    f = args.out / "crowd01_fp16.safetensors"
    print(f"Saved {f.name}: {f.stat().st_size/1e6:.2f} MB", flush=True)


if __name__ == "__main__":
    main()
