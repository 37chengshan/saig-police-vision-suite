# 05 · 异常聚集识别

区分短时间聚起的人群和长时间停留的人群，让排队区、表演区按时段免于提示。

**题目要求**　识别某区域人数在短时间内快速上升；识别人群长时间滞留围聚；可设“白名单”：排队区、表演区、活动时段不提示。

**作品实现**　短窗口比较人数增量，长窗口检查空间聚簇与停留时间；按区域和时段排除允许排队或表演的位置。

过滤快速路过的人群；复核记录和人数曲线可回看，台账支持 CSV 导出。

## 现场演示与自测

5 分钟演示：对比突增与围聚，开启白名单再试。可现场更换公开授权图片或连续图片，不使用真实监控。

| 验收要求 | 分值 | 自测结果或现场核对方法 |
|---|---:|---|
| 突增和围聚两类都能识别 | 35 | 分别检查短时人数突增及持续围聚两种提示。 |
| 白名单区域和时段生效 | 25 | 同一序列比较白名单开关和时段内外。 |
| 误报每小时 ≤3 次 | 20 | 1,800 帧拼接 3,600 秒，误报 0 次，不代表全天实况。 |
| 提示带截图和人数曲线 | 10 | 打开事件核对画面和近期人数曲线。 |
| 说明完整 | 10 | 模型、数据来源、程序和截图见下方。 |

## 模型与数据来源

YOLOX（Apache-2.0）。检测采用 [OpenCV Zoo](https://github.com/opencv/opencv_zoo) 的 YOLOX 权重，聚集判断为计数与时序规则，不另训练聚集分类器。[COCO](https://cocodataset.org/#download)、[CAUCAFall](https://data.mendeley.com/datasets/7w7fccy7ky/5)、[AIRTLab](https://github.com/airtlab/A-Dataset-for-Automatic-Violence-Detection-in-Videos) 的公开图片用于回归测试，非新增训练集。

## 交付物与运行方法

[主要实现](engine.py) · [下载完整程序](https://github.com/37chengshan/saig-05-crowd-gathering-alert/archive/refs/heads/main.zip) · [安装说明](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DEPLOYMENT.md) · [数据许可](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DATASETS.md) · [评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-05)

建议配置：4 核 CPU、8 GB 内存、10 GB 可用磁盘，Python 3.12，无需独显。在本项目目录执行以下命令，首次安装依赖时需联网：

~~~bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
export USE_TINY_ONNX=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
PORT=3175 python app.py
~~~

打开 http://127.0.0.1:3175/ 。再次运行时跳过安装步骤。结果只供人工复核，不做身份识别或自动处置。

**五张关键截图**　[围聚范围](docs/screenshots/01-群体异常聚集实时监测-聚簇圈与白名单-1440.png) · [镜头遮挡](docs/screenshots/02-live-occluded-alert.png) · [正常通行](docs/screenshots/02-日常实景-正常通行零误报-1440.png) · [事件复核](docs/screenshots/03-后台聚集复核台-抓拍与处置-1440.png) · [人数台账](docs/screenshots/04-后台巡防台账与CSV导出-1440.png)
