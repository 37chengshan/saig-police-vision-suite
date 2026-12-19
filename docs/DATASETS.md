# 数据集与评测方法

[交互图表](https://37chengshan.github.io/saig-police-vision-suite/) · [训练说明](TRAINING.md) · [评测文件](https://github.com/37chengshan/saig-police-vision-suite/releases/tag/v2.0-datasets)

训练集请从下方原站按许可获取。Release 提供的是评测子集或清单，不是完整训练集。公开摄影、实验室摆拍和模拟远景都不能代表真实街区的效果。

## 十项任务如何评测

| 任务 | 数据与方法 | 如何读结果 |
|---|---|---|
| 01 客流 | JHU-CROWD++ 按 10–39、40–199、≥200 人各取 10 张 | [训练脚本](../services/01-crowd-flow/train.py#L340)每 5 轮用这 30 张选模型，不是独立盲测。按整张图片计数时，平均绝对百分比误差 26.43%，11/30 张误差 ≤10% |
| 02 车流 | COCO 六类交通目标 | 2,400 张训练清单、87 张留出清单；清单不含原图 |
| 03 跌倒 | CAUCAFall 按受试者划分，UR Fall 跨库评测 | 两个库分别报告，连续帧不等于独立事件 |
| 04 冲突 | AIRTLab 同场景双机位放在同一组 | S3D 在 27 个场景上评测。下载包只含部分序列，不代表完整训练集 |
| 05 聚集 | 公开人群片段拼接成一小时序列 | 零误报仅指此序列，不代表全天运行 |
| 06 刀具 | XL 实验版使用 SOHAS 和 COCO，训练 4,744 张、验证 528 张，SOHAS 测试 748 张 | [六轮数据](06-training.csv)；原图与模拟远景共用同一组 452 正例、296 负例，不重复计数。检测器按图判断，不是框定位精度或两阶段结果 |
| 07 外观检索 | YCB 8 类实物 × 4 机位，另测 48 张图库 | 轻量版阈值 0.38 找回 29/32，返回 54 项；0.60 找回 24/32，返回 42 项。召回不等于精确率 |
| 08 遮挡与包裹 | Wikimedia 面具和头套、Open Images、COCO | 遮挡正例仅 14 张；包裹单图识别与多帧持续提示分开评测 |
| 09 图文检索 | COCO-CN，240 张图库、20 条中文查询 | Chinese-CLIP 首位命中 11/20、前五命中 19/20；轻量模型另测 |
| 10 看板 | 模拟九路事件、重发、复核与恢复 | 10 项离线测试通过，不涉及模型训练，不代表真机联测 |

## 原始数据来源

| 数据集名称 | 覆盖订单 | 开源 / 学术许可 | 官方 / 镜像下载地址 | 内容与用途 |
| :--- | :---: | :--- | :--- | :--- |
| **MS-COCO 2017 (`train2017` / `val2017`)** | `#01 #02 #05 #06 #07 #08 #09` | 标注 `CC BY 4.0`；图片遵循 Flickr / COCO ToU | 官网：https://cocodataset.org/#download <br>验证集直链：http://images.cocodataset.org/zips/val2017.zip <br>标注直链：http://images.cocodataset.org/annotations/annotations_trainval2017.zip | 5,000 张公开验证图及按单切分的 5 个评测子集（人群、6 类交通、刀具+长条负例、去头衣着裁片、大件箱包） |
| **JHU-CROWD++** | `#01 #05` | 学术非商用（JHU Terms of Use）；Kaggle 镜像 `CC BY-NC-SA 4.0` | 官网：http://www.crowd-counting.com/ <br>Kaggle 镜像：https://www.kaggle.com/datasets/hoangxuanviet/jhu-crowd | 镜像 valid 共 497 张；其中 30 张用于选模与回归 |
| **CAUCAFall** | `#03` | `CC BY 4.0` (DOI: `10.17632/7w7fccy7ky.5`) | https://data.mendeley.com/datasets/7w7fccy7ky/5 | 360 张跌倒/日常蹲坐拾物标注图 + 4 条连续动作序列（S6–S10 受试者留出） |
| **UR Fall Detection Dataset** | `#03` | Academic Open | http://fenix.ur.edu.pl/~mkepski/ds/uf.html | 70 组公开跌倒（30 组）与日常活动（40 组）视频序列，作跨库外部评测 |
| **AIRTLab Violence Detection** | `#04` | Research & Educational Open (Data in Brief 2020) | https://github.com/airtlab/A-Dataset-for-Automatic-Violence-Detection-in-Videos | 350 条实验室双机位摆拍暴力/非暴力（拥抱、击掌、鼓掌等）视频，严格按场景切分 27 个未见测试场景 |
| **SOHAS / OD-WeaponDetection** | `#06` | 仓库 `CC BY 4.0` / 论文 `CC BY-SA 4.0`（按更严 `CC BY-SA 4.0` 署名） | https://github.com/brooksideas/OD-weapon-detection-dataset | Nano 使用 1,058 个训练样本，XL 另见下表；`test/` 748 张留出集（452 刀正例 + 296 手持手机/钱包/卡片负例，已剔除枪械） |
| **Open Images V7 (Validation)** | `#02 #06 #08` | 所选验证图 `CC BY 2.0`（逐图附 Author/URL/License） | https://storage.googleapis.com/openimages/web/download_v7.html | 418 张 25 类高精准标注验证集（刀具、雨伞、球棒、行李箱、帽子、头盔、围巾与交通工具） |
| **COCO-CN** | `#07 #09` | 标注 `MIT`；图片遵循 COCO/Flickr ToU | https://huggingface.co/datasets/AIMClab-RUC/COCO-CN | 1,577 张中文人工描述街景图 + 14 条外貌/随身物中文检索测试集 |
| **YCB Object Dataset (010–017)** | `#07` | `CC BY 4.0` | https://www.ycbbenchmarks.com/ | 8 类实物 × 4 模拟机位不同亮度曝光，测试跨机位色差鲁棒性 |
| **OpenMoji 17** | `#07` | `CC BY-SA 4.0` | https://openmoji.org/ | 25 类物件 × 4 机位跨镜串轨与检索速度回归基线 |
| **Wikimedia Commons (全脸遮挡道具)** | `#08` | 逐图 `CC BY-SA 4.0` / `CC BY 2.0` / `CC0` / `Public domain` | https://commons.wikimedia.org/ （逐图原页与许可见 `08-fullface-masks/manifest.json`） | 14 张公开滑雪头套/全脸面具摄影正例（非监控、非真人身份） |

## 可获取的评测文件

截至 2026-12-18，[v2.0-datasets](https://github.com/37chengshan/saig-police-vision-suite/releases/tag/v2.0-datasets) 的 9 组清单中有 5 组文件齐全。YCB 仅有第一卷，遮挡、COCO-CN、COCO 任务子集缺包，请用上方原站或仓内示例。图片授权以各原始条目为准。

| 压缩包文件名（分卷按 aa、ab、ac、ad 顺序合并） | 对应订单 | 体积 | 内容明细 | SHA-256 前 16 位 |
| :--- | :---: | :---: | :--- | :---: |
| [`saig-eval-01-05-jhu-crowd.tar.gz`（3 分卷）](https://github.com/37chengshan/saig-police-vision-suite/releases/tag/v2.0-datasets) | `#01 #05` | `143.8 MB` | JHU-CROWD++ 497 张人群图片 + 人头标注 + `manifest.json` | `6ad3ea5f862229be` |
| [`saig-eval-02-traffic-manifests.tar.gz`](https://github.com/37chengshan/saig-police-vision-suite/releases/download/v2.0-datasets/saig-eval-02-traffic-manifests.tar.gz) | `#02` | `2.3 MB` | `#02` 2,400 张批准训练清单 + 87 张冻结留出集清单（含 SHA-256） | `32419bea6ed5d9b2` |
| [`saig-eval-03-caucafall.tar.gz`（3 分卷）](https://github.com/37chengshan/saig-police-vision-suite/releases/tag/v2.0-datasets) | `#03` | `141.4 MB` | CAUCAFall 360 张标注帧 + 4 条 30 帧连续动作序列 | `4cf4e212f62099b7` |
| [`saig-eval-04-airtlab-violence.tar.gz`](https://github.com/37chengshan/saig-police-vision-suite/releases/download/v2.0-datasets/saig-eval-04-airtlab-violence.tar.gz) | `#04` | `51.1 MB` | AIRTLab 32 条双机位暴力/非暴力序列（598 帧 + 动作标签 CSV） | `6faa820623f4469c` |
| [`saig-eval-06-sohas-knife.tar.gz`（4 分卷）](https://github.com/37chengshan/saig-police-vision-suite/releases/tag/v2.0-datasets) | `#06` | `253.8 MB` | SOHAS 748 张留出集（452 刀正例 + 296 手持负例，已去枪械） | `0910329a95f0a213` |

分卷示例：下载同名的三卷后，在空目录执行：

```bash
cat saig-eval-01-05-jhu-crowd.tar.gz.part{aa,ab,ac} > saig-eval-01-05-jhu-crowd.tar.gz
shasum -a 256 saig-eval-01-05-jhu-crowd.tar.gz
```

与 [SHA256SUMS.txt](https://github.com/37chengshan/saig-police-vision-suite/releases/download/v2.0-datasets/SHA256SUMS.txt) 对应行的完整哈希比对后再解压。校验清单包含未上传完整的包，不能据此判断下载状态。

## 仓内示例

- `services/03-fall-detection/public/scenes/`、`services/04-fight-detection/public/scenes/`、`services/08-mask-parcel/public/scenes/`
- `services/06-knife-detection/datasets/`（2.3 MB 刀具与长条物快速回归集）
- `services/07-cross-camera-track/fixtures/`（63 文件跨镜演示库与真值清单）
- `services/09-visual-search/fixtures/`（298 文件离线街景与无头脸衣着测试库）
- `services/10-alert-review-board/public/scenes/`（10 组多工况复核演示素材）
