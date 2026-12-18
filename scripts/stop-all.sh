#!/usr/bin/env bash
set -euo pipefail

PORTS=(3000 3147 3171 3048 4303 4304 3175 3046 3177 4308 3146 3047)
echo "正在优雅停止江岸公安视觉安防总平台全部本地服务..."
for p in "${PORTS[@]}"; do
  pids="$(lsof -t -nP -iTCP:"$p" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    echo "  - 停止端口 :$p (PID: $pids)"
    kill $pids 2>/dev/null || true
  fi
done
echo "已全部停止。"
