#!/usr/bin/env bash
# NVIDIA GPU / Jetson Orin TensorRT engine 一键构建脚本
# 依赖：TensorRT >= 8.6（含 trtexec）
# 用法：bash export/tensorrt_build.sh export/out/onnx export/out/tensorrt
set -euo pipefail

ONNX_DIR="${1:-export/out/onnx}"
OUT_DIR="${2:-export/out/tensorrt}"
mkdir -p "$OUT_DIR"

if ! command -v trtexec >/dev/null 2>&1; then
  echo "[ERR] 未找到 trtexec，请在 NVIDIA GPU / Jetson 环境中安装 TensorRT >= 8.6 并加入 PATH。" >&2
  exit 1
fi

echo "[1/2] 构建 Stage-1 D-FINE-Nano TensorRT FP16 engine..."
trtexec \
  --onnx="${ONNX_DIR}/dfine_nano_knife_fp32.onnx" \
  --saveEngine="${OUT_DIR}/dfine_nano_knife_fp16.engine" \
  --fp16 \
  --memPoolSize=workspace:1024M \
  --minShapes=pixel_values:1x3x640x640 \
  --optShapes=pixel_values:1x3x640x640 \
  --maxShapes=pixel_values:1x3x640x640

echo "[2/2] 构建 Stage-2 MobileNetV3-Small 复核头 TensorRT FP16 engine..."
trtexec \
  --onnx="${ONNX_DIR}/knife_crop_verifier_fp32.onnx" \
  --saveEngine="${OUT_DIR}/knife_crop_verifier_fp16.engine" \
  --fp16 \
  --memPoolSize=workspace:512M

echo "[OK] TensorRT engines 已输出至 ${OUT_DIR}"
echo "验证命令：python3 cli.py --backend tensorrt --source ./docs/screenshots/02-knife-detected-pushed.png"
