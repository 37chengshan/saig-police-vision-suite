#!/usr/bin/env bash
# 一键安装环境、自动下载/校验中文高精档权重（Chinese-CLIP ViT-B/16 FP16，359.55 MiB）并启动服务
# 若网络不可达或校验失败，自动退回内置 13.64 MiB 轻量蒸馏档（models/tiny_siglip_student.pt）
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

PORT="${PORT:-3146}"
RETRIEVAL_MODE="${RETRIEVAL_MODE:-chinese_clip}"
MODEL_DIR="$DIR/models/chinese_clip_vit_b16_fp16"
MODEL_PATH="$MODEL_DIR/model.safetensors"
MODEL_URL="${CHINESE_CLIP_MODEL_URL:-https://github.com/37chengshan/saig-09-text-image-search/releases/download/v1.1-chinese-clip/model.safetensors}"
MODEL_SHA256="693513f8dae6babae16dab74971002ea7af8eb4304eb156ec2bdd2496600ef63"
TINY_PATH="$DIR/models/tiny_siglip_student.pt"

if [ -n "${PYTHON_BIN:-}" ] && [ -x "${PYTHON_BIN}" ]; then
  PY="${PYTHON_BIN}"
elif [ -x "$DIR/.venv/bin/python" ]; then
  PY="$DIR/.venv/bin/python"
else
  PY="python3"
fi

if ! "$PY" -c "import flask, torch, torchvision, transformers, safetensors, PIL, numpy, cv2" >/dev/null 2>&1; then
  echo "[1/3] 正在创建独立虚拟环境 .venv 并安装依赖..."
  "$PY" -m venv "$DIR/.venv"
  PY="$DIR/.venv/bin/python"
  "$PY" -m pip install --upgrade pip >/dev/null
  "$PY" -m pip install -r "$DIR/requirements.txt"
else
  echo "[1/3] Python 依赖已就绪：$PY"
fi

calc_sha256() {
  local target="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$target" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target" | awk '{print $1}'
  else
    "$PY" -c 'import hashlib, sys; print(hashlib.file_digest(open(sys.argv[1], "rb"), "sha256").hexdigest())' "$target"
  fi
}

echo "[2/3] 正在准备本地离线模型权重..."
if [ "$RETRIEVAL_MODE" != "tiny" ]; then
  mkdir -p "$MODEL_DIR"
  if [ ! -s "$MODEL_PATH" ]; then
    echo "       未检测到默认中文高精档权重（Chinese-CLIP ViT-B/16 FP16，376.57 MB），正在从 GitHub Release 自动下载..."
    echo "       下载地址：$MODEL_URL"
    PART_PATH="${MODEL_PATH}.part"
    CURL_ARGS=(-fL --connect-timeout 15 --retry 3 --retry-delay 2 --progress-bar)
    if [ -s "$PART_PATH" ]; then
      CURL_ARGS+=(-C -)
    fi
    if command -v curl >/dev/null 2>&1 && curl "${CURL_ARGS[@]}" "$MODEL_URL" -o "$PART_PATH" && [ -s "$PART_PATH" ]; then
      echo "       下载完成，正在校验 SHA-256..."
      ACTUAL_SHA="$(calc_sha256 "$PART_PATH" || true)"
      if [ "$ACTUAL_SHA" = "$MODEL_SHA256" ]; then
        mv "$PART_PATH" "$MODEL_PATH"
        echo "       SHA-256 校验通过（${ACTUAL_SHA:0:16}...），已就绪。"
      else
        rm -f "$PART_PATH"
        echo "[WARN] SHA-256 校验失败（期望 ${MODEL_SHA256:0:16}...，实际 ${ACTUAL_SHA:0:16}...），自动退回 13.64 MiB 轻量蒸馏档。" >&2
        RETRIEVAL_MODE="tiny"
      fi
    else
      echo "[WARN] 自动下载中文高精档权重失败（网络受限或超时），自动退回 13.64 MiB 轻量蒸馏档。" >&2
      RETRIEVAL_MODE="tiny"
    fi
  fi
fi

if [ "$RETRIEVAL_MODE" != "tiny" ] && [ -s "$MODEL_PATH" ]; then
  echo "       当前启用：默认中文高精档 Chinese-CLIP ViT-B/16 FP16（359.55 MiB，Top-5 19/20，完全离线）"
else
  if [ ! -s "$TINY_PATH" ]; then
    echo "[ERROR] 缺少兜底轻量模型 $TINY_PATH" >&2
    exit 1
  fi
  RETRIEVAL_MODE="tiny"
  echo "       当前启用：轻量蒸馏档 Tiny-SigLIP（13.64 MiB，完全离线；如需高精档请手动下载 model.safetensors 放至 models/chinese_clip_vit_b16_fp16/）"
fi

echo "[3/3] 启动语义检索服务（语图快搜）："
echo "  - 运行模式：${RETRIEVAL_MODE}"
echo "  - 网页地址：http://127.0.0.1:${PORT}/"
echo "  - 健康检查：http://127.0.0.1:${PORT}/health"
export PORT RETRIEVAL_MODE
exec "$PY" app.py
