#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ -f .env ]; then
  set -a; source .env; set +a
fi
PORT="${PORT:-3057}"

echo "[1/3] 检查并初始化 Python 虚拟环境..."
if [ ! -d .venv ]; then
  python3 -m venv .venv
fi
source .venv/bin/activate
python -m pip install -q --upgrade pip
pip install -q -r requirements.txt

echo "[2/3] 校验本地离线模型权重..."
if [ ! -f "models/appearance_shufflenet_fp16.safetensors" ]; then echo "[ERROR] 缺少模型文件: models/appearance_shufflenet_fp16.safetensors"; exit 1; fi
if [ ! -f "models/yolox_s_int8bq.onnx" ]; then echo "[ERROR] 缺少模型文件: models/yolox_s_int8bq.onnx"; exit 1; fi
ls -lh models/

echo "[3/3] 启动服务：平安街区 · 跨摄像头轨迹溯源"
echo "      访问地址：http://127.0.0.1:${PORT}/"
echo "      健康检查：http://127.0.0.1:${PORT}/health"
exec env PORT="${PORT}" python app.py
