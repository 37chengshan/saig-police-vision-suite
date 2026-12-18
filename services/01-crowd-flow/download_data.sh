#!/usr/bin/env bash
set -euo pipefail
mkdir -p data/datasets
echo "JHU-CROWD++ 学术数据集需在官方页面同意非商业研究协议后下载：http://www.crowd-counting.com/"
echo "下载解压后将目录路径传给：python eval.py --data-dir ./data/datasets/jhu-crowd"
echo "公开演示视频（已内置于 demos/）："
echo "  - Supervisely Pedestrian Crowd Tracking (MIT): https://github.com/supervisely-ecosystem/pedestrian-crowd-tracking-sample-video-project-annotated"
echo "  - Intel IoT DevKit people-detection (Apache-2.0): https://github.com/intel-iot-devkit/sample-videos"
