#!/usr/bin/env bash
# 江岸街区公安视觉安防总平台（SAIG #01–#10）一键启动入口
# 委托 scripts/setup-and-run.sh 执行安装/构建/拉起全套服务；参数原样转发（如 --tiny 使用纯 CPU 轻量档）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec bash "$SCRIPT_DIR/scripts/setup-and-run.sh" "$@"
