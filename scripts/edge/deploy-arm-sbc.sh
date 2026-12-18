#!/usr/bin/env bash
# 树莓派 5 / 鲲鹏 / 飞腾 ARM64 低功耗盒子（<=8GB RAM，纯 CPU 轻量离线档）一键部署脚本
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
echo "=========================================================="
echo "  [EDGE: ARM64 SBC] 低功耗盒子纯 CPU 极简离线部署"
echo "=========================================================="

# 限制单进程线程数防止小内存板卡 OOM 与温度墙降频
export USE_TINY_ONNX=1
export OMP_NUM_THREADS=2
export MKL_NUM_THREADS=2
export OPENBLAS_NUM_THREADS=2
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
export RUST_LOG=warn

echo "[CHECK] 释放内存建议 >= 4GB；本模式仅加载随库内置 <=20MB 权重（总权重约 115MB）"
bash "$ROOT_DIR/scripts/setup-and-run.sh" --tiny
