# 08 · 特殊装束与遮面提示

只在指定时段提示持续的全脸遮挡或超大件包裹。默认关闭，不判断穿着风格。

**题目要求**　识别全脸遮挡（头套、全脸面具）并持续停留；识别携带超大件不明包裹；提示默认关闭，由值班人员在特定时段手动开启。

**作品实现**　用同一画面中人体的高度估计包裹大小，结合连续画面判断遮挡是否持续。不按服装风格、民族或宗教服饰给人打标签。

显示包裹占人体高度的比例；镜头模糊时单独提示设备异常。

## 现场演示与自测

5 分钟演示：确认默认关闭，设置时段后对照面具、行李和日常衣着。可现场更换公开授权图片或连续图片，不使用真实监控。

| 验收要求 | 分值 | 自测结果或现场核对方法 |
|---|---:|---|
| 两类情况都能识别 | 40 | 轻量版遮挡 11/14，包裹 11/11；持续停留须用连续图片核对。 |
| 汉服、cosplay、帽子口罩不提示（误报 ≤5%） | 30 | 日常背包 0/6，街景 0/19；小样本不能证明所有穿着均无误报。 |
| 开关和时段设置可用 | 20 | 先确认默认关闭，再试时段内、时段外和跨午夜。 |
| 说明完整 | 10 | 模型、数据来源、程序和截图见下方。 |

## 模型与数据来源

YOLOX（Apache-2.0）+ MobileNetV3（BSD-3-Clause）。使用 COCO 预训练 YOLOX 和 ImageNet 预训练 MobileNetV3。没有另训服饰类别模型。[Wikimedia Commons](https://commons.wikimedia.org/) 的道具照片按每张原许可使用；[COCO](https://cocodataset.org/#download) 和 [Open Images](https://storage.googleapis.com/openimages/web/download_v7.html) 用于包裹与日常负例评测。

## 交付物与运行方法

[主要实现](order08_mask_parcel.py) · [下载完整程序](https://github.com/37chengshan/saig-08-mask-parcel-alert/archive/refs/heads/main.zip) · [安装说明](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DEPLOYMENT.md) · [数据许可](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DATASETS.md) · [评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-08)

建议配置：4 核 CPU、8 GB 内存、10 GB 可用磁盘，Python 3.12，无需独显。在本项目目录执行以下命令，首次安装依赖时需联网：

~~~bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
export USE_TINY_ONNX=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
PORT=4308 python app.py
~~~

打开 http://127.0.0.1:4308/ 。再次运行时跳过安装步骤。结果只供人工复核，不做身份识别或自动处置。

**五张关键截图**　[关闭状态](docs/screenshots/01-独立工作台-默认关闭与一键开启引导-1440.png) · [面具提示](docs/screenshots/02-全脸遮挡物真推理-红框与复核提示-1440.png) · [行李尺寸](docs/screenshots/02-超大件行李箱人体标尺真推理-1440.png) · [日常通行](docs/screenshots/03-日常通行视频-常规穿着零误报-1440.png) · [点位复核](docs/screenshots/04-管理后台-点位地图与两类提示队列-1440.png)
