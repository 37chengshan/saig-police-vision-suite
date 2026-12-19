# 平安街区 · 异常聚集识别（#05）

**[项目说明](DELIVERY.md)** · [五张关键截图](docs/screenshots/) · [训练与评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-05)

区分短时间聚起的人群和长时间停留的人群，让排队区、表演区按时段免于提示。

过滤快速路过的人群；复核记录和人数曲线可回看，台账支持 CSV 导出。

<details>
<summary>查看安装步骤、模型说明与详细测试</summary>


面向街区与广场的本地离线实时视频异常聚集监测工具，支持真实连续视频流逐帧检测、平滑渐变累计热力图、聚集包围圈标注、白名单屏蔽及人工复核闭环。

![聚集实景实时监测与累计热力图](docs/screenshots/01-聚集实景视频实时监测与累计热力图.png)
![实时热力图与聚集包围圈](docs/screenshots/02-实时热力图与聚集包围圈.png)
![后台人工复核台](docs/screenshots/04-后台人工复核台.png)

---

## 验收标准对照表

| 手册验收标准 | 分值 | 我们怎么做到的 | 实测证据 |
|---|---:|---|---|
| 突增和围聚两类都能识别 | 35 | `engine.py` 实现 30s 滑窗人数突增判定（增量 ≥ 5 且增幅 ≥ 50%）与跨帧 IoU 持续围聚判定；`app.py` 对真实 `<video>` 帧做空间密度聚类（`find_clusters`），仅对聚集圈内人员标红并绘出外置标签红圈，正常行人保持蓝框。 | 单测 `test_gathering.py` 3/3 通过；[聚集实景截图](docs/screenshots/01-聚集实景视频实时监测与累计热力图.png) |
| 白名单区域和时段生效 | 25 | `inside_poly` 屏蔽排队区/表演区多边形内人员（画面以琥珀虚线框标示，不计入有效聚集人数）；`in_window` 支持常规及跨午夜（`23:30–01:30`）静默时段；侧栏「白名单」页可实时开关与编辑并持久化落盘。 | 1 小时公开序列中白名单屏蔽 240 帧、静默窗口屏蔽 300 帧；[白名单配置](docs/screenshots/05-后台白名单配置.png) |
| 误报每小时 ≤3 次 | 20 | 9.29 MiB 量化模型离线跑满 3,600 秒（1,800 帧 @ 2s 间隔，513 张唯一公开非监控实景图：CAUCAFall + AIRTLab 非暴力 + COCO 2017 val），结合防抖与白名单屏蔽。 | **实测误报 0 次/小时**（≤ 3 次/小时），平均单帧 166.2 ms；[日常零误报截图](docs/screenshots/03-日常实景视频平稳零误报.png) |
| 提示带截图和人数曲线 | 10 | 预警自动截取实景叠框合成帧与近期人数折线写入侧栏「人工复核」台（并支持同步 `#10` 复核看板），数据落盘 `data/state.json` 刷新不丢，支持导出 UTF-8 BOM CSV。 | [人工复核台截图](docs/screenshots/04-后台人工复核台.png) |
| 说明完整 | 10 | 本仓库内置模型、一键启动脚本、Docker 配置、复现脚本、前后台截图与从零跑通终端实证。 | [全新目录从零跑通实证](docs/quickstart-verified.png) |

**红线自查（全部通过）**：
- 不做面部识别、不做身份比对、不输出任何个人身份信息（仅统计脚点与人体框）；
- 所有结果仅作「提示」送人工复核，不自动定性、不自动处置；
- 100% 本地离线推理，无任何第三方云端上传；
- 全部采用 MIT / Apache-2.0 / CC BY 4.0 合法公开非监控素材，零真实监控画面。

---

## 快速开始（三步以内跑起来）

### 方式一：一键脚本（推荐）

1. 复制环境配置（可选，无需任何第三方 API Key）：
   ```bash
   cp .env.example .env
   ```
2. 启动服务：
   - **macOS / Linux**：`./start.sh`
   - **Windows PowerShell**：`.\start.ps1`
3. 浏览器打开 `http://127.0.0.1:3055/`（默认端口 `3055`，无需登录账号，默认进入值班席 A；健康检查：`http://127.0.0.1:3055/health`）。

### 方式二：Docker 一条命令启动

```bash
docker compose up --build
```

环境变量说明（见 `.env.example`）：
- `PORT`：Web 服务监听端口，默认 `3055`；
- `BOARD_PORT`：本机 `#10` 值班复核看板端口（默认 `3047`，看板未启动时自动回退留存本机复核队列）；
- `MODEL_DIR`：本地模型目录，默认 `./models`。

![全新目录从零启动实证](docs/quickstart-verified.png)

---

## 网页怎么用

1. **选择实景视频或上传本地视频**：打开主界面默认流畅播放内置真实人群视频「聚集实景」，也可切换「日常实景」或点击「上传视频」直接播放本地 MP4 / MOV 文件。
   ![聚集实景监测](docs/screenshots/01-聚集实景视频实时监测与累计热力图.png)
2. **观察蓝/红区分与聚集包围圈**：本地量化模型实时逐帧识别，圈外正常行人呈蓝框，聚集圈内人员呈红框并以红色虚线椭圆标出聚集人数，右上角白名单区人员以琥珀虚线框排除统计。
3. **切换累计/实时热力图**：点击顶栏「累计热力」按钮在累计热力、实时热力、关闭间切换，同时观察右侧 6×10 俯视热力网格与实时人数曲线。
   ![实时热力与聚集圈](docs/screenshots/02-实时热力图与聚集包围圈.png)
4. **对比日常平稳场景**：切至「日常实景」查看 1–2 人行走时的蓝框平稳状态（绿标无误报）。
   ![日常平稳场景](docs/screenshots/03-日常实景视频平稳零误报.png)
5. **人工复核与导出 CSV**：预警自动或手动点击「送人工复核」进入左侧栏「人工复核」页，填写值班备注点击「确认风险」或「排除」，点击「导出 CSV」下载 Excel 可直接打开的告警明细。
   ![人工复核台](docs/screenshots/04-后台人工复核台.png)
6. **配置白名单**：进入左侧栏「白名单」页按点位开关排队屏蔽区或修改静默时段，保存后持久化写入 `data/state.json` 并立即生效（左侧栏固定锁定，滚动主区不随动）。
   ![白名单配置](docs/screenshots/05-后台白名单配置.png)

---

## 部署到服务器

1. **云主机运行**：推荐 4 核 CPU、≥ 4 GB 内存 Linux 主机（无需 GPU），拉取仓库后执行 `docker compose up -d` 或使用 `systemd` 托管 `./start.sh`。
2. **Nginx 反向代理与 HTTPS**：
   ```nginx
   server {
       listen 443 ssl http2;
       server_name gather.example.com;
       ssl_certificate     /etc/letsencrypt/live/gather.example.com/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/gather.example.com/privkey.pem;
       client_max_body_size 64m;
       location / {
           proxy_pass http://127.0.0.1:3055;
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header Origin http://$host;
       }
   }
   ```
3. **健康检查接口**：`GET /health` 返回 HTTP 200 与 `{"status":"ok","order":"05","model":"yolox_s_int8bq.onnx","sizeMb":9.29}`。

---

## 模型与训练

### 模型卡与大小模型同集对比

| 模型 | 架构 | 大小 | 许可证 | COCO 30  Crowd 同集对比（对比 34 MB FP32） | 本地 CPU 单帧耗时 |
|---|---|---:|---|---|---:|
| 原基线 `yolox.onnx` (FP32) | YOLOX-S | 34.0 MB | Apache-2.0 | 检出总人数 391 | ~140 ms |
| **本交付 `yolox_s_int8bq.onnx`** | **YOLOX-S Block-INT8** | **9.29 MiB** | **Apache-2.0** | **检出总人数 389（MAE 0.20 人，相关系数 r=0.9990，零掉档）** | **均 85–128 ms** |

- 输入：`640×640` RGB 等比填充张量；输出：仅保留 `class=0 (person)` 的归一化边界框与脚点坐标。

### 公开数据集与复现命令

- 演示视频（已内置于 `demos/`，合计 2.94 MB）：
  - `crowd_gathering.mp4`：Supervisely Pedestrian Crowd Tracking（MIT，https://github.com/supervisely-ecosystem/pedestrian-crowd-tracking-sample-video-project-annotated）
  - `normal_walk.mp4`：Intel IoT DevKit `people-detection.mp4`（Apache-2.0，https://github.com/intel-iot-devkit/sample-videos）
- 1 小时误报评测来源（见 `download_data.sh`）：COCO 2017 val（CC BY 4.0）、AIRTLab（Data in Brief 非暴力序列）、CAUCAFall（CC BY 4.0）。
- **复现评测**：
  ```bash
  python eval.py
  ```
  自动执行 `test_gathering.py`（突增/围聚/白名单/跨午夜静默）并实测两段公开视频的本地帧检出人数与均耗。

---

## 目录结构、技术栈与许可证

```text
.
├── app.py                  # Flask 离线服务（实时帧推理、聚类、持久化、CSV 导出、/health）
├── engine.py               # OpenCV DNN 9.29 MiB 检测器与聚集规则状态机
├── video_ops.py            # 俯视热力网格与 #10 复核看板推送
├── eval.py                 # 单测与演示视频实时检测复现脚本
├── test_gathering.py       # 突增/围聚/白名单单元测试
├── models/                 # yolox_s_int8bq.onnx (9.29 MiB, Apache-2.0)
├── demos/                  # 2 段合法公开 H.264 演示视频
├── static/                 # 无构建前端（shadcn-admin 骨架 + Kubai 图标 + 锁定侧栏）
├── docs/                   # README 截图与从零跑通终端实证
├── start.sh / start.ps1    # Mac/Linux 与 Windows 一键启动脚本
├── Dockerfile / docker-compose.yml
└── .env.example
```

- **技术栈**：Python 3.12、Flask、OpenCV DNN、NumPy、原生 HTML/CSS/Canvas。
- **许可证**：代码 MIT；`yolox_s_int8bq.onnx` Apache-2.0（OpenCV Zoo）；界面参考 `shadcn-admin`（MIT）与 Kubai 图标库。
- **致谢**：OpenCV Model Zoo、Supervisely、Intel IoT DevKit、COCO、AIRTLab、CAUCAFall、shadcn-admin。

</details>
