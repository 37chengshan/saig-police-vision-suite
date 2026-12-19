# 09 · 用一句话查抓拍图片

输入“下午三点后背黑色双肩包的人”，按时间和点位缩小范围，导出需要复核的图片。

**题目要求**　输入中文描述，返回符合的抓拍图片和时间点；支持按时间段、摄像头筛选；结果可一键导出图片。

**作品实现**　把中文描述和图片编码到同一向量空间，先按时间和点位筛选，再按相似度返回候选图及时间。

支持高精与轻量模式切换、批量导出和送审。导出移除 EXIF。

## 现场演示与自测

5 分钟演示：更换中文描述，查看前五候选并导出图片。可现场更换公开授权图片或连续图片，不使用真实监控。

| 验收要求 | 分值 | 自测结果或现场核对方法 |
|---|---:|---|
| 10 条导师给的描述，前 5 个结果命中 ≥7 条 | 40 | 240 图、20 问：高精档前五命中 19/20，轻量 11/20。导师现场十问另测。 |
| 查询一次 ≤30 秒 | 20 | 高精档本轮平均 86.9 ms，不含完整建库。 |
| 时间段、摄像头筛选可用 | 15 | 同一描述切换时段与摄像头，核对结果边界。 |
| 图片导出可用 | 15 | 勾选结果导出 ZIP，检查图片和元数据。 |
| 说明完整 | 10 | 模型、数据来源、程序和截图见下方。 |

## 模型与数据来源

Chinese-CLIP（Apache-2.0）。高精档来自 [Chinese-CLIP](https://huggingface.co/OFA-Sys/chinese-clip-vit-base-patch16)，不使用演示图库再训练。轻量档用 [COCO train2017](https://cocodataset.org/#download) 衣物和物件裁片、18,000 条组合描述做 SigLIP2 蒸馏（MobileNetV3，BSD-3-Clause）。[COCO-CN](https://huggingface.co/datasets/AIMClab-RUC/COCO-CN) 中文标注与原图许可分开处理。

## 交付物与运行方法

[主要实现](engine.py) · [下载完整程序](https://github.com/37chengshan/saig-09-text-image-search/archive/refs/heads/main.zip) · [安装说明](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DEPLOYMENT.md) · [数据许可](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DATASETS.md) · [评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-09)

建议配置：4 核 CPU、8 GB 内存、10 GB 可用磁盘，Python 3.12，无需独显。19/20 为高精档成绩；下方轻量档为 11/20。高精档按安装说明准备 Chinese-CLIP 后将 tiny 改为 chinese_clip。在本项目目录执行以下命令，首次安装依赖时需联网：

~~~bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
export USE_TINY_ONNX=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
PORT=3146 RETRIEVAL_MODE=tiny python app.py
~~~

打开 http://127.0.0.1:3146/ 。再次运行时跳过安装步骤。结果只供人工复核，不做身份识别或自动处置。

**五张关键截图**　[红衣检索](docs/screenshots/01-穿红衣服的行人-中文高精检索图墙-1440.png) · [电动车](docs/screenshots/02-骑电动车-完整街景排序与高匹配标签-1440.png) · [雨伞](docs/screenshots/03-撑雨伞的行人-自然语言跨镜召回-1440.png) · [行李箱](docs/screenshots/04-拖行李箱新词检索与送审联合看板-1440.png) · [图库管理](docs/screenshots/05-本地240张公开街景素材库管理-1440.png)
