#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
USER_PYTHON_BIN="${PYTHON_BIN:-}"
DEFAULT_SYS_PYTHON="$(command -v python3.12 || command -v python3)"
LOG_DIR="${LOG_DIR:-/tmp/saig-police-suite-logs}"
mkdir -p "$LOG_DIR"

# 自动探测各子服务或总仓 .venv/bin/python，校验必需依赖模块，杜绝回落到缺 flask/onnxruntime/uvicorn 的裸系统 Python
resolve_service_python() {
  local id="$1" svc_dir="$2" req_mod="${3:-}"
  local svc_root="${svc_dir%%/*}/${svc_dir#*/}"
  svc_root="$(echo "$svc_dir" | cut -d'/' -f1-2)"

  local candidates=()
  if [ -n "$USER_PYTHON_BIN" ]; then
    candidates+=("$USER_PYTHON_BIN")
  fi
  candidates+=(
    "$ROOT_DIR/$svc_dir/.venv/bin/python"
    "$ROOT_DIR/$svc_root/.venv/bin/python"
    "$ROOT_DIR/.venv/bin/python"
    "$ROOT_DIR/../$id/repo/.venv/bin/python"
    "$ROOT_DIR/../09/repo/.venv/bin/python"
    "$ROOT_DIR/../06/repo/.venv/bin/python"
    "$DEFAULT_SYS_PYTHON"
  )

  for py in "${candidates[@]}"; do
    if [ -n "$py" ] && [ -x "$py" ]; then
      if [ -z "$req_mod" ] || "$py" -c "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('$req_mod') else 1)" >/dev/null 2>&1; then
        echo "$py"
        return 0
      fi
    fi
  done

  echo "$DEFAULT_SYS_PYTHON"
}

echo "============================================================"
echo "  江岸街区公安视觉安防总平台（SAIG #01–#10）一键安装与启动"
echo "============================================================"

# 1. 校验高精度离线模型权重（本地已就绪自动跳过不联网；加 --tiny 可切纯 CPU 轻量档）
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
    (cd "$ROOT_DIR/core/$app" && npm install --no-audit --no-fund && npm run build)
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

# 4. 启动 #01–#09 视觉推理微服务 + #10 独立复核看板 (:3047)
echo "[STEP 4/5] 启动 #01–#09 视觉推理微服务与 #10 独立复核看板 (:3047)..."
export DFINE_XL_DIR="$ROOT_DIR/models/dfine-xl"
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1

start_svc() {
  local id="$1" dir="$2" port="$3" cmd="$4"
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "  - [#$id :$port] 已在运行"
    return 0
  fi
  echo "  - 启动 [#$id :$port] ..."
  (cd "$ROOT_DIR/$dir" && PORT="$port" BOARD_PORT=3047 nohup bash -c "$cmd" > "$LOG_DIR/svc-$id.log" 2>&1 < /dev/null &)
}

PY_01="$(resolve_service_python 01 "services/01-crowd-flow" "flask")"
PY_02="$(resolve_service_python 02 "services/02-traffic-speed/item47-board" "onnxruntime")"
PY_03="$(resolve_service_python 03 "services/03-fall-detection" "cv2")"
PY_04="$(resolve_service_python 04 "services/04-fight-detection" "torch")"
PY_05="$(resolve_service_python 05 "services/05-crowd-gathering" "flask")"
PY_06="$(resolve_service_python 06 "services/06-knife-detection" "uvicorn")"
PY_07="$(resolve_service_python 07 "services/07-cross-camera-track" "flask")"
PY_08="$(resolve_service_python 08 "services/08-mask-parcel" "torch")"
PY_09="$(resolve_service_python 09 "services/09-visual-search" "flask")"

for node_dir in "services/02-traffic-speed/item47-board" "services/10-alert-review-board"; do
  if [ ! -d "$ROOT_DIR/$node_dir/node_modules" ] && [ -f "$ROOT_DIR/$node_dir/package.json" ]; then
    (cd "$ROOT_DIR/$node_dir" && npm install --no-audit --no-fund)
  fi
done

start_svc 01 "services/01-crowd-flow"                   3171 "\"$PY_01\" app.py"
start_svc 02 "services/02-traffic-speed/item47-board"   3048 "BOARD_PORT=3048 DISABLE_LEGACY_SCREEN=1 PYTHON=\"$PY_02\" node server.js"
start_svc 03 "services/03-fall-detection"               4303 "\"$PY_03\" app.py"
start_svc 04 "services/04-fight-detection"              4304 "\"$PY_04\" app.py"
start_svc 05 "services/05-crowd-gathering"              3175 "\"$PY_05\" app.py"
start_svc 06 "services/06-knife-detection"              3046 "USB_TCP_PORT=3049 \"$PY_06\" -m uvicorn server.app:app --host 127.0.0.1 --port 3046"
start_svc 07 "services/07-cross-camera-track"           3177 "\"$PY_07\" app.py"
start_svc 08 "services/08-mask-parcel"                  4308 "\"$PY_08\" app.py"
start_svc 09 "services/09-visual-search"                3146 "\"$PY_09\" app.py"
start_svc 10 "services/10-alert-review-board"           3047 "BOARD_PORT=3047 PORT=3047 BOARD_ONLY=1 DISABLE_LEGACY_SCREEN=1 node server.js"

# 5. 启动 Rust VMS 总控台 (:3000) 与 物理无图公共大屏 (:3147)
# 环境变量严格对齐 core/vms-rust/src/main.rs: PUBLIC_SCREEN_PORT / VMS_STATIC_DIR / BIGSCREEN_STATIC_DIR / VMS_DB_PATH
echo "[STEP 5/5] 启动 Rust VMS 总中枢 (:3000 主控台 + :3147 物理无图大屏)..."
if ! lsof -nP -iTCP:3000 -sTCP:LISTEN >/dev/null 2>&1; then
  mkdir -p "$ROOT_DIR/data"
  (
    cd "$ROOT_DIR/core/vms-rust"
    PORT=3000 \
    SUITE_PORT=3000 \
    PUBLIC_SCREEN_PORT=3147 \
    VMS_STATIC_DIR="$ROOT_DIR/core/web-v2/dist" \
    BIGSCREEN_STATIC_DIR="$ROOT_DIR/core/bigscreen-v2/dist" \
    VMS_DB_PATH="$ROOT_DIR/data/vms.sqlite" \
    nohup ./target/release/saig-vms-core > "$LOG_DIR/vms-core.log" 2>&1 < /dev/null &
  )
else
  echo "  - [saig-vms-core :3000/:3147] 已在运行"
fi

sleep 3
echo ""
echo "============================================================"
echo "  全部服务已启动！请打开浏览器体验："
echo "  • 生产级总控台（#01–#10 全功能）:  http://127.0.0.1:3000/"
echo "  • 独立预警复核看板（#10 原生台）:  http://127.0.0.1:3047/"
echo "  • 物理无图公共大屏编辑器:          http://127.0.0.1:3147/"
echo "  • 物理无图纯净全屏投屏模式:        http://127.0.0.1:3147/?kiosk=1"
echo "  • 运行日志目录:                    $LOG_DIR"
echo "  • 停止全部服务:                    bash scripts/stop-all.sh"
echo "============================================================"
