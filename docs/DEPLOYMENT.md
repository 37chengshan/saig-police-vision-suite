# 区域 Demo 与私有化生产部署手册

> 所属总平台：[江岸街区公安视觉安防总平台（SAIG #01–#10）](../README.md)

本手册涵盖**本机快速 Demo 演示、街区派出所内网私有化部署、双网口物理无图投屏隔离以及 Docker 容器化编排**四种落地形态，全程 100% 离线、零外网依赖。

---

## 一、硬件环境与推荐档位

| 部署形态 | 推荐配置 | 模型运行档位 | 单帧实测耗时 | 适用场景 |
| :--- | :--- | :--- | :---: | :--- |
| **Apple Silicon 工作站（推荐演示）** | Mac M1/M2/M3/M4 · ≥16 GB 统一内存 | **240 MB `D-FINE-XL` FP16 (MPS)** + 359 MB Chinese-CLIP | `134–310 ms` | 比赛现场演示、移动指挥车、派出所单机 |
| **Linux GPU 服务器（生产推荐）** | NVIDIA L4 / RTX 4060+ (≥8 GB 显存) · 32 GB RAM | **240 MB `D-FINE-XL` FP16 (CUDA)** + 359 MB Chinese-CLIP | `35–90 ms` | 8–32 路实时街区监控流并发接入 |
| **纯 CPU 轻量边缘盒（兜底）** | 4 核 x86/ARM CPU · 8 GB RAM（无独显） | 自动回退随库内置 ≤20 MB ONNX/FP16 权重 (`USE_TINY_ONNX=1`) | `85–440 ms` | 断网低功耗点位盒、无 GPU 评审机 |

---

## 二、快速安装与区域 Demo 一键起服（3 分钟落地）

### 1. 基础环境要求
- **Python 3.12**（`torch`, `torchvision`, `transformers`, `opencv-python`, `pillow`, `safetensors`, `flask`, `fastapi`, `uvicorn`, `onnxruntime`）
- **Node.js 22+ / 24+**（构建 `web-v2`、`bigscreen-v2` 与运行 `#02`/`#10` Node 服务）
- **Rust 1.80+**（编译高性能中枢 `core/vms-rust`）

### 2. 一键拉取高精度模型并启动全部服务
```bash
git clone https://github.com/37chengshan/saig-police-vision-suite.git
cd saig-police-vision-suite

# 安装 Python 公共推理依赖
pip install torch torchvision transformers safetensors opencv-python pillow flask fastapi uvicorn onnxruntime httpx

# 拉取 240MB D-FINE-XL + 359MB Chinese-CLIP（带 SHA-256 校验）并一键启动全套 10 路 + 双端界面
bash scripts/setup-and-run.sh
```

> 若评审机器无独显或带宽受限，可直接运行纯 CPU 超轻模式（免下载大权重，开箱即用）：
> ```bash
> bash scripts/setup-and-run.sh --tiny
> ```

### 3. 启动后核心访问入口与端口规划

| 服务 / 页面 | 监听端口 | 访问地址 | 职责说明 |
| :--- | :---: | :--- | :--- |
| **生产级总控台（主入口）** | `3000` | `http://127.0.0.1:3000/` | 平台总览、7 路摄像头实景直推、人工复核台、跨镜轨迹、语图快搜、算力模型启停 |
| **物理无图公共大屏（编辑器）** | `3147` | `http://127.0.0.1:3147/` | 磁吸网格 / 自由画布双模拖拽、实时江岸区离线地图、翻页钟客流态势（零抓拍图） |
| **物理无图纯净投屏模式** | `3147` | `http://127.0.0.1:3147/?kiosk=1` | 隐藏全部工具栏与边框，16:9 等比铺满指挥厅大屏 |
| `#01` 大客流引擎 | `3171` | `127.0.0.1:3171/health` | `D-FINE-XL` + `LiteCrowdFPN` 区域人数、热力图与 10 分钟预测 |
| `#02` 车流测速引擎 | `3048` | `127.0.0.1:3048/api/health` | `D-FINE-XL` 6 类人车识别、禁行区占道与透视测速 |
| `#03` 跌倒守护引擎 | `4303` | `127.0.0.1:4303/api/health` | `D-FINE-XL` + 12 关节纯躯干 `RTMPose` 倒地判别 |
| `#04` 激烈冲突引擎 | `4304` | `127.0.0.1:4304/api/health` | `S3D` 3D 时空动作网络 + 前后 11 帧取证 |
| `#05` 异常聚集引擎 | `3175` | `127.0.0.1:3175/health` | `D-FINE-XL` 透视聚簇、快步过滤与白名单时段 |
| `#06` 管制刀具引擎 | `3046` | `127.0.0.1:3046/api/health` | `D-FINE-Nano` + `MV3` 级联检出 + 2.2× 放大镜 |
| `#07` 跨镜轨迹引擎 | `3177` | `127.0.0.1:3177/health` | 物理裁除头脸 `ShuffleNetV2` 外观 ReID 轨迹串并 |
| `#08` 遮面大件引擎 | `4308` | `127.0.0.1:4308/api/health` | 默认关闭限时提示 + 同帧 1.7m 人体标尺箱包分级 |
| `#09` 语图快搜引擎 | `3146` | `127.0.0.1:3146/api/health` | `Chinese-CLIP ViT-B/16` 离线中文语义搜图 |

---

## 三、区域 Demo 真实摄像头 RTSP / ONVIF 接入方案

1. 打开主控台 `http://127.0.0.1:3000/cameras` 点击「接入新点位」；
2. 填入局域网海康/大华/宇视摄像机标准流地址（例：`rtsp://admin:pass@192.168.10.21:554/Streaming/Channels/101`），或在「跨镜与大屏地图」中手动拖动落位并锁定该点位经纬度；
3. 在摄像头详情页「本路开启的 AI 算法」折叠栏中，勾选该点位需启用的能力（如路口开启 `#01 大客流 + #02 车流测速`，广场开启 `#05 异常聚集 + #03 跌倒守护`），或切换「**多模型融合并发**」同时运行多路推理；
4. 所有超阈值警报自动入队 `/review` 人工复核台并保留前后 11 帧证据，值班人员确认/误报留痕后方可结案。

---

## 四、内网双端口物理无图隔离部署（生产合规方案）

指挥中心大厅通常面向来访人员或非涉密岗，须严防人员/车辆实景抓拍外泄：

- **业务内网网卡（仅值班席可达）**：暴露 `:3000` 主控台，包含视频流、抓拍证据与人工复核写接口；
- **公共大屏隔离端口（只读脱敏）**：独立监听器 `:3147` 仅开放 3 个无图接口：
  - `GET /api/bigscreen/snapshot`（仅返回各点位客流数字、状态灯与脱敏告警统计）
  - `GET /api/bigscreen/events`（SSE 脱敏事件流，物理剔除 `jpeg / evidence / assetId` 字段）
  - `GET / PUT /api/bigscreen/layouts`（仅读写自由画布布局 JSON）
- 前端 `bigscreen-v2` 离线内置 123 张武汉江岸区黎黄陂路街区瓦片并通过 Canvas 渲染，**全站 DOM 零 `<video>`、零抓拍 `<img>`、零消警操作按钮**，满足公安公共投屏硬隔离要求。

---

## 五、Docker Compose 容器化部署

```bash
# 1. 先拉取高精度模型到 ./models/
bash scripts/download-models.sh

# 2. 启动容器编排（Rust VMS 中枢 + 前端 + 核心 AI 引擎）
docker compose up -d --build
```

详见根目录 [`docker-compose.yml`](../docker-compose.yml)。
