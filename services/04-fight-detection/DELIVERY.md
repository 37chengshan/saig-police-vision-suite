# 04 · 打架斗殴（激烈肢体冲突）识别

把疑似冲突发生前后的图片放在一起，帮助值班人员分辨冲突与拥抱、打闹。

**题目要求**　识别两人或多人激烈肢体冲突；能分清打闹、拥抱、跳舞、表演；提示带前后各 5 张抓拍图。

**作品实现**　按时间采样连续图片，用 S3D 判断动作强度，在峰值帧前后各取五帧。单张图片只能展示一个瞬间。

展示运动热力图与强度波形，可在证据序列逐帧核对峰值。

## 现场演示与自测

5 分钟演示：对比冲突和日常互动，检查前后各五帧。可现场更换公开授权图片或连续图片，不使用真实监控。

| 验收要求 | 分值 | 自测结果或现场核对方法 |
|---|---:|---|
| 冲突事件召回 ≥80% | 35 | 测试集 36 段冲突识别出 31 段，召回率 86.11%。 |
| 打闹、拥抱、表演误报 ≤10% | 25 | 非冲突测试 0/18，另测街景 0/14；未分项覆盖全部表演类型。 |
| 提示带前后各 5 张抓拍图 | 15 | 核对峰值、前五帧和后五帧，共 11 帧。 |
| 单张图片处理 ≤1 秒 | 15 | 原报告片段处理峰值 570.6 ms；现场单图另计。 |
| 说明完整 | 10 | 模型、数据来源、程序和截图见下方。 |

## 模型与数据来源

S3D（BSD-3-Clause）。[AIRTLab](https://github.com/airtlab/A-Dataset-for-Automatic-Violence-Detection-in-Videos)（研究教学用途）按场景划分 244 段训练、52 段验证、54 段测试。使用 [COCO](https://cocodataset.org/#download) 街景构造 420 段干扰序列；S3D 基于 Kinetics-400 预训练。

## 交付物与运行方法

[主要实现](order04_conflict.py) · [下载完整程序](https://github.com/37chengshan/saig-04-fight-detection/archive/refs/heads/main.zip) · [安装说明](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DEPLOYMENT.md) · [数据许可](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DATASETS.md) · [评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-04)

建议配置：4 核 CPU、8 GB 内存、10 GB 可用磁盘，Python 3.12，无需独显。在本项目目录执行以下命令，首次安装依赖时需联网：

~~~bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
export USE_TINY_ONNX=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
PORT=4304 python app.py
~~~

打开 http://127.0.0.1:4304/ 。再次运行时跳过安装步骤。结果只供人工复核，不做身份识别或自动处置。

**五张关键截图**　[动作波形](docs/screenshots/01-激烈冲突实时波形与热力框-1440.png) · [时间轴](docs/screenshots/02-视频真推理-检测框热力图与时间轴-1440.png) · [日常互动](docs/screenshots/03-日常互动视频-真模型零误报-1440.png) · [前后抓拍](docs/screenshots/04-11帧证据复核台-1440.png) · [复核记录](docs/screenshots/05-管理后台-人工复核确认与审计记录-1440.png)
