#!/usr/bin/env bash
# #06 公开合规训练/评测数据集一键下载脚本（仅公开 CC 协议数据，绝不含真实监控画面）
# 说明：
#   1. SOHAS Weapon Detection (CC BY 4.0): https://github.com/ari-dasci/OD-WeaponDetection
#   2. COCO 2017 (CC BY 4.0 / Flickr CC): https://cocodataset.org/#download
#   3. Open Images V7 (CC BY 4.0): https://storage.googleapis.com/openimages/web/index.html
set -euo pipefail

OUT="${1:-./datasets}"
mkdir -p "$OUT/sohas" "$OUT/coco2017" "$OUT/openimages"

echo "[1/3] 克隆 SOHAS Weapon Detection 公开数据集标注与说明..."
if [ ! -d "$OUT/sohas/OD-WeaponDetection" ]; then
  git clone --depth 1 https://github.com/ari-dasci/OD-WeaponDetection.git "$OUT/sohas/OD-WeaponDetection"
else
  echo "  已存在：$OUT/sohas/OD-WeaponDetection"
fi
echo "  请按仓库 README 下载 SOHAS_weaponDetection 公开图像压缩包并解压至 $OUT/sohas/"

echo "[2/3] 下载 COCO 2017 官方标注（trainval2017）..."
if [ ! -f "$OUT/coco2017/annotations_trainval2017.zip" ]; then
  curl -L --fail -o "$OUT/coco2017/annotations_trainval2017.zip" \
    "http://images.cocodataset.org/annotations/annotations_trainval2017.zip"
  unzip -qo "$OUT/coco2017/annotations_trainval2017.zip" -d "$OUT/coco2017"
fi
echo "  如需完整图像，请运行："
echo "    curl -LO http://images.cocodataset.org/zips/train2017.zip && unzip train2017.zip -d $OUT/coco2017"
echo "    curl -LO http://images.cocodataset.org/zips/val2017.zip && unzip val2017.zip -d $OUT/coco2017"

echo "[3/3] Open Images V7 刀具与长条物子集（按需使用 fiftyone 或官方 s3 脚本拉取）："
echo "  类别：Kitchen knife / Dagger / Umbrella / Baseball bat / Tennis racket / Bottle"
echo "[OK] 公开数据集引导完成：$OUT"
