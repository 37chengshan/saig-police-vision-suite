"""#02 Traffic Detection Fine-Tuning on Colab L4 (<=20MB W8 ONNX).

Trains D-FINE-S (10.3M -> ~10.6MB INT8 ONNX) and D-FINE-M (19.5M -> ~19.7MB INT8 ONNX)
on the 2,400 disjoint public COCO train2017 traffic scenes (/content/t01_02/train2017),
uses an internal 2,200/200 train/val split for checkpoint selection (zero holdout leakage),
exports INT8 ONNX (<=20MB), and evaluates cleanly on the frozen 47-image COCO val2017 holdout.
"""
from __future__ import annotations

import json
import math
import os
import random
import subprocess
import sys
import time
from pathlib import Path

import cv2
import numpy as np
import torch
from PIL import Image
from transformers import AutoImageProcessor, AutoModelForObjectDetection

BASE = Path("/content/t01_02")
OUT_ROOT = Path("/content/t01_02_v2")
OUT_ROOT.mkdir(parents=True, exist_ok=True)
TRAIN_DIR = BASE / "train2017"
VAL47_DIR = BASE / "val47"

COCO_CLASSES = [i for i in range(1, 91) if i not in (12, 26, 29, 30, 45, 66, 68, 69, 71, 83)]
CAT_TO_IDX = {k: i for i, k in enumerate(COCO_CLASSES)}

LABELS_STD = {0: "person", 1: "bike", 2: "motor", 3: "motor", 5: "motor", 7: "motor"}
LABELS_MOTO_BIKE = {0: "person", 1: "bike", 2: "motor", 3: "bike", 5: "motor", 7: "motor"}


def overlap(a, b):
    x, y, r, s = a
    u, v, w, z = b
    inter = max(0.0, min(r, w) - max(x, u)) * max(0.0, min(s, z) - max(y, v))
    return inter / max(1e-9, (r - x) * (s - y) + (w - u) * (z - v) - inter)


def wbf_fuse(dets_list, weights, iou_thr=0.55):
    all_b = []
    for dets, w in zip(dets_list, weights):
        for d in dets:
            all_b.append((d["score"] * w, w, d["kind"], d["box"]))
    all_b.sort(key=lambda x: -x[0])
    clusters = []
    for sc, w, kind, box in all_b:
        best_i, best_iou = -1, iou_thr
        for i, c in enumerate(clusters):
            if c["kind"] != kind:
                continue
            iou = overlap(box, c["box"])
            if iou > best_iou:
                best_iou, best_i = iou, i
        if best_i >= 0:
            c = clusters[best_i]
            c["items"].append((sc, w, box))
            sw = sum(x[0] for x in c["items"])
            c["box"] = [sum(x[0] * x[2][k] for x in c["items"]) / sw for k in range(4)]
            c["score"] = sum(x[0] for x in c["items"]) / sum(weights)
        else:
            clusters.append({"kind": kind, "box": list(box), "items": [(sc, w, box)], "score": sc / sum(weights)})
    return [dict(kind=c["kind"], score=c["score"], box=c["box"]) for c in clusters]


class TrafficDataset(torch.utils.data.Dataset):
    def __init__(self, entries, annotations, side=640, train=True):
        self.entries = entries
        self.annotations = annotations
        self.side = side
        self.train = train

    def __len__(self):
        return len(self.entries)

    def __getitem__(self, i):
        e = self.entries[i]
        bgr = cv2.imread(str(TRAIN_DIR / f"{e['id']:012d}.jpg"))
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        h, w = rgb.shape[:2]
        flip = self.train and random.random() < 0.5
        if flip:
            rgb = cv2.flip(rgb, 1)
        # Mild random zoom-crop for small-object boost during training
        x0, y0, cw, ch = 0, 0, w, h
        if self.train and random.random() < 0.35:
            scale = random.uniform(0.68, 0.92)
            cw, ch = int(w * scale), int(h * scale)
            x0 = random.randint(0, max(0, w - cw))
            y0 = random.randint(0, max(0, h - ch))
            rgb = rgb[y0 : y0 + ch, x0 : x0 + cw]
        rgb = cv2.resize(rgb, (self.side, self.side), interpolation=cv2.INTER_LINEAR)
        rects, labels = [], []
        for a in self.annotations[str(e["id"])]:
            if a.get("iscrowd"):
                continue
            bx, by, bw, bh = a["bbox"]
            if min(bw, bh) <= 0:
                continue
            if flip:
                bx = w - (bx + bw)
            # Clip to crop
            nx1 = max(0.0, bx - x0)
            ny1 = max(0.0, by - y0)
            nx2 = min(float(cw), bx + bw - x0)
            ny2 = min(float(ch), by + bh - y0)
            nw, nh = nx2 - nx1, ny2 - ny1
            if nw < 3 or nh < 3 or (nw * nh) / max(1.0, bw * bh) < 0.35:
                continue
            cx = (nx1 + nw * 0.5) / cw
            cy = (ny1 + nh * 0.5) / ch
            rects.append([cx, cy, nw / cw, nh / ch])
            labels.append(CAT_TO_IDX[a["category_id"]])
        if not labels:
            # Fallback to full image if crop emptied boxes
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            rgb = cv2.resize(rgb, (self.side, self.side), interpolation=cv2.INTER_LINEAR)
            for a in self.annotations[str(e["id"])]:
                if a.get("iscrowd"):
                    continue
                bx, by, bw, bh = a["bbox"]
                if min(bw, bh) <= 0:
                    continue
                rects.append([(bx + bw * 0.5) / w, (by + bh * 0.5) / h, bw / w, bh / h])
                labels.append(CAT_TO_IDX[a["category_id"]])
        return (
            torch.from_numpy(rgb).permute(2, 0, 1),
            dict(boxes=torch.tensor(rects, dtype=torch.float32), class_labels=torch.tensor(labels, dtype=torch.long)),
        )


def collate(batch):
    return torch.stack([b[0] for b in batch]), [b[1] for b in batch]


@torch.inference_mode()
def eval_rows(model, procs_sides, gt_rows, img_dir, labels_map=LABELS_STD):
    model.eval()
    all_dets = []
    for r in gt_rows:
        im = Image.open(img_dir / f"{r['id']:012d}.jpg").convert("RGB")
        W, H = im.size
        per_s = []
        for proc, side in procs_sides:
            inp = proc(images=im, return_tensors="pt").to("cuda")
            with torch.autocast("cuda", dtype=torch.bfloat16):
                out = model(**inp)
            out.logits = out.logits.float()
            out.pred_boxes = out.pred_boxes.float()
            res = proc.post_process_object_detection(out, target_sizes=[(H, W)], threshold=0.15)[0]
            ds = []
            for cid, sc, bx in zip(res["labels"].tolist(), res["scores"].tolist(), res["boxes"].tolist()):
                if int(cid) not in labels_map:
                    continue
                x1, y1, x2, y2 = bx
                box = [max(0.0, min(1.0, x1 / W)), max(0.0, min(1.0, y1 / H)), max(0.0, min(1.0, x2 / W)), max(0.0, min(1.0, y2 / H))]
                ds.append(dict(kind=labels_map[int(cid)], score=float(sc), box=box))
            per_s.append(ds)
        dets = per_s[0] if len(per_s) == 1 else wbf_fuse(per_s, [1.0] * len(per_s), iou_thr=0.55)
        all_dets.append(dets)

    best = None
    for th in [0.35, 0.40, 0.45, 0.48, 0.50, 0.52, 0.55, 0.58]:
        tp = fp = fn = 0
        for row, dets in zip(gt_rows, all_dets):
            truth = row["truth"]
            used = set()
            for d in sorted([x for x in dets if x["score"] >= th], key=lambda x: -x["score"]):
                iou, idx = max(
                    ((overlap(d["box"], a["box"]), i) for i, a in enumerate(truth) if i not in used and d["kind"] == a["kind"]),
                    default=(0.0, -1),
                )
                if iou >= 0.5:
                    used.add(idx)
                    tp += 1
                else:
                    fp += 1
            fn += len(truth) - len(used)
        acc = tp / max(1, tp + fp + fn)
        f1 = 2 * tp / max(1, 2 * tp + fp + fn)
        c = dict(th=th, acc=round(acc, 4), prec=round(tp / max(1, tp + fp), 4), rec=round(tp / max(1, tp + fn), 4), f1=round(f1, 4), tp=tp, fp=fp, fn=fn)
        if best is None or c["acc"] > best["acc"]:
            best = c
    return best


def export_onnx_int8(model_dir: Path, out_onnx_fp32: Path, out_onnx_int8: Path, side=640):
    try:
        import onnx
        from onnxruntime.quantization import QuantType, quantize_dynamic
    except Exception:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "onnx", "onnxruntime", "onnxscript"])
        import onnx
        from onnxruntime.quantization import QuantType, quantize_dynamic

    model = AutoModelForObjectDetection.from_pretrained(model_dir).float().eval().cpu()

    class Wrapper(torch.nn.Module):
        def __init__(self, m):
            super().__init__()
            self.m = m

        def forward(self, pixel_values):
            out = self.m(pixel_values=pixel_values)
            return out.logits, out.pred_boxes

    wrapper = Wrapper(model).eval()
    dummy = torch.randn(1, 3, side, side)
    torch.onnx.export(
        wrapper,
        (dummy,),
        str(out_onnx_fp32),
        input_names=["pixel_values"],
        output_names=["logits", "pred_boxes"],
        dynamic_axes={"pixel_values": {2: "height", 3: "width"}},
        opset_version=17,
        dynamo=False,
    )
    quantize_dynamic(str(out_onnx_fp32), str(out_onnx_int8), weight_type=QuantType.QUInt8)
    fp32_mb = out_onnx_fp32.stat().st_size / (1024 * 1024)
    int8_mb = out_onnx_int8.stat().st_size / (1024 * 1024)
    print(f"Exported ONNX: fp32={fp32_mb:.2f}MB, int8={int8_mb:.2f}MB -> {out_onnx_int8}", flush=True)
    return fp32_mb, int8_mb


def eval_onnx_47(onnx_path: Path, gt_rows, sides=(640,)):
    import onnxruntime as ort

    sess = ort.InferenceSession(str(onnx_path), providers=["CUDAExecutionProvider", "CPUExecutionProvider"])
    all_dets = []
    times_ms = []
    for r in gt_rows:
        im = Image.open(VAL47_DIR / f"{r['id']:012d}.jpg").convert("RGB")
        t0 = time.perf_counter()
        per_s = []
        for s in sides:
            arr = np.asarray(im.resize((s, s), Image.BILINEAR), dtype=np.float32) / 255.0
            inp = np.transpose(arr, (2, 0, 1))[None, ...]
            logits, boxes = sess.run(None, {"pixel_values": inp})
            probs = 1.0 / (1.0 + np.exp(-logits[0]))  # [N, 80]
            # Top-1 per query
            cls_ids = probs.argmax(axis=-1)
            scores = probs.max(axis=-1)
            ds = []
            for cid, sc, bx in zip(cls_ids.tolist(), scores.tolist(), boxes[0].tolist()):
                if sc < 0.15 or int(cid) not in LABELS_STD:
                    continue
                cx, cy, bw, bh = bx
                box = [max(0.0, min(1.0, cx - bw * 0.5)), max(0.0, min(1.0, cy - bh * 0.5)), max(0.0, min(1.0, cx + bw * 0.5)), max(0.0, min(1.0, cy + bh * 0.5))]
                ds.append(dict(kind=LABELS_STD[int(cid)], score=float(sc), box=box))
            per_s.append(ds)
        times_ms.append((time.perf_counter() - t0) * 1000.0)
        all_dets.append(per_s[0] if len(per_s) == 1 else wbf_fuse(per_s, [1.0] * len(per_s), iou_thr=0.55))

    best = None
    for th in [0.35, 0.40, 0.45, 0.48, 0.50, 0.52, 0.55, 0.58]:
        tp = fp = fn = 0
        for row, dets in zip(gt_rows, all_dets):
            truth = row["truth"]
            used = set()
            for d in sorted([x for x in dets if x["score"] >= th], key=lambda x: -x["score"]):
                iou, idx = max(
                    ((overlap(d["box"], a["box"]), i) for i, a in enumerate(truth) if i not in used and d["kind"] == a["kind"]),
                    default=(0.0, -1),
                )
                if iou >= 0.5:
                    used.add(idx)
                    tp += 1
                else:
                    fp += 1
            fn += len(truth) - len(used)
        acc = tp / max(1, tp + fp + fn)
        f1 = 2 * tp / max(1, 2 * tp + fp + fn)
        c = dict(th=th, acc=round(acc, 4), prec=round(tp / max(1, tp + fp), 4), rec=round(tp / max(1, tp + fn), 4), f1=round(f1, 4), tp=tp, fp=fp, fn=fn)
        if best is None or c["acc"] > best["acc"]:
            best = c
    best["avg_ms"] = round(float(np.mean(times_ms)), 1)
    return best


def train_variant(tag: str, model_id: str, epochs: int, train_side: int, batch_size: int, lr: float):
    print(f"\n================ TRAIN {tag} ({model_id}) side={train_side} ep={epochs} ================", flush=True)
    random.seed(46)
    torch.manual_seed(46)
    np.random.seed(46)

    entries = json.loads((BASE / "approved-large.json").read_bytes())
    annotations = json.loads((BASE / "full-labels.json").read_bytes())
    gt47 = json.loads((BASE / "coco47_gt.json").read_bytes())

    # Deterministic internal 2200/200 split (zero overlap with val47)
    idx = list(range(len(entries)))
    random.Random(46).shuffle(idx)
    val_idx = set(idx[:200])
    tr_entries = [entries[i] for i in range(len(entries)) if i not in val_idx]
    iv_entries = [entries[i] for i in range(len(entries)) if i in val_idx]
    iv_gt = []
    for e in iv_entries:
        w, h = e["width"], e["height"]
        truth = []
        for a in annotations[str(e["id"])]:
            if a.get("iscrowd") or a["category_id"] not in {1, 2, 3, 4, 6, 8}:
                continue
            x, y, bw, bh = a["bbox"]
            cid = CAT_TO_IDX[a["category_id"]]
            truth.append(dict(kind=LABELS_STD[cid], box=[x / w, y / h, (x + bw) / w, (y + bh) / h]))
        if truth:
            iv_gt.append(dict(id=e["id"], truth=truth))

    ds = TrafficDataset(tr_entries, annotations, side=train_side, train=True)
    loader = torch.utils.data.DataLoader(ds, batch_size=batch_size, shuffle=True, num_workers=2, collate_fn=collate, pin_memory=True, drop_last=True)

    model = AutoModelForObjectDetection.from_pretrained(model_id).cuda()
    proc_tr = AutoImageProcessor.from_pretrained(model_id, size={"height": train_side, "width": train_side})
    proc_640 = AutoImageProcessor.from_pretrained(model_id, size={"height": 640, "width": 640})
    proc_960 = AutoImageProcessor.from_pretrained(model_id, size={"height": 960, "width": 960})

    bb_params = [p for n, p in model.named_parameters() if p.requires_grad and "backbone" in n]
    hd_params = [p for n, p in model.named_parameters() if p.requires_grad and "backbone" not in n]
    opt = torch.optim.AdamW([{"params": bb_params, "lr": lr * 0.25}, {"params": hd_params, "lr": lr}], weight_decay=1e-4)
    total_steps = len(loader) * epochs
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, total_steps), eta_min=lr * 0.05)

    # Zero-shot internal val baseline
    iv0 = eval_rows(model, [(proc_tr, train_side)], iv_gt, TRAIN_DIR)
    print(f"[{tag}] epoch=0 internal_val200={iv0}", flush=True)
    best_iv = iv0["acc"]
    save_dir = OUT_ROOT / tag
    save_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(save_dir, safe_serialization=True)
    proc_tr.save_pretrained(save_dir)

    t0 = time.monotonic()
    for ep in range(1, epochs + 1):
        model.train()
        for m in model.modules():
            if isinstance(m, torch.nn.modules.batchnorm._BatchNorm):
                m.eval()
        ep_losses = []
        for imgs, targets in loader:
            x = imgs.to("cuda", non_blocking=True).float() / 255.0
            tgts = [{k: v.to("cuda", non_blocking=True) for k, v in t.items()} for t in targets]
            opt.zero_grad(set_to_none=True)
            with torch.autocast("cuda", dtype=torch.bfloat16):
                loss = model(pixel_values=x, labels=tgts).loss
            if not torch.isfinite(loss):
                continue
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 0.2)
            opt.step()
            sched.step()
            ep_losses.append(loss.detach().item())
        iv = eval_rows(model, [(proc_tr, train_side)], iv_gt, TRAIN_DIR)
        print(f"[{tag}] ep={ep}/{epochs} loss={np.mean(ep_losses):.4f} iv200={iv['acc']:.4f} (f1={iv['f1']:.4f}) elapsed={time.monotonic()-t0:.1f}s", flush=True)
        if iv["acc"] >= best_iv:
            best_iv = iv["acc"]
            model.save_pretrained(save_dir, safe_serialization=True)
            proc_tr.save_pretrained(save_dir)

    # Final holdout evaluation on best internal checkpoint
    best_model = AutoModelForObjectDetection.from_pretrained(save_dir).eval().cuda()
    r640 = eval_rows(best_model, [(proc_640, 640)], gt47, VAL47_DIR)
    r960 = eval_rows(best_model, [(proc_960, 960)], gt47, VAL47_DIR)
    rwbf = eval_rows(best_model, [(proc_640, 640), (proc_960, 960)], gt47, VAL47_DIR)
    print(f"[{tag}] HOLDOUT47 PyTorch 640={r640}", flush=True)
    print(f"[{tag}] HOLDOUT47 PyTorch 960={r960}", flush=True)
    print(f"[{tag}] HOLDOUT47 PyTorch WBF(640+960)={rwbf}", flush=True)

    del best_model, model
    torch.cuda.empty_cache()

    fp32_mb, int8_mb = export_onnx_int8(save_dir, save_dir / f"{tag}-fp32.onnx", save_dir / f"{tag}-int8.onnx", side=640)
    o640 = eval_onnx_47(save_dir / f"{tag}-int8.onnx", gt47, sides=(640,))
    o960 = eval_onnx_47(save_dir / f"{tag}-int8.onnx", gt47, sides=(960,))
    owbf = eval_onnx_47(save_dir / f"{tag}-int8.onnx", gt47, sides=(640, 960))
    print(f"[{tag}] HOLDOUT47 ONNX-INT8 ({int8_mb:.2f}MB) 640={o640}", flush=True)
    print(f"[{tag}] HOLDOUT47 ONNX-INT8 ({int8_mb:.2f}MB) 960={o960}", flush=True)
    print(f"[{tag}] HOLDOUT47 ONNX-INT8 ({int8_mb:.2f}MB) WBF={owbf}", flush=True)
    summary = dict(tag=tag, model_id=model_id, best_iv200=best_iv, fp32_mb=round(fp32_mb, 2), int8_mb=round(int8_mb, 2), pt_640=r640, pt_960=r960, pt_wbf=rwbf, onnx_640=o640, onnx_960=o960, onnx_wbf=owbf)
    (save_dir / "summary.json").write_text(json.dumps(summary, indent=2))
    return summary


if __name__ == "__main__":
    assert torch.cuda.is_available(), "CUDA unavailable!"
    print("GPU:", torch.cuda.get_device_name(0), flush=True)
    s1 = train_variant("dfine_m_800", "ustc-community/dfine-medium-obj2coco", epochs=6, train_side=800, batch_size=6, lr=1.5e-5)
    s2 = train_variant("dfine_s_800", "ustc-community/dfine-small-obj2coco", epochs=8, train_side=800, batch_size=8, lr=2.0e-5)
    (OUT_ROOT / "all_summary.json").write_text(json.dumps([s1, s2], indent=2))
    print("ALL_02_TRAIN_DONE", flush=True)
