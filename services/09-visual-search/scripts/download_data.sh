#!/usr/bin/env bash
# 公开非监控数据集下载脚本（用于复现 #09 蒸馏训练与 56 张真图 × 10 条中文描述评测）
set -euo pipefail
DATA_DIR="${1:-./data/coco2017}"
mkdir -p "$DATA_DIR"

echo "[1/2] COCO 2017 标注（CC-BY-4.0）："
echo "      http://images.cocodataset.org/annotations/annotations_trainval2017.zip"
echo "[2/2] COCO 2017 公开图片（CC-BY-4.0，仅提取无头脸衣着裁片）："
echo "      训练集（蒸馏训练）：http://images.cocodataset.org/zips/train2017.zip"
echo "      验证集（留出评测）：http://images.cocodataset.org/zips/val2017.zip"
echo ""
echo "下载解压至 ${DATA_DIR} 后："
echo "  - 蒸馏训练（需 NVIDIA GPU）：python3 train_tiny_siglip_student.py"
echo "  - 大小模型评测复现：python3 scripts/eval_dual_models.py --coco-val ${DATA_DIR}"
