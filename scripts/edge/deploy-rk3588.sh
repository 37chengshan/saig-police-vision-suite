#!/usr/bin/env bash
# 国产瑞芯微 RK3588 / RK3588S / RK3568 / RK3576 NPU (6 TOPS) 一键转换与部署脚本
# 说明：
#   - 步骤 A（在 x86_64 开发机加 --convert 执行）：调用仓库内置 rknn_convert.py 批量导出 W8A8 .rknn 模型
#   - 步骤 B（在 RK3588 板端直接运行）：以轻量离线模式启动全部 10 路与 Rust VMS (aarch64 原生编译)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
PLATFORM="${RK_PLATFORM:-rk3588}"

echo "=========================================================="
echo "  [EDGE: Rockchip ${PLATFORM^^}] 国产 NPU 转换与离线部署"
echo "=========================================================="

if [ "${1:-}" = "--convert" ]; then
  echo "[CONVERT] 正在使用 rknn-toolkit2 将 #03/#04/#06/#08 导出为 ${PLATFORM} W8A8 .rknn ..."
  for svc in 03-fall-detection 04-fight-detection 06-knife-detection 08-mask-parcel; do
    echo "  -> 处理 services/$svc ..."
    (
      cd "$ROOT_DIR/services/$svc"
      python3 export/export_all.py || true
      python3 export/rknn_convert.py --platform "$PLATFORM"
    )
  done
  echo "[OK] 全部 RKNN 权重已生成至各服务 export/out/rknn/ 目录，请拷贝至板端。"
  exit 0
fi

# 板端运行：默认启用内置 <=20MB 轻量权重 + Rust 原生 aarch64 二进制，控制整机功耗 <= 10W
export USE_TINY_ONNX=1
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-4}"
export OPENBLAS_NUM_THREADS=4
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1

echo "[BOARD] 架构检测: $(uname -m) | 核数: $(nproc 2>/dev/null || echo 4)"
bash "$ROOT_DIR/scripts/setup-and-run.sh" --tiny
