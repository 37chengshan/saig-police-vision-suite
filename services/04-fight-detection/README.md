# 街区安盾 · 激烈肢体冲突独立识别台

**[项目说明](DELIVERY.md)** · [五张关键截图](docs/screenshots/) · [训练与评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-04)

把疑似冲突发生前后的图片放在一起，帮助值班人员分辨冲突与拥抱、打闹。

展示运动热力图与强度波形，可在证据序列逐帧核对峰值。

<details>
<summary>查看安装步骤、模型说明与详细测试</summary>


一句话说明：完全独立的本地离线肢体冲突识别产品，内置 2 段公开演示视频（AIRTLab 冲突实景 + 日常非冲突互动），支持 `<video>` 边播放边实时滑动窗 S3D 推理、叠加检测框与运动热力图、时间轴标点与自动留存 11 帧（-5..+5）证据链，保留视频上传与摄像头接入，「推送联合看板」仅为可选按钮。

### 内置公开演示视频与许可证（零真实监控画面）
| 演示视频 | 路径 | 公开数据来源 | 许可证 |
| --- | --- | --- | --- |
| 冲突演示 | `demos/conflict_demo.mp4` | AIRTLab Violent Flows Dataset (`violent`) | MIT / Academic Open |
| 日常互动 | `demos/normal_demo.mp4` | AIRTLab Violent Flows Dataset (`non-violent`) | MIT / Academic Open |

![空白实时工作台与北京时间跳动](docs/screenshots/01-空白工作台-零预置假记录-1440.png)
![真实视频离线推理与检测框热力图](docs/screenshots/02-视频真推理-检测框热力图与时间轴-1440.png)
![人工复核台与 11 帧前后抓拍证据](docs/screenshots/04-管理后台-点位地图与11帧证据核查-1440.png)

---

## 1. 验收标准对照表（江岸区公安分局 · A 档 · 80 分）

| 验收标准（手册原文） | 分值 | 我们怎么做到的 | 实测证据 |
| --- | --- | --- | --- |
| 冲突事件召回 ≥80% | 35 | 云端微调 15.91 MB FP16 `S3D-Kinetics400` 3D 动作网络，在 AIRTLab 严格原场景隔离测试集评测 | 召回 **86.11%（31/36 ≥ 80%）**，`python3 eval_conflict_04.py` 实测通过 |
| 打闹、拥抱、表演误报 ≤10% | 25 | 训练期混入 420 段公开街景、菜市场、人群排队负样本；冻结阈值 `0.9038` | AIRTLab 非冲突测试误报 **0.00%（0/18）**；14 段未见过非冲突回归视频误报 **0.00%（0/14）**（`coco_public_crowd_seq.mp4=0.0763`） |
| 提示带前后各 5 张抓拍图 | 15 | 触发时自动提取 `role=-5..0..+5` 共 11 帧证据入 SQLite，并实时推送 `#10` 统一复核看板 | `python3 -m unittest -v` 7/7 通过；前端证据带与 ZIP 导出包均实测含 11 张抓拍图 |
| 单张图片处理 ≤1 秒 | 15 | 轻量 S3D FP16 权重量化 + 本地多线程 CPU 离线推理 | 本地 CPU 实测单段/单图处理峰值 **498.8 ms ≤ 1000 ms**（`python3 eval_conflict_04.py --check-local`） |
| 说明完整 | 10 | 完整文档、一键启动脚本、Docker 配置、7 张 1440 宽前后台截图与设备异常检测模块齐全 | `README.md`、`start.sh`、`Dockerfile`、`docs/screenshots/` 完整可复现 |

**红线自查（全部通过）**：
- 不做人脸识别、不做身份比对、不输出任何个人身份信息（`saig accept` `[faces]`、`[pii]` 均通过）
- 100% 本地离线推理，不调用第三方云端 API，不对外上传视频或图片（`[cloud]`、`[external]` 均通过）
- 所有识别结果仅作提示交人工复核，不自动定性；内置 `camera_health.py` 将镜头遮挡/模糊/雨滴等归为独立「设备维护」通道，与治安预警隔离。

---

## 2. 快速开始（三步以内跑起来）

### 方式一：一键脚本启动（推荐，Mac / Linux）
```bash
cp .env.example .env      # 可选，默认 PORT=4304
./start.sh                # 自动建 .venv、装依赖、校验 15.91 MB 权重并启动
```
Windows PowerShell 用户直接运行：`.\start.ps1`。

### 方式二：Docker Compose 一键启动
```bash
docker compose up -d --build
```

- **默认端口**：`4304`（可在 `.env` 中通过 `PORT` 修改）
- **浏览器访问地址**：`http://127.0.0.1:4304`
- **健康检查接口**：`GET http://127.0.0.1:4304/api/health`
- **默认账号**：本地内网单机工具，无需登录即可直接进入值班席 A 空白工作台。
- **环境变量说明（详见 `.env.example`）**：
  - `PORT`：HTTP 服务监听端口（默认 `4304`）
  - `BOARD_DIR`：SQLite 数据库与证据落盘目录（默认 `./data`）
  - `BOARD_PUSH_URL`：可选，统一复核看板（`#10`）推送地址（默认 `http://127.0.0.1:3047`，留空则仅存本地）

> 首次全新目录一键运行验证日志见 `docs/clean-start-verify.txt`。

---

## 3. 网页操作指南

1. **空白实时待命**：打开 `http://127.0.0.1:4304`，确认顶部北京时间每秒跳动、左侧栏固定不随内容滚动、待复核预警为 0 条（零预置假数据）。
2. **切换点位与接入视频流**：在左侧栏或顶栏自写点位选择器选定摄像头（`C1–C4`），点击「导入视频流 →」、「开启摄像头」或「抓拍图组」。
3. **实时流动推理与画面质检**：上传视频后自动连续流动播放，画布实时叠加冲突检测框与运动热力图，左下角独立状态灯显示镜头健康度（正常 / 镜头模糊 / 镜头遮挡 / 雨滴水渍），下方滚动展示帧级风险时间轴与 11 帧证据缩略图。
4. **标注帧 PNG 导出**：随时点击画布右上「暂停」定位任意帧，点击「导出帧图」下载带检测框和热力图的真实 PNG。
5. **人工复核与 11 帧证据包导出**：点击右侧预警条目或「复核台 →」进入管理后台，按点位地图/状态筛选，逐帧点击 `-5..+5` 核查，点击「确认提示 →」/「标记误报」/「记录已处置」留痕（刷新页面 SQLite 持久化不丢），并可点击「导出证据包」下载含 11 张抓拍与摘要 JSON 的 ZIP 文件。
6. **值班日报与 Excel CSV 导出**：切至「点位与日报」查看当日台账，点击「导出 CSV」下载 UTF-8 BOM 编码的 `.csv` 文件，可直接用 Excel 打开。

---

## 4. 服务器部署（Linux 云主机 / 内网机）

```bash
# 1. 拉取代码并 Docker 启动
docker compose up -d --build
curl -fsS http://127.0.0.1:4304/api/health

# 2. Nginx 反向代理 + HTTPS 示例（/etc/nginx/conf.d/conflict04.conf）
server {
    listen 443 ssl http2;
    server_name conflict.example.local;
    ssl_certificate     /etc/nginx/ssl/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/privkey.pem;
    client_max_body_size 90m;
    location / {
        proxy_pass http://127.0.0.1:4304;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

---

## 5. 模型与训练复现

### 模型卡
- **主模型**：`models/conflict04/conflict04_model.safetensors`（**15.91 MB** FP16，`S3D-Kinetics400`，BSD-3-Clause）
- **镜头健康检测**：`camera_health.py`（纯 OpenCV + NumPy，**0 MB** 额外权重，单帧 ~3 ms，支持遮挡/模糊/雨滴/过暗/冻结 5 类异常）
- **输入 / 输出**：输入 16 帧 RGB 序列（`224×224`），输出冲突风险概率（冻结阈值 `0.9038`）、活跃区域检测框、运动热力图及 `-5..+5` 证据窗口。

### 同一留出集大模型 vs 小模型诚实对比

| 模型方案 | 权重大小 | 许可证 | AIRTLab 隔离测试召回 | AIRTLab 隔离误报 | 14 段未见过街景/人群回归误报 |
| --- | --- | --- | --- | --- | --- |
| R(2+1)D-18 教师基线（FP32） | 126.0 MB | BSD-3-Clause | 86.11%（31/36） | 0.00%（0/18） | 未部署（超 20 MB 限制） |
| TSM-MobileNetV3-Small（v1） | 1.98 MB | BSD-3-Clause | 83.33%（30/36） | 5.56%（1/18） | 菜市场街景误报（0.9616），已淘汰 |
| **S3D-Kinetics400（FP16 交付版）** | **15.91 MB** | **BSD-3-Clause** | **86.11%（31/36）** | **0.00%（0/18）** | **0.00%（0/14）** |

### 训练数据与复现命令
- **公开数据集**（详见 `./download_data.sh`，严禁真实监控画面）：
  - AIRTLab Violent Flows（350 段，按拍摄场景严格隔离划分 244 训练 / 52 验证 / 54 留出测试）
  - COCO val2017 公共街景/人群/市场负样本序列（420 段困难负样本，消除街景人流误报）
- **云端训练环境与超参数**：Google Colab NVIDIA L4 GPU，约 9 分钟；AdamW（`lr=3e-4`、`weight_decay=1e-2`），12 epochs，FP16 导出 safetensors，验证集校准冻结阈值 `0.9038`。
- **本地离线评测与单测复现**：
```bash
python3 eval_conflict_04.py --check-local
python3 -m unittest -v
```

---

## 6. 目录结构、技术栈与许可证

```text
.
├── app.py                     # 离线 HTTP 服务、SQLite 持久化、CSV/ZIP 导出与 #10 看板推送
├── order04_conflict.py        # 15.91 MB S3D 冲突推理、活跃框、运动热力图与 11 帧窗口
├── camera_health.py           # 共用摄像头镜头健康度检测（遮挡/模糊/雨滴/亮度/冻结）
├── eval_conflict_04.py        # 离线指标与本地延迟核验脚本
├── test_conflict_04.py        # 单元测试（模型体积、推理延迟、11 帧链、GPS 拦截、CSV/ZIP）
├── models/conflict04/         # 冻结权重（15.91 MB）与配置
├── runs/conflict04/           # 隔离留出集评测报告
├── public/                    # 纯静态前端（shadcn-admin 布局 + 警务蓝 + Kubai 图标）
├── docs/screenshots/          # 1440 宽界面截图与全新启动日志
├── start.sh / start.ps1       # 一键启动脚本
├── Dockerfile / docker-compose.yml
└── download_data.sh           # 公开数据来源与下载指引
```

- **技术栈**：Python 3.11、PyTorch / TorchVision、OpenCV、Safetensors、SQLite、原生 HTML/CSS/JS + Leaflet。
- **许可证**：代码 MIT；模型权重沿用 TorchVision `S3D` BSD-3-Clause；图标遵循 Kubai 开源许可。致谢 AIRTLab 与 COCO 开源社区。
---

## 摄像头多协议接入与多硬件部署矩阵（对齐 #06 工业标准）

### 1. 摄像头接入（网页端 + 命令行 `cli.py`）
- **网页端直连**：点击顶栏「**实时摄像头**」接入本机 USB 摄像头，或点击「**接入流地址**」填入 `rtsp://` / `http://.../mjpeg` / `0` 并支持一键 **ONVIF 局域网扫描**；同时保留「上传视频 →」与内置 2 段公开演示视频。
- **命令行多路并发（内置 RTSP 断流指数退避重连 + `camera_health.py` 遮挡/雨滴/模糊/过暗监测）**：
  ```bash
  python3 cli.py --source 0 --fps 3
  python3 cli.py --source "rtsp://admin:YOUR_PASS@192.168.1.64:554/Streaming/Channels/101" --fps 3
  python3 cli.py --source "http://192.168.1.66:8080/video.mjpg" --fps 3 --output-csv ./out.csv
  python3 cli.py --discover-onvif
  python3 cli.py --config config/streams.example.yaml
  ```
- **GB/T 28181 公安国标摄像头**：通过内网 ZLMediaKit + WVP-GB28181-Pro 转为本地 `rtsp://127.0.0.1:554/rtp/<stream_id>` 接入，全程不出内网。

### 2. 多硬件部署矩阵（ONNX + OpenVINO 实测，NPU 脚本齐备）

| 平台 / 推理引擎 | 格式与体积 | 启动 / 导出命令 | 实测耗时 / 误差 | 状态 |
| :--- | :--- | :--- | :---: | :---: |
| **内置 PyTorch FP16（macOS / Linux / Windows）** | `conflict04_model.safetensors` (**15.91 MB**) | `bash start.sh` / `start.bat` / `start.ps1` | **151–321 ms / 16 帧窗** | **已实测** |
| **ONNXRuntime CPU (opset 17)** | `conflict04_s3d_fp32.onnx` (31.66 MB) | `python3 export/export_all.py` | **44.61 ms**（`prob_diff = 0.000000`） | **已实测** |
| **Intel OpenVINO IR FP16** | `conflict04_s3d.xml/.bin` (**16.45 MB**) | `python3 export/export_all.py` | `prob_diff = 0.000151`（x86 AVX2/iGPU 加速） | **已实测导出** |
| **Docker（CPU / CUDA / ARM64）** | `Dockerfile` / `docker/Dockerfile.{cpu,cuda,arm64}` | `docker compose up --build` | 同宿主机后端 | **已备齐** |
| **NVIDIA GPU / Jetson TensorRT** | FP16 `.engine` | `bash export/tensorrt_build.sh` | 预计 5–12 ms | 脚本已备、待硬件验证 |
| **瑞芯微 RK3588 / RK3568 NPU** | RKNN w8a8 `.rknn` | `python3 export/rknn_convert.py --platform rk3588` | 预计 20–45 ms | 脚本已备、待硬件验证 |
| **华为昇腾 Atlas 200 / 300 NPU** | CANN ATC `.om` | `bash export/ascend_atc.sh export/out/onnx export/out/ascend Ascend310P3` | 预计 12–25 ms | 脚本已备、待硬件验证 |

- Linux 常驻服务见 `deploy/saig-conflict04.service`，Windows 计划任务自启见 `deploy/windows-autostart.md`，健康检查接口：`GET /api/health`、`POST /api/camera-health`。

</details>
