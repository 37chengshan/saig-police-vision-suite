#!/usr/bin/env bash
# 安护守望 (#03) NVIDIA GPU / Jetson Orin TensorRT FP16 构建脚本
# 依赖：TensorRT >= 8.6（含 trtexec）
set -euo pipefail
ONNX_DIR="${1:-export/out/onnx}"
OUT_DIR="${2:-export/out/tensorrt}"
mkdir -p "$OUT_DIR"
command -v trtexec >/dev/null 2>&1 || { echo "[ERR] 未找到 trtexec，请安装 TensorRT >= 8.6" >&2; exit 1; }
trtexec --onnx="${ONNX_DIR}/yolox_s_int8bq.onnx" --saveEngine="${OUT_DIR}/yolox_s_int8bq_fp16.engine" --fp16 --minShapes=images:1x3x640x640 --optShapes=images:1x3x640x640 --maxShapes=images:1x3x640x640
trtexec --onnx="${ONNX_DIR}/rtmpose_t_fp16.onnx" --saveEngine="${OUT_DIR}/rtmpose_t_fp16_fp16.engine" --fp16 --minShapes=input:1x3x256x192 --optShapes=input:1x3x256x192 --maxShapes=input:1x3x256x192
echo "[OK] TensorRT engines 已输出至 ${OUT_DIR}"
