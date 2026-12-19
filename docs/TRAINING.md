# 训练集、数据防泄漏与模型训练/蒸馏/量化全流程说明

> 所属总平台：[江岸街区公安视觉安防总平台（SAIG #01–#10）](../README.md)

[数据集与下载状态](DATASETS.md) · [交互训练曲线](https://37chengshan.github.io/saig-police-vision-suite/#mod-06)

以下区分已交付版本和实验候选。单模型按未压缩文件 400,000,000 字节核对，查找模型除外。

---

## 一、公开合法数据集总清单（零真实涉密监控、零人脸身份）

| 模块 | 使用数据集 | 开源/学术许可 | 用途与脱敏处理 |
| :--- | :--- | :---: | :--- |
| **#01 大客流** | **JHU-CROWD++** · Supervisely Pedestrian · Intel IoT DevKit | Academic Open / MIT / Apache-2.0 | 仅使用人头点标注生成密度真值图；严格按文件名与 SHA-256 剔除 30 张选模图 |
| **#02 车流测速** | **MS-COCO 2017** (Flickr CC-BY 2.0) | CC-BY 4.0 / CC-BY 2.0 | 仅保留 6 类交通目标（行人/自行车/摩托/轿车/公交/货车），禁采车牌与人脸 |
| **#03 跌倒守护** | **UR Fall Detection** (70 组) · **CAUCAFall** (S6–10 留出) | Academic Open / CC-BY 4.0 | 推理与训练均物理剔除 COCO `0..4` 面部关键点，仅使用 `5..16` 躯干四肢 12 关节 |
| **#04 激烈冲突** | **AIRTLab** (按原场景严格隔离) + 420 张 COCO/市场人群硬负样本 | MIT / Academic Open / CC-BY | 按原始拍摄场景切分 27 个完全未见场景作留出测试集，加入户外嘈杂人群硬负样本降误报 |
| **#05 异常聚集** | **MS-COCO 2017** · Supervisely · CAUCAFall · AIRTLab 非暴力 | MIT / CC-BY 4.0 | 拼接 3,600 秒（1,800 帧）公开连续非监控测试序列检验每小时误报率 |
| **#06 管制刀具** | **SOHAS Weapon** (`train/` 1,058 样本) · COCO 刀具正例 + 261 长条硬负样本 · OpenImages | CC BY-SA 4.0 / CC-BY 4.0 | 专项采集雨伞、球棒、球拍、手机、餐具、水瓶等日常长条物构造 Stage-2 难负样本集 |
| **#07 跨镜轨迹** | **YCB 实物 (010–017)** × 4 模拟机位光照 · **OpenMoji 17** | CC-BY 4.0 / CC BY-SA 4.0 | 所有人体样本强制将顶部 32%（头颈区）像素物理置黑，仅保留肩下衣物/箱包外观 |
| **#08 遮面大件** | **MS-COCO 2014/2017** · **Wikimedia Commons** · AIRTLab 日常通行 | CC-BY 4.0 / MIT | 仅针对物理物件（面具/头套/拉杆箱/纸箱）打标，严禁民族/宗教/服饰风格分类 |
| **#09 语图快搜** | **MS-COCO train2017** 无头脸裁片 + **18,000 条中英文衣物/物件组合描述** | CC-BY 4.0 | 教师模型（SigLIP2-Base）蒸馏离线双塔学生，56 张 val2017 无头脸实拍图盲测 |

---

## 二、核心模型训练、微调与蒸馏方法（全部脚本随仓开源）

全部重型训练均在云端 **NVIDIA L4 (24 GB VRAM)** GPU 完成，导出 FP16 `safetensors` 或 INT8 块量化 `ONNX` 后部署至本地离线推理：

### 1. 通用高精主战底座：`D-FINE-XL (HGNetv2-XLarge, 240 MB FP16)`（赋能 `#01/#02/#03/#05/#08`）
- **选型依据**：相比传统基于 Anchor 与 NMS 的 YOLO 轻量检测器，**D-FINE-XL** 是端到端 DETR Transformer 架构（Fine-grained Distribution Refinement），天然避免密集人群重叠框被 NMS 误删，同时对画面边缘半身行人、远景 20px 小尺寸非机动车与横躺姿态人体具备极强召回力。
- **推理优化**：本地运行在 Apple Silicon **MPS FP16** 或 **NVIDIA CUDA FP16**（显存占用减半至 ~120 MB），后处理阶段自动转回 FP32 保障坐标框精度，并内置线程安全锁与跨平台无 GPU 自动降级 ONNX 机制。
- **仓库微调参考脚本**：[`services/02-traffic-speed/training/train_dfine_m.py`](../services/02-traffic-speed/training/train_dfine_m.py)

### 2. `#01` 高密人群密度网络 `LiteCrowdFPN`（6.80 MB FP16）
- **源码**：[`services/01-crowd-flow/train.py`](../services/01-crowd-flow/train.py)
- **网络结构**：`MobileNetV3-Large (IM1K_V2)` 多尺度特征提取（stride 8/16/32）+ 轻量自顶向下 FPN 融合头。
- **分层选模**：按人数区间 `[10,40)`、`[40,200)`、`[200,+∞)` 各用 `SHA-256("T01-blind-" + filename)` 哈希锁定 10 张（共 30 张）固定验证集，不参与梯度训练，但每 5 轮据此选模，不能视作独立测试。
- **复合损失函数**：`密度图 MSE + 多尺度 Patch L1 + 直接相对计数误差 L1`（直击 `≤10%` 相对误差验收指标），35 Epochs 约 4 分钟收敛，相对 82 MB 原基线体积缩小 **12 倍**，高密段（≥200 人）中位误差降至 **5.0%**。

### 3. `#04` 激烈肢体冲突 3D 时空网络 `S3D`（15.91 MB FP16）
- **方法**：以 Kinetics-400 预训练 3D 可分离时空卷积 `S3D` 为主干，在 AIRTLab 场景隔离训练集上混入 420 张菜市场/拥挤街景构造的伪静态时序硬负样本联合微调，FP16 导出仅 15.91 MB（126 MB `R(2+1)D-18` 教师模型的 1/8），在 27 个未见场景上实现 **86.11% 召回 / 0.00% 误报**。

### #06 D-FINE-XL 检测器（实验候选，未发布）

SOHAS 与 COCO 混合训练，4,744 张训练、528 张验证。以原图和模拟远景的“召回率 − 2 × 误报率”按 60% 和 40% 加权选模。[六轮记录](06-training.csv)中，第 5 轮验证得分最高（0.8437），权重 125,908,736 字节。

固定阈值 0.45，在相同的 748 张 SOHAS 测试图上，原图召回 449/452、误报 4/296；缩小贴入背景并退化后召回 427/452、误报 22/296。按图判断是否出现刀具，不测定位。第二阶段复核和长条物专项测试尚未完成。

### 4. `#06` 管制刀具两阶段级联精检（7.34 MB + 2.99 MB）
- **源码**：[`services/06-knife-detection/training/train_06_nano_v2_bundle.py`](../services/06-knife-detection/training/train_06_nano_v2_bundle.py) · 元数据：[`training_meta.json`](../services/06-knife-detection/models/dfine_nano_knife/training_meta.json)
- **两阶段协同**：
  - Stage-1：`dfine-nano-coco` (3.77M 参数) 在 SOHAS 1,058 样本上微调 6 Epochs（验证集召回 `94.44%`，误报 `0.0%`）；
  - Stage-2：以 `MobileNetV3-Small` 训练 `1.65×` 上下文裁片二分类器，专门压制雨伞/球棒/手机/水瓶等日常长条物误报，将 261 张专项长条物误报压低至 **4.60%**。

### 5. `#09` 跨模态语图双塔知识蒸馏（13.64 MB 学生 vs 359 MB 主战）
- **源码**：[`services/09-visual-search/train_tiny_siglip_student.py`](../services/09-visual-search/train_tiny_siglip_student.py)
- **蒸馏架构**：以 1.44 GB `SigLIP2-Base` 为离线教师，在 18,000 条中英文衣物/随身物件描述与 COCO 无头脸裁片上，用余弦对齐 + 对比蒸馏损失训练 **MobileNetV3-Large 图像塔（8.5 MB）+ 中文字符/二元组哈希残差 MLP 文本塔（5.7 MB）**，输出同维 768-d 语义向量：
  - 线上主战：`Chinese-CLIP ViT-B/16 FP16`（359.55 MiB，通过 Release 一键下载）实现强泛化零样本中文查图；
  - 纯 CPU 兜底：13.64 MB 蒸馏学生模型单次检索仅 **2.02 ms**，Top-5 命中率仍达 **80%（8/10）**。

---

## 三、全套可复现评测脚本清单

下载源码后，可直接运行各单自带的评测脚本复现真实指标：

```bash
# #01 大客流密度与人数评测
python3 services/01-crowd-flow/eval.py --data-dir ./jhu-crowd

# #02 车流双档对比评测
python3 services/02-traffic-speed/item46-vision/evaluate.py

# #03 跌倒守护盲测（UR Fall / CAUCAFall）
python3 services/03-fall-detection/eval_fall_03.py

# #04 激烈冲突未见场景与硬负样本回归
python3 services/04-fight-detection/eval_conflict_04.py

# #05 异常聚集 1 小时连续零误报压测
python3 services/05-crowd-gathering/eval.py

# #06 管制刀具 1,250 张全量留出集评测
python3 services/06-knife-detection/scripts/eval.py

# #07 跨镜无头脸外观轨迹评测
python3 services/07-cross-camera-track/eval.py

# #08 遮面大件召回与正常穿着误报评测
python3 services/08-mask-parcel/eval_mask_08.py

# #09 语图快搜双模型对比评测
python3 services/09-visual-search/scripts/eval_dual_models.py
```
