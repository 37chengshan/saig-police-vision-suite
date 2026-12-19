# 01 · 大客流风险识别与预警

节假日人多时，哪一片最拥挤？看热力图找出高密度区域，再看进出人数和未来十分钟的变化趋势。

**题目要求**　按画面里划定的区域实时统计人数，统计出入口进出人数；生成人群密度热力图；按密度分蓝、黄、橙、红四级预警，阈值可在界面上改；给出未来 10 分钟人数趋势。

**作品实现**　在选定区域统计人数，通过越线方向区分进入和离开。用热力图显示人群分布，根据近期人数变化估算未来十分钟趋势。

可查看待复核事件与人数台账，支持 CSV 导出；画面异常与密度提示分开显示。

## 现场演示与自测

5 分钟演示：换三张已知人数图片，核对计数、热力图并调整阈值。可现场更换公开授权图片或连续图片，不使用真实监控。

| 验收要求 | 分值 | 自测结果或现场核对方法 |
|---|---:|---|
| 人数统计误差 ≤10%（导师现场拿 3 张公开数据集图片核对） | 30 | 30 张验证图中有 11 张误差不超过 10%。现场另换 3 张核对。 |
| 四级预警触发正确、阈值可配置 | 25 | 依次修改三条分界值，跨线检查四种提示。 |
| 单张图片处理 ≤1 秒 | 20 | 原报告 CPU 高密单图 442 ms，不含首次安装。 |
| 热力图和看板一眼看懂 | 15 | 换图核对热力区域、总数和趋势方向。 |
| 部署说明完整 | 10 | 模型、数据来源、程序和截图见下方。 |

## 模型与数据来源

LiteCrowdFPN（BSD-3-Clause）+ YOLOX（Apache-2.0）。[JHU-CROWD++](http://www.crowd-counting.com/)（[Kaggle 镜像](https://www.kaggle.com/datasets/hoangxuanviet/jhu-crowd)，学术非商用）。按人数分层抽取训练图片，由人头标注生成密度图。30 张图排除在梯度训练之外，但每五轮用于选择权重，因此属于验证集。

## 交付物与运行方法

[主要实现](engine.py) · [下载完整程序](https://github.com/37chengshan/saig-01-crowd-flow-alert/archive/refs/heads/main.zip) · [安装说明](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DEPLOYMENT.md) · [数据许可](https://github.com/37chengshan/saig-police-vision-suite/blob/main/docs/DATASETS.md) · [评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-01)

建议配置：4 核 CPU、8 GB 内存、10 GB 可用磁盘，Python 3.12，无需独显。在本项目目录执行以下命令，首次安装依赖时需联网：

~~~bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
export USE_TINY_ONNX=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
PORT=3171 python app.py
~~~

打开 http://127.0.0.1:3171/ 。再次运行时跳过安装步骤。结果只供人工复核，不做身份识别或自动处置。

**五张关键截图**　[客流监测](docs/screenshots/01-大客流实时监测-检测框与热力图-1440.png) · [暗光提示](docs/screenshots/02-live-dark-alert.png) · [正常通行](docs/screenshots/02-日常实景-绿级平稳零误报-1440.png) · [人工复核](docs/screenshots/03-后台预警复核台-抓拍与处置-1440.png) · [客流台账](docs/screenshots/04-后台客流台账与CSV导出-1440.png)
