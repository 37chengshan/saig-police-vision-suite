# 03 · 有人晕倒、跌倒识别

游客摔倒后一直没有起身，值班人员能看到倒地位置、持续时间和现场图片。

**题目要求**　识别有人倒地且持续超过设定时间（默认 10 秒）后提示；能分清坐下、蹲下、系鞋带、拍照下蹲等正常动作；提示带截图、时间、摄像头位置。

**作品实现**　检测人体后只使用肩、肘、腕、髋、膝、踝共 12 个关键点。结合躯干倾角、重心变化与持续时间判断，默认倒地 10 秒提示。

回放重心轨迹与前后帧，方便区分蹲坐和倒地；同步记录镜头遮挡。

## 现场演示与自测

5 分钟演示：比较倒地和蹲坐序列，查看时间与点位。可现场更换公开授权图片或连续图片，不使用真实监控。

| 验收要求 | 分值 | 自测结果或现场核对方法 |
|---|---:|---|
| 倒地事件召回 ≥85% | 35 | UR Fall 跌倒 29/30。 |
| 蹲、坐等正常动作误报 ≤10% | 25 | UR Fall 日常动作 2/40。 |
| 从倒地到提示 ≤15 秒 | 15 | 原报告默认档约 10.3 秒；演示缩短档不计入。 |
| 提示信息完整（截图、时间、位置） | 15 | 打开复核详情比对截图、时间和位置。 |
| 说明完整 | 10 | 模型、数据来源、程序和截图见下方。 |

## 模型与数据来源

YOLOX + RTMPose（Apache-2.0）。[CAUCAFall](https://data.mendeley.com/datasets/7w7fccy7ky/5)（CC BY 4.0）S1–S5 用于姿态分类标定，S6–S10 用于验证。[UR Fall](http://fenix.ur.edu.pl/~mkepski/ds/uf.html)（学术用途）70 组作为外部评测，不参与标定与选模。

## 交付物与运行方法

[主要实现](order03_fall.py) · [下载完整程序](https://github.com/37chengshan/saig-03-fall-detection/archive/refs/heads/main.zip) · [安装说明](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DEPLOYMENT.md) · [数据许可](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DATASETS.md) · [评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-03)

建议配置：4 核 CPU、8 GB 内存、10 GB 可用磁盘，Python 3.12，无需独显。在本项目目录执行以下命令，首次安装依赖时需联网：

~~~bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
export USE_TINY_ONNX=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
PORT=4303 python app.py
~~~

打开 http://127.0.0.1:4303/ 。再次运行时跳过安装步骤。结果只供人工复核，不做身份识别或自动处置。

**五张关键截图**　[倒地计时](docs/screenshots/01-真实倒地骨架与秒表报警-1440.png) · [镜头遮挡](docs/screenshots/02-独立实时画面与镜头半遮挡预警-1440.png) · [蹲坐对照](docs/screenshots/03-坐蹲捡物干扰零误报-1440.png) · [点位核查](docs/screenshots/04-管理后台-点位地图与倒地抓拍核查-1440.png) · [救助记录](docs/screenshots/05-管理后台-确认救助与审计记录-1440.png)
