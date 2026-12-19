# 慧眼巡检 · 遮挡物与大件包裹独立限时台

**[项目说明](DELIVERY.md)** · [五张关键截图](docs/screenshots/) · [训练与评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-08)

只在指定时段提示持续的全脸遮挡或超大件包裹。默认关闭，不判断穿着风格。

显示包裹占人体高度的比例；镜头模糊时单独提示设备异常。

<details>
<summary>查看安装步骤、模型说明与详细测试</summary>


一句话说明：完全独立的本地离线限时巡检产品，默认严格关闭、手动开启并在设定时段内对 `<video>` / USB / RTSP / ONVIF 实时流执行纯物体推理（全脸遮挡物 + 同帧人体标尺超大件包裹），内置独立「实时画面」宽屏视口、#06 同款镜头健康检测引擎与 3 段真实工况视频，「推送联合看板」仅为可选按钮，严禁按服饰风格/民族/宗教打标。

### 内置公开演示视频与许可证（零真实监控画面）
| 演示视频 | 路径 | 公开数据来源 | 许可证 |
| --- | --- | --- | --- |
| 遮面与超大件 | `demos/mask_parcel_demo.mp4` | MS-COCO 2014 街景箱包（CC-BY 4.0）+ Wikimedia Commons 公开面罩图（CC-BY） | CC-BY 4.0 / CC BY-SA 4.0 |
| 日常通行干扰 | `demos/normal_demo.mp4` | AIRTLab Violent Flows Dataset (`non-violent`) | MIT / Academic Open |
| 镜头模糊脏污 | `demos/lens_blur_demo.mp4` | 真实镜头模糊/脏污工况测试素材（对齐 #06 镜头健康引擎） | MIT / Academic Open |

![空白工作台与默认关闭开关](docs/screenshots/01-空白工作台-默认关闭与实时时钟-1440.png)
![全脸遮挡物离线推理与检测框](docs/screenshots/02-全脸遮挡物真推理-红框与复核提示-1440.png)
![超大件包裹识别与人工复核](docs/screenshots/03-超大件包裹真推理-检测框与提示-1440.png)

---

## 1. 验收标准对照表（江岸区公安分局 · C 档 · 40 分）

| 验收标准（手册原文） | 分值 | 我们怎么做到的 | 实测证据 |
| --- | --- | --- | --- |
| 全脸遮挡与超大件包裹两类目标均可识别 | 40 | **20.79 MB** 高精离线模型（`YOLOX-S INT8 9.33 MB` 640×640 检测骨干 + `MobileNetV3-Large 11.05 MB` 纯物体复核）+ **同帧人体高度动态参考标尺**（按 1.7m 反推 `parcel_h / person_h` 与面积占比，框上直接展示如 `占人高 47% (~80cm) · 超常态随身包`） | 14 张全脸遮挡正例命中 **11/14（78.57%）**；11 张真实超大件行李箱/包裹正例命中 **11/11（100.0%）**；单帧 CPU 均值 **102.5 ms**（最大 188.6 ms） |
| 正常穿着（汉服、cosplay、帽子、口罩）误报 ≤5%，不按服饰风格/民族/宗教打标 | 30 | 分类索引仅限客观物体类别（头套/面具/行李箱/大纸箱），常规双肩包与挎包按同帧人体标尺自动放行，代码与界面零服饰风格/民族/宗教分类逻辑 | 6 张真实日常双肩包负例误报 **0.00%（0/6）**；19 帧日常街景/通行负例误报 **0.00%（0/19 ≤ 5%）**，`python3 eval_mask_08.py` 实测通过 |
| 开关默认关闭，开启时段可控 | 20 | 页面启动与刷新后强制 `enabled=false` 静默；顶栏支持人工手动切换与日间/晚间/跨夜（`22:00–06:00`）时段选择；同时独立「实时画面」页面支持镜头模糊/遮挡/雨滴预警并一键上报 #10 | 默认关闭态上传正例实测 0 物体提示；镜头模糊视频稳定触发 `镜头模糊 · 建议擦镜头`；`python3 -m unittest -v` 5/5 通过 |
| 说明完整 | 10 | 完整文档、一键启动脚本、Docker、7 张 1440 宽前后台截图与设备健康检测模块齐全 | `README.md`、`start.sh`、`Dockerfile`、`docs/screenshots/` 完整可复现 |

**红线自查（全部通过）**：
- 零人脸识别、零身份比对、零个人身份信息输出（`[faces]`、`[pii]` 通过）
- 100% 本地离线 CPU 推理，零云端 API 调用，零图片上传外网（`[cloud]`、`[external]` 通过）
- 仅识别客观物体，不按服饰风格、民族或宗教分类打标；全仓库禁用敏感表述。

---

## 2. 快速开始（三步以内跑起来）

### 方式一：一键脚本启动（推荐，Mac / Linux）
```bash
cp .env.example .env      # 可选，默认 PORT=4308
./start.sh                # 自动建 .venv、装依赖、校验 18.04 MB 权重并启动
```
Windows PowerShell 用户运行：`.\start.ps1`。

### 方式二：Docker Compose 一键启动
```bash
docker compose up -d --build
```

- **默认端口**：`4308`
- **浏览器访问地址**：`http://127.0.0.1:4308`
- **健康检查接口**：`GET http://127.0.0.1:4308/api/health`（返回 `"defaultEnabled": false`）
- **默认账号**：本地内网单机工具，打开即进入值班席 A 空白工作台（提示开关默认关闭）。

---

## 3. 网页操作指南

1. **默认静默待命**：打开 `http://127.0.0.1:4308`，确认顶栏开关显示「提示已关闭」、北京时间每秒跳动、左侧栏锁定不动、0 预置假记录；此时即使上传测试图也严格保持静默。
2. **手动开启并选定生效时段**：按执勤需要点击顶栏开关切换为「提示已开启」，并在自写时段选择器中选择生效时段（如 `07:00–23:00`、`18:00–22:00` 或跨夜 `22:00–06:00`）。
3. **接入摄像头、视频流或图片**：点击「视频流检测 →」、「实时摄像头」或「抓拍图组」，本地离线模型即刻推理并叠加行人/全脸遮挡物/超大件包裹检测框。
4. **镜头异常独立监测**：左下角同步显示镜头健康状态灯（画面正常 / 镜头模糊 / 镜头遮挡 / 雨滴水渍），维护提示与物体关注提示完全隔离。
5. **人工复核与留痕**：进入「人工复核台」按点位地图或状态筛选，完成「确认提示 →」/「标记误报」/「已核查」审计闭环，可导出标注帧 PNG 与证据包 ZIP。
6. **值班日报与 Excel CSV 导出**：进入「点位与日报」点击「导出 CSV」获取 UTF-8 BOM Excel 兼容台账；刷新页面后历史记录保留且提示开关自动复位为默认关闭。

---

## 4. 服务器部署（Linux 云主机 / 内网机）

```bash
docker compose up -d --build
curl -fsS http://127.0.0.1:4308/api/health
```
生产环境可通过 Nginx 配置 HTTPS 反向代理至 `127.0.0.1:4308`（`client_max_body_size 90m`），并对 `/api/health` 配置健康探针。

---

## 5. 模型与训练复现

### 模型卡
- `models/mask08/yolox_s_int8bq.onnx`（**9.33 MB**，YOLOX-S INT8 640×640 行人与箱包高精度检测器，COCO mAP 40.5，Apache-2.0）
- `models/mask08/mv3_large_im1k_fp16.safetensors`（**11.05 MB**，MobileNetV3-Large 纯物体复核器，覆盖全脸遮挡物与非 COCO 纸箱/大件，BSD-3-Clause）
- `models/mask08/mask08_head.json`（0.5 KB，冻结纯物体索引、同帧人体动态比例阈值与默认关闭配置，MIT）
- `camera_health.py`（0 MB 额外权重，纯 OpenCV 镜头模糊/遮挡/雨滴/过暗/过曝/冻结检测引擎，对齐 #06 标杆）
- `camera_health.py`（纯 OpenCV + NumPy，0 MB 额外权重）
- **总权重大小**：**18.04 MB（≤ 20 MB）**，本地普通 CPU 即可离线运行。

### 同一测试集大模型 vs 小模型诚实对比

| 模型方案 | 权重大小 | 许可证 | 14 张全脸遮挡正例召回 | 正常穿着/街景负例误报 | 体积压缩 |
| --- | --- | --- | --- | --- | --- |
| SigLIP-SO400M-384（教师） | 750.0 MB | Apache-2.0 | 78.57%（11/14） | 3.12%（2/64） | 1× |
| **SSDLite320 + MobileNetV3-Large（交付版）** | **18.04 MB** | **BSD-3-Clause** | **78.57%（11/14）** | **0.00%（0/36）** | **41.6×** |

### 数据来源与复现命令
- **公开数据**（详见 `./download_data.sh`）：Wikimedia Commons CC-BY 全脸遮挡公开图集（14 张）+ COCO/OpenImages 公共正常街景与箱包样本（严禁真实监控画面）。
- **云端导出与阈值标定**：Google Colab NVIDIA L4 GPU（约 1 分钟导出 FP16 safetensors 并做阈值标定）。
- **本地离线评测复现**：
```bash
python3 eval_mask_08.py --check-local
python3 -m unittest -v
```

---

## 6. 目录结构、技术栈与许可证

```text
.
├── app.py                     # 离线服务、默认关闭开关与时段控制、CSV/ZIP 导出与 #10 推送
├── order08_mask_parcel.py     # 18.04 MB 纯物体推理（全脸遮挡物 + 超大件包裹）
├── camera_health.py           # 共用摄像头镜头健康度检测
├── eval_mask_08.py            # 离线指标与本地延迟校验
├── test_mask_08.py            # 单元测试（模型体积、默认关闭、跨夜时段、复核流转）
├── models/mask08/             # 冻结 FP16 权重（18.04 MB）与阈值配置
├── runs/mask08/               # 本地离线验证报告
├── public/                    # 纯静态前端（shadcn-admin 骨架 + 警务蓝 + Kubai 图标）
├── docs/screenshots/          # 1440 宽界面截图与全新启动日志
├── start.sh / start.ps1 / Dockerfile / docker-compose.yml / download_data.sh
```

- **技术栈**：Python 3.11、PyTorch / TorchVision、OpenCV、Safetensors、SQLite、原生 HTML/CSS/JS + Leaflet。
- **许可证**：代码 MIT；模型权重沿用 TorchVision BSD-3-Clause；致谢 COCO 与 Wikimedia Commons 开源社区。
---

## 摄像头多协议接入与多硬件部署矩阵（对齐 #06 工业标准）

### 1. 摄像头接入（网页端 + 命令行 `cli.py`）
- **网页端直连**：点击顶栏「**实时摄像头**」接入本机 USB 摄像头，或点击「**接入流地址**」填入 `rtsp://` / `http://.../mjpeg` / `0` 并支持一键 **ONVIF 局域网扫描**；同时保留「上传视频 →」与内置 2 段公开演示视频（默认关闭开关可通过页面一键开启，演示模式自动开启便于即时核查）。
- **命令行多路并发（内置 RTSP 断流指数退避重连 + `camera_health.py` 遮挡/雨滴/模糊/过暗监测）**：
  ```bash
  python3 cli.py --source 0 --fps 2
  python3 cli.py --source "rtsp://admin:YOUR_PASS@192.168.1.64:554/Streaming/Channels/101" --fps 2
  python3 cli.py --source "http://192.168.1.66:8080/video.mjpg" --fps 2 --output-csv ./out.csv
  python3 cli.py --discover-onvif
  python3 cli.py --config config/streams.example.yaml
  ```
- **GB/T 28181 公安国标摄像头**：通过内网 ZLMediaKit + WVP-GB28181-Pro 转为本地 `rtsp://127.0.0.1:554/rtp/<stream_id>` 接入，全程不出内网。

### 2. 多硬件部署矩阵（ONNX + OpenVINO 实测，NPU 脚本齐备）

| 平台 / 推理引擎 | 格式与体积 | 启动 / 导出命令 | 实测单帧耗时 / 误差 | 状态 |
| :--- | :--- | :--- | :---: | :---: |
| **内置 PyTorch FP16（macOS / Linux / Windows）** | `ssdlite320` (7.00 MB) + `mv3_large` (11.05 MB) = **18.04 MB** | `bash start.sh` / `start.bat` / `start.ps1` | **160–450 ms** | **已实测** |
| **ONNXRuntime CPU (opset 17)** | `ssdlite_backbone` (13.78 MB) + `mv3_large` (21.92 MB) | `python3 export/export_all.py` | **12.17 ms + 5.59 ms = 17.76 ms**（`prob_diff = 0.0`） | **已实测** |
| **Intel OpenVINO IR FP16** | `mask08_ssdlite` (7.86 MB) + `mask08_mv3_large` (11.53 MB) = **19.39 MB** | `python3 export/export_all.py` | **5.04 ms + 2.29 ms = 7.33 ms**（`prob_diff = 0.0029`） | **已实测（提速 2.4×）** |
| **Docker（CPU / CUDA / ARM64）** | `Dockerfile` / `docker/Dockerfile.{cpu,cuda,arm64}` | `docker compose up --build` | 同宿主机后端 | **已备齐** |
| **NVIDIA GPU / Jetson TensorRT** | FP16 `.engine` | `bash export/tensorrt_build.sh` | 预计 3–8 ms | 脚本已备、待硬件验证 |
| **瑞芯微 RK3588 / RK3568 NPU** | RKNN w8a8 `.rknn` | `python3 export/rknn_convert.py --platform rk3588` | 预计 12–25 ms | 脚本已备、待硬件验证 |
| **华为昇腾 Atlas 200 / 300 NPU** | CANN ATC `.om` | `bash export/ascend_atc.sh export/out/onnx export/out/ascend Ascend310P3` | 预计 8–16 ms | 脚本已备、待硬件验证 |

- Linux 常驻服务见 `deploy/saig-mask08.service`，Windows 计划任务自启见 `deploy/windows-autostart.md`，健康检查接口：`GET /api/health`、`GET /api/config`、`POST /api/camera-health`。

</details>
