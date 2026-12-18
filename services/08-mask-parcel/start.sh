#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -d ".venv" ]; then
  echo "[1/3] 创建 Python 虚拟环境 (.venv)..."
  python3 -m venv .venv
fi
source .venv/bin/activate

echo "[2/3] 安装离线运行依赖..."
pip install -q --upgrade pip
pip install -q -r requirements.txt

echo "[3/3] 校验本地模型权重（20.79 MB，YOLOX-S INT8 + MobileNetV3-Large）..."
  if [ ! -f "models/mask08/yolox_s_int8bq.onnx" ]; then echo "[错误] 缺少模型文件 models/mask08/yolox_s_int8bq.onnx"; exit 1; fi
  if [ ! -f "models/mask08/mv3_large_im1k_fp16.safetensors" ]; then echo "[错误] 缺少模型文件 models/mask08/mv3_large_im1k_fp16.safetensors"; exit 1; fi
  if [ ! -f "models/mask08/mask08_head.json" ]; then echo "[错误] 缺少模型文件 models/mask08/mask08_head.json"; exit 1; fi

if [ -f ".env" ]; then
  set -a; source .env; set +a
fi
export PORT="${PORT:-4308}"
export BOARD_DIR="${BOARD_DIR:-./data}"
export BOARD_PUSH_URL="${BOARD_PUSH_URL:-http://127.0.0.1:3047}"

echo "=================================================="
echo "  全脸遮挡物与超大件包裹限时提示系统 已启动（100% 本地离线）"
echo "  浏览器访问地址: http://127.0.0.1:${PORT}"
echo "  健康检查接口:   http://127.0.0.1:${PORT}/api/health"
echo "=================================================="
exec python3 app.py
