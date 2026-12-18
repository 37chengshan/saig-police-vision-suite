#!/usr/bin/env bash
# NVIDIA Jetson Orin Nano / Orin NX / Xavier NX (JetPack 6.x + CUDA FP16) 一键部署脚本
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
echo "=========================================================="
echo "  [EDGE: NVIDIA Jetson] CUDA FP16 高精度离线部署"
echo "=========================================================="

# 1. 核查 JetPack CUDA 与 PyTorch GPU 可用性
python3 - <<'PY'
import torch
print(f"PyTorch: {torch.__version__} | CUDA available: {torch.cuda.is_available()}")
if torch.cuda.is_available():
    print(f"Device: {torch.cuda.get_device_name(0)}")
PY

# 2. 开启 Jetson 最大性能模式（如具备 sudo 权限）
if command -v nvpmodel >/dev/null 2>&1 && [ "$(id -u)" -eq 0 ]; then
  nvpmodel -m 0 || true
  jetson_clocks || true
fi

# 3. 下载 240MB D-FINE-XL + 359MB Chinese-CLIP（带 SHA-256 校验）
bash "$ROOT_DIR/scripts/download-models.sh"

# 4. 固定离线与 CUDA FP16 推理环境变量并拉起总平台
export USE_TINY_ONNX=0
export VISION_TIER=gpu
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
export CUDA_VISIBLE_DEVICES="${CUDA_VISIBLE_DEVICES:-0}"

bash "$ROOT_DIR/scripts/setup-and-run.sh"
