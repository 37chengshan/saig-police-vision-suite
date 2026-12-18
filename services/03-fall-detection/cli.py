#!/usr/bin/env python3
"""安护守望 (#03) 离线命令行部署入口：支持 USB / RTSP / ONVIF / HTTP-MJPEG / 本地视频 / 多路并发与画面健康监测。

用法示例：
  python3 cli.py --source 0 --fps 2
  python3 cli.py --source "rtsp://admin:pass@192.168.1.64:554/Streaming/Channels/101" --fps 2
  python3 cli.py --source "http://192.168.1.66:8080/video.mjpg" --fps 2 --output-csv ./out.csv
  python3 cli.py --config config/streams.example.yaml
  python3 cli.py --discover-onvif
"""
from __future__ import annotations
import argparse, csv, json, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from video_source import MultiStreamRunner, discover_onvif_cameras
from order03_fall import extract_observation, load_fall03_models

def load_streams(path: Path) -> list[dict]:
    txt = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        d = json.loads(txt)
        return d.get("streams", d) if isinstance(d, dict) else d
    import yaml  # type: ignore
    d = yaml.safe_load(txt)
    return d.get("streams", []) if isinstance(d, dict) else d

def main() -> int:
    ap = argparse.ArgumentParser(description="安护守望 (#03) 离线多路摄像头检测 CLI")
    ap.add_argument("--source", default=None, help="输入源：0(USB) / rtsp://... / http://.../mjpeg / 本地视频 / 图片目录")
    ap.add_argument("--source-id", default="C3", help="点位编号（默认 C3）")
    ap.add_argument("--config", type=Path, default=None, help="多路摄像头 YAML/JSON 配置（参见 config/streams.example.yaml）")
    ap.add_argument("--backend", choices=["onnx", "openvino", "tensorrt", "rknn", "ascend", "pytorch"], default="onnx")
    ap.add_argument("--fps", type=float, default=2.0)
    ap.add_argument("--max-frames", type=int, default=0)
    ap.add_argument("--output-csv", type=Path, default=None)
    ap.add_argument("--discover-onvif", action="store_true", help="自动扫描局域网 ONVIF 摄像机")
    args = ap.parse_args()

    if args.discover_onvif:
        cams = discover_onvif_cameras(timeout=2.5)
        print(json.dumps({"discovered": len(cams), "cameras": cams}, ensure_ascii=False, indent=2))
        return 0
    if not args.source and not args.config:
        ap.error("请提供 --source 或 --config（或使用 --discover-onvif）")

    load_fall03_models()
    state = {"prev": None}
    def analyze_frame(rgb, _cfg):
        obs, nxt, ms = extract_observation(rgb, state["prev"])
        state["prev"] = nxt
        is_lying = False
        horiz = 0.0
        if obs is not None:
            _, by, bw, bh = obs["box"]
            ar = bw / max(1e-4, bh)
            th = obs.get("torso_horiz")
            horiz = float(th) if th is not None else max(0.0, min(1.0, ar - 0.35))
            is_lying = bool((ar >= 0.92 and by >= 0.50) or (th is not None and th >= 0.56 and by >= 0.52))
        return {"prompt": is_lying, "ms": ms, "horiz": round(horiz, 3)}
    streams = load_streams(args.config) if args.config else [{"id": args.source_id, "source": args.source, "fps": args.fps, "max_frames": args.max_frames}]
    rows: list[dict] = []

    def on_result(rec: dict) -> None:
        hm = rec.get("camera_health") or {}
        print(f"[{rec['source_id']}] #{rec['frame_index']} prompt={rec.get('prompt', False)} ms={rec.get('ms', 0)} health={hm.get('label', '正常')}", flush=True)
        rows.append({
            "source_id": rec["source_id"], "frame_index": rec["frame_index"],
            "prompt": int(bool(rec.get("prompt", False))), "ms": rec.get("ms", 0),
            "health": hm.get("label", "正常"),
        })

    runner = MultiStreamRunner(streams, analyze_frame, on_result=on_result, check_health=True)
    runner.run()

    if args.output_csv and rows:
        args.output_csv.parent.mkdir(parents=True, exist_ok=True)
        with args.output_csv.open("w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
            w.writeheader(); w.writerows(rows)
        print(f"[OK] CSV exported: {args.output_csv} ({len(rows)} rows)")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
