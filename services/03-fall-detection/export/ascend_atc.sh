#!/usr/bin/env bash
# 安护守望 (#03) 华为昇腾 Atlas 200I / 300I ATC 编译脚本
# 依赖：CANN >= 7.0（source /usr/local/Ascend/ascend-toolkit/set_env.sh）
set -euo pipefail
ONNX_DIR="${1:-export/out/onnx}"
OUT_DIR="${2:-export/out/ascend}"
SOC_VERSION="${3:-Ascend310P3}"
mkdir -p "$OUT_DIR"
command -v atc >/dev/null 2>&1 || { echo "[ERR] 未找到 atc，请先加载昇腾 CANN 环境" >&2; exit 1; }
atc --model="${ONNX_DIR}/yolox_s_int8bq.onnx" --framework=5 --output="${OUT_DIR}/yolox_s_int8bq" --soc_version="${SOC_VERSION}" --input_format=NCHW --input_shape="images:1,3,640,640" --precision_mode=allow_fp32_to_fp16
atc --model="${ONNX_DIR}/rtmpose_t_fp16.onnx" --framework=5 --output="${OUT_DIR}/rtmpose_t_fp16" --soc_version="${SOC_VERSION}" --input_format=NCHW --input_shape="input:1,3,256,192" --precision_mode=allow_fp32_to_fp16
echo "[OK] 昇腾 OM 模型已输出至 ${OUT_DIR}"
