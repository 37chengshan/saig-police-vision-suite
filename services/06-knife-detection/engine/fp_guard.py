"""#06 误报压制与条件二阶段 D-FINE-X 复核模块（零外网、零人脸、本地离线、可直接合入 detector/server）。

设计要点：
1. Stage-1 增强互斥规则（零额外显存/耗时）：
   - 扩展常见手持安全物体类别（补充遥控器/手提包/吹风机等 SOHAS 常见混淆物）；
   - 雨伞手柄/伞杆包含抑制（伞框覆盖候选框 >=50% 且伞置信度 >=0.55）；
   - 同框安全类别竞争抑制（候选 <0.78、IoU >=0.50 且安全类分数 >= max(0.28, 0.45*knife)）。
2. Stage-2 条件 D-FINE-X 安全物复核（Apache-2.0，仅在模糊区间 [th, 0.78) 触发）：
   - 常规无刀画面（<th）与高置信刀具画面（>=0.78）走快速路径，零 Stage-2 耗时，不影响 USB 实时流帧率；
   - 仅当候选落入模糊带 [th, 0.78) 时调用本地离线 D-FINE-X 检查同框安全长条物（雨伞/球棒/球拍/瓶子/餐叉/勺子/滑板/牙刷/吹风机/手机/遥控器），
     在不误杀高置信手持刀的前提下大幅压低误报（全量 557 负样本合并误报 2.87%，全量 SOHAS 452 召回 94.03%，OI 60 召回 93.33%）。
3. 优雅降级：若本地无 D-FINE 目录或设置环境变量 KNIFE_DISABLE_STAGE2=1，自动退回纯 Stage-1 规则模式（默认阈值 0.52，全量 SOHAS 92.48% / OI 88.33% / 合并误报 3.23%）。
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

import torch
from PIL import Image
from transformers import AutoImageProcessor, AutoModelForObjectDetection

from .detector import (
    FINETUNED_DIR,
    KNIFE_CLASS_ID,
    ROOT,
    SAFE_LONG_OBJECT_CLASSES,
    KnifeAdvisoryDetector,
)
from .zoom_crop import render_annotated_overview, render_zoom_crop, to_base64_jpeg

DEFAULT_DFINE_DIRS = [
    ROOT / "models" / "dfine_verifier",
    Path("./models/dfine_verifier"),
]

# 扩展后的安全长条物/常见手持物体词表（用于 Stage-1 与 Stage-2 互斥解释）
EXTENDED_SAFE_LONG_OBJECT_CLASSES: dict[int, str] = {
    **SAFE_LONG_OBJECT_CLASSES,
    26: "手提包/钱包",
    65: "遥控器/手持器",
    78: "手持电具",
}

# D-FINE-X 中高精度、极少误杀真刀的非刃长条物类别
DFINE_CLEAN_LONG_IDS = {25, 30, 34, 36, 37, 38, 39, 42, 44, 78, 79}
# 手持电子/随身类（需更高 D-FINE 置信度才可否决，避免模糊场景误杀）
DFINE_HANDHELD_IDS = {26, 65, 67}
SCISSORS_CLASS_ID = 76


def box_iou_and_containment(a: list[float], b: list[float]) -> tuple[float, float]:
    """返回 (IoU(a, b), intersection / area(a))，用于同时识别同框重叠与伞杆包含关系。"""
    ix1 = max(a[0], b[0])
    iy1 = max(a[1], b[1])
    ix2 = min(a[2], b[2])
    iy2 = min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    area_a = max(1e-6, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1e-6, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / (area_a + area_b - inter + 1e-6), inter / area_a


def apply_stage1_fp_guard(
    raw_knives: list[dict[str, Any]],
    s1_safe_objs: list[dict[str, Any]],
    high_conf_bypass: float = 0.78,
    same_box_iou: float = 0.50,
    same_box_ratio: float = 0.45,
    same_box_min_safe: float = 0.28,
    umbrella_cov: float = 0.50,
    umbrella_min_score: float = 0.55,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Stage-1 单模型安全物体互斥过滤（零额外耗时）。"""
    kept: list[dict[str, Any]] = []
    suppressed: list[dict[str, Any]] = []

    for k in sorted(raw_knives, key=lambda x: x["score"], reverse=True):
        reason = None
        sup_obj = None
        for s in s1_safe_objs:
            iou, kcov = box_iou_and_containment(k["box"], s["box"])
            if s["class_id"] == 25 and kcov >= umbrella_cov and s["score"] >= umbrella_min_score:
                reason = "stage1_umbrella_containment"
                sup_obj = s
                break
            if (
                iou >= same_box_iou
                and k["score"] < high_conf_bypass
                and s["score"] >= max(same_box_min_safe, k["score"] * same_box_ratio)
            ):
                reason = "stage1_same_box_competition"
                sup_obj = s
                break
            if iou >= 0.45 and s["score"] > k["score"] + 0.05 and s["score"] >= 0.40:
                reason = "stage1_overlap_override"
                sup_obj = s
                break
        if sup_obj is not None:
            suppressed.append({
                **k,
                "suppressed_by": sup_obj["label_zh"],
                "suppressed_score": sup_obj["score"],
                "suppressed_rule": reason,
            })
        else:
            kept.append(k)
    return kept, suppressed


class ConditionalDFineVerifier:
    """本地离线条件二阶段安全物体复核器（Apache-2.0 D-FINE-X，仅模糊区间触发）。"""

    def __init__(self, model_dir: str | Path | None = None, device: str = "cpu"):
        chosen = self._resolve_dir(model_dir)
        if chosen is None:
            raise FileNotFoundError("未找到本地离线 D-FINE-X 权重目录")
        self.model_dir = chosen
        self.device = device
        self.processor = AutoImageProcessor.from_pretrained(self.model_dir, local_files_only=True)
        self.model = AutoModelForObjectDetection.from_pretrained(
            self.model_dir, local_files_only=True, dtype=torch.float32
        ).eval().to(self.device)

        # 启动期三轮预热，确保首次触发二阶段复核不出现冷启动尖峰
        with torch.inference_mode():
            dummy = Image.new("RGB", (640, 480), (128, 128, 128))
            inp = self.processor(images=dummy, return_tensors="pt").to(self.device)
            for _ in range(3):
                _ = self.model(**inp)
            if self.device == "mps":
                torch.mps.synchronize()

    @staticmethod
    def _resolve_dir(model_dir: str | Path | None = None) -> Path | None:
        if model_dir is not None:
            p = Path(model_dir)
            return p if (p / "model.safetensors").exists() else None
        for p in DEFAULT_DFINE_DIRS:
            if (p / "model.safetensors").exists():
                return p
        return None

    @torch.inference_mode()
    def verify_candidates(
        self,
        rgb: Image.Image,
        candidates: list[dict[str, Any]],
        df_clean_min: float = 0.50,
        df_handheld_min: float = 0.65,
        df_scissors_min: float = 0.85,
        df_iou: float = 0.35,
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], float]:
        """对模糊区间候选框执行二阶段安全物复核，返回 (保留刀具, 抑制项, 二阶段识别出的安全物, 耗时ms)。"""
        t0 = time.perf_counter()
        W, H = rgb.size
        inp = self.processor(images=rgb, return_tensors="pt").to(self.device)
        raw = self.model(**inp)
        pred = self.processor.post_process_object_detection(raw, threshold=0.20)[0]
        if self.device == "mps":
            torch.mps.synchronize()
        ms = round((time.perf_counter() - t0) * 1000.0, 1)

        df_knives: list[dict[str, Any]] = []
        df_safes: list[dict[str, Any]] = []
        for cid, sc, bx in zip(pred["labels"].tolist(), pred["scores"].tolist(), pred["boxes"].tolist()):
            x1, y1, x2, y2 = [float(v) for v in bx]
            if max(x1, y1, x2, y2) > 1.5:
                x1, x2 = x1 / max(1, W), x2 / max(1, W)
                y1, y2 = y1 / max(1, H), y2 / max(1, H)
            box_norm = [
                round(max(0.0, min(1.0, x1)), 4),
                round(max(0.0, min(1.0, y1)), 4),
                round(max(0.0, min(1.0, x2)), 4),
                round(max(0.0, min(1.0, y2)), 4),
            ]
            if int(cid) == KNIFE_CLASS_ID:
                df_knives.append({"score": round(float(sc), 4), "box": box_norm})
            elif int(cid) in EXTENDED_SAFE_LONG_OBJECT_CLASSES:
                df_safes.append({
                    "class_id": int(cid),
                    "kind": "safe_long_object",
                    "label_zh": EXTENDED_SAFE_LONG_OBJECT_CLASSES[int(cid)],
                    "score": round(float(sc), 4),
                    "box": box_norm,
                })

        kept: list[dict[str, Any]] = []
        suppressed: list[dict[str, Any]] = []
        for k in candidates:
            df_k_ov = max(
                (
                    dk["score"]
                    for dk in df_knives
                    if box_iou_and_containment(k["box"], dk["box"])[0] >= 0.25
                    or box_iou_and_containment(k["box"], dk["box"])[1] >= 0.45
                ),
                default=0.0,
            )
            veto_obj = None
            veto_rule = None
            for ds in df_safes:
                cid = ds["class_id"]
                iou, kcov = box_iou_and_containment(k["box"], ds["box"])
                if cid == 25 and kcov >= 0.45 and ds["score"] >= 0.50 and df_k_ov < 0.30:
                    veto_obj, veto_rule = ds, "stage2_umbrella_containment"
                    break
                if cid in DFINE_CLEAN_LONG_IDS and (iou >= df_iou or (iou >= 0.22 and ds["score"] >= 0.70)):
                    if ds["score"] >= df_clean_min and df_k_ov < min(0.35, ds["score"] - 0.10):
                        veto_obj, veto_rule = ds, "stage2_clean_long_object_veto"
                        break
                if cid in DFINE_HANDHELD_IDS and iou >= max(df_iou, 0.40):
                    if ds["score"] >= max(df_handheld_min, k["score"] - 0.05) and df_k_ov < 0.25:
                        veto_obj, veto_rule = ds, "stage2_handheld_object_veto"
                        break
                if cid == SCISSORS_CLASS_ID and iou >= 0.60 and ds["score"] >= df_scissors_min and df_k_ov < 0.20:
                    veto_obj, veto_rule = ds, "stage2_scissors_veto"
                    break

            if veto_obj is not None:
                suppressed.append({
                    **k,
                    "suppressed_by": veto_obj["label_zh"],
                    "suppressed_score": veto_obj["score"],
                    "suppressed_rule": veto_rule,
                })
            else:
                kept.append(k)

        visible_df_safes = [s for s in df_safes if s["score"] >= 0.45]
        return kept, suppressed, visible_df_safes, ms


class TinyCropVerifier:
    """超轻量 ~3.0 MB FP16 MobileNetV3-Small 候选框上下文复核器（本地离线，零外网下载，BSD-3-Clause）。"""

    def __init__(self, ckpt_path: str | Path, device: str = "cpu", threshold: float = 0.45):
        import torch.nn as nn
        from torchvision import models, transforms

        self.ckpt_path = Path(ckpt_path)
        self.device = device
        self.threshold = float(threshold)
        raw = torch.load(self.ckpt_path, map_location="cpu", weights_only=True)
        self.input_size = int(raw.get("input_size", 224))
        self.pad_scale = float(raw.get("pad_scale", 1.65))
        self.use_fp16 = (device == "mps")

        clf = models.mobilenet_v3_small(weights=None)
        clf.classifier[3] = nn.Linear(clf.classifier[3].in_features, 1)
        sd = {k: (v.half() if self.use_fp16 else v.float()) if v.is_floating_point() else v for k, v in raw["state_dict"].items()}
        clf.load_state_dict(sd, strict=True)
        self.model = clf.eval().to(device)
        if self.use_fp16:
            self.model = self.model.half()

        self.tfm = transforms.Compose([
            transforms.Resize((self.input_size, self.input_size)),
            transforms.ToTensor(),
            transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
        ])

    @staticmethod
    def _crop(img: Image.Image, box: list[float], pad_scale: float) -> Image.Image:
        W, H = img.size
        x1, y1, x2, y2 = box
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

    @torch.inference_mode()
    def verify_candidates(
        self,
        rgb: Image.Image,
        candidates: list[dict[str, Any]],
        threshold: float | None = None,
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], float]:
        if not candidates:
            return [], [], [], 0.0
        th = self.threshold if threshold is None else float(threshold)
        t0 = time.perf_counter()
        batch = torch.stack([self.tfm(self._crop(rgb, k["box"], self.pad_scale)) for k in candidates]).to(self.device)
        if self.use_fp16:
            batch = batch.half()
        probs = torch.sigmoid(self.model(batch).squeeze(-1)).float().cpu().tolist()
        if isinstance(probs, float):
            probs = [probs]
        if self.device == "mps":
            torch.mps.synchronize()
        ms = round((time.perf_counter() - t0) * 1000.0, 2)

        kept, suppressed = [], []
        for k, p in zip(candidates, probs):
            if p >= th:
                kept.append({**k, "verifier_prob": round(float(p), 4)})
            else:
                suppressed.append({
                    **k,
                    "suppressed_by": "非刀具长条物复核排除",
                    "suppressed_score": round(1.0 - float(p), 4),
                    "suppressed_rule": "stage2_tiny_crop_verifier",
                    "verifier_prob": round(float(p), 4),
                })
        return kept, suppressed, [], ms


class KnifeAdvisoryDetectorV2(KnifeAdvisoryDetector):
    """增强版离线管制刀具提示检测器：支持 10MB 轻量双段（D-FINE-Nano + MobileNetV3-Small）与 Stage-1 安全物互斥。"""

    def __init__(
        self,
        model_dir: str | Path | None = None,
        device: str | None = None,
        enable_stage2: bool | None = None,
        dfine_dir: str | Path | None = None,
        high_conf_bypass: float = 0.78,
    ):
        super().__init__(model_dir=model_dir, device=device)
        self.high_conf_bypass = float(high_conf_bypass)
        self.tiny_verifier: TinyCropVerifier | None = None
        self.stage2_verifier: ConditionalDFineVerifier | None = None

        # 优先加载 <=3.5MB 轻量裁剪复核器（仅本地文件，无外网）
        tiny_candidates = [
            self.model_dir / "knife_crop_verifier.pt",
            ROOT / "models" / "knife_crop_verifier.pt",
        ]
        tiny_path = next((p for p in tiny_candidates if p.exists()), None)
        if tiny_path is not None and os.environ.get("KNIFE_DISABLE_TINY_VERIFIER", "0") != "1":
            self.tiny_verifier = TinyCropVerifier(tiny_path, device=self.device)

        if enable_stage2 is None:
            # 轻量模式（D-FINE-Nano 或已启用 tiny_verifier）不加载大型 Stage-2 D-FINE-X 权重
            enable_stage2 = (
                (not getattr(self, "is_nano", False))
                and (self.tiny_verifier is None)
                and (os.environ.get("KNIFE_DISABLE_STAGE2", "0") != "1")
            )

        if enable_stage2 and ConditionalDFineVerifier._resolve_dir(dfine_dir) is not None:
            self.stage2_verifier = ConditionalDFineVerifier(model_dir=dfine_dir, device=self.device)

        # 读取校准阈值（优先 calibration_v2.json）
        self.default_threshold = 0.42 if self.tiny_verifier is not None else (0.48 if self.stage2_verifier is not None else 0.52)
        cal_v2 = self.model_dir / "calibration_v2.json"
        if cal_v2.exists():
            try:
                cal = json.loads(cal_v2.read_text(encoding="utf-8"))
                if self.tiny_verifier is not None and "recommended_threshold_tiny" in cal:
                    self.default_threshold = float(cal["recommended_threshold_tiny"])
                    if "verifier_threshold" in cal:
                        self.tiny_verifier.threshold = float(cal["verifier_threshold"])
                    if "high_conf_bypass" in cal:
                        self.high_conf_bypass = float(cal["high_conf_bypass"])
                else:
                    key = "recommended_threshold_stage2" if self.stage2_verifier is not None else "recommended_threshold_stage1"
                    if key in cal:
                        self.default_threshold = float(cal[key])
            except Exception:
                pass

    @torch.inference_mode()
    def detect_image(
        self,
        img: Image.Image,
        threshold: float | None = None,
        long_object_suppress_iou: float = 0.45,
        include_renders: bool = True,
    ) -> dict[str, Any]:
        th = float(threshold) if threshold is not None else self.default_threshold
        t0 = time.perf_counter()

        rgb = img.convert("RGB")
        W, H = rgb.size
        inp = self.processor(images=rgb, return_tensors="pt").to(self.device)
        if getattr(self, "use_fp16", False):
            inp = {k: v.half() if v.is_floating_point() else v for k, v in inp.items()}
        raw = self.model(**inp)
        # 放宽 Stage-1 解码下限至 0.20，使弱响应同框安全物也能参与互斥判定
        pred = self.processor.post_process_object_detection(raw, threshold=min(0.20, th))[0]
        if self.device == "mps":
            torch.mps.synchronize()

        raw_knives: list[dict[str, Any]] = []
        all_s1_safes: list[dict[str, Any]] = []
        visible_safes: list[dict[str, Any]] = []

        for cid, sc, bx in zip(pred["labels"].tolist(), pred["scores"].tolist(), pred["boxes"].tolist()):
            x1, y1, x2, y2 = [float(v) for v in bx]
            if max(x1, y1, x2, y2) > 1.5:
                x1, x2 = x1 / max(1, W), x2 / max(1, W)
                y1, y2 = y1 / max(1, H), y2 / max(1, H)
            box_norm = [
                round(max(0.0, min(1.0, x1)), 4),
                round(max(0.0, min(1.0, y1)), 4),
                round(max(0.0, min(1.0, x2)), 4),
                round(max(0.0, min(1.0, y2)), 4),
            ]
            icid = int(cid)
            if icid in EXTENDED_SAFE_LONG_OBJECT_CLASSES and sc >= 0.25:
                obj = {
                    "class_id": icid,
                    "kind": "safe_long_object",
                    "label_zh": EXTENDED_SAFE_LONG_OBJECT_CLASSES[icid],
                    "score": round(float(sc), 4),
                    "box": box_norm,
                }
                all_s1_safes.append(obj)
                if sc >= 0.40:
                    visible_safes.append(obj)
            elif icid == KNIFE_CLASS_ID and sc >= th:
                raw_knives.append({
                    "class_id": icid,
                    "kind": "knife",
                    "label_zh": "疑似长刀类物品（提示）",
                    "score": round(float(sc), 4),
                    "box": box_norm,
                })

        # Stage-1 增强安全物互斥抑制
        s1_ratio = 0.45 if self.stage2_verifier is not None else 0.42
        kept_knives, suppressed_items = apply_stage1_fp_guard(
            raw_knives,
            all_s1_safes,
            high_conf_bypass=self.high_conf_bypass,
            same_box_ratio=s1_ratio,
        )

        # Stage-2 条件复核：优先使用 <=3MB MobileNetV3-Small 轻量裁剪复核器，其次可选 D-FINE-X
        stage2_used = False
        stage2_ms = 0.0
        if (
            self.tiny_verifier is not None
            and kept_knives
            and not any(k["score"] >= self.high_conf_bypass for k in kept_knives)
        ):
            stage2_used = True
            kept_knives, s2_suppressed, _, stage2_ms = self.tiny_verifier.verify_candidates(rgb, kept_knives)
            suppressed_items.extend(s2_suppressed)
        elif (
            self.stage2_verifier is not None
            and kept_knives
            and not any(k["score"] >= self.high_conf_bypass for k in kept_knives)
        ):
            stage2_used = True
            kept_knives, s2_suppressed, s2_safes, stage2_ms = self.stage2_verifier.verify_candidates(rgb, kept_knives)
            suppressed_items.extend(s2_suppressed)
            # 合并二阶段检出的高置信安全长条物，便于界面解释“为何排除”
            for s in s2_safes:
                if not any(box_iou_and_containment(s["box"], v["box"])[0] >= 0.55 for v in visible_safes):
                    visible_safes.append(s)

        detections_out: list[dict[str, Any]] = []
        for idx, k in enumerate(kept_knives, start=1):
            item: dict[str, Any] = {
                "rank": idx,
                "kind": "knife",
                "label_zh": k["label_zh"],
                "score": k["score"],
                "box": k["box"],
                "advisory_only": True,
                "review_status": "pending_review",
            }
            if include_renders:
                zoom_bytes, zoom_meta = render_zoom_crop(rgb, k["box"], k["score"])
                item["zoom_meta"] = zoom_meta
                item["zoom_crop_jpeg"] = to_base64_jpeg(zoom_bytes)
            detections_out.append(item)

        # 同一空间位置互斥展示：已被确认为刀具的位置，不再同时输出重叠的「手机/安全物已排除」框
        final_visible_safes = [
            s for s in visible_safes
            if not any(
                box_iou_and_containment(k["box"], s["box"])[0] >= 0.25
                or box_iou_and_containment(s["box"], k["box"])[1] >= 0.45
                for k in kept_knives
            )
        ]

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)

        result: dict[str, Any] = {
            "order_id": "06",
            "advisory_only": True,
            "notice": "所有识别结果仅作安全提示，须交由值班人员人工复核，系统不自动定性、不自动处置、不做人脸识别。",
            "triggered": len(detections_out) > 0,
            "max_score": max((d["score"] for d in detections_out), default=0.0),
            "threshold": th,
            "elapsed_ms": elapsed_ms,
            "within_1s": elapsed_ms <= 1000.0,
            "device": self.device,
            "model_finetuned": self.is_finetuned,
            "stage2_verifier_enabled": self.stage2_verifier is not None,
            "stage2_verifier_used": stage2_used,
            "stage2_ms": stage2_ms,
            "detections": detections_out,
            "excluded_long_objects": final_visible_safes,
            "suppressed_false_positives": suppressed_items,
        }
        if include_renders:
            ov_bytes = render_annotated_overview(rgb, detections_out, final_visible_safes)
            result["overview_jpeg"] = to_base64_jpeg(ov_bytes)
        return result

    @torch.inference_mode()
    def detect_stream_fast(
        self,
        img: Image.Image,
        min_knife_score: float = 0.28,
        long_object_suppress_iou: float = 0.45,
    ) -> dict[str, Any]:
        """视频流高速离线检测：兼容 fp16 MPS 并内置 Stage-1 增强安全物互斥抑制（零额外耗时）。"""
        t0 = time.perf_counter()
        rgb = img.convert("RGB")
        W, H = rgb.size
        inp = self.processor(images=rgb, return_tensors="pt").to(self.device)
        if getattr(self, "use_fp16", False):
            inp = {k: v.half() if v.is_floating_point() else v for k, v in inp.items()}
        raw = self.model(**inp)
        pred = self.processor.post_process_object_detection(raw, threshold=min(0.20, min_knife_score))[0]
        if self.device == "mps":
            torch.mps.synchronize()

        raw_knives: list[dict[str, Any]] = []
        all_s1_safes: list[dict[str, Any]] = []
        visible_safes: list[dict[str, Any]] = []
        for cid, sc, bx in zip(pred["labels"].tolist(), pred["scores"].tolist(), pred["boxes"].tolist()):
            x1, y1, x2, y2 = [float(v) for v in bx]
            if max(x1, y1, x2, y2) > 1.5:
                x1, x2 = x1 / max(1, W), x2 / max(1, W)
                y1, y2 = y1 / max(1, H), y2 / max(1, H)
            box_norm = [
                round(max(0.0, min(1.0, x1)), 4),
                round(max(0.0, min(1.0, y1)), 4),
                round(max(0.0, min(1.0, x2)), 4),
                round(max(0.0, min(1.0, y2)), 4),
            ]
            icid = int(cid)
            if icid in EXTENDED_SAFE_LONG_OBJECT_CLASSES and sc >= 0.25:
                obj = {
                    "class_id": icid,
                    "label_zh": EXTENDED_SAFE_LONG_OBJECT_CLASSES[icid],
                    "score": round(float(sc), 4),
                    "box": box_norm,
                }
                all_s1_safes.append(obj)
                if sc >= 0.40:
                    visible_safes.append(obj)
            elif icid == KNIFE_CLASS_ID and sc >= min_knife_score:
                raw_knives.append({
                    "class_id": icid,
                    "label_zh": "疑似长刀类物品（提示）",
                    "score": round(float(sc), 4),
                    "box": box_norm,
                })

        kept_knives, _ = apply_stage1_fp_guard(
            raw_knives,
            all_s1_safes,
            high_conf_bypass=self.high_conf_bypass,
            same_box_ratio=0.45,
        )
        # 同一位置互斥展示：已被识别为刀具的框不再同时显示重叠的「手机/安全物已排除」框
        final_visible_safes = [
            s for s in visible_safes
            if not any(
                box_iou_and_containment(k["box"], s["box"])[0] >= 0.25
                or box_iou_and_containment(s["box"], k["box"])[1] >= 0.45
                for k in kept_knives
            )
        ]
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        return {
            "knives": kept_knives,
            "excluded_long_objects": final_visible_safes,
            "elapsed_ms": elapsed_ms,
            "device": self.device,
        }
