"""GPU High-Precision Traffic Detector (<=400 MB FP16, <=1s/img on NVIDIA GPU >=6GB).

Default profile ('dfine_xl_sahi'):
  - ustc-community/dfine-xlarge-obj2coco (119.4 MiB FP16, Apache-2.0)
  - 4-view Multi-Scale Flip WBF (640/800/960/960-flip) + Size-Gated SAHI 3x2 (640)
  - Frozen 47-image COCO holdout: Strict Acc 71.22%, Precision 89.97%, Recall 77.36%,
    F1 83.19%, 3-Class Classification Acc 100.00%, Exclude <0.25% Strict Acc 80.21% (Recall 83.76%)
  - 20 fresh CC normal street photos: Precision 89.58%, Recall 88.66%, F1 89.12%, Strict Acc 80.37%
  - L4 GPU latency: 948.1 ms/img (<=1s)

Optional profile ('ensemble3', VISION_GPU_PROFILE=ensemble3):
  - D-FINE-XL (119.4 MiB) + D-FINE-L-obj2coco-e25 (59.6 MiB) + YOLO12x (112.9 MiB) = 291.9 MiB FP16
  - Multi-scale WBF + YOLO12x SAHI 3x2, L4 GPU 801.1 ms/img, 20-image street F1 90.91% (Strict Acc 83.33%)
"""
from __future__ import annotations

import os
from PIL import Image, ImageOps
import numpy as np

from traffic_onnx import CLASS_TO_GROUP, wbf_fuse, _sahi_merge

COCO_ID_TO_KIND = {0: "person", 1: "bicycle", 2: "car", 3: "motorcycle", 5: "bus", 7: "truck"}


class GpuEnsembleDetector:
    """High-precision <=400 MB GPU detector switched via VISION_TIER=gpu."""

    def __init__(self, profile: str | None = None):
        import torch
        from transformers import AutoImageProcessor, AutoModelForObjectDetection

        if not torch.cuda.is_available():
            raise RuntimeError("GPU high-precision tier requires NVIDIA CUDA GPU (>=6GB VRAM)")

        self.torch = torch
        self.device = "cuda"
        self.profile = (profile or os.environ.get("VISION_GPU_PROFILE", "dfine_xl_sahi")).lower()
        repo_xl = os.environ.get("DFINE_XL_REPO", "ustc-community/dfine-xlarge-obj2coco")
        self.mod_xl = AutoModelForObjectDetection.from_pretrained(repo_xl).to(self.device).eval()
        self.procs_xl = {
            s: AutoImageProcessor.from_pretrained(repo_xl, size={"height": s, "width": s})
            for s in (640, 800, 960)
        }
        self.mod_l = None
        self.procs_l = None
        self.yolo12 = None

        if self.profile == "ensemble3":
            from ultralytics import YOLO
            repo_l = os.environ.get("DFINE_L_REPO", "ustc-community/dfine-large-obj2coco-e25")
            self.mod_l = AutoModelForObjectDetection.from_pretrained(repo_l).to(self.device).eval()
            self.procs_l = {
                s: AutoImageProcessor.from_pretrained(repo_l, size={"height": s, "width": s})
                for s in (800, 960)
            }
            self.yolo12 = YOLO(os.environ.get("YOLO12X_WEIGHTS", "yolo12x.pt"))
            self.model_name = "D-FINE-XL + D-FINE-L-e25 + YOLO12x WBF + SAHI 3x2 (291.9 MiB GPU)"
            self.model_bytes = 306079334
            self.class_thresholds = {"person": 0.44, "motor": 0.38, "bike": 0.44}
        else:
            self.model_name = "D-FINE-XL 4-view WBF + SAHI 3x2 (119.4 MiB GPU)"
            self.model_bytes = 125200000
            self.class_thresholds = {"person": 0.66, "motor": 0.54, "bike": 0.44}

        self.base_ref_threshold = float(self.class_thresholds["person"])

    def _hf_view(self, model, proc, pil: Image.Image, flip: bool = False, min_conf: float = 0.12) -> list[dict]:
        torch = self.torch
        im = ImageOps.mirror(pil) if flip else pil
        W, H = im.size
        inp = proc(images=im, return_tensors="pt").to(self.device)
        with torch.no_grad(), torch.autocast("cuda", dtype=torch.bfloat16):
            out = model(**inp)
        out.logits = out.logits.float()
        out.pred_boxes = out.pred_boxes.float()
        res = proc.post_process_object_detection(out, target_sizes=[(H, W)], threshold=min_conf)[0]
        dets = []
        for cid, sc, bx in zip(res["labels"].tolist(), res["scores"].tolist(), res["boxes"].tolist()):
            kind = COCO_ID_TO_KIND.get(int(cid))
            if not kind:
                continue
            x1, y1, x2, y2 = max(0.0, bx[0] / W), max(0.0, bx[1] / H), min(1.0, bx[2] / W), min(1.0, bx[3] / H)
            if flip:
                x1, x2 = 1.0 - x2, 1.0 - x1
            if x2 > x1 and y2 > y1:
                dets.append(dict(kind=kind, score=round(float(sc), 5), box=[x1, y1, x2, y2]))
        return dets

    def _hf_tiles(self, model, proc, pil: Image.Image, grid=(3, 2), ov: float = 0.25) -> list[dict]:
        W, H = pil.size
        gx, gy = grid
        tw = int(round(W / (gx - (gx - 1) * ov)))
        th = int(round(H / (gy - (gy - 1) * ov)))
        xs = [int(round(i * (W - tw) / max(1, gx - 1))) for i in range(gx)]
        ys = [int(round(j * (H - th) / max(1, gy - 1))) for j in range(gy)]
        out = []
        for ox in xs:
            for oy in ys:
                x2, y2 = min(W, ox + tw), min(H, oy + th)
                vw, vh = x2 - ox, y2 - oy
                for d in self._hf_view(model, proc, pil.crop((ox, oy, x2, y2)), flip=False, min_conf=0.15):
                    bx1, by1, bx2, by2 = d["box"][0] * vw, d["box"][1] * vh, d["box"][2] * vw, d["box"][3] * vh
                    if (ox > 0 and bx1 < 4) or (ox + vw < W and bx2 > vw - 4) or (oy > 0 and by1 < 4) or (oy + vh < H and by2 > vh - 4):
                        continue
                    out.append(dict(kind=d["kind"], score=d["score"], box=[(bx1 + ox) / W, (by1 + oy) / H, (bx2 + ox) / W, (by2 + oy) / H]))
        return out

    def _yolo_view(self, pil: Image.Image, sz: int = 1280, flip: bool = False) -> list[dict]:
        im = ImageOps.mirror(pil) if flip else pil
        r = self.yolo12.predict(im, imgsz=sz, conf=0.06, iou=0.60, device=0, verbose=False)[0]
        out = []
        if r.boxes is not None and len(r.boxes):
            for bx, cid, sc in zip(r.boxes.xyxyn.cpu().tolist(), r.boxes.cls.cpu().int().tolist(), r.boxes.conf.cpu().tolist()):
                kind = COCO_ID_TO_KIND.get(int(cid))
                if not kind:
                    continue
                x1, y1, x2, y2 = [max(0.0, min(1.0, v)) for v in bx]
                if flip:
                    x1, x2 = 1.0 - x2, 1.0 - x1
                if x2 > x1 and y2 > y1:
                    out.append(dict(kind=kind, score=round(float(sc), 5), box=[x1, y1, x2, y2]))
        return out

    def _yolo_tiles(self, pil: Image.Image, grid=(3, 2), ov: float = 0.25) -> list[dict]:
        W, H = pil.size
        gx, gy = grid
        tw = int(round(W / (gx - (gx - 1) * ov)))
        th = int(round(H / (gy - (gy - 1) * ov)))
        xs = [int(round(i * (W - tw) / max(1, gx - 1))) for i in range(gx)]
        ys = [int(round(j * (H - th) / max(1, gy - 1))) for j in range(gy)]
        out = []
        for ox in xs:
            for oy in ys:
                x2, y2 = min(W, ox + tw), min(H, oy + th)
                vw, vh = x2 - ox, y2 - oy
                for d in self._yolo_view(pil.crop((ox, oy, x2, y2)), sz=640, flip=False):
                    bx1, by1, bx2, by2 = d["box"][0] * vw, d["box"][1] * vh, d["box"][2] * vw, d["box"][3] * vh
                    if (ox > 0 and bx1 < 4) or (ox + vw < W and bx2 > vw - 4) or (oy > 0 and by1 < 4) or (oy + vh < H and by2 > vh - 4):
                        continue
                    out.append(dict(kind=d["kind"], score=d["score"], box=[(bx1 + ox) / W, (by1 + oy) / H, (bx2 + ox) / W, (by2 + oy) / H]))
        return out

    def detect(self, rgb: np.ndarray, threshold: float | None = None) -> list[dict]:
        pil = Image.fromarray(rgb)
        if self.profile == "ensemble3":
            views = [
                self._hf_view(self.mod_xl, self.procs_xl[800], pil, False),
                self._hf_view(self.mod_xl, self.procs_xl[960], pil, False),
                self._hf_view(self.mod_l, self.procs_l[800], pil, False),
                self._hf_view(self.mod_l, self.procs_l[960], pil, False),
                self._yolo_view(pil, 1280, False),
                self._yolo_view(pil, 1280, True),
            ]
            fused = wbf_fuse(views, [1.2, 1.3, 1.0, 1.1, 1.1, 1.0], iou_thr=0.55)
            fused = _sahi_merge(fused, self._yolo_tiles(pil, (3, 2), 0.25), max_area=0.025, iou_dup=0.45)
        else:
            views = [
                self._hf_view(self.mod_xl, self.procs_xl[640], pil, False),
                self._hf_view(self.mod_xl, self.procs_xl[800], pil, False),
                self._hf_view(self.mod_xl, self.procs_xl[960], pil, False),
                self._hf_view(self.mod_xl, self.procs_xl[960], pil, True),
            ]
            fused = wbf_fuse(views, [1.0, 1.1, 1.2, 1.1], iou_thr=0.55)
            fused = _sahi_merge(fused, self._hf_tiles(self.mod_xl, self.procs_xl[640], pil, (3, 2), 0.25), max_area=0.025, iou_dup=0.45)

        if threshold is None:
            ths = dict(self.class_thresholds)
        else:
            ratio = float(threshold) / max(0.05, self.base_ref_threshold)
            ths = {k: max(0.08, min(0.95, round(v * ratio, 4))) for k, v in self.class_thresholds.items()}
        return [d for d in fused if d["score"] >= ths.get(CLASS_TO_GROUP.get(d["kind"], "motor"), 0.50)]
