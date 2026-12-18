"""SAIG Item 46 (#06 管制刀具类物品识别) 全自动验收与红线测试脚本。"""

from __future__ import annotations

import argparse
import base64
import io
import json
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from engine.board_bridge import build_board_alert_payload
from engine.detector import KnifeAdvisoryDetector
from engine.evaluate import evaluate_detector

DATASETS = Path("./datasets")


def test_zoom_crop_and_confidence() -> None:
    """验收项 3 (15分)：提示带置信度和局部放大图，且去 EXIF、不输出身份信息、兼容 #10 看板。"""
    det = KnifeAdvisoryDetector()
    pos_imgs = sorted((DATASETS / "sohas-knife/test/knife/images").glob("*.jpg"))[:15]
    found_positive = None
    for p in pos_imgs:
        res = det.detect_bytes(p.read_bytes())
        if res["triggered"]:
            found_positive = res
            break

    assert found_positive is not None, "在 15 张留出刀具图中未触发任何提示，请检查模型与阈值"
    assert found_positive["advisory_only"] is True
    assert found_positive["within_1s"] is True, f"单图耗时超 1s: {found_positive['elapsed_ms']}ms"

    first = found_positive["detections"][0]
    assert 0.0 < first["score"] <= 1.0, f"非法置信度: {first['score']}"
    assert first["advisory_only"] is True and first["review_status"] == "pending_review"
    assert first.get("zoom_crop_jpeg"), "缺少局部放大图"

    # 校验局部放大图是合法 JPEG 且清晰尺寸 >=224px 且无 EXIF
    zoom_bytes = base64.b64decode(first["zoom_crop_jpeg"])
    with Image.open(io.BytesIO(zoom_bytes)) as zim:
        w, h = zim.size
        assert min(w, h) >= 224, f"局部放大图过小: {w}x{h}"
        exif = zim.getexif()
        assert len(exif) == 0, "局部放大图应剥离 EXIF"

    # 校验 #10 看板 INTERFACE.md 载荷格式
    payload = build_board_alert_payload(zoom_bytes, camera_id="C2")
    assert payload["eventId"].startswith("L06-")
    assert payload["orderId"] == "06"
    assert payload["source"] == "local"
    assert payload["schemaVersion"] == 1
    assert "+08:00" in payload["capturedAt"]

    print(
        f"[PASS] #06 提示置信度({first['score']:.1%}) + 局部放大图({w}x{h}px, 无EXIF) + "
        f"单图耗时({found_positive['elapsed_ms']}ms) + #10 看板载荷契约全部通过"
    )


def test_metrics_on_heldout(max_per_split: int = 120, emit_json: bool = False) -> None:
    """验收项 1/2/4 (35+30+10=75分)：留出集道具刀召回 >=80%、长条物误报 <=5%、单图 P95 <=1000ms。"""
    det = KnifeAdvisoryDetector()
    report = evaluate_detector(det, max_per_split=max_per_split)
    m = report["metrics_at_recommended"]
    lat = report["latency_ms"]

    print(
        f"[METRIC] #06 留出集实测 (th={m['threshold']}, finetuned={det.is_finetuned}): "
        f"SOHAS_Knife_Recall={m['sohas_knife_recall']:.1%}, "
        f"Combined_LongObj_FPR={m['combined_longneg_fpr']:.1%} "
        f"(SOHAS_Neg={m['sohas_neg_fpr']:.1%}, COCO_LongNeg={m['coco_longneg_fpr']:.1%}, OI_LongNeg={m['oi_longneg_fpr']:.1%}), "
        f"Avg={lat['avg']}ms, P95={lat['p95']}ms"
    )

    assert m["sohas_knife_recall"] >= 0.80, f"刀具召回未达 80%: {m['sohas_knife_recall']:.1%}"
    assert m["combined_longneg_fpr"] <= 0.05, f"常见长条物误报超过 5%: {m['combined_longneg_fpr']:.1%}"
    assert lat["p95"] <= 1000.0, f"P95 单图耗时超 1s: {lat['p95']}ms"

    if emit_json:
        print(json.dumps({
            "knife_recall": m["sohas_knife_recall"],
            "long_object_fpr": m["combined_longneg_fpr"],
            "p95_ms": lat["p95"],
        }))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", choices=["all", "zoom", "recall", "fpr", "latency"], default="all")
    parser.add_argument("--max-per-split", type=int, default=120)
    args = parser.parse_args()

    if args.only == "zoom":
        test_zoom_crop_and_confidence()
    elif args.only in ("recall", "fpr", "latency"):
        test_metrics_on_heldout(max_per_split=args.max_per_split, emit_json=True)
    else:
        test_zoom_crop_and_confidence()
        test_metrics_on_heldout(max_per_split=args.max_per_split, emit_json=False)
        print("\n=== ITEM 46 (#06 KNIFE) ALL ACCEPTANCE CHECKS PASSED ===")


if __name__ == "__main__":
    main()
