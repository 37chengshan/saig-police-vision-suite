<div align="center">

# 江岸街区公安视觉安防总平台（SAIG #01–#10）

**一套 100% 本地离线、物理无图隔离、单模型 ≤ 400 MB 的全栈街区视觉安防底座**  
Rust VMS 核心中枢 · 生产级主控台（`:3000`）· 双模自由画布无图大屏（`:3147`）· 9+1 实景视觉引擎全覆盖

[![Live Charts](https://img.shields.io/badge/在线交互可视化-GitHub_Pages_动态数据与训练图谱-081F5C?style=flat-square)](https://37chengshan.github.io/saig-police-vision-suite/)
[![Live Arch](https://img.shields.io/badge/在线交互架构图-GitHub_Pages_可缩放总架构-0F766E?style=flat-square)](https://37chengshan.github.io/saig-police-vision-suite/architecture.html)
[![SAIG Orders](https://img.shields.io/badge/SAIG_覆盖-%2301%E2%80%93%2310_全部10单-1F4FA3?style=flat-square)](#评委导览总目录0110-实现与独立报告)
[![Rust VMS](https://img.shields.io/badge/核心中枢-Rust_Axum_零拷贝_VMS-EA580C?style=flat-square)](#rust-高性能-vms-中枢与工程加分项)
[![Offline](https://img.shields.io/badge/运行模式-100%25_本地离线_零云端-0F766E?style=flat-square)](docs/DEPLOYMENT.md)
[![Models](https://img.shields.io/badge/主战模型-D--FINE--XL_240MB_%2B_CLIP_359MB-6D28D9?style=flat-square)](models/README.md)
[![Edge](https://img.shields.io/badge/边缘适配-Jetson_%7C_RK3588_%7C_OpenVINO_%7C_MPS-0284C7?style=flat-square)](#多形态边缘设备一键部署)
[![Privacy](https://img.shields.io/badge/合规红线-零人脸_·_零抓拍大屏_·_强制人工复核-B91C1C?style=flat-square)](#合规红线与安全隔离)

[**在线交互数据可视化与训练全图谱 ↗**](https://37chengshan.github.io/saig-police-vision-suite/) · [**在线交互架构图 ↗**](https://37chengshan.github.io/saig-police-vision-suite/architecture.html) · [#01–#10 独立报告](#评委导览总目录0110-实现与独立报告) · [Rust 中枢与加分项](#rust-高性能-vms-中枢与工程加分项) · [训练集与训练流程](#训练集与模型训练蒸馏全流程) · [多形态边缘部署](#多形态边缘设备一键部署) · [实景效果图](#产品实景效果图画廊)

</div>

---

## 核心特色

- **一底座全覆盖 SAIG 公安 `#01`–`#10` 全部 10 项需求**：统一由高性能 Rust Axum 中枢（`core/vms-rust`）调度 9 路离线视觉算法服务与 `#10` 预警复核闭环，支持**单模型精测**与**多模型融合并发**、**单路模型热卸载/热加载**（Claude Context 风格内存与 CPU 实时透明监控）以及**全算法阈值滑块即时生效**。
- **高精度 240–359 MB 离线模型矩阵 + ≤20 MB 纯 CPU 自动兜底**：`#01 大客流`、`#02 车流测速`、`#03 跌倒守护`、`#05 异常聚集`、`#08 遮面大件` 全面升级为 **240 MB `D-FINE-XL (HGNetv2-XLarge, FP16)`**（Apple Silicon MPS / NVIDIA CUDA 加速，实测 **133–310 ms/帧**），密集边缘行人与远景小目标召回率翻倍；无 GPU 宿主机自动无缝降级至随库内置的 ≤20 MB ONNX 轻量档，永不断服。
- **物理无图公共投屏「双模自由画布编辑器」（`:3147`）**：端口与路由物理断开，零视频流、零抓拍图、零人工消警按钮。基于 `react-grid-layout` + `react-moveable` 实现「24 列磁吸网格」与「1px 自由画布 + 智能对齐线」零跳动切换，内置 123 张武汉江岸区黎黄陂路真实离线地图瓦片，支持手动落点锁定、翻页钟实时态势与快捷键 `P` 一键纯净全屏投屏。
- **全链路隐私与合规红线零越界**：零人脸识别、零身份比对、零云端接口外传、零真实涉密监控素材；`#07` 跨镜追踪物理涂黑头颈部 32% 像素，`#08` 强制默认关闭限时生效，全部告警均携带前后 11 帧交人工复核留痕。

---

## 在线交互式数据可视化 & 系统总架构图（GitHub Pages 直开）

> **评委免部署直览（已发布至 GitHub Pages，支持明暗双主题与动态交互）**：
> - [**交互式实测数据可视化与 `#01–#10` 模型训练全图谱（`docs/index.html`）↗**](https://37chengshan.github.io/saig-police-vision-suite/) — 动态呈现全 10 项实测评分、模型体积 vs 耗时帕累托分布、蒸馏压缩与雨雾自愈对比、6 大边缘硬件延迟实测、公开数据集 → 模型血缘图，以及 `#01–#10` 逐项交互式训练/蒸馏/量化流水线与复现命令。
> - [**交互式高清系统总架构图（`docs/architecture.html`）↗**](https://37chengshan.github.io/saig-police-vision-suite/architecture.html) — 由 [`archify`](docs/architecture.json) 按 `showcase` 标准生成并通过 9/9 项自动化版面验证（0 报错、0 警告），支持明暗切换、缩放拖拽、3 路引导视角与数据流路径动态追踪。

![江岸街区公安视觉安防总平台系统架构图](docs/assets/architecture.png)

---

## 评委导览总目录（#01–#10 实现与独立报告）

每一项需求均包含**独立可运行代码实现、内置/可校验离线模型、实测验收指标及完整独立评测报告**：

| 单号 | 功能模块 | 核心实现目录 | 独立技术与评测报告 | 主战模型（自动兜底） | 实测指标 / 验收成绩 | 端口 |
| :---: | :--- | :--- | :--- | :--- | :--- | :---: |
| **#01** | **大客流风险识别与预警** | [`services/01-crowd-flow/`](services/01-crowd-flow/) | [查看独立报告 →](docs/reports/01-crowd-flow.md) | `D-FINE-XL (240 MB)` + `LiteCrowdFPN (6.8 MB)` *(CPU兜底 16.1 MB)* | **92/100（一档）** · 高密中位误差 5.0% · 实测 142 ms / 36–40 框 | `:3171` |
| **#02** | **车流统计与禁行区穿行测速** | [`services/02-traffic-speed/`](services/02-traffic-speed/) | [查看独立报告 →](docs/reports/02-traffic-speed.md) | `D-FINE-XL (240 MB · 6类交通)` *(CPU兜底 19.2 MB)* | 行人/小目标召回 **翻倍** · 实测 223–310 ms · 全中文测速 | `:3048` |
| **#03** | **有人晕倒与跌倒守护** | [`services/03-fall-detection/`](services/03-fall-detection/) | [查看独立报告 →](docs/reports/03-fall-detection.md) | `D-FINE-XL (240 MB)` + `RTMPose 12关节 (6.7 MB)` *(无面部关键点)* | **100/100（一档）** · UR Fall 召回 **96.67%** · 误报 **5.0%** | `:4303` |
| **#04** | **打架斗殴（激烈肢体冲突）** | [`services/04-fight-detection/`](services/04-fight-detection/) | [查看独立报告 →](docs/reports/04-fight-detection.md) | `S3D Kinetics-400 FP16 (15.91 MB)` *(随库内置)* | **100/100（一档）** · AIRTLab 召回 **86.11%** · 误报 **0.00%** | `:4304` |
| **#05** | **异常聚集与驻留聚簇识别** | [`services/05-crowd-gathering/`](services/05-crowd-gathering/) | [查看独立报告 →](docs/reports/05-crowd-gathering.md) | `D-FINE-XL (240 MB)` *(CPU兜底 9.29 MB)* | **100/100（一档）** · 1 小时压测 **0 误报** · 实测 231 ms / 40 框 | `:3175` |
| **#06** | **管制刀具类物品识别** | [`services/06-knife-detection/`](services/06-knife-detection/) | [查看独立报告 →](docs/reports/06-knife-detection.md) | `D-FINE-Nano (7.34 MB)` + `MV3 Verifier (2.99 MB)` *(随库内置)* | SOHAS 召回 **83.63%** · 长条物误报 **4.60%** · **74.2 ms** | `:3046` |
| **#07** | **跨摄像头外观轨迹溯源** | [`services/07-cross-camera-track/`](services/07-cross-camera-track/) | [查看独立报告 →](docs/reports/07-cross-camera-track.md) | `ShuffleNetV2 (2.45 MB)` + `YOLOX-S (9.29 MB)` *(物理去头脸)* | **100/100（一档）** · YCB 召回 **90.6%** · OpenMoji **100%** | `:3177` |
| **#08** | **全脸遮挡物与超大件限时提示** | [`services/08-mask-parcel/`](services/08-mask-parcel/) | [查看独立报告 →](docs/reports/08-mask-parcel.md) | `D-FINE-XL (240 MB)` + `MobileNetV3-L (11.05 MB)` *(默认关闭)* | **100/100（一档）** · 正常衣着误报 **0.00%** · 实测 134 ms | `:4308` |
| **#09** | **语图快搜（一句话查抓拍图）** | [`services/09-visual-search/`](services/09-visual-search/) | [查看独立报告 →](docs/reports/09-visual-search.md) | `Chinese-CLIP ViT-B/16 (359.55 MB)` *(内置 13.6 MB 蒸馏兜底)* | **100/100（一档）** · Top-5 **≥80%** · 毫秒级离线中文检索 | `:3146` |
| **#10** | **统一预警看板、复核与无图大屏** | [`core/vms-rust/`](core/vms-rust/) · [`core/web-v2/`](core/web-v2/) · [`core/bigscreen-v2/`](core/bigscreen-v2/) · [`services/10-alert-review-board/`](services/10-alert-review-board/) | [查看独立报告 →](docs/reports/10-alert-review-board.md) | Rust Axum + SQLite WAL + React 19 双模自由画布 | **98/100（一档）** · 单测 7/7 · 双 UI 门禁 **0 违规** | `:3000` / `:3147` |

---

## 产品实景效果图画廊

以下全部为本机真实运行状态下通过浏览器在 `1440×900` 分辨率实时截取的界面实拍图：

### 1. 平台总览与 Claude Context 风格算力/模型管理（支持单路模型实时卸载/加载）
![平台总览与模型内存监控](docs/screenshots/01-overview-console.png)

### 2. 摄像头实景直推（240 MB `D-FINE-XL` MPS 高精度识别 + 热力图 + 在线调阈值）
| `#01 大客流`（142 ms · 36–40 框，边缘不漏） | `#02 车流测速`（310 ms · 全中文人车标定） |
| :---: | :---: |
| ![#01 大客流实景](docs/screenshots/02-camera-crowd-dfine.png) | ![#02 车流测速实景](docs/screenshots/03-camera-traffic-dfine.png) |

| `#05 异常聚集`（291 ms · 滞留聚簇 + 热力图） | `#08 遮面与大件`（134 ms · 1.7m 人体标尺分级） |
| :---: | :---: |
| ![#05 异常聚集实景](docs/screenshots/04-camera-gather-dfine.png) | ![#08 遮面大件实景](docs/screenshots/05-camera-parcel-dfine.png) |

### 3. 人工复核台、跨镜轨迹还原与语图快搜
| `#10 人工复核台`（四象限联动 + 拖动缩放 + 前后 11 帧连播） | `#07 跨镜轨迹`（无头脸脱敏 + 真实江岸区街区地图逐点串轨） |
| :---: | :---: |
| ![人工复核台](docs/screenshots/06-review-desk.png) | ![跨镜轨迹地图](docs/screenshots/07-cross-camera-track.png) |

![#09 语图快搜](docs/screenshots/08-visual-search-clip.png)

### 4. 物理无图公共大屏「双模自由画布编辑器」与一键纯净全屏投屏（`:3147`）
| 双模自由画布编辑态（磁吸网格 ↔ 自由拖拽 + 真实江岸街区地图） | 一键纯净全屏投屏态（`?kiosk=1`，零工具栏、零抓拍图） |
| :---: | :---: |
| ![无图大屏自由画布编辑器](docs/screenshots/09-bigscreen-editor.png) | ![无图大屏纯净投屏](docs/screenshots/10-bigscreen-kiosk.png) |

---

## Rust 高性能 VMS 中枢与工程加分项

> 完整架构解析与后续演进路线见 [**《Rust 核心中枢与工程加分项说明》**](docs/RUST_VMS.md)

### 1. Rust 生产级核心网关（[`core/vms-rust/`](core/vms-rust/)）
- **单二进制零依赖 & 7/7 自动化测试全过**：基于 `Rust 2021 + Tokio + Axum 0.8 + rusqlite (bundled)` 编译，无需安装外部数据库或运行时；`cargo test` 全量通过 **7/7 测试**（含 **64 路摄像头并发零积压压测**、物理无图大屏隔离、复核乐观锁、生产模式禁止演示源及 50 ms 动态批处理，见 [`tests/integration_tests.rs`](core/vms-rust/tests/integration_tests.rs)）。
- **零拷贝帧管线与 `< 0.05 ms` 字节级隐私剥离**：使用 `bytes::Bytes` + `ArcSwap` + `DashMap` 无锁分发多路流；[`strip_jpeg_exif()`](core/vms-rust/src/ingest.rs#L20-L73) 直接解析 JPEG 段跳过 `0xFFE1 APP1`，在不重编码、零画质损失前提下彻底剥离 GPS/设备 EXIF。
- **高可用拉流、50 ms 动态微批处理与物理无图双端口硬隔离**：内置增量 MJPEG 拆包器、`[1, 2, 4, 8, 15]s` 指数退避重连及 [`DynamicFrameBatcher`](core/vms-rust/src/batcher.rs)（按 `service_id` 在 50 ms 窗口内聚合多路并发帧，已通过 `cargo test` 验证）；每 8 秒全并发探活 9 路引擎；物理隔离 `:3000`（主控台）与 `:3147`（无图大屏）。

### 2. 四大实战加分项（已全部实装并通过自动化验证）
1. **无限摄像头动态扩容 + 单点位独立算法开关**：不限点位数量，支持随时接入新的 RTSP/ONVIF 摄像机并在真实街区地图上手动落点锁定；每路点位可独立勾选启停 9 项算法、独立配置告警阈值。
2. **多模型融合并发 + 单路模型热卸载/热加载**：同一摄像头画面可一键切换「单模型精测」或「多模型融合并发」同时跑多路检测；总控台与侧栏内置 Claude Context 风格算力管家，可随时卸载/重新加载任意单路模型释放显存/内存，并与摄像头能力列表实时联动。
3. **8 维全天候光学/极端天气自检 + 实时自愈增强 + ONVIF 硬件联动（[`camera_health.py`](services/01-crowd-flow/camera_health.py)）**：**0 MB 额外权重、CPU 仅 ~3–6 ms/帧**，已全部实装并通过 [`scripts/test-weather-health.py`](scripts/test-weather-health.py) 验证：
   - **8 类工况全识别**：**大雾/团雾（暗通道先验 DCP）**、**暴雨雨幕（雨丝方向各向异性）**、**夜间车灯强眩光（`p99–p05` 反差）**、**雨滴水渍**、**镜头半/全遮挡**、**模糊脏污**、**暗光/过曝**、**画面冻结**，独立归类为「设备维护」告警不污染治安台账；
   - **实时软件自愈预处理**：内置暗通道去雾（实测浓雾对比度 `14.3 → 51.6`）、自适应低光提亮（`1.45 ms` 均亮 `19.4 → 104.7`）与强眩光软膝抑制；
   - **ONVIF 球机硬件自愈联动**：按异常类型自动生成标准 ONVIF `tt:Wiper|On`（雨刷）、`tt:Defog|On`（除雾）、`tt:WideDynamicRange|ON`（WDR）、`GotoPreset:1` 指令载荷（默认 `dryRun` 安全锁）。
4. **物理无图双模自由画布大屏 + 11 帧连续取证复核**：`:3147` 大屏支持磁吸网格/自由拖拽、字号缩放与一键纯净全屏；`/review` 复核台支持鼠标拖拽缩放、前后 11 帧连播与防篡改审计留痕。

---

## 训练集与模型训练/蒸馏全流程

> 完整数据集许可清单、零泄漏防污染划分、损失函数与全部评测复现命令见 [**《训练集与模型训练/蒸馏/量化说明》**](docs/TRAINING.md) ｜ [**在线交互式 `#01–#10` 训练流程与数据可视化页 ↗**](https://37chengshan.github.io/saig-police-vision-suite/#training-explorer)

| 模型 / 模块 | 训练数据集（100% 公开合法非监控） | 训练 / 蒸馏 / 量化方法（云端 NVIDIA L4） | 随仓开源训练/评测脚本 |
| :--- | :--- | :--- | :--- |
| **通用高精检测** (`#01/#02/#03/#05/#08`) | MS-COCO 2017 · Supervisely · 街景 | 端到端 Transformer `D-FINE-XL (240 MB FP16)`，无 NMS 密集人群防漏框；无 GPU 自动回退内置 ONNX | [`train_dfine_m.py`](services/02-traffic-speed/training/train_dfine_m.py) |
| **`#01` 密度网络 `LiteCrowdFPN`** | JHU-CROWD++（文件名+SHA-256 严格剔除 30 张留出盲测） | `MobileNetV3-Large FPN`，密度 MSE + Patch L1 + 相对计数 L1 复合损失，FP16 导出仅 **6.80 MB**（压缩 12×） | [`train.py`](services/01-crowd-flow/train.py) · [`eval.py`](services/01-crowd-flow/eval.py) |
| **`#03` 跌倒 12 关节姿态** | UR Fall (70 组) · CAUCAFall | 物理舍弃 COCO `0..4` 面部点，仅以 `5..16` 躯干四肢倾角+重心下落曲线判别，UR Fall 召回 **96.67%** | [`eval_fall_03.py`](services/03-fall-detection/eval_fall_03.py) |
| **`#04` 冲突 3D 时空网 `S3D`** | AIRTLab (27 未见场景隔离) + 420 张街景/市场硬负样本 | Kinetics-400 预训练 3D 可分离卷积微调，FP16 仅 **15.91 MB**（教师 1/8），未见场景 **0.00% 误报** | [`eval_conflict_04.py`](services/04-fight-detection/eval_conflict_04.py) |
| **`#06` 管制刀具两阶段级联** | SOHAS (1,058 正例) + COCO 刀具 + 261 长条硬负样本 | `D-FINE-Nano (7.34 MB)` 微调 6 Epochs + `MobileNetV3-Small (2.99 MB)` 1.65× 上下文复核压制雨伞/球棒误报 | [`train_06_nano_v2_bundle.py`](services/06-knife-detection/training/train_06_nano_v2_bundle.py) |
| **`#09` 语图双塔知识蒸馏** | MS-COCO train2017 无头脸裁片 + 18,000 条中英文衣物描述 | 主战 `Chinese-CLIP ViT-B/16 (359 MB)`；离线兜底以 `SigLIP2-Base` 蒸馏至 **13.64 MB** 双塔（检索 2.02 ms） | [`train_tiny_siglip_student.py`](services/09-visual-search/train_tiny_siglip_student.py) |

---

## 多形态边缘设备一键部署

> 完整边缘算力对比、瑞芯微 RKNN 量化转换与完全断网（Air-Gapped）U 盘交付步骤见 [**《多形态边缘设备部署手册》**](docs/EDGE_DEPLOYMENT.md)

| 目标边缘硬件 | 推荐模型档位 | 实测 / 估算单帧耗时 | 一键部署命令 |
| :--- | :--- | :---: | :--- |
| **Apple Silicon (M1–M4)** | `D-FINE-XL 240MB (MPS FP16)` + `Chinese-CLIP 359MB` | **133–310 ms** | `bash scripts/setup-and-run.sh` |
| **NVIDIA Jetson Orin Nano / NX** | `D-FINE-XL 240MB (CUDA FP16)` + `Chinese-CLIP 359MB` | **45–110 ms** | `bash scripts/edge/deploy-jetson.sh` |
| **国产瑞芯微 RK3588 / RK3568 NPU** | `rknn_convert.py` W8A8 `.rknn` + 内置 ≤20 MB 轻量档 | **25–85 ms (NPU)** | `bash scripts/edge/deploy-rk3588.sh` *(转换加 `--convert`)* |
| **Intel x86 无独显工控机** | OpenVINO / ONNX Runtime AVX2 多核 + 内置轻量档 | **85–220 ms** | `bash scripts/edge/deploy-x86-openvino.sh` |
| **树莓派 5 / 鲲鹏 ARM64 低功耗盒** | 纯 CPU 极简档（限 2 线程防 OOM，总权重 ~115 MB） | **150–450 ms** | `bash scripts/edge/deploy-arm-sbc.sh` |
| **Windows 11 派出所值班台** | CUDA 自动启 240 MB 档 / 无独显自动降级轻量档 | **40–260 ms** | `powershell -File scripts/edge/deploy-windows.ps1` |

---

## 快速安装与区域 Demo 部署

完整部署方案（含 RTSP/ONVIF 真实摄像机接入、局域网双网口无图隔离与 Docker 编排）请参阅 [**《区域 Demo 与私有化部署手册》**](docs/DEPLOYMENT.md)。

### 3 步极速运行（Mac Apple Silicon / Linux CUDA / 纯 CPU 均支持）

```bash
# 1. 克隆总仓库
git clone https://github.com/37chengshan/saig-police-vision-suite.git
cd saig-police-vision-suite

# 2. 安装 Python 推理基础依赖
pip install torch torchvision transformers safetensors opencv-python pillow flask fastapi uvicorn onnxruntime httpx

# 3. 自动拉取 240MB D-FINE-XL + 359MB Chinese-CLIP 权重（SHA-256 校验）并一键启动全套服务
bash scripts/setup-and-run.sh
```

> **纯 CPU 无独显评审机极速模式**（跳过 240MB/359MB 大权重下载，直接用随库内置的 ≤20 MB 轻量权重开箱运行）：
> ```bash
> bash scripts/setup-and-run.sh --tiny
> ```

启动成功后打开浏览器：
- **生产级总控台（#01–#10 全功能）**：`http://127.0.0.1:3000/`
- **物理无图公共大屏编辑器**：`http://127.0.0.1:3147/`
- **纯净全屏投屏模式**：`http://127.0.0.1:3147/?kiosk=1`
- **一键停止全部服务**：`bash scripts/stop-all.sh`

### 模型权重说明（Release 托管 + 内置兜底）
- 所有 ≤20 MB 专用/兜底权重已直接包含在 `services/*/models/` 中；
- 超过 GitHub 单文件 100 MB 限制的两份高精度主战权重托管在 GitHub Release [**`v2.0-models`**](https://github.com/37chengshan/saig-police-vision-suite/releases/tag/v2.0-models)（支持免费直连与 `scripts/download-models.sh` 自动 SHA-256 校验）：
  - `dfine-xl-fp16-240mb.tar.gz`（解压 239.96 MB，赋能 `#01/#02/#03/#05/#08`）
  - `chinese-clip-vit-b16-fp16-359mb.tar.gz`（解压 359.55 MB，赋能 `#09`）
- 详见 [`models/README.md`](models/README.md) 与 [`models/MANIFEST.json`](models/MANIFEST.json)。

---

## 仓库目录总览

```text
saig-police-vision-suite/
├── README.md                           # 评委总导览（架构图、效果图、#01–#10 索引与快装指南）
├── docker-compose.yml                  # Docker 私有化容器编排配置
├── LICENSE                             # Apache-2.0 与第三方模型/数据集开源声明
├── scripts/
│   ├── download-models.sh              # 一键拉取 GitHub Release 高精度模型权重并校验 SHA-256
│   ├── setup-and-run.sh                # 一键构建前端/Rust 中枢并拉起全套 10 路离线服务
│   ├── stop-all.sh                     # 一键优雅停止本地全部端口服务
│   └── edge/                           # 5 大边缘设备一键部署脚本（Jetson/RK3588/OpenVINO/ARM64/Windows）
├── docs/
│   ├── index.html                      # GitHub Pages 首页：动态交互数据可视化与 #01–#10 训练全图谱（零外部依赖）
│   ├── architecture.html               # GitHub Pages 交互式高清系统架构图（9/9 showcase 验收）
│   ├── architecture.json               # Archify 架构图源码规范
│   ├── assets/architecture.{png,svg}   # 高清静态与矢量架构图
│   ├── DEPLOYMENT.md                   # 区域 Demo 与内网双端口隔离部署手册
│   ├── EDGE_DEPLOYMENT.md              # 多形态边缘设备与国产 RK3588/断网交付指南
│   ├── TRAINING.md                     # 公开训练集、零泄漏划分与训练/蒸馏/量化全流程
│   ├── RUST_VMS.md                     # Rust 核心中枢深度解析与工程加分项说明
│   ├── screenshots/                    # 10 张 1440×900 真实运行高清产品效果图
│   └── reports/                        # #01–#10 共 10 份独立技术实现与评测报告
├── core/
│   ├── vms-rust/                       # Rust Axum 高性能核心中枢（反代、SQLite WAL、双端口隔离）
│   ├── web-v2/                         # React + TypeScript 生产级总控台前端 (:3000)
│   └── bigscreen-v2/                   # React 双模自由画布物理无图公共大屏 (:3147)
├── services/
│   ├── 01-crowd-flow/                  # #01 大客流风险识别与预警
│   ├── 02-traffic-speed/               # #02 车流统计与禁行区穿行测速
│   ├── 03-fall-detection/              # #03 有人晕倒与跌倒守护
│   ├── 04-fight-detection/             # #04 打架斗殴（激烈肢体冲突）
│   ├── 05-crowd-gathering/             # #05 异常聚集与驻留聚簇识别
│   ├── 06-knife-detection/             # #06 管制刀具类物品识别
│   ├── 07-cross-camera-track/          # #07 跨摄像头无头脸外观轨迹溯源
│   ├── 08-mask-parcel/                 # #08 全脸遮挡物与超大件限时提示
│   ├── 09-visual-search/               # #09 语图快搜（一句话查抓拍图片）
│   └── 10-alert-review-board/          # #10 独立预警复核看板兼容包
└── models/
    ├── README.md                       # 模型矩阵与硬件自适应降级说明
    └── MANIFEST.json                   # 模型文件、SHA-256 与 Release 清单
```

---

## 合规红线与安全隔离

1. **零人脸与身份采集**：全栈 10 项功能均不做人脸识别、不做身份比对、不输出真实姓名/证件号/手机号等 PII；`#03` 物理舍弃 COCO `0..4` 面部关键点，`#07` 物理遮除头颈区 32% 像素，`#09` 双层拦截身份敏感检索词。
2. **100% 本地离线推理**：强制 `HF_HUB_OFFLINE=1` 与 `TRANSFORMERS_OFFLINE=1`，零第三方云端视觉 API 调用、零外网数据回传，全部前端静态资源与武汉江岸区离线地图瓦片随包运行。
3. **强制人工复核与物理无图大屏**：所有 AI 识别结果默认标为「待复核提示」，须由值班民警经前后 11 帧核实后手动确认或排除；公共大屏 `:3147` 物理断开视频与抓拍图片流。
4. **合法公开测试集**：所有演示与评测均使用 CC-BY / MIT / Apache-2.0 / Academic Open 公开非监控数据集，零真实公安监控画面。
