# 07 · 人与物图片轨迹溯源（跨摄像头）

给出一张行李或衣物图片，查看相似物品在四个点位出现的时间与路线。

**题目要求**　给一张截图里的人（按衣着、背包等外观，不用人脸）或物（行李箱、电动车）；在多个摄像头的抓拍图里找出它出现过的图片；按时间串成轨迹，画在街区平面图上。

**作品实现**　用衣物和物品图片提取外观向量，扣除机位背景后排序，按拍摄时间把候选点连到街区平面图；相似不等于同一身份。

支持轨迹回放与按时段筛选。相似度阈值可调，降低阈值会增加候选数量。

## 现场演示与自测

5 分钟演示：换物品图，按点位和时间检查轨迹。可现场更换公开授权图片或连续图片，不使用真实监控。

| 验收要求 | 分值 | 自测结果或现场核对方法 |
|---|---:|---|
| 4 个摄像头的抓拍图中找回目标图片 ≥80% | 35 | 阈值 0.38：实拍 40/48；YCB 29/32，共返回 54 项。阈值 0.60 时 YCB 为 24/32。 |
| 轨迹时间顺序正确、画在平面图上 | 25 | 核查四个点位及时间戳的先后顺序。 |
| 检索一次 ≤1 分钟 | 15 | 轻量版 YCB 单次最长约 43 ms，不含建库。 |
| 只用外观特征，未用人脸 | 15 | 只用预选的去头衣物或物品裁片；不做身份判定。 |
| 说明完整 | 10 | 模型、数据来源、程序和截图见下方。 |

## 模型与数据来源

ShuffleNetV2（BSD-3-Clause）+ YOLOX（Apache-2.0）。使用 [TorchVision](https://docs.pytorch.org/vision/stable/models.html) 的 ImageNet-1K 预训练 ShuffleNetV2，未用本地人物照片再训练。[YCB](https://www.ycbbenchmarks.com/)（CC BY 4.0）与公开衣物、物品图库用于四个模拟机位的检索评测。

## 交付物与运行方法

[主要实现](engine.py) · [下载完整程序](https://github.com/37chengshan/saig-07-cross-camera-trace/archive/refs/heads/main.zip) · [安装说明](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DEPLOYMENT.md) · [数据许可](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DATASETS.md) · [评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-07)

建议配置：4 核 CPU、8 GB 内存、10 GB 可用磁盘，Python 3.12，无需独显。在本项目目录执行以下命令，首次安装依赖时需联网：

~~~bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
export USE_TINY_ONNX=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
PORT=3177 python app.py
~~~

打开 http://127.0.0.1:3177/ 。再次运行时跳过安装步骤。结果只供人工复核，不做身份识别或自动处置。

**五张关键截图**　[以图查找](docs/screenshots/01-以图寻踪工作台-结果图墙与目标预览-1440.png) · [更换物品](docs/screenshots/02-切换目标样本-跨镜特征召回-1440.png) · [候选复核](docs/screenshots/03-后台线索复核队列-1440.png) · [导出记录](docs/screenshots/04-后台线索台账与CSV导出-1440.png) · [轨迹回放](docs/screenshots/06-跨镜轨迹时序播放-1440.png)
