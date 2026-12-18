#!/usr/bin/env bash
# 街区安盾 (#04) NVIDIA GPU / Jetson Orin TensorRT FP16 构建脚本
# 依赖：TensorRT >= 8.6（含 trtexec）
set -euo pipefail
ONNX_DIR="${1:-export/out/onnx}"
OUT_DIR="${2:-export/out/tensorrt}"
mkdir -p "$OUT_DIR"
command -v trtexec >/dev/null 2>&1 || { echo "[ERR] 未找到 trtexec，请安装 TensorRT >= 8.6" >&2; exit 1; }
trtexec --onnx="${ONNX_DIR}/conflict04_s3d_fp32.onnx" --saveEngine="${OUT_DIR}/conflict04_s3d_fp32_fp16.engine" --fp16 --minShapes=clip:1x3x16x112x112 --optShapes=clip:1x3x16x112x112 --maxShapes=clip:1x3x16x112x112
echo "[OK] TensorRT engines 已输出至 ${OUT_DIR}"
