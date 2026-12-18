#!/usr/bin/env bash
# 华为昇腾 Atlas 200I DK A2 / Atlas 300I Pro ATC 模型编译脚本
# 依赖：CANN >= 7.0（source /usr/local/Ascend/ascend-toolkit/set_env.sh）
# 用法：bash export/ascend_atc.sh export/out/onnx export/out/ascend Ascend310P3
set -euo pipefail

ONNX_DIR="${1:-export/out/onnx}"
OUT_DIR="${2:-export/out/ascend}"
SOC_VERSION="${3:-Ascend310P3}"
mkdir -p "$OUT_DIR"

if ! command -v atc >/dev/null 2>&1; then
  echo "[ERR] 未找到 atc 命令，请先加载昇腾 CANN 环境变量（source /usr/local/Ascend/ascend-toolkit/set_env.sh）。" >&2
  exit 1
fi

echo "[1/2] 编译 Stage-1 D-FINE-Nano 昇腾 OM 模型 (${SOC_VERSION})..."
atc \
  --model="${ONNX_DIR}/dfine_nano_knife_fp32.onnx" \
  --framework=5 \
  --output="${OUT_DIR}/dfine_nano_knife" \
  --soc_version="${SOC_VERSION}" \
  --input_format=NCHW \
  --input_shape="pixel_values:1,3,640,640" \
  --precision_mode=allow_fp32_to_fp16

echo "[2/2] 编译 Stage-2 MobileNetV3-Small 复核头 OM 模型 (${SOC_VERSION})..."
atc \
  --model="${ONNX_DIR}/knife_crop_verifier_fp32.onnx" \
  --framework=5 \
  --output="${OUT_DIR}/knife_crop_verifier" \
  --soc_version="${SOC_VERSION}" \
  --input_format=NCHW \
  --input_shape="crop:1,3,224,224" \
  --precision_mode=allow_fp32_to_fp16

echo "[OK] 昇腾 OM 模型已输出至 ${OUT_DIR}"
echo "验证命令：python3 cli.py --backend ascend --source ./docs/screenshots/02-knife-detected-pushed.png"
