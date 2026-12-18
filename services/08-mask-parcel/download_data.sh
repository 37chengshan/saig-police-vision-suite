#!/usr/bin/env bash
set -euo pipefail
echo "公开训练/验证数据来源说明（严禁使用真实监控画面）："
echo "  Wikimedia Commons CC-BY full-face mask set + OpenImages/COCO public non-mask street scenes (CC BY 4.0)"
echo ""
echo "本仓库已直接内置冻结后的 <=20MB 推理权重（models/mask08/）与离线评测报告（runs/mask08/）。"
echo "如需完整复现云端重训，请按下方官方公开链接获取原始数据集至 ./datasets/ 目录："
case "08" in
  03)
    echo "  - CAUCAFall: https://data.mendeley.com/datasets/7w7fccy7ky/4"
    echo "  - UR Fall Detection: https://fenix.ur.edu.pl/~mkepski/ds/uf.html"
    ;;
  04)
    echo "  - AIRTLab Violent Flows: https://github.com/airtlab/A-Dataset-for-Automatic-Violence-Detection-in-Videos"
    echo "  - COCO 2017 Val (Public Crowd/Street Negatives): https://cocodataset.org/#download"
    ;;
  08)
    echo "  - COCO 2017 Val (Public Person & Suitcase/Backpack): https://cocodataset.org/#download"
    echo "  - Wikimedia Commons CC-BY Public Mask Images (see README training section)"
    ;;
esac
