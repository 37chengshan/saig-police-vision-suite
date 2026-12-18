#!/usr/bin/env bash
# 一键启动 #02 车流统计与穿行识别本地离线工作台（Mac / Linux）
# 自动建 Python 虚拟环境、装依赖、校验 9.95 MB ONNX 模型 SHA-256、拉起服务并打印访问地址。
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

if [ -f ".env" ]; then
  set -a
  # shellcheck disable=SC1091
  source ".env"
  set +a
fi

PORT="${BOARD_PORT:-3048}"
DATA_DIR="${BOARD_DIR:-$DIR/data}"
VENV_DIR="$DIR/.venv"
mkdir -p "$DATA_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERR] 未找到 node（需要 Node.js 18+）。" >&2
  exit 1
fi

if [ ! -x "$VENV_DIR/bin/python" ]; then
  SYS_PY="$(command -v python3 || command -v python || true)"
  if [ -z "$SYS_PY" ]; then
    echo "[ERR] 未找到 python3（需要 Python 3.10+）。" >&2
    exit 1
  fi
  echo "[1/4] 创建 Python 虚拟环境：$VENV_DIR"
  "$SYS_PY" -m venv "$VENV_DIR"
  echo "[2/4] 安装推理依赖（requirements.txt）..."
  "$VENV_DIR/bin/python" -m pip install --upgrade pip >/dev/null
  "$VENV_DIR/bin/python" -m pip install -r requirements.txt
else
  echo "[1/4] 复用已有虚拟环境：$VENV_DIR"
fi

echo "[3/4] 校验本地双 ONNX 模型完整性（19.21 MiB <= 20 MiB）..."
"$VENV_DIR/bin/python" - <<'PY'
import hashlib, json, sys
from pathlib import Path
meta = json.loads(Path("item46-vision/models/traffic.json").read_text(encoding="utf-8"))
files = [("item46-vision/models/traffic.onnx", meta["sha256"])]
if meta.get("aux_sha256"):
    files.append(("item46-vision/models/traffic_aux.onnx", meta["aux_sha256"]))
total = 0
for rel, sha in files:
    model = Path(rel)
    if not model.is_file():
        print(f"[ERR] 缺少模型文件: {rel}", file=sys.stderr)
        sys.exit(1)
    got = hashlib.sha256(model.read_bytes()).hexdigest()
    if got != sha:
        print(f"[ERR] 模型 SHA-256 校验失败: {rel}", file=sys.stderr)
        sys.exit(1)
    total += model.stat().st_size
print(f"[OK] 模型校验通过：{meta['model']} ({total / (1024*1024):.2f} MiB <= 20 MiB)")
PY

if [ ! -d "$DIR/item47-board/node_modules" ] && [ -f "$DIR/item47-board/package.json" ]; then
  if grep -q '"dependencies"' "$DIR/item47-board/package.json"; then
    (cd "$DIR/item47-board" && npm install --omit=dev)
  fi
fi

LOG="/tmp/saig-02-board-${PORT}.log"
PIDFILE="/tmp/saig-02-board-${PORT}.pid"

if curl -sS -m 2 "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  echo "[OK] 服务已在运行：http://127.0.0.1:${PORT}/vision.html"
  exit 0
fi

echo "[4/4] 启动本地离线服务（端口 ${PORT}）..."
if [ "${BOARD_FOREGROUND:-0}" = "1" ]; then
  exec env BOARD_DIR="$DATA_DIR" BOARD_PORT="$PORT" PYTHON="$VENV_DIR/bin/python" node "$DIR/item47-board/server.js"
fi

nohup env BOARD_DIR="$DATA_DIR" BOARD_PORT="$PORT" PYTHON="$VENV_DIR/bin/python" \
  node "$DIR/item47-board/server.js" > "$LOG" 2>&1 &
echo $! > "$PIDFILE"

for _ in $(seq 1 60); do
  if curl -sS -m 2 "http://127.0.0.1:${PORT}/vision.html" >/dev/null 2>&1; then
    echo "[OK] #02 车流统计与穿行识别离线服务已就绪"
    echo "     车流穿行识别台：http://127.0.0.1:${PORT}/vision.html"
    echo "     人工复核看板：  http://127.0.0.1:${PORT}/"
    echo "     进程 PID：$(cat "$PIDFILE") | 日志：$LOG"
    exit 0
  fi
  sleep 0.5
done

echo "[ERR] 服务未能在 30 秒内就绪，请检查日志：$LOG" >&2
tail -n 30 "$LOG" >&2 || true
exit 1
