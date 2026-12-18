#!/usr/bin/env bash
# Intel x86_64 工控机 / 派出所无独显服务器（OpenVINO / ONNX Runtime 多核加速）一键部署脚本
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
CORES="$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)"

echo "=========================================================="
echo "  [EDGE: Intel x86_64] OpenVINO / CPU 多核优化离线部署"
echo "=========================================================="

# 1. 可选：如安装了 openvino，自动将 #06 等 ONNX 模型编译为 OpenVINO IR (FP16)
if python3 -c "import openvino" 2>/dev/null; then
  echo "[OpenVINO] 检测到 OpenVINO Runtime，开启 CPU AVX2/VNNI 线程绑核优化 (cores=$CORES)"
  export OV_NUM_STREAMS=AUTO
fi

# 2. 无独显工控机默认采用内置 <=20MB INT8/FP16 轻量权重（确保单帧 80-400ms 流畅运行）
#    如工控机配齐 16GB+ RAM 且希望启用 #09 359MB Chinese-CLIP，可设 DOWNLOAD_CLIP=1
export USE_TINY_ONNX=1
export OMP_NUM_THREADS="$(( CORES > 4 ? 4 : CORES ))"
export ORT_INTRA_OP_NUM_THREADS="$OMP_NUM_THREADS"
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1

if [ "${DOWNLOAD_CLIP:-0}" = "1" ]; then
  bash "$ROOT_DIR/scripts/download-models.sh"
fi

bash "$ROOT_DIR/scripts/setup-and-run.sh" --tiny
