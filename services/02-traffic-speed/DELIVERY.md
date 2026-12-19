# 02 · 车流统计与机动车、非机动车穿行识别

在步行街划出禁行区，查看哪些车辆进入了区域，哪些非机动车快速穿过人群。

**题目要求**　识别机动车、非机动车、行人三类，统计车流量；在画面上画出步行区、禁行区，车辆驶入即提示；识别非机动车高速穿过人群。

**作品实现**　把六类检测结果归为机动车、非机动车和行人。车辆越过手绘边界时提示，连续图片中的位移用于估算穿行速度。

保存区域配置，用跨帧防抖过滤边界徘徊；可导出执勤台账。

## 现场演示与自测

5 分钟演示：切换车型，划定禁行区，核对穿行记录。可现场更换公开授权图片或连续图片，不使用真实监控。

| 验收要求 | 分值 | 自测结果或现场核对方法 |
|---|---:|---|
| 三类目标识别准确率 ≥85% | 30 | 高精档已匹配目标 287/287 分类正确，全尺度精确率 89.97%，召回 77.36%。 |
| 驶入禁行区事件召回 ≥80%，误报每小时 ≤3 次 | 30 | 模拟边界抖动 0 次误报/小时；事件召回率需另用已标注的驶入事件核对。 |
| 区域可在界面上画、可保存 | 15 | 绘制禁行区，保存后刷新复查。 |
| 单张图片处理 ≤1 秒 | 15 | 47 图报告 CPU 688.3 ms，L4 高精档 948.1 ms。 |
| 说明完整 | 10 | 模型、数据来源、程序和截图见下方。 |

## 模型与数据来源

D-FINE-XL（Apache-2.0）/ 轻量 YOLO11s（AGPL-3.0）。[COCO 2017](https://cocodataset.org/#download)（标注 CC BY 4.0，照片按原许可）。按车辆与行人类别整理训练清单；D-FINE-XL 采用预训练检测器，仓内 D-FINE-M 微调脚本不等于 XL 的训练记录。47 张冻结图片用于目标检测对照。

## 交付物与运行方法

[主要实现](item46-vision/vision.py) · [下载完整程序](https://github.com/37chengshan/saig-02-traffic-flow-alert/archive/refs/heads/main.zip) · [安装说明](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DEPLOYMENT.md) · [数据许可](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DATASETS.md) · [评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-02)

建议配置：4 核 CPU、8 GB 内存、10 GB 可用磁盘，Python 3.12、Node.js 24，无需独显。在本项目目录执行以下命令，首次安装依赖时需联网：

~~~bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
npm ci --prefix item47-board
export USE_TINY_ONNX=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
BOARD_PORT=3048 DISABLE_LEGACY_SCREEN=1 PYTHON="$VIRTUAL_ENV/bin/python" node item47-board/server.js
~~~

打开 http://127.0.0.1:3048/vision.html 。再次运行时跳过安装步骤。结果只供人工复核，不做身份识别或自动处置。

**五张关键截图**　[禁行区](docs/screenshots/01-车流统计与禁行区实时监测-1440.png) · [镜头雨滴](docs/screenshots/02-live-raindrops-alert.png) · [车型筛选](docs/screenshots/02-车型筛选切换与实时曲线-1440.png) · [穿行复核](docs/screenshots/03-后台穿行复核与点位地图-1440.png) · [执勤记录](docs/screenshots/04-后台执勤台账与CSV导出-1440.png)
