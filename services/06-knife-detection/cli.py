#!/usr/bin/env python3
"""#06 管制刀具类物品识别 · 统一命令行部署入口（多硬件后端 + 多视频源 + 画面健康检测）。

示例：
  python3 cli.py --source 0 --backend onnx --fps 2
  python3 cli.py --source rtsp://admin:pass@192.168.1.64:554/Streaming/Channels/101 --backend openvino --fps 2
  python3 cli.py --config config/streams.example.yaml --backend onnx
  python3 cli.py --discover-onvif
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from engine.backends import SUPPORTED_BACKENDS, create_backend
from engine.board_bridge import DEFAULT_BOARD_URL, submit_to_alert_board
from engine.video_source import MultiStreamRunner, discover_onvif_cameras


def load_streams_config(path: Path) -> list[dict]:
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        data = json.loads(text)
        return data.get("streams", data) if isinstance(data, dict) else data
    try:
        import yaml  # type: ignore

        data = yaml.safe_load(text)
        return data.get("streams", []) if isinstance(data, dict) else data
    except ImportError:
        # 零依赖极简 YAML/JSON 回退解析
        raise RuntimeError("解析 YAML 配置需安装 pyyaml（pip install pyyaml），或改用 .json 配置文件。")


def main() -> int:
    ap = argparse.ArgumentParser(description="#06 管制刀具类物品识别离线 CLI（多后端 / 多视频源）")
    ap.add_argument("--backend", choices=list(SUPPORTED_BACKENDS), default="onnx", help="推理后端（默认 onnx，自动选 CUDA/DirectML/CoreML/CPU）")
    ap.add_argument("--model", default=None, help="主检测模型文件路径（可选，默认按后端自动定位）")
    ap.add_argument("--verifier", default=None, help="二阶段裁剪复核模型路径（可选）")
    ap.add_argument("--source", default=None, help="输入源：0(USB) / rtsp://... / rtmp://... / .m3u8 / 视频文件 / 图片目录 / HTTP快照URL")
    ap.add_argument("--source-id", default="CAM-01", help="点位编号（默认 CAM-01）")
    ap.add_argument("--config", type=Path, default=None, help="多路并发配置文件（YAML/JSON，参见 config/streams.example.yaml）")
    ap.add_argument("--fps", type=float, default=2.0, help="抽帧频率 FPS（默认 2.0）")
    ap.add_argument("--max-frames", type=int, default=0, help="最多处理帧数（0 表示持续运行）")
    ap.add_argument("--threshold", type=float, default=0.35, help="刀具提示置信度阈值（默认 0.35，严格低误报档 0.33+vth=0.65）")
    ap.add_argument("--verifier-threshold", type=float, default=0.15, help="二阶段复核阈值（默认 0.15）")
    ap.add_argument("--board-url", default="", help=f"可选：命中后推送至 #10 看板地址（如 {DEFAULT_BOARD_URL}）")
    ap.add_argument("--no-health", action="store_true", help="关闭 camera_health 画面遮挡/模糊/冻结检测")
    ap.add_argument("--output-csv", type=Path, default=None, help="将检测结果导出为 UTF-8 BOM CSV 文件")
    ap.add_argument("--discover-onvif", action="store_true", help="扫描局域网 ONVIF 摄像机并退出")
    args = ap.parse_args()

    if args.discover_onvif:
        cams = discover_onvif_cameras(timeout=3.0)
        print(json.dumps({"discovered": len(cams), "cameras": cams}, ensure_ascii=False, indent=2))
        return 0

    if not args.source and not args.config:
        ap.error("请提供 --source 或 --config（或使用 --discover-onvif）")

    detector = create_backend(
        backend=args.backend,
        model_path=args.model,
        verifier_path=args.verifier,
        threshold=args.threshold,
        verifier_threshold=args.verifier_threshold,
    )
    print(f"[INFO] backend={args.backend} device={getattr(detector, 'device', 'unknown')} threshold={args.threshold}", flush=True)

    if args.config:
        streams = load_streams_config(args.config)
    else:
        streams = [{
            "id": args.source_id,
            "source": args.source,
            "fps": args.fps,
            "max_frames": args.max_frames,
            "threshold": args.threshold,
        }]

    rows_for_csv: list[dict] = []

    def on_result(rec: dict) -> None:
        health = rec.get("camera_health") or {}
        h_label = health.get("label", "正常")
        print(
            f"[{rec['source_id']}] #{rec['frame_index']} ({rec['label']}) "
            f"triggered={rec['triggered']} max_score={rec['max_score']:.3f} "
            f"ms={rec['elapsed_ms']} health={h_label}",
            flush=True,
        )
        rows_for_csv.append({
            "source_id": rec["source_id"],
            "frame_index": rec["frame_index"],
            "label": rec["label"],
            "triggered": int(rec["triggered"]),
            "max_score": rec["max_score"],
            "elapsed_ms": rec["elapsed_ms"],
            "health_status": health.get("status", "normal"),
            "health_label": h_label,
        })
        if args.board_url and rec["triggered"]:
            try:
                submit_to_alert_board(
                    board_url=args.board_url,
                    camera_id=rec["source_id"],
                    camera_name=f"{rec['source_id']} 离线检测",
                    detection_result={
                        "triggered": True,
                        "max_score": rec["max_score"],
                        "threshold": args.threshold,
                        "elapsed_ms": rec["elapsed_ms"],
                        "detections": rec["detections"],
                    },
                )
            except Exception as exc:
                print(f"[WARN] board push skipped: {exc}", file=sys.stderr)

    runner = MultiStreamRunner(streams, detector, on_result=on_result, check_health=not args.no_health)
    runner.run()

    if args.output_csv and rows_for_csv:
        args.output_csv.parent.mkdir(parents=True, exist_ok=True)
        with args.output_csv.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(rows_for_csv[0].keys()))
            writer.writeheader()
            writer.writerows(rows_for_csv)
        print(f"[OK] CSV written: {args.output_csv} ({len(rows_for_csv)} rows)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
