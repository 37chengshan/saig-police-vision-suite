#!/usr/bin/env python3
"""安护守望 (#03) 瑞芯微 RK3588 / RK3568 NPU（rknn-toolkit2）量化转换脚本。"""
from __future__ import annotations
import argparse
from pathlib import Path

def convert_one(onnx_path: Path, out_rknn: Path, platform: str, calib_txt: Path | None, quantize: bool, mean, std) -> None:
    try:
        from rknn.api import RKNN  # type: ignore
    except ImportError as exc:
        raise RuntimeError("请先在 x86_64 Linux 宿主机安装 rknn-toolkit2>=2.1.0（pip install rknn-toolkit2）。") from exc
    rknn = RKNN(verbose=False)
    rknn.config(mean_values=[mean], std_values=[std], target_platform=platform, quantized_dtype="w8a8")
    assert rknn.load_onnx(model=str(onnx_path)) == 0, f"load_onnx failed: {onnx_path}"
    assert rknn.build(do_quantization=quantize, dataset=str(calib_txt) if quantize and calib_txt and calib_txt.is_file() else None) == 0
    out_rknn.parent.mkdir(parents=True, exist_ok=True)
    assert rknn.export_rknn(str(out_rknn)) == 0
    rknn.release()
    print(f"[OK] Exported {out_rknn} ({out_rknn.stat().st_size / (1024 * 1024):.2f} MB)")

def main() -> int:
    ap = argparse.ArgumentParser(description="安护守望 RKNN 转换工具")
    ap.add_argument("--onnx-dir", type=Path, default=Path("export/out/onnx"))
    ap.add_argument("--out-dir", type=Path, default=Path("export/out/rknn"))
    ap.add_argument("--calib", type=Path, default=Path("export/out/calib_dataset.txt"))
    ap.add_argument("--platform", choices=["rk3588", "rk3568", "rk3566", "rk3576"], default="rk3588")
    ap.add_argument("--no-quant", action="store_true")
    args = ap.parse_args()
    convert_one(args.onnx_dir / "yolox_s_int8bq.onnx", args.out_dir / f"yolox_s_int8bq_{args.platform}.rknn", args.platform, args.calib, not args.no_quant, [0, 0, 0], [1, 1, 1])
    convert_one(args.onnx_dir / "rtmpose_t_fp16.onnx", args.out_dir / f"rtmpose_t_fp16_{args.platform}.rknn", args.platform, args.calib, not args.no_quant, [123.675, 116.28, 103.53], [58.395, 57.12, 57.375])
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
