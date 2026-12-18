#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PYTHON_BIN="${PYTHON_BIN:-$(command -v python3.12 || command -v python3)}"
LOG_DIR="${LOG_DIR:-/tmp/saig-police-suite-logs}"
mkdir -p "$LOG_DIR"

echo "============================================================"
echo "  江岸街区公安视觉安防总平台（SAIG #01–#10）一键安装与启动"
echo "============================================================"

# 1. 下载高精度模型权重（如已存在自动跳过；加 --tiny 可跳过大权重用纯 CPU 轻量档）
if [ "${1:-}" != "--tiny" ]; then
  bash "$ROOT_DIR/scripts/download-models.sh"
else
  export USE_TINY_ONNX=1
  echo "[MODE] --tiny 模式：使用随库内置 ≤20MB 轻量权重（纯 CPU 可跑）"
fi

# 2. 构建前端生产包（web-v2 主控台 & bigscreen-v2 物理无图公共大屏）
echo "[STEP 2/5] 构建主控台 web-v2 与无图公共大屏 bigscreen-v2 ..."
for app in web-v2 bigscreen-v2; do
  if [ ! -d "$ROOT_DIR/core/$app/dist" ]; then
    (cd "$ROOT_DIR/core/$app" && npm install && npm run build)
  else
    echo "  - core/$app/dist 已存在，跳过构建"
  fi
done

# 3. 编译 Rust VMS 核心中枢
echo "[STEP 3/5] 编译 Rust VMS 核心中枢 (saig-vms-core) ..."
if [ ! -x "$ROOT_DIR/core/vms-rust/target/release/saig-vms-core" ]; then
  (cd "$ROOT_DIR/core/vms-rust" && cargo build --release)
else
  echo "  - core/vms-rust/target/release/saig-vms-core 已存在，跳过编译"
fi

# 4. 启动 9 路视觉 AI 微服务 + #10 独立看板
echo "[STEP 4/5] 启动 #01–#09 视觉推理微服务..."
export DFINE_XL_DIR="$ROOT_DIR/models/dfine-xl"
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1

start_py() {
  local id="$1" dir="$2" port="$3" cmd="$4"
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "  - [#$id :$port] 已在运行"
    return 0
  fi
  echo "  - 启动 [#$id :$port] ..."
  (cd "$ROOT_DIR/$dir" && PORT="$port" nohup bash -c "$cmd" > "$LOG_DIR/svc-$id.log" 2>&1 < /dev/null &)
}

start_py 01 "services/01-crowd-flow"        3171 "$PYTHON_BIN app.py"
start_py 02 "services/02-traffic-speed/item47-board" 3048 "PYTHON=$PYTHON_BIN node server.js"
start_py 03 "services/03-fall-detection"    4303 "$PYTHON_BIN app.py"
start_py 04 "services/04-fight-detection"   4304 "$PYTHON_BIN app.py"
start_py 05 "services/05-crowd-gathering"   3175 "$PYTHON_BIN app.py"
start_py 06 "services/06-knife-detection"   3046 "$PYTHON_BIN -m uvicorn server.app:app --host 127.0.0.1 --port 3046"
start_py 07 "services/07-cross-camera-track" 3177 "$PYTHON_BIN app.py"
start_py 08 "services/08-mask-parcel"       4308 "$PYTHON_BIN app.py"
start_py 09 "services/09-visual-search"     3146 "$PYTHON_BIN app.py"

# 5. 启动 Rust VMS 总控台 (:3000) 与 物理无图公共大屏 (:3147)
echo "[STEP 5/5] 启动 Rust VMS 总中枢 (:3000 主控台 + :3147 物理无图大屏)..."
if ! lsof -nP -iTCP:3000 -sTCP:LISTEN >/dev/null 2>&1; then
  mkdir -p "$ROOT_DIR/data"
  (
    cd "$ROOT_DIR/core/vms-rust"
    SUITE_PORT=3000 \
    PUBLIC_SCREEN_PORT=3147 \
    VMS_STATIC_DIR="$ROOT_DIR/core/web-v2/dist" \
    BIGSCREEN_STATIC_DIR="$ROOT_DIR/core/bigscreen-v2/dist" \
    VMS_DB_PATH="$ROOT_DIR/data/vms.sqlite" \
    nohup ./target/release/saig-vms-core > "$LOG_DIR/vms-core.log" 2>&1 < /dev/null &
  )
fi

sleep 3
echo ""
echo "============================================================"
echo "  全部服务已启动！请打开浏览器体验："
echo "  • 生产级总控台（#01–#10 全功能）:  http://127.0.0.1:3000/"
echo "  • 物理无图公共大屏编辑器:          http://127.0.0.1:3147/"
echo "  • 物理无图纯净全屏投屏模式:        http://127.0.0.1:3147/?kiosk=1"
echo "  • 运行日志目录:                    $LOG_DIR"
echo "  • 停止全部服务:                    bash scripts/stop-all.sh"
echo "============================================================"
