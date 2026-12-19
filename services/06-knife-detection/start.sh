#!/usr/bin/env bash
# 一键启动 #06 管制刀具类物品识别离线服务（支持 Linux x86_64/ARM64 与 macOS）
# 自动创建虚拟环境、安装依赖、校验内置 10.32 MiB 双段模型 SHA-256、启动服务并打印访问地址。
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

# 加载 .env（如存在）
if [ -f ".env" ]; then
  set -a
  # shellcheck disable=SC1091
  source ".env"
  set +a
fi

HOST="${KNIFE_HOST:-0.0.0.0}"
PORT="${KNIFE_PORT:-3046}"
VENV_DIR="${KNIFE_VENV_DIR:-$DIR/.venv}"
LOG="${KNIFE_LOG:-/tmp/saig-06-knife-${PORT}.log}"
PIDFILE="${KNIFE_PIDFILE:-/tmp/saig-06-knife-${PORT}.pid}"

# 1. 检测 Python 3.10+ 并准备虚拟环境（优先复用已有环境）
PY_BIN=""
if [ -x "$VENV_DIR/bin/python" ] && "$VENV_DIR/bin/python" -c "import fastapi, uvicorn" >/dev/null 2>&1; then
  PY_BIN="$VENV_DIR/bin/python"
else
  SYS_PY="$(command -v python3 || command -v python || true)"
  if [ -z "$SYS_PY" ]; then
    echo "[ERR] 未找到 python3，请先安装 Python 3.10+。" >&2
    exit 1
  fi
  if "$SYS_PY" -c "import fastapi, uvicorn, torch, torchvision, transformers, cv2, PIL" >/dev/null 2>&1; then
    PY_BIN="$SYS_PY"
    echo "[1/4] 检测到当前 Python 环境依赖已就绪，直接复用：$PY_BIN"
  else
    echo "[1/4] 正在创建独立虚拟环境：$VENV_DIR"
    "$SYS_PY" -m venv "$VENV_DIR"
    PY_BIN="$VENV_DIR/bin/python"
    echo "[2/4] 正在安装依赖（requirements.txt）..."
    "$PY_BIN" -m pip install --upgrade pip >/dev/null
    "$PY_BIN" -m pip install -r requirements.txt
  fi
fi

# 2. 校验内置轻量模型文件与 SHA-256 完整性
echo "[3/4] 校验本地双段模型完整性（总计 10.32 MiB）..."
"$PY_BIN" - <<'PY'
import hashlib, sys
from pathlib import Path

EXPECTED = {
    "models/dfine_nano_knife/model.safetensors": "6580e120624c21cdbd1f313c15ef3b848edf95148b74f272c5f520f41e65b394",
    "models/knife_crop_verifier.pt": "8329b0a5052d36083da3d1c674ad9ad502acc3e2a2af5665e50ad071d96cb3cf",
}
total = 0
for rel, sha in EXPECTED.items():
    p = Path(rel)
    if not p.is_file():
        print(f"[ERR] 缺少模型文件: {rel}", file=sys.stderr)
        sys.exit(1)
    got = hashlib.sha256(p.read_bytes()).hexdigest()
    if got != sha:
        print(f"[ERR] SHA-256 校验失败: {rel} (got={got[:12]} expected={sha[:12]})", file=sys.stderr)
        sys.exit(1)
    total += p.stat().st_size
print(f"[OK] 模型校验通过：{total / (1024 * 1024):.2f} MiB (<= 20 MB)")
PY

# 3. 检查端口是否已在运行
if curl -sS -m 2 "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  echo "[OK] 服务已在运行：http://127.0.0.1:${PORT}"
  exit 0
fi

# 4. 启动服务并等待健康检查就绪
echo "[4/4] 启动本地离线服务（${HOST}:${PORT}）..."
if [ "${KNIFE_FOREGROUND:-0}" = "1" ]; then
  exec "$PY_BIN" -m uvicorn server.app:app --host "$HOST" --port "$PORT"
fi

"$PY_BIN" - "$DIR" "$LOG" "$PIDFILE" "$HOST" "$PORT" <<'PY'
import subprocess, sys
work_dir, log_path, pid_path, host, port = sys.argv[1:6]
log_f = open(log_path, "wb")
proc = subprocess.Popen(
    [sys.executable, "-m", "uvicorn", "server.app:app", "--host", host, "--port", port],
    cwd=work_dir,
    stdin=subprocess.DEVNULL,
    stdout=log_f,
    stderr=subprocess.STDOUT,
    start_new_session=True,
)
open(pid_path, "w").write(str(proc.pid))
PY

for _ in $(seq 1 120); do
  if curl -sS -m 2 "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    echo "[OK] #06 管制刀具识别本地离线服务已就绪"
    echo "     本机访问：http://127.0.0.1:${PORT}"
    echo "     健康检查：http://127.0.0.1:${PORT}/api/health"
    echo "     进程 PID：$(cat "$PIDFILE") | 日志：$LOG"
    exit 0
  fi
  sleep 0.5
done

echo "[ERR] 服务未能在 60 秒内就绪，请检查日志：$LOG" >&2
tail -n 30 "$LOG" >&2 || true
exit 1
