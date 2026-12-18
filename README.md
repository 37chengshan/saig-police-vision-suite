<div align="center">

# 江岸街区公安视觉安防总平台（SAIG #01–#10）

**一套 100% 本地离线、物理无图隔离、单模型 ≤ 400 MB 的全栈街区视觉安防底座**  
Rust VMS 核心中枢 · 生产级主控台（`:3000`）· 双模自由画布无图大屏（`:3147`）· 9+1 实景视觉引擎全覆盖

[![SAIG Orders](https://img.shields.io/badge/SAIG_覆盖-%2301%E2%80%93%2310_全部10单-1F4FA3?style=flat-square)](#评委导览总目录0110-实现与独立报告)
[![Offline](https://img.shields.io/badge/运行模式-100%25_本地离线_零云端-0F766E?style=flat-square)](docs/DEPLOYMENT.md)
[![Models](https://img.shields.io/badge/主战模型-D--FINE--XL_240MB_%2B_CLIP_359MB-6D28D9?style=flat-square)](models/README.md)
[![Privacy](https://img.shields.io/badge/合规红线-零人脸_·_零抓拍大屏_·_强制人工复核-B91C1C?style=flat-square)](#合规红线与安全隔离)
[![License](https://img.shields.io/badge/License-Apache_2.0-475569?style=flat-square)](LICENSE)

[快速安装与部署](#快速安装与区域-demo-部署) · [系统总架构图](#系统总架构图) · [产品实景效果图](#产品实景效果图画廊) · [#01–#10 独立报告](#评委导览总目录0110-实现与独立报告) · [模型权重清单](models/README.md)

</div>

---

## 核心特色

- **一底座全覆盖 SAIG 公安 `#01`–`#10` 全部 10 项需求**：统一由高性能 Rust Axum 中枢（`core/vms-rust`）调度 9 路离线视觉算法服务与 `#10` 预警复核闭环，支持**单模型精测**与**多模型融合并发**、**单路模型热卸载/热加载**（Claude Context 风格内存与 CPU 实时透明监控）以及**全算法阈值滑块即时生效**。
- **高精度 240–359 MB 离线模型矩阵 + ≤20 MB 纯 CPU 自动兜底**：`#01 大客流`、`#02 车流测速`、`#03 跌倒守护`、`#05 异常聚集`、`#08 遮面大件` 全面升级为 **240 MB `D-FINE-XL (HGNetv2-XLarge, FP16)`**（Apple Silicon MPS / NVIDIA CUDA 加速，实测 **133–310 ms/帧**），密集边缘行人与远景小目标召回率翻倍；无 GPU 宿主机自动无缝降级至随库内置的 ≤20 MB ONNX 轻量档，永不断服。
- **物理无图公共投屏「双模自由画布编辑器」（`:3147`）**：端口与路由物理断开，零视频流、零抓拍图、零人工消警按钮。基于 `react-grid-layout` + `react-moveable` 实现「24 列磁吸网格」与「1px 自由画布 + 智能对齐线」零跳动切换，内置 123 张武汉江岸区黎黄陂路真实离线地图瓦片，支持手动落点锁定、翻页钟实时态势与快捷键 `P` 一键纯净全屏投屏。
- **全链路隐私与合规红线零越界**：零人脸识别、零身份比对、零云端接口外传、零真实涉密监控素材；`#07` 跨镜追踪物理涂黑头颈部 32% 像素，`#08` 强制默认关闭限时生效，全部告警均携带前后 11 帧交人工复核留痕。

---

## 系统总架构图

> 下图由本机 [`archify`](docs/architecture.json) 按 `showcase` 标准生成并通过 9/9 项自动化版面验证（0 报错、0 警告）。点击下载或本地打开 [**交互式可缩放架构图 `docs/architecture.html`**](docs/architecture.html)（支持浅/深色切换、3 路引导视角与路径高亮）。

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
│   └── stop-all.sh                     # 一键优雅停止本地全部端口服务
├── docs/
│   ├── architecture.html               # Archify 交互式高清系统架构图（9/9 showcase 验收）
│   ├── architecture.json               # Archify 架构图源码规范
│   ├── assets/architecture.{png,svg}   # 高清静态与矢量架构图
│   ├── DEPLOYMENT.md                   # 区域 Demo 与内网隔离部署手册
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
