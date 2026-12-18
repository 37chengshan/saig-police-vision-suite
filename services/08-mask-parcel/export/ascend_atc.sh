#!/usr/bin/env bash
# 慧眼巡检 (#08) 华为昇腾 Atlas 200I / 300I ATC 编译脚本
# 依赖：CANN >= 7.0（source /usr/local/Ascend/ascend-toolkit/set_env.sh）
set -euo pipefail
ONNX_DIR="${1:-export/out/onnx}"
OUT_DIR="${2:-export/out/ascend}"
SOC_VERSION="${3:-Ascend310P3}"
mkdir -p "$OUT_DIR"
command -v atc >/dev/null 2>&1 || { echo "[ERR] 未找到 atc，请先加载昇腾 CANN 环境" >&2; exit 1; }
atc --model="${ONNX_DIR}/mask08_mv3_large_fp32.onnx" --framework=5 --output="${OUT_DIR}/mask08_mv3_large_fp32" --soc_version="${SOC_VERSION}" --input_format=NCHW --input_shape="crop:1,3,224,224" --precision_mode=allow_fp32_to_fp16
atc --model="${ONNX_DIR}/mask08_ssdlite_backbone_fp32.onnx" --framework=5 --output="${OUT_DIR}/mask08_ssdlite_backbone_fp32" --soc_version="${SOC_VERSION}" --input_format=NCHW --input_shape="image:1,3,320,320" --precision_mode=allow_fp32_to_fp16
echo "[OK] 昇腾 OM 模型已输出至 ${OUT_DIR}"
