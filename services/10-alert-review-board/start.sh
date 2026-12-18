#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] 请先安装 Node.js >= 22.5（内置 node:sqlite）" >&2
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "[1/3] 正在安装本地依赖..."
  npm install --no-audit --no-fund
fi

if [ ! -f .env ] && [ -f .env.example ]; then
  cp .env.example .env
fi

PORT="${BOARD_PORT:-3047}"
echo "[2/3] 正在启动统一预警看板与无图公共大屏..."
echo "[3/3] 访问地址："
echo "  - 值班复核看板：http://127.0.0.1:${PORT}/"
echo "  - 图片/视频识别台：http://127.0.0.1:${PORT}/vision.html"
echo "  - 无图公共投屏：http://127.0.0.1:$((PORT + 100))/"
exec node server.js
