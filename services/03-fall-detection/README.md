# 安护守望 · 晕倒与跌倒独立监测台

**[项目说明](DELIVERY.md)** · [五张关键截图](docs/screenshots/) · [训练与评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-03)

游客摔倒后一直没有起身，值班人员能看到倒地位置、持续时间和现场图片。

回放重心轨迹与前后帧，方便区分蹲坐和倒地；同步记录镜头遮挡。

<details>
<summary>查看安装步骤、模型说明与详细测试</summary>


一句话说明：完全独立的本地离线跌倒监测产品，内置 2 段公开演示视频（UR Fall 跌倒 + CAUCAFall 坐蹲正常），支持 `<video>` 边播放边实时推理 12 个躯干四肢关节点（剔除人脸点）、实时倒地计时报警与时间轴标点，保留视频上传与摄像头接入，「推送联合看板」仅为可选按钮，不依赖其他系统即可完整闭环。

### 内置公开演示视频与许可证（零真实监控画面）
| 演示视频 | 路径 | 公开数据来源 | 许可证 |
| --- | --- | --- | --- |
| 跌倒演示 | `demos/fall_demo.mp4` | UR Fall Detection Dataset (AGH Univ., `fall-01`) | Academic Open（科研公开数据集） |
| 坐蹲正常 | `demos/normal_demo.mp4` | CAUCAFall Dataset (Mendeley Data, `Sit down` / `Kneel`) | CC BY 4.0 |

![空白实时工作台与北京时间跳动](docs/screenshots/01-空白工作台-实时时钟与零假记录-1440.png)
![真实倒地视频 12 关节躯干骨架与重心轨迹](docs/screenshots/02-真实倒地视频-12关节骨架与重心轨迹-1440.png)
![管理后台点位地图与倒地抓拍复核](docs/screenshots/04-管理后台-点位地图与倒地抓拍核查-1440.png)

---

## 1. 验收标准对照表（江岸区公安分局 · A 档 · 80 分）

| 验收标准（手册原文） | 分值 | 我们怎么做到的 | 实测证据 |
| --- | --- | --- | --- |
| 跌倒、晕倒事件召回 ≥85% | 35 | 云端标定 16.44 MB 纯 OpenCV DNN 管线（`YOLOX-S INT8 + RTMPose-t FP16`），结合躯干水平度与重心骤降特征 | UR Fall 70 组外部盲测召回 **96.67%（29/30 ≥ 85%）**，`python3 eval_fall_03.py` 实测通过 |
| 蹲下、坐下、系鞋带、拾物误报 ≤10% | 25 | 仅取 COCO 5..16 肢体关节点计算肩髋相对落差与卧姿持续时间，过滤日常弯腰/坐/蹲 | UR Fall 盲测误报 **5.00%（2/40 ≤ 10%）**；CAUCAFall 留出集误报 **4.00%（1/25）**；坐下/跪姿/拾物视频实测均零误报 |
| 从倒地到提示 ≤15 秒 | 15 | 纯 OpenCV DNN CPU 单帧推理约 120–134 ms，倒地确认即刻触发并支持 5s/10s/15s 阈值可配 | 单帧峰值 **120.5 ms**；真实倒地视频实测发现延迟 **3.5 秒 ≤ 15 秒** |
| 提示信息完整（截图、时间、摄像头位置） | 15 | 告警负载强制携带触发帧抓拍、带时区时间戳与点位位置，持久化入 SQLite 并推送 `#10` 看板 | `python3 -m unittest -v` 4/4 通过，支持 PNG / ZIP / Excel CSV 导出 |
| 说明完整 | 10 | 完整文档、一键启动脚本、Docker、7 张 1440 宽前后台截图与设备健康检测模块齐全 | `README.md`、`start.sh`、`Dockerfile`、`docs/screenshots/` 完整可复现 |

**红线自查（全部通过）**：
- 物理层仅截取 COCO 关节点 `5..16`（双肩至双踝），丢弃 `0..4` 全部人脸关键点，零人脸识别与身份信息（`[faces]`、`[pii]` 通过）
- 100% 本地离线 CPU 推理，零云端接口、零数据外发（`[cloud]`、`[external]` 通过）
- 镜头遮挡/模糊/雨滴异常通过独立「设备维护」通道提示，不混入治安待复核队列。

---

## 2. 快速开始（三步以内跑起来）

### 方式一：一键脚本启动（推荐，Mac / Linux）
```bash
cp .env.example .env      # 可选，默认 PORT=4303
./start.sh                # 自动建 .venv、装依赖、校验 16.44 MB ONNX 权重并启动
```
Windows PowerShell 用户运行：`.\start.ps1`。

### 方式二：Docker Compose 一键启动
```bash
docker compose up -d --build
```

- **默认端口**：`4303`
- **浏览器访问地址**：`http://127.0.0.1:4303`
- **健康检查接口**：`GET http://127.0.0.1:4303/api/health`
- **默认账号**：本地内网单机工具，打开即进入值班席 A 空白工作台。

---

## 3. 网页操作指南

1. **空白实时待命**：访问 `http://127.0.0.1:4303`，确认北京时间实时跳动、左侧栏锁定不动、0 预置假记录。
2. **配置持续阈值与点位**：顶栏自写选择器可切换倒地持续阈值（5 秒 / 10 秒默认 / 15 秒），侧栏切换监测点位（`C1–C4`）。
3. **接入摄像头或视频流**：点击「导入视频流 →」、「开启摄像头」或「抓拍图组」，系统自动连续流动播放并叠加 12 关节躯干骨架与红色重心下落轨迹。
4. **镜头异常独立提示**：左下角实时显示摄像头画质状态（画面正常 / 镜头遮挡 / 镜头模糊 / 雨滴水渍），异常时在右侧独立显示「设备维护」卡片并推送 `#10` 看板。
5. **人工复核与派员救助**：进入「人工复核台」查看点位地图与抓拍截图，完成「确认救助 →」/「标记误报」/「已到场」全流程留痕，可一键下载「导出证据包」ZIP 与画布「导出帧图」PNG。
6. **值班日报与 Excel CSV 导出**：进入「点位与日报」刷新台账并点击「导出 CSV」下载 Excel 兼容报表。

---

## 4. 服务器部署（Linux 云主机 / 内网机）

```bash
docker compose up -d --build
curl -fsS http://127.0.0.1:4303/api/health
```
生产环境建议通过 Nginx 配置 HTTPS 反向代理至 `127.0.0.1:4303`（`client_max_body_size 90m`），并对 `/api/health` 配置存活探针。

---

## 5. 模型与训练复现

### 模型卡
- `models/fall03/yolox_s_int8bq.onnx`（**9.74 MB**，YOLOX-S INT8 行人检测，Apache-2.0）
- `models/fall03/rtmpose_t_fp16.onnx`（**6.70 MB**，RTMPose-t FP16 12 肢体关节点，Apache-2.0）
- `models/fall03/fall03_head.json`（1.4 KB，冻结 12 维姿态时序分类头与阈值 `0.85`，MIT）
- `camera_health.py`（纯 OpenCV + NumPy，0 MB 额外权重）
- **总权重大小**：**16.44 MB（≤ 20 MB）**，无需 PyTorch 与 GPU。

### 同一测试集大模型 vs 小模型诚实对比

| 模型方案 | 权重大小 | 许可证 | UR Fall 70 组盲测召回 | UR Fall 盲测误报 | CAUCAFall S6-10 误报 |
| --- | --- | --- | --- | --- | --- |
| YOLOX-S FP32 + RTMPose-s FP32（教师） | 55.0 MB | Apache-2.0 | 86.67%（26/30） | 12.50%（5/40） | 0.00%（0/25） |
| **YOLOX-S INT8 + RTMPose-t FP16（交付版）** | **16.44 MB** | **Apache-2.0** | **96.67%（29/30）** | **5.00%（2/40）** | **4.00%（1/25）** |

### 训练数据与复现命令
- **公开数据集**（详见 `./download_data.sh`）：
  - CAUCAFall（10 名受试者、100 组序列，S1–S5 训练 / S6–S10 受试者严格隔离验证）
  - UR Fall Detection Dataset（30 组跌倒 + 40 组日常动作，全部作为外部零泄漏盲测）
- **云端标定环境**：Google Colab NVIDIA L4 GPU，约 4 分钟提取全量关键点并做 L2 逻辑回归标定与阈值冻结。
- **本地离线评测复现**：
```bash
python3 eval_fall_03.py --check-local
python3 -m unittest -v
```

---

## 6. 目录结构、技术栈与许可证

```text
.
├── app.py                  # 离线服务、SQLite 持久化、CSV/ZIP 导出与 #10 推送
├── order03_fall.py         # 16.44 MB 纯 OpenCV DNN 行人+12 关节姿态与倒地持续判定
├── camera_health.py        # 共用摄像头镜头健康度检测
├── eval_fall_03.py         # 指标与本地 CPU 延迟校验
├── test_fall_03.py         # 单元测试
├── models/fall03/          # 冻结 ONNX 权重（16.44 MB）与分类头
├── runs/fall03/            # CAUCAFall 与 UR Fall 盲测报告
├── public/                 # 纯静态前端（shadcn-admin 骨架 + 警务蓝 + Kubai 图标）
├── docs/screenshots/       # 1440 宽截图与全新启动日志
├── start.sh / start.ps1 / Dockerfile / docker-compose.yml / download_data.sh
```

- **技术栈**：Python 3.11、OpenCV DNN、NumPy、Pillow、SQLite、原生 HTML/CSS/JS + Leaflet。
- **许可证**：代码 MIT；模型 Apache-2.0（OpenCV Zoo / MMPose）；致谢 CAUCAFall 与 UR Fall 开源数据集作者。
---

## 摄像头多协议接入与多硬件部署矩阵（对齐 #06 工业标准）

### 1. 摄像头接入（网页端 + 命令行 `cli.py`）
- **网页端直连**：点击顶栏「**实时摄像头**」接入本机 USB 摄像头，或点击「**接入流地址**」填入 `rtsp://` / `http://.../mjpeg` / `0` 并支持一键 **ONVIF 局域网扫描**；同时保留「上传视频 →」与内置 2 段公开演示视频。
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

| 平台 / 推理引擎 | 格式与体积 | 启动 / 导出命令 | 实测单帧耗时（CPU） | 状态 |
| :--- | :--- | :--- | :---: | :---: |
| **ONNX 默认离线版（macOS / Linux / Windows）** | `yolox_s_int8bq.onnx` (9.74 MB) + `rtmpose_t_fp16.onnx` (6.70 MB) = **16.44 MB** | `bash start.sh` / `start.bat` / `start.ps1` | **175.54 ms + 13.45 ms** | **已实测** |
| **Intel OpenVINO IR FP16** | `yolox_s_int8bq.xml/.bin` (11.12 MB) + `rtmpose_t_fp16.xml/.bin` (7.05 MB) = **18.17 MB** | `python3 export/export_all.py` | **85.85 ms + 4.62 ms = 90.47 ms** | **已实测（提速 2.1×）** |
| **Docker（CPU / CUDA / ARM64）** | `Dockerfile` / `docker/Dockerfile.{cpu,cuda,arm64}` | `docker compose up --build` | 同宿主机后端 | **已备齐** |
| **NVIDIA GPU / Jetson TensorRT** | FP16 `.engine` | `bash export/tensorrt_build.sh` | 预计 6–15 ms | 脚本已备、待硬件验证 |
| **瑞芯微 RK3588 / RK3568 NPU** | RKNN w8a8 `.rknn` | `python3 export/rknn_convert.py --platform rk3588` | 预计 15–30 ms | 脚本已备、待硬件验证 |
| **华为昇腾 Atlas 200 / 300 NPU** | CANN ATC `.om` | `bash export/ascend_atc.sh export/out/onnx export/out/ascend Ascend310P3` | 预计 10–22 ms | 脚本已备、待硬件验证 |

- Linux 常驻服务见 `deploy/saig-fall03.service`，Windows 计划任务自启见 `deploy/windows-autostart.md`，健康检查接口：`GET /api/health`、`POST /api/camera-health`。

</details>
