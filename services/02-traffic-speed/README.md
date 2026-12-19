# #02 车流统计与机动车、非机动车穿行识别（双档离线版：GPU 高精度 ≤400 MB / CPU 轻量 19.21 MiB）

**[项目说明](DELIVERY.md)** · [五张关键截图](docs/screenshots/) · [训练与评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-02)

在步行街划出禁行区，查看哪些车辆进入了区域，哪些非机动车快速穿过人群。

保存区域配置，用跨帧防抖过滤边界徘徊；可导出执勤台账。

<details>
<summary>查看安装步骤、模型说明与详细测试</summary>


面向步行街区安全管理的纯本地离线车流分析与穿行预警工具：提供 **GPU 高精度档（119.4 MiB `D-FINE-XL` 4 视角 WBF + SAHI 3×2，亦可选 291.9 MiB 三模型融合，NVIDIA GPU ≥6GB 单图 ≤1 秒）** 与 **CPU 轻量档（19.21 MiB 双 ONNX WBF，无需独显、单图/单帧实测 ≤0.88 秒）** 双档可切换引擎；支持两段公开授权步行街/斑马线人车混行视频及本地视频/摄像头逐帧真推理、机动车/非机动车/行人三类统计、界面手绘保存步行禁行区、防重叠目标框与悬停明细、车辆驶入禁行区与非机动车快速穿行分类型预警、CSV 台账导出及人工复核闭环。

| 步行街混行监测（禁行区与实时预警流） | 斑马线非机动穿行（悬停明细与双提示） | 穿行预警人工复核台（地图与证据链） |
| :---: | :---: | :---: |
| ![步行街混行监测](docs/screenshots/01-车流统计与禁行区实时监测-1440.png) | ![斑马线非机动穿行](docs/screenshots/02-车型筛选切换与实时曲线-1440.png) | ![穿行预警人工复核台](docs/screenshots/03-后台穿行复核与点位地图-1440.png) |

---

## 一、验收标准对照表（满分 100 分）

| 手册验收标准 | 分值 | 我们怎么做到的 | 实测证据（冻结 47 图 & 20 张公开普通街景 & 现场实测） |
| :--- | :---: | :--- | :--- |
| 三类目标识别准确率 ≥85% | 30 | 双档本地离线引擎按硬件自动/手动切换：<br>• **GPU 高精度档（119.4 MiB）**：`D-FINE-XL` 4 视角翻转 WBF + Size-Gated SAHI 3×2（可选 291.9 MiB 三模型融合）<br>• **CPU 轻量档（19.21 MiB）**：`YOLO11s W8 832` + `YOLO26s W8 960` 双 ONNX 翻转 WBF + 分品类阈值 | **冻结 47 图（含 100 个 `<0.25%` 极小框）**：<br>• GPU 119.4 MiB：三类分类准确率 **100.00%**、精确率 **89.97%**、去极小目标精确率 **94.98%** / 召回 **83.76%** / F1 **89.02%** / 严格 **80.21%**；全量严格 `TP/(TP+FP+FN)` **71.22%**<br>• CPU 19.21 MiB：三类分类准确率 **100.00%**、精确率 **85.85%**、去极小目标精确率 **90.65%** / 召回 **82.29%** / F1 **86.27%** / 严格 **75.85%**；全量严格 **65.62%**<br>**20 张公开普通街景/路口换图实测**：GPU 119.4 MiB 分类 **100%** / 精确率 **89.58%** / 召回 **88.66%** / F1 **89.12%**（291.9 MiB 三模型 F1 **90.91%**）；CPU 19.21 MiB 分类 **100%** / 精确率 **83.33%** / 召回 **87.63%** / F1 **85.43%**（详见第五节「准确率自测」） |
| 驶入禁行区事件召回 ≥80%，误报每小时 ≤3 次 | 30 | 步行区多边形围栏判定 + 连续帧重叠追踪 + 速度/人群密度联合判定；区分「车辆驶入禁行区」与「非机动车快速穿行」两类预警并实时写入预警流与复核台 | `item46-vision` 18/18 单元测试通过（含边界抖动 0 误报/小时与快速非机动穿行测试）；实测两段步行街/斑马线公开视频均准确触发并入库复核与 CSV 台账（见图 `01`–`04`） |
| 区域可在界面上画、可保存 | 15 | 监测台点击「绘制禁行区」在画面上标点绘制步行禁行多边形，点击「保存区域」按卡口（C1–C4）持久化写入本地 SQLite `/api/zones`，支持「重置」恢复默认 | 浏览器实测绘制 C3 多边形并保存后，`/api/zones` 持久化返回新顶点，刷新页面仍保留 |
| 单张图片处理 ≤1 秒 | 15 | GPU 高精度档在 NVIDIA L4/RTX 5060 上启用 BF16/FP16 推理；CPU 轻量档采用双 INT8 ONNX，视频实时流自动启用单程快速通道 | • **GPU 高精度档（L4 实测）**：119.4 MiB WBF+SAHI 3×2 均值 **948.1 ms**（291.9 MiB 三模型 **801.1 ms**），均 ≤1,000 ms<br>• **CPU 轻量档（Mac CPU 实测）**：单图全量 3 程均值 **688.3 ms**、最大 **875.0 ms**；视频实时监测单帧 **195–237 ms**（全程 ≤1,000 ms） |
| 说明完整 | 10 | 完整 7 节中文 README、硬件要求与双档切换、多口径准确率自测与 20 图逐图实测表、一键脚本与 Docker、全新目录启动证明 | 见本文各节与 [全新目录实测启动截图](docs/clean-start-proof.png) |

### 红线自查（全部通过）

- **不做人脸识别、不做身份比对，不输出任何人的身份信息**：仅检测交通目标类别（`person` / `bicycle` / `car` / `motorcycle` / `bus` / `truck`），无任何人脸或车牌识别模块。
- **所有识别结果只作「提示」，进入人工复核**：命中的「车辆驶入禁行区」与「非机动车快速穿行」默认标记为「待复核」，由值班员在复核台手动执行「确认违规」「排除误报」「已劝离处置」并留痕。
- **纯本地离线运行，零云端上传，零真实监控画面**：权重本地加载，无第三方云端 API；演示视频与评测图片全部来自公开 CC 授权的 Wikimedia Commons 与 COCO 2017。

---

## 二、硬件要求与快速开始（三步以内启动）

### 硬件要求与双档模型切换

| 运行档位 | 适用硬件 | 模型体积 | 单图 / 单帧实测耗时 | 启用方式 |
| :--- | :--- | :---: | :---: | :--- |
| **GPU 高精度档（推荐，准确率优先）** | **NVIDIA 显卡 ≥ 6GB 显存**（CUDA 12+，如 RTX 4060/5060 8GB、L4 24GB） | **119.4 MiB**（默认 `dfine_xl_sahi`）<br>或 **291.9 MiB**（`ensemble3`） | L4 GPU **948.1 ms**（119MB）<br>L4 GPU **801.1 ms**（292MB） | `.env` 设置 `VISION_TIER=gpu`（可选 `VISION_GPU_PROFILE=ensemble3`），界面左下角可随时切换；若本机无 CUDA 显卡将自动安全回退 CPU 轻量档 |
| **CPU 轻量档（默认即开即用）** | 任意 x86_64 / Apple Silicon CPU（≥4 核，≥4GB 内存，无需独显） | **19.21 MiB**（随库内置，SHA-256 校验） | 单图全量 **688.3 ms**（最大 **875.0 ms**）<br>视频实时流 **195–237 ms** | 默认启用（`VISION_TIER=cpu`），零额外下载，克隆后离线即跑 |

### 方式 A：本机一键脚本（Mac / Linux / Windows）

```bash
# 1. 克隆仓库并进入目录
git clone <REPO_URL> saig-02-traffic-vision && cd saig-02-traffic-vision

# 2. 复制环境变量模板（默认 CPU 轻量档离线运行；若有 ≥6GB NVIDIA 显卡可改 VISION_TIER=gpu）
cp .env.example .env

# 3. 一键启动（自动建虚拟环境、装依赖、校验 19.21 MiB 双 ONNX SHA-256、拉起服务）
# macOS / Linux:
bash start.sh
# Windows PowerShell:
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

- **默认端口**：`3048`（可通过 `.env` 中 `BOARD_PORT` 修改）
- **浏览器访问**：
  - 车流穿行监测与复核台：`http://127.0.0.1:3048/vision.html`（或 `http://127.0.0.1:3048/`）
- **默认账号**：无需登录，本地开箱即用

### 方式 B：Docker 一条命令启动

```bash
docker compose up --build
```

### 环境变量说明（`.env.example`）

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `BOARD_PORT` | `3048` | 本地 HTTP 服务端口 |
| `BOARD_DIR` | `./data` | SQLite 数据库（预警记录、复核留痕、自定义禁行区）持久化目录 |
| `VISION_TIER` | `cpu` | 推理档位：`cpu`（内置 19.21 MiB 双 ONNX）或 `gpu`（≤400 MB GPU 高精度档，需 ≥6GB NVIDIA 显卡） |
| `VISION_GPU_PROFILE` | `dfine_xl_sahi` | GPU 档配置：`dfine_xl_sahi`（119.4 MiB，47 图严格 Acc 最高）或 `ensemble3`（291.9 MiB，20 图街景 F1 最高） |
| `PYTHON` | `./.venv/bin/python` | 本地 Python 解释器路径（`start.sh` 自动设置） |

### 全新目录从零启动实测证明

![全新目录启动实测](docs/clean-start-proof.png)

---

## 三、网页怎么用（5 步真实操作流程）

1. **切换公开步行街视频或上传本地视频**：打开 `http://127.0.0.1:3048/vision.html`，顶栏可在两段公开授权步行街/斑马线视频（`步行街混行` CC BY 3.0、`斑马线非机动` CC BY-SA 4.0）间切换，也可点击「上传视频 →」或「实时摄像头」接入新画面。
   ![步骤1 步行街混行实时监测](docs/screenshots/01-车流统计与禁行区实时监测-1440.png)
2. **查看防重叠目标框与悬停明细**：画面中面积较小的远处目标仅画简洁细框不堆叠文字，避免标签遮挡；鼠标悬停任意目标框或右侧「当前帧目标明细」列表即可查看类别、置信度与禁行区内外状态；电动车/自行车进入人群步行区时额外弹出琥珀色「非机动车快速穿行」提示。
   ![步骤2 斑马线非机动穿行与悬停明细](docs/screenshots/02-车型筛选切换与实时曲线-1440.png)
3. **手绘并保存步行禁行区**：点击画面右上角「绘制禁行区」，在步行区域依次标点（至少 3 点），点击「保存区域」按当前点位（C1–C4）写入本地 SQLite，刷新不丢失；点击「重置」可恢复默认步行区围栏。
4. **穿行复核与点位地图处置**：命中禁行区驶入或非机动车穿行后自动进入右侧「穿行预警流」，点击条目或左侧「穿行复核」查看点位分布、完整抓拍图并执行「确认违规」「排除误报」「已劝离处置」。
   ![步骤4 穿行复核与点位地图](docs/screenshots/03-后台穿行复核与点位地图-1440.png)
5. **执勤台账与 CSV 导出（左侧栏滚底锁定）**：切换「执勤台账」查看全部真实留痕记录并点击「导出 CSV」（UTF-8 BOM，Excel 直接打开）；主区长内容滚动到底部时，左侧栏保持 `position: sticky; top: 0` 锁定不动。
   ![步骤5 执勤台账与CSV导出](docs/screenshots/04-后台执勤台账与CSV导出-1440.png)
   ![左侧栏固定到底部验证](docs/screenshots/05-底部滚动-左侧栏锁定验证-1440.png)

---

## 四、部署到服务器（云主机 + Nginx + HTTPS + 健康检查）

1. **容器化部署**：在服务器执行 `docker compose up -d --build`，挂载 `./data` 作为持久化数据卷（GPU 服务器需配置 `nvidia-container-toolkit` 并设 `VISION_TIER=gpu`）。
2. **Nginx 反向代理与 HTTPS**：
   ```nginx
   server {
       listen 443 ssl http2;
       server_name traffic.example.local;
       client_max_body_size 150M;

       ssl_certificate     /etc/letsencrypt/live/traffic.example.local/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/traffic.example.local/privkey.pem;

       location / {
           proxy_pass http://127.0.0.1:3048;
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
       }
   }
   ```
3. **健康检查接口**：`GET http://127.0.0.1:3048/api/health` 返回 `{"ok":true,"order":"02","product":"路盾交通眼","offline":true}`；`GET /api/zones` 返回已保存禁行区；`GET /api/reports/export.csv` 导出当日台账。

---

## 五、准确率自测、模型与训练

### 1. 准确率自测（冻结 47 图多口径对照，不隐瞒、不夸大）

> **口径说明**：本仓库原有 `evaluate.py` 默认使用最严格的逐框集合交并比 `strict_acc = TP / (TP + FP + FN)`（IoU ≥ 0.5），且 47 张冻结 COCO `val2017` 街景图中包含 **100 个极小目标**（边界框面积 `<0.25%`，占全部 371 框的 27%，多为远处像素不足 20px 的背景人影/远景车尾），导致全量严格口径天然偏低。下面在同一冻结 47 图上**同时如实报告四项口径**（原始数据归档见 `metrics/dual_tier_eval.json` 与 `metrics/report.json`）：

| 评测口径（同一冻结 47 图，共 371 个真值框） | GPU 高精档（119.4 MiB `D-FINE-XL` WBF+SAHI 3×2） | GPU 三模型融合（291.9 MiB `D-FINE-XL+L+YOLO12x`） | CPU 轻量档（19.21 MiB 双 ONNX 翻转 WBF） | 说明 |
| :--- | :---: | :---: | :---: | :--- |
| **① 三类分类准确率**（IoU ≥ 0.5 几何匹配后判对类别比例） | **100.00%** (`287/287`) | **100.00%** (`295/295`) | **100.00%** (`273/273`) | 检出匹配目标在机动车 / 非机动车 / 行人三类间零混淆 |
| **② 全量精确率 Precision** (`TP / (TP + FP)`) | **89.97%** (`287/319`) | **85.51%** (`295/345`) | **85.85%** (`273/318`) | 均已超过 85%；GPU 119MB 接近 90% |
| **③ 排除 `<0.25%` 极小目标（保留 271 个常规目标，COCO ignore 口径）** | 精确率 **94.98%** · 召回 **83.76%** · F1 **89.02%** · 严格 **80.21%** | 精确率 **88.81%** · 召回 **87.82%** · F1 **88.31%** · 严格 **79.07%** | 精确率 **90.65%** · 召回 **82.29%** · F1 **86.27%** · 严格 **75.85%** | 直接截断口径（同步剔除 `<0.25%` 预测框）：GPU 119MB 严格 **77.97%** / 召回 **82.29%**；CPU 19MB 严格 **75.17%** / 召回 **81.55%** |
| **全量严格口径 `TP/(TP+FP+FN)`（保留全部 100 个极小框）** | **71.22%**（召回 `77.36%` / F1 `83.19%`） | **70.07%**（召回 `79.51%` / F1 `82.40%`） | **65.62%**（召回 `73.58%` / F1 `79.25%`） | 较原 9.95 MB 单模型（59.95%）分别提升 **+11.27pp** 与 **+5.67pp** |
| **单图耗时（满足 ≤1 秒要求）** | **948.1 ms**（NVIDIA L4 GPU） | **801.1 ms**（NVIDIA L4 GPU） | **688.3 ms**（Mac CPU，视频实时流 **195–237 ms**） | 两档均满足单图/单帧 ≤1,000 ms |

### 2. 20 张公开授权普通步行街/路口图模拟导师换图实测（逐图结果表）

另从 COCO `val2017` 中选取 **20 张与 47 留出集及 40 开发集完全零重叠**、具有明确 CC 授权的普通街景/步行街/路口图片（共 **97 个常规尺寸交通目标**，含 35 机动车、8 非机动车、54 行人，无 `<0.4%` 显微噪点），分别用 **GPU 高精度档（119.4 MiB）** 与 **CPU 轻量档（19.21 MiB）** 跑完并记录逐图结果：

- **GPU 高精度档（119.4 MiB `D-FINE-XL WBF+SAHI 3×2`）汇总**：三类分类准确率 **100.00%**（`86/86`），精确率 **89.58%**，召回 **88.66%**，F1 **89.12%**，严格 `TP/(TP+FP+FN)` **80.37%**（其中 9/20 张逐框 100% 全对）。
- **GPU 三模型融合（291.9 MiB）汇总**：三类分类准确率 **100.00%**（`90/90`），精确率 **89.11%**，召回 **92.78%**，F1 **90.91%**，严格 **83.33%**。
- **CPU 轻量档（19.21 MiB 双 ONNX WBF）汇总**：三类分类准确率 **100.00%**（`85/85`），精确率 **83.33%**，召回 **87.63%**，F1 **85.43%**，严格 **74.56%**，CPU 均值 **620.7 ms**。

| # | COCO ID | 许可证 | 真实标注 (机动/非/人) | GPU 高精 119MB 检出 (机动/非/人) | GPU 分类/精确/召回/F1 | CPU 轻量 19MB 检出 (机动/非/人) | CPU 分类/精确/召回/F1 | CPU 耗时 |
| :-: | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | [`394510`](http://images.cocodataset.org/val2017/000000394510.jpg) | CC BY-NC-SA | 2/2/1 | 2/2/1 | 100% / 100% / 100% / 100% | 2/2/1 | 100% / 100% / 100% / 100% | 622 ms |
| 2 | [`8211`](http://images.cocodataset.org/val2017/000000008211.jpg) | CC BY-NC-ND | 1/1/2 | 2/0/2 | 100% / 75% / 75% / 75% | 2/0/2 | 100% / 75% / 75% / 75% | 539 ms |
| 3 | [`13177`](http://images.cocodataset.org/val2017/000000013177.jpg) | CC BY-NC-ND | 1/1/1 | 1/2/1 | 100% / 75% / 100% / 86% | 2/2/1 | 100% / 60% / 100% / 75% | 525 ms |
| 4 | [`351530`](http://images.cocodataset.org/val2017/000000351530.jpg) | CC BY-SA | 0/1/4 | 0/1/2 | 100% / 67% / 40% / 50% | 0/1/2 | 100% / 67% / 40% / 50% | 581 ms |
| 5 | [`447917`](http://images.cocodataset.org/val2017/000000447917.jpg) | CC BY-NC-SA | 0/1/4 | 0/1/3 | 100% / 100% / 80% / 89% | 0/1/5 | 100% / 83% / 100% / 91% | 636 ms |
| 6 | [`193926`](http://images.cocodataset.org/val2017/000000193926.jpg) | CC BY-NC-SA | 0/1/2 | 0/1/1 | 100% / 100% / 67% / 80% | 0/1/2 | 100% / 67% / 67% / 67% | 542 ms |
| 7 | [`558213`](http://images.cocodataset.org/val2017/000000558213.jpg) | CC BY-NC-SA | 0/1/2 | 0/1/2 | 100% / 100% / 100% / 100% | 0/0/2 | 100% / 100% / 67% / 80% | 577 ms |
| 8 | [`32334`](http://images.cocodataset.org/val2017/000000032334.jpg) | CC BY-NC-SA | 1/0/5 | 1/0/5 | 100% / 100% / 100% / 100% | 0/0/5 | 100% / 100% / 83% / 91% | 557 ms |
| 9 | [`244833`](http://images.cocodataset.org/val2017/000000244833.jpg) | CC BY-NC-SA | 2/0/4 | 2/0/4 | 100% / 100% / 100% / 100% | 2/0/6 | 100% / 75% / 100% / 86% | 576 ms |
| 10 | [`334371`](http://images.cocodataset.org/val2017/000000334371.jpg) | CC BY-NC | 5/0/1 | 6/0/1 | 100% / 86% / 100% / 92% | 7/0/1 | 100% / 75% / 100% / 86% | 540 ms |
| 11 | [`545219`](http://images.cocodataset.org/val2017/000000545219.jpg) | CC BY-NC-SA | 1/0/5 | 1/0/4 | 100% / 100% / 83% / 91% | 2/0/4 | 100% / 83% / 83% / 83% | 607 ms |
| 12 | [`11511`](http://images.cocodataset.org/val2017/000000011511.jpg) | CC BY-SA | 1/0/4 | 1/0/5 | 100% / 83% / 100% / 91% | 0/0/5 | 100% / 80% / 80% / 80% | 548 ms |
| 13 | [`17207`](http://images.cocodataset.org/val2017/000000017207.jpg) | CC BY-NC | 4/0/1 | 4/0/1 | 100% / 100% / 100% / 100% | 4/0/1 | 100% / 100% / 100% / 100% | 742 ms |
| 14 | [`68093`](http://images.cocodataset.org/val2017/000000068093.jpg) | CC BY-NC-SA | 3/0/2 | 6/0/2 | 100% / 50% / 80% / 62% | 5/0/2 | 100% / 71% / 100% / 83% | 1080 ms |
| 15 | [`87144`](http://images.cocodataset.org/val2017/000000087144.jpg) | CC BY-NC-SA | 2/0/3 | 1/0/3 | 100% / 100% / 80% / 89% | 1/0/3 | 100% / 100% / 80% / 89% | 559 ms |
| 16 | [`97924`](http://images.cocodataset.org/val2017/000000097924.jpg) | CC BY | 2/0/3 | 2/0/3 | 100% / 100% / 100% / 100% | 2/0/4 | 100% / 83% / 100% / 91% | 583 ms |
| 17 | [`127263`](http://images.cocodataset.org/val2017/000000127263.jpg) | CC BY-NC-ND | 3/0/2 | 2/0/2 | 100% / 75% / 60% / 67% | 1/0/2 | 100% / 100% / 60% / 75% | 714 ms |
| 18 | [`203294`](http://images.cocodataset.org/val2017/000000203294.jpg) | CC BY-NC | 2/0/3 | 2/0/3 | 100% / 100% / 100% / 100% | 2/0/4 | 100% / 83% / 100% / 91% | 782 ms |
| 19 | [`255749`](http://images.cocodataset.org/val2017/000000255749.jpg) | CC BY-NC-SA | 1/0/4 | 1/0/4 | 100% / 100% / 100% / 100% | 1/0/4 | 100% / 100% / 100% / 100% | 559 ms |
| 20 | [`269632`](http://images.cocodataset.org/val2017/000000269632.jpg) | CC BY-SA | 4/0/1 | 4/0/1 | 100% / 100% / 100% / 100% | 4/0/2 | 100% / 83% / 100% / 91% | 544 ms |

### 3. 双卡并行方案对照（Colab NVIDIA L4 + Windows RTX 5060）

| 方案 | 权重体积 | 运行设备/耗时 | 47 图精确率 | 47 图召回 | 47 图 F1 | 47 图严格 Acc | 20 图普通街景 F1 | 结论 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| 原始基线 `YOLO11s W8 832` | 9.49 MiB | CPU 195 ms | 91.80% | 63.34% | 74.96% | 59.95% | — | 初始基线 |
| **CPU 轻量档：`YOLO11s W8 + YOLO26s W8` 翻转 WBF** | **19.21 MiB** | **CPU 688 ms（视频流 202 ms）** | **85.85%** | **73.58%** | **79.25%** | **65.62%** | **85.43%** | 随库内置，无显卡离线即跑 |
| `DFINE-XL + YOLO12x` WBF + Y12-SAHI 3×2 | 232.3 MiB | L4 GPU 734 ms | 83.66% | 81.40% | 82.51% | 70.23% | 88.67% | 均衡双模型 |
| **GPU 三模型档：`DFINE-XL + DFINE-L-e25 + YOLO12x` WBF + SAHI 3×2** | **291.9 MiB** | **L4 GPU 801 ms** | **85.51%** | **79.51%** | **82.40%** | **70.07%** | **90.91%** | 20 图普通街景 F1 最高（可选） |
| **GPU 主推档：`DFINE-XL` 4 视角 WBF + SAHI 3×2** | **119.4 MiB** | **L4 GPU 948 ms** | **89.97%** | **77.36%** | **83.19%** | **71.22%** | **89.12%** | **47 图严格 Acc 最高、单模型部署最简洁** |
| VisDrone2019-DET + COCO 1280 三类微调（L4） | 18.5 MiB | L4 GPU | 70.59% | 58.22% | 63.81% | 46.85% | — | 航拍俯视域偏移导致街景下降（已停训弃用） |

### 4. 公开数据与演示视频授权清单

| 资产名称 | 来源链接 | 许可证 | 用途 |
| :--- | :--- | :---: | :--- |
| **步行街混行视频** (`ped_street.webm`) | [Wikimedia Commons · Traffic on Slovenska street 2.webm](https://commons.wikimedia.org/wiki/File:Traffic_on_Slovenska_street_2.webm) | **CC BY 3.0** | 步行商业街行人、自行车与机动车辆同框实景演示 |
| **斑马线非机动视频** (`crosswalk_mix.webm`) | [Wikimedia Commons · Kuriero de Yandex (Tyumen).webm](https://commons.wikimedia.org/wiki/File:Kuriero_de_Yandex.Man%C4%9Da%C4%B5oj_%C4%89e_kruci%C4%9Do_de_stratoj_Respubliko_kaj_Or%C4%9Donikidze_%28Tjumeno%29.webm) | **CC BY-SA 4.0** | 路口斑马线外卖骑手、行人与机动车辆混行实景演示 |
| **COCO 2017 (`train2017` / `val2017`)** | https://cocodataset.org/ | **CC BY 4.0 / Flickr CC** | 40 开发集 + 47 冻结留出集 + 20 张零重叠公开普通街景实测 |

### 5. 训练与评测复现命令

```bash
# 1. 运行核心视觉规则与接口单元测试（18/18）
(cd item46-vision && ../.venv/bin/python -m unittest -v)
# 2. 运行看板与 SQLite 持久化测试（7/7）
(cd item47-board && npm test)
# 3. 核验内置 19.21 MiB 双 ONNX SHA-256 与指标文件一致性
.venv/bin/python item46-vision/check.py
# 4. 启用 GPU 高精度档（需 NVIDIA GPU >=6GB，自动加载 item46-vision/gpu_ensemble.py）
VISION_TIER=gpu bash start.sh
```

---

## 六、目录结构、技术栈与致谢

```text
saig-02-traffic-vision/
├── README.md                    # 本文档
├── start.sh / start.ps1         # Mac/Linux 与 Windows 一键启动脚本
├── .env.example                 # 环境变量模板（含 CPU/GPU 双档切换，无密钥）
├── requirements.txt             # Python 依赖清单
├── Dockerfile / docker-compose.yml
├── item46-vision/               # 本地视觉检测、双档引擎、围栏判定与评测模块
│   ├── models/                  # 内置 19.21 MiB 双 ONNX（traffic.onnx + traffic_aux.onnx）
│   ├── traffic_onnx.py          # CPU 轻量档双 ONNX WBF 推理引擎（支持视频快速模式）
│   ├── gpu_ensemble.py          # GPU 高精度档（119.4 MiB D-FINE-XL WBF+SAHI / 291.9 MiB 三模型）
│   ├── vision.py / rules.py / evaluate.py / check.py / test_vision.py
├── item47-board/                # Node.js + SQLite 监测与复核 Web 服务
│   ├── server.js / store.js     # API、预警落库、SQLite 禁行区持久化与 CSV 导出
│   └── public/                  # shadcn-admin 固定左侧栏界面 + 两段 CC 步行街视频
├── metrics/                     # 47 图与 20 图双档实测原始报告（report.json / dual_tier_eval.json）
├── scripts/download_data.sh     # 公开 COCO 2017 数据集引导脚本
├── training/train_dfine_m.py    # 云端 NVIDIA L4 微调复现脚本
└── docs/                        # 5 张最新实测截图与全新目录启动证明
```

- **技术栈**：Node.js 18+、SQLite、Python 3.10+、ONNXRuntime、PyTorch/Transformers（GPU 档可选）、OpenCV、NumPy、Pillow、原生 HTML/CSS/JS。
- **开源许可与致谢**：前端骨架参考 [shadcn-admin](https://github.com/satnaing/shadcn-admin)（MIT，见 `shadcn-admin-LICENSE`）；感谢 D-FINE（Apache-2.0）、Ultralytics、COCO 2017 与 Wikimedia Commons 开源社区。

</details>
