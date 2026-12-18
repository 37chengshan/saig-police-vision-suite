#!/usr/bin/env bash
# 慧眼巡检 (#08) NVIDIA GPU / Jetson Orin TensorRT FP16 构建脚本
# 依赖：TensorRT >= 8.6（含 trtexec）
set -euo pipefail
ONNX_DIR="${1:-export/out/onnx}"
OUT_DIR="${2:-export/out/tensorrt}"
mkdir -p "$OUT_DIR"
command -v trtexec >/dev/null 2>&1 || { echo "[ERR] 未找到 trtexec，请安装 TensorRT >= 8.6" >&2; exit 1; }
trtexec --onnx="${ONNX_DIR}/mask08_mv3_large_fp32.onnx" --saveEngine="${OUT_DIR}/mask08_mv3_large_fp32_fp16.engine" --fp16 --minShapes=crop:1x3x224x224 --optShapes=crop:1x3x224x224 --maxShapes=crop:1x3x224x224
trtexec --onnx="${ONNX_DIR}/mask08_ssdlite_backbone_fp32.onnx" --saveEngine="${OUT_DIR}/mask08_ssdlite_backbone_fp32_fp16.engine" --fp16 --minShapes=image:1x3x320x320 --optShapes=image:1x3x320x320 --maxShapes=image:1x3x320x320
echo "[OK] TensorRT engines 已输出至 ${OUT_DIR}"
