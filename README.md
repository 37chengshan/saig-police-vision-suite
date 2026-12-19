# 平安街区 · 十项视觉应用

从客流统计到预警复核，十项应用可以分别在本地演示，也可以接入同一个看板。点击下表的项目名称，查看题目要求、实现方法、验收指标、模型许可、数据来源和五张关键截图。

[下载整套程序源码](https://github.com/37chengshan/saig-police-vision-suite/archive/refs/heads/main.zip) · [硬件与启动方法](docs/DEPLOYMENT.md) · [项目总览](one-pager.md) · [训练与评测图表](https://37chengshan.github.io/saig-police-vision-suite/) · [数据集](docs/DATASETS.md) · [系统架构](https://37chengshan.github.io/saig-police-vision-suite/architecture.html)

## 现场演示

单项建议 4 核 CPU、8 GB 内存、10 GB 可用磁盘。轻量模式无需独显。#10 看板可独立运行，建议双核 CPU、4 GB 内存。首次安装需联网，现场可用已准备好的本地程序和公开图片。网页图表只展示结果，不是识别程序。

| 项目 | 现场可以看什么 | 说明与程序 |
|---|---|---|
| [01 大客流风险识别与预警](services/01-crowd-flow/DELIVERY.md) | 换三张已知人数图片，核对计数、热力图并调整阈值 | [自测报告](docs/reports/01-crowd-flow.md) · [独立程序](https://github.com/37chengshan/saig-01-crowd-flow-alert) |
| [02 车流统计与机动车、非机动车穿行识别](services/02-traffic-speed/DELIVERY.md) | 切换车型，划定禁行区，核对穿行记录 | [自测报告](docs/reports/02-traffic-speed.md) · [独立程序](https://github.com/37chengshan/saig-02-traffic-flow-alert) |
| [03 有人晕倒、跌倒识别](services/03-fall-detection/DELIVERY.md) | 比较倒地和蹲坐序列，查看时间与点位 | [自测报告](docs/reports/03-fall-detection.md) · [独立程序](https://github.com/37chengshan/saig-03-fall-detection) |
| [04 打架斗殴（激烈肢体冲突）识别](services/04-fight-detection/DELIVERY.md) | 对比冲突和日常互动，检查前后各五帧 | [自测报告](docs/reports/04-fight-detection.md) · [独立程序](https://github.com/37chengshan/saig-04-fight-detection) |
| [05 异常聚集识别](services/05-crowd-gathering/DELIVERY.md) | 对比突增与围聚，开启白名单再试 | [自测报告](docs/reports/05-crowd-gathering.md) · [独立程序](https://github.com/37chengshan/saig-05-crowd-gathering-alert) |
| [06 管制刀具类物品识别](services/06-knife-detection/DELIVERY.md) | 换道具刀和雨伞，检查置信度与局部放大 | [自测报告](docs/reports/06-knife-detection.md) · [独立程序](https://github.com/37chengshan/saig-06-knife-detection) |
| [07 人与物图片轨迹溯源（跨摄像头）](services/07-cross-camera-track/DELIVERY.md) | 换物品图，按点位和时间检查轨迹 | [自测报告](docs/reports/07-cross-camera-track.md) · [独立程序](https://github.com/37chengshan/saig-07-cross-camera-trace) |
| [08 特殊装束与遮面提示](services/08-mask-parcel/DELIVERY.md) | 确认默认关闭，设置时段后对照面具、行李和日常衣着 | [自测报告](docs/reports/08-mask-parcel.md) · [独立程序](https://github.com/37chengshan/saig-08-mask-parcel-alert) |
| [09 用一句话查抓拍图片](services/09-visual-search/DELIVERY.md) | 更换中文描述，查看前五候选并导出图片 | [自测报告](docs/reports/09-visual-search.md) · [独立程序](https://github.com/37chengshan/saig-09-text-image-search) |
| [10 统一预警看板与人工复核闭环](services/10-alert-review-board/DELIVERY.md) | 使用模拟提示，核对地图、列表、截图，复核后查看日报 | [自测报告](docs/reports/10-alert-review-board.md) · [独立程序](https://github.com/37chengshan/saig-10-alert-review-board) |

每项演示 5 分钟，可现场换图。涉及持续时间和轨迹时使用连续图片。只使用公开授权、生成或经同意自拍的素材，不使用真实监控；不识别身份，所有提示由人复核。

## 多人同时访问

多人可以同时查看同一套平台，但摄像头配置、模型绑定、预警复核记录和已保存的大屏布局由大家共享。演示时建议由一人调整配置，其他人按点位分工复核；若提示版本冲突，请刷新后核对最新处理结果再操作。

## 怎样看自测结果

- #01 的 30 张图片曾用于挑选模型，其中 11 张误差不超过 10%。现场换图另测。
- #06 交付的是 Nano 两阶段程序。图表中的 XL 只展示训练实验，不计入交付成绩。
- #09 高精档在 20 条中文描述中有 19 条在前五项命中；轻量档为 11 条。请先确认演示所用档位。

## 作品截图

以下全部为本机真实运行状态下通过浏览器在 `1440×900` 分辨率实时截取的界面实拍图：

### 1. 平台总览与模型管理（支持单路模型实时卸载/加载）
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

## 画面异常与人工复核

- **分开显示设备问题与安全提示。** 画面起雾、过暗或被遮挡时，值班人员可以先排查镜头。
- **对照前后画面复核。** 跌倒和冲突提示可回看连续图片，避免只凭一个瞬间作判断。
- **公共大屏不展示抓拍。** 值班席查看证据，公共屏只展示人数、趋势和汇总。

<details>
<summary>查看技术细节、训练方法与部署参考</summary>

## 平台架构

> 完整架构解析与后续演进路线见 [**《Rust 核心中枢与运行原理》**](docs/RUST_VMS.md)

### 1. Rust 生产级核心网关（[`core/vms-rust/`](core/vms-rust/)）
- **单二进制零依赖 & 7/7 自动化测试全过**：基于 `Rust 2021 + Tokio + Axum 0.8 + rusqlite (bundled)` 编译，无需安装外部数据库或运行时；`cargo test` 全量通过 **7/7 测试**（含 **64 路摄像头并发零积压压测**、物理无图大屏隔离、复核乐观锁、生产模式禁止演示源及 50 ms 动态批处理，见 [`tests/integration_tests.rs`](core/vms-rust/tests/integration_tests.rs)）。
- **零拷贝帧管线与 `< 0.05 ms` 字节级隐私剥离**：使用 `bytes::Bytes` + `ArcSwap` + `DashMap` 无锁分发多路流；[`strip_jpeg_exif()`](core/vms-rust/src/ingest.rs#L20-L73) 直接解析 JPEG 段跳过 `0xFFE1 APP1`，在不重编码、零画质损失前提下彻底剥离 GPS/设备 EXIF。
- **高可用拉流、50 ms 动态微批处理与物理无图双端口硬隔离**：内置增量 MJPEG 拆包器、`[1, 2, 4, 8, 15]s` 指数退避重连及 [`DynamicFrameBatcher`](core/vms-rust/src/batcher.rs)（按 `service_id` 在 50 ms 窗口内聚合多路并发帧，已通过 `cargo test` 验证）；每 8 秒全并发探活 9 路引擎；物理隔离 `:3000`（主控台）与 `:3147`（无图大屏）。

### 2. 点位管理与画面处理
1. **多点位管理 + 单点位独立算法开关**：支持随时接入新的 RTSP/ONVIF 摄像机并在真实街区地图上手动落点锁定；每路点位可独立勾选启停 9 项算法、独立配置告警阈值。
2. **多模型融合并发 + 单路模型热卸载/热加载**：同一摄像头画面可一键切换「单模型精测」或「多模型融合并发」同时跑多路检测；总控台与侧栏内置 模型管理面板，可随时卸载/重新加载任意单路模型释放显存/内存，并与摄像头能力列表实时联动。
3. **8 维全天候光学/极端天气自检 + 实时自愈增强 + ONVIF 硬件联动（[`camera_health.py`](services/01-crowd-flow/camera_health.py)）**：**0 MB 额外权重、CPU 仅 ~3–6 ms/帧**，已全部实装并通过 [`scripts/test-weather-health.py`](scripts/test-weather-health.py) 验证：
   - **8 类工况全识别**：**大雾/团雾（暗通道先验 DCP）**、**暴雨雨幕（雨丝方向各向异性）**、**夜间车灯强眩光（`p99–p05` 反差）**、**雨滴水渍**、**镜头半/全遮挡**、**模糊脏污**、**暗光/过曝**、**画面冻结**，独立归类为「设备维护」告警不污染治安台账；
   - **实时软件自愈预处理**：内置暗通道去雾（实测浓雾对比度 `14.3 → 51.6`）、自适应低光提亮（`1.45 ms` 均亮 `19.4 → 104.7`）与强眩光软膝抑制；
   - **ONVIF 球机硬件自愈联动**：按异常类型自动生成标准 ONVIF `tt:Wiper|On`（雨刷）、`tt:Defog|On`（除雾）、`tt:WideDynamicRange|ON`（WDR）、`GotoPreset:1` 指令载荷（默认 `dryRun` 安全锁）。
4. **物理无图双模自由画布大屏 + 11 帧连续取证复核**：`:3147` 大屏支持磁吸网格/自由拖拽、字号缩放与一键纯净全屏；`/review` 复核台支持鼠标拖拽缩放、前后 11 帧连播与防篡改审计留痕。

---

## 训练集与模型训练/蒸馏全流程

> 各项数据来源、选模与测试划分、损失函数及复现命令见 [**《训练集与模型训练/蒸馏/量化说明》**](docs/TRAINING.md) ｜ [**《数据集原链与 GitHub Release 测试集压缩包下载清单》**](docs/DATASETS.md) ｜ [**在线交互式 `#01–#10` 训练流程与数据可视化页 ↗**](https://37chengshan.github.io/saig-police-vision-suite/#mod-01)

| 模型 / 模块 | 训练数据集（100% 公开合法非监控） | 训练 / 蒸馏 / 量化方法（云端 NVIDIA L4） | 随仓开源训练/评测脚本 |
| :--- | :--- | :--- | :--- |
| **通用高精检测** (`#01/#02/#03/#05/#08`) | MS-COCO 2017 · Supervisely · 街景 | 端到端 Transformer `D-FINE-XL (240 MB FP16)`，无 NMS 密集人群防漏框；无 GPU 自动回退内置 ONNX | [`train_dfine_m.py`](services/02-traffic-speed/training/train_dfine_m.py) |
| **`#01` 密度网络 `LiteCrowdFPN`** | JHU-CROWD++（30 张图不参与梯度训练，用于选模和回归） | `MobileNetV3-Large FPN`，密度 MSE + Patch L1 + 相对计数 L1 复合损失，FP16 导出仅 **6.80 MB**（压缩 12×） | [`train.py`](services/01-crowd-flow/train.py) · [`eval.py`](services/01-crowd-flow/eval.py) |
| **`#03` 跌倒 12 关节姿态** | UR Fall (70 组) · CAUCAFall | 物理舍弃 COCO `0..4` 面部点，仅以 `5..16` 躯干四肢倾角+重心下落曲线判别，UR Fall 召回 **96.67%** | [`eval_fall_03.py`](services/03-fall-detection/eval_fall_03.py) |
| **`#04` 冲突 3D 时空网 `S3D`** | AIRTLab (27 未见场景隔离) + 420 张街景/市场硬负样本 | Kinetics-400 预训练 3D 可分离卷积微调，FP16 仅 **15.91 MB**（教师 1/8），未见场景 **0.00% 误报** | [`eval_conflict_04.py`](services/04-fight-detection/eval_conflict_04.py) |
| **`#06` 管制刀具两阶段级联** | SOHAS (1,058 个样本) + COCO 刀具 + 261 长条硬负样本 | `D-FINE-Nano (7.34 MB)` 微调 6 Epochs + `MobileNetV3-Small (2.99 MB)` 1.65× 上下文复核压制雨伞/球棒误报 | [`train_06_nano_v2_bundle.py`](services/06-knife-detection/training/train_06_nano_v2_bundle.py) |
| **`#09` 语图双塔知识蒸馏** | MS-COCO train2017 无头脸裁片 + 18,000 条中英文衣物描述 | 高精 `Chinese-CLIP ViT-B/16 (359 MB)`；离线兜底以 `SigLIP2-Base` 蒸馏至 **13.64 MB** 双塔（检索 2.02 ms） | [`train_tiny_siglip_student.py`](services/09-visual-search/train_tiny_siglip_student.py) |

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

先按 [部署手册](docs/DEPLOYMENT.md) 准备 Python 3.12、Node.js 24 和依赖。可逐单运行，也可安装 Rust 后从根目录执行 `bash start.sh --tiny`。主控台 3000、复核看板 3047、无图大屏 3147。提供源码和启动脚本，非预构建 Docker 镜像。

### 模型权重说明（Release 托管 + 内置兜底）
- 所有 ≤20 MB 专用/兜底权重已直接包含在 `services/*/models/` 中；
- 超过 GitHub 单文件 100 MB 限制的两份高精度高精权重托管在 GitHub Release [**`v2.0-models`**](https://github.com/37chengshan/saig-police-vision-suite/releases/tag/v2.0-models)（支持免费直连与 `scripts/download-models.sh` 自动 SHA-256 校验）：
  - `dfine-xl-fp16-240mb.tar.gz`（解压 239.96 MB，赋能 `#01/#02/#03/#05/#08`）
  - `chinese-clip-vit-b16-fp16-359mb.tar.gz`（解压 359.55 MiB，赋能 `#09`）
- 详见 [`models/README.md`](models/README.md) 与 [`models/MANIFEST.json`](models/MANIFEST.json)。

---

## 仓库目录总览

```text
saig-police-vision-suite/
├── README.md                           # 项目总览（架构图、效果图、#01–#10 索引与快装指南）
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
│   ├── DATASETS.md                     # 公开数据集原链、评测口径及分卷状态
│   ├── EDGE_DEPLOYMENT.md              # 多形态边缘设备与国产 RK3588/断网交付指南
│   ├── TRAINING.md                     # 公开训练集、零泄漏划分与训练/蒸馏/量化全流程
│   ├── RUST_VMS.md                     # Rust 核心中枢深度解析与运行原理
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

1. **零人脸与身份采集**：全栈 10 项功能均不做人脸识别、不做身份比对、不输出真实姓名/证件号/手机号等 PII；`#03` 物理舍弃 COCO `0..4` 面部关键点，`#07` 仅比较物品或去头衣物裁片，`#09` 双层拦截身份敏感检索词。
2. **本地推理**：强制 `HF_HUB_OFFLINE=1` 与 `TRANSFORMERS_OFFLINE=1`，零第三方云端视觉 API 调用、零外网数据回传，全部前端静态资源与武汉江岸区离线地图瓦片随包运行。
3. **强制人工复核与物理无图大屏**：所有 AI 识别结果默认标为「待复核提示」，须由值班民警经前后 11 帧核实后手动确认或排除；公共大屏 `:3147` 物理断开视频与抓拍图片流。
4. **合法公开测试集**：所有演示与评测均使用 CC-BY / MIT / Apache-2.0 / Academic Open 公开非监控数据集，零真实公安监控画面。

</details>
