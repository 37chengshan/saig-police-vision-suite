# 06 · 管制刀具类物品识别

发现疑似露出的刀具时，放大局部，让值班人员看清它是刀具、雨伞还是其他长条物。

**题目要求**　识别画面中手持或露出的长刀类物品；对雨伞、自拍杆、长面包、扇子等常见长条物控制误报；提示带置信度和局部放大图，交人工复核。

**作品实现**　先定位疑似刀具，再用包含周边环境的裁片复核易混淆目标。显示置信度、放大框并交人工判断，不作物品法律定性。

保留 2.2 倍放大图，支持 CSV 导出及送到统一复核看板。

## 现场演示与自测

5 分钟演示：换道具刀和雨伞，检查置信度与局部放大。可现场更换公开授权图片或连续图片，不使用真实监控。

| 验收要求 | 分值 | 自测结果或现场核对方法 |
|---|---:|---|
| 道具刀具露出时召回 ≥80% | 35 | SOHAS 召回 83.63%；COCO 61.33%、Open Images 78.33%。在后两组图片上未达到 80%。 |
| 常见长条物误报 ≤5% | 30 | 长条物误报 12/261，约 4.60%；不是 XL 的模拟远景结果。 |
| 提示带置信度和放大图 | 15 | 对照原图检查置信度和局部放大图。 |
| 单张图片处理 ≤1 秒 | 10 | 原报告单帧 74.2 ms；冷启动和现场换图另测。 |
| 说明完整 | 10 | 模型、数据来源、程序和截图见下方。 |

## 模型与数据来源

D-FINE-Nano（Apache-2.0）+ MobileNetV3（BSD-3-Clause）。[SOHAS](https://github.com/brooksideas/OD-weapon-detection-dataset)（按 CC BY-SA 4.0 署名要求处理）的 1,058 个训练样本用于 Nano 微调，另用 [COCO](https://cocodataset.org/#download) 和 [Open Images](https://storage.googleapis.com/openimages/web/download_v7.html) 检查跨库效果与长条物干扰。下方程序采用 Nano，训练图中的 XL 仅用于对照。

## 交付物与运行方法

[主要实现](engine/detector.py) · [下载完整程序](https://github.com/37chengshan/saig-06-knife-detection/archive/refs/heads/main.zip) · [安装说明](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DEPLOYMENT.md) · [数据许可](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DATASETS.md) · [评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-06)

建议配置：4 核 CPU、8 GB 内存、10 GB 可用磁盘，Python 3.12，无需独显。在本项目目录执行以下命令，首次安装依赖时需联网：

~~~bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
export USE_TINY_ONNX=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
python -m uvicorn server.app:app --host 127.0.0.1 --port 3046 --lifespan off
~~~

打开 http://127.0.0.1:3046/ 。再次运行时跳过安装步骤。结果只供人工复核，不做身份识别或自动处置。

**五张关键截图**　[工作台](docs/screenshots/01-blank-ready.png) · [刀具放大](docs/screenshots/02-desktop-knife-detect-zoom.png) · [长条物对照](docs/screenshots/03-desktop-long-object-safe.png) · [导出记录](docs/screenshots/04-knife-2-csv-export.png) · [看板接收](docs/screenshots/05-board-10-received.png)
