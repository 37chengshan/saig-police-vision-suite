#!/usr/bin/env bash
# #02 公开合规 COCO 2017 数据集下载脚本（CC BY 4.0 / Flickr CC，不含真实监控画面）
set -euo pipefail

OUT="${1:-./datasets/coco2017}"
mkdir -p "$OUT"

echo "[1/2] 下载 COCO 2017 标注（trainval2017）..."
if [ ! -f "$OUT/annotations_trainval2017.zip" ]; then
  curl -L --fail -o "$OUT/annotations_trainval2017.zip" \
    "http://images.cocodataset.org/annotations/annotations_trainval2017.zip"
  unzip -qo "$OUT/annotations_trainval2017.zip" -d "$OUT"
fi

echo "[2/2] 如需本地复现 47 图评测或 2,400 图微调，请按需下载公开图像包："
echo "  curl -LO http://images.cocodataset.org/zips/val2017.zip && unzip val2017.zip -d $OUT"
echo "  curl -LO http://images.cocodataset.org/zips/train2017.zip && unzip train2017.zip -d $OUT"
echo "[OK] 公开数据引导完成：$OUT"
