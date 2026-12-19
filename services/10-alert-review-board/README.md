# 平安街区统一预警看板与人工复核闭环

**[项目说明](DELIVERY.md)** · [五张关键截图](docs/screenshots/) · [训练与评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-10)

从地图选一个点位，查看对应图片、记录处置结果，再核对当天的值班日报。

相同事件重复送达只统计一次。公共大屏不显示抓拍图片，值班日报可以导出。

<details>
<summary>查看安装步骤、模型说明与详细测试</summary>


面向基层街面值班场景的一体化预警汇聚与人工复核工作台：将各类离线视觉线索汇聚到同一张街区实景地图与工单流，支持点位—列表—放大图三者联动、「确认 / 误报 / 已处置」可追溯闭环、一键导出 Excel 值班日报以及无图公共大屏安全投屏。

| 值班复核主看板（高德实景地图 + 点位扇区联动） | 处置闭环与值班日报统计 | 移动端 390px 现场复核 |
| :---: | :---: | :---: |
| ![值班复核主看板](docs/screenshots/01-desktop-board-home.png) | ![值班日报与分类统计](docs/screenshots/04-desktop-daily-breakdown.png) | ![移动端390px复核](docs/screenshots/05-mobile-390-board.png) |

---

## 1. 验收标准对照表与红线自查

逐条对照发单手册《#10 统一预警看板与人工复核闭环》（江岸区公安分局 · T01 公共安全视觉 AI · A 级 80 分）：

| 序号 | 验收标准（手册原文） | 分值 | 我们怎么做到的 | 实测证据 |
| :---: | :--- | :---: | :--- | :--- |
| 1 | 地图点位、列表、截图三者联动 | 30 | 接入高德 JS API 2.0 浅色实景地图（武汉江岸黎黄陂路/巴公房子 4 点位 C1–C4），无网/无 Key 自动回退本地 Leaflet 离线矢量底图；点击地图点位筛选列表，选中提示同步定位并绘制朝向扇区与脉冲波纹，右侧即时联动展示证据放大图与多帧画廊 | `npm test` 7/7 通过；[点位联动截图](docs/screenshots/02-desktop-site-filter-cone.png)、[11帧画廊截图](docs/screenshots/03-desktop-conflict-11frames.png) |
| 2 | 复核和处置记录完整、可追溯 | 30 | 每条提示提供「确认 / 误报 / 已处置」三态复核按钮，填写备注与值班席位后写入本地 SQLite（WAL 模式持久化），保存时间戳、操作席位、状态变更链，支持跨日刷新回溯与详情抽屉核验 | 全按钮实测 26/26 通过；[闭环留痕截图](docs/screenshots/evidence-03-review-closed-audit.png) |
| 3 | 日报自动生成 | 15 | 后端 `GET /api/reports/daily` 按日期与来源实时聚合总数、待复核、已确认、误报、已处置、点位分布与类型分布；支持一键打印和 `GET /api/reports/daily.csv` 导出 UTF-8 BOM Excel 表格 | [值班日报截图](docs/screenshots/04-desktop-daily-breakdown.png)，CSV 实测含完整字段与中文不乱码 |
| 4 | 界面在大屏和手机上都能用 | 15 | 响应式布局兼容 1440px 桌面值班屏、3147 端口无图公共大屏（强制剥离证据图片与内部链接防隐私外泄）及 390px 手机端窄屏；桌面左侧栏 sticky 锁定不随正文滚动 | [无图公共大屏](docs/screenshots/06-public-screen-no-image.png)、[手机端390px](docs/screenshots/05-mobile-390-board.png)、[底部固定侧栏](docs/screenshots/sticky-bottom-10.png) |
| 5 | 说明完整 | 10 | 本 README 含一键启动、Docker、全步骤操作截图、服务器部署、架构与红线核验说明，已在全新空目录从零启动验证 | [全新目录冷启动证明](docs/clean-start-proof.png) |

### 红线自查（全部通过，0 违例）

- [x] **不做人脸识别、不做身份比对、不输出任何个人身份信息**：看板仅记录事件号、摄像头编号、时间与场景类别，无姓名/身份证/人脸特征字段；上传证据前 `exifr` 自动校验并拒绝携带 GPS 定位的敏感原图。
- [x] **所有识别结果只作“提示”，进入人工复核**：系统不自动定性、不自动处置，所有工单默认进入「待复核」队列，必须由值班员人工点击「确认 / 误报 / 已处置」并留痕。
- [x] **本地离线运行、不上传真实图片到第三方云端**：SQLite 数据库与服务均运行于本地；高德底图仅在配置本地 Key 时加载只读地图瓦片（安全密钥经本机 `/_AMapService` 反代注入，绝不下发前端），不上传任何抓拍图片；无网或未配 Key 时自动无缝回退本地离线底图。
- [x] **无图大屏隐私隔离**：3147 端口公共大屏模式由后端硬编码剥离所有图片数据与内部跳转，杜绝公共区域泄露画面。

---

## 2. 快速开始（3 步以内跑起来）

### 方式一：本地一键启动（Mac / Linux / Windows）

前置条件：**Node.js >= 22.5**（使用内置 `node:sqlite`，无需额外编译 C++ 驱动）。

```bash
# 1. 进入项目目录
cd saig-10-alert-board

# 2. 一键安装依赖并启动（Mac / Linux）
bash start.sh
# Windows 双击运行或执行：
# start.bat
```

### 方式二：Docker Compose 一条命令启动

```bash
docker compose up --build
```

### 环境变量说明（`.env.example`）

仓库中仅包含占位模板 `.env.example`，**不含任何真实密钥**。不配置也能离线完整运行：

| 变量名 | 是否必填 | 说明 |
| :--- | :---: | :--- |
| `BOARD_PORT` | 否 | 值班看板端口，默认 `3047`（无图大屏自动监听 `BOARD_PORT + 100`，默认 `3147`） |
| `BOARD_HOST` | 否 | 允许的局域网访问主机名或 IP，默认 `127.0.0.1` |
| `BOARD_PASS` | 否 | 局域网远程访问时的 Basic Auth 密码（用户名 `desk`），仅本机访问时无需密码 |
| `AMAP_CC_KEY` | 否 | 高德 JS API 2.0 Key（配置后启用实景浅色街道地图，不配置则自动使用本地离线矢量地图） |
| `AMAP_CC_SECURITY_CODE` | 否 | 高德安全密钥，仅由本机后端 `/_AMapService/*` 代理使用，永不下发浏览器 |
| `AMAP_ENV_FILE` | 否 | 可选，指向外部 `.env` 文件路径，优先级高于当前目录 `.env` |

### 启动后访问地址与默认账号

| 入口 | 默认地址 | 说明 |
| :--- | :--- | :--- |
| 值班复核主看板 | `http://127.0.0.1:3047/` | 地图点位 + 提示列表 + 证据放大图 + 人工复核 + 日报导出（本机免登录） |
| 无图公共大屏 | `http://127.0.0.1:3147/` | 公共区域投屏专用，仅展示点位热区与统计，后端强制不返回图片 |
| 局域网复核账号 | 用户名 `desk` | 仅在设置 `BOARD_PASS` 后开启 Basic Auth |
| 健康检查接口 | `GET http://127.0.0.1:3047/api/health` | 返回 `{"ok":true,"service":"saig-alert-board","screen":false,"amap":...}` |

运行内置自动化测试（7 项接口与安全隔离校验）：

```bash
npm test
```

---

## 3. 网页怎么用（按真实操作顺序）

1. **打开值班复核主看板**：浏览器访问 `http://127.0.0.1:3047/`，默认展示「真实记录」实时工作台（无写死假数据干扰，亦可按需切换到演练视图查看历史样本）。

   ![步骤1-打开主看板](docs/screenshots/01-desktop-board-home.png)

2. **接收外部视觉模块或现场工具推送的预警**：当管制刀具识别（3046）、跨镜轨迹或人群密集分析工具提交线索时，看板实时入库并在街区地图标出对应摄像头点位（C1 入口 / C2 转角 / C3 广场 / C4 出口）。

   ![步骤2-真实视觉线索推送入库](docs/screenshots/evidence-01-vision-to-board-input.png)

3. **点击地图点位筛选对应预警**：在左侧街区地图点击任一点位图标（如 `C3 广场`），中间列表立即联动筛选该点位提示，同时地图绘制摄像头朝向扇区与脉冲圈。

   ![步骤3-地图点位与朝向扇区联动](docs/screenshots/02-desktop-site-filter-cone.png)

4. **查看证据放大图与多帧连续回放**：点击列表中任一预警条目，右侧面板立即加载高清证据图、抓拍时间与场景标签；对于多帧动态事件（如肢体冲突/聚集过程），可直接翻看全部关键帧画廊。

   ![步骤4-多帧证据图联动核验](docs/screenshots/03-desktop-conflict-11frames.png)

5. **执行人工复核与处置留痕**：值班员点击右侧「确认 / 误报 / 已处置」按钮，录入复核席位与简短处置说明，提交后状态即时更新并写入本地 SQLite 审计日志，刷新页面记录不丢失。

   ![步骤5-人工复核闭环留痕](docs/screenshots/evidence-03-review-closed-audit.png)

6. **查看与导出值班日报（Excel CSV）**：点击顶部「值班日报」查看当日按状态与类型拆分的实时统计图表，点击「导出 CSV」即可下载标准 UTF-8 BOM 表格并在 Excel 直接打开；公共区域可同步打开 `http://127.0.0.1:3147/` 投屏。

   ![步骤6-值班日报与CSV导出](docs/screenshots/04-desktop-daily-breakdown.png)

---

## 4. 部署到服务器（云主机 / 内网服务器 + Nginx + HTTPS）

1. **准备服务器环境**：Ubuntu 22.04 / 24.04 安装 Node.js 22.x（或 Docker Engine），将代码放至 `/opt/saig-alert-board`，执行 `npm install --omit=dev`。
2. **托管常驻进程**（推荐使用 `systemd` 或 `docker compose up -d`）：
   ```ini
   # /etc/systemd/system/saig-board.service
   [Unit]
   Description=SAIG Unified Alert Board
   After=network.target

   [Service]
   WorkingDirectory=/opt/saig-alert-board
   Environment=BOARD_PORT=3047
   Environment=BOARD_ONLY=1
   Environment=AMAP_ENV_FILE=/etc/saig-board/.env
   ExecStart=/usr/bin/node /opt/saig-alert-board/server.js
   Restart=always

   [Install]
   WantedBy=multi-user.target
   ```
3. **Nginx 反向代理与 HTTPS**：
   ```nginx
   server {
       listen 443 ssl http2;
       server_name board.example.local;
       ssl_certificate     /etc/nginx/certs/fullchain.pem;
       ssl_certificate_key /etc/nginx/certs/privkey.pem;
       client_max_body_size 20m;

       location / {
           proxy_pass http://127.0.0.1:3047;
           proxy_set_header Host 127.0.0.1:3047;
           proxy_set_header X-Forwarded-Proto $scheme;
       }
   }
   ```
4. **健康检查接口**：负载均衡或监控探针轮询 `GET /api/health`，返回 HTTP `200` 且 `{"ok":true}` 即表示服务就绪。

---

## 5. 架构与模型说明

本系统作为统一预警汇聚与人工复核中枢，**本身模型体积为 0 MB**（零重型模型依赖，纯 Node.js + SQLite 轻量运行，可在 1C1G 边缘盒子或普通办公电脑毫秒级响应），通过标准化 HTTP JSON 接口 `POST /api/alerts` 接收来自前端本地视觉推理模块（管制刀具识别、跨镜轨迹溯源、人群密度分析等 ≤20MB 轻量离线模型）推送的结构化预警与压缩证据图。

---

## 6. 目录结构、技术栈、许可证与致谢

### 目录结构

```text
.
├── server.js            # Hono HTTP 服务、CSP 安全策略、双端口（3047 看板 / 3147 无图大屏）、CSV 导出
├── store.js             # Node 内置 node:sqlite 持久化引擎（WAL 模式、预警入库、复核留痕、日报聚合）
├── amap_proxy.js        # 高德 JS API 2.0 后端安全代理（自动检测密钥并支持离线无感回退）
├── test.js              # 7 项端到端自动化测试（建单、复核、日报、安全隔离、大屏去图）
├── start.sh / start.bat # Mac/Linux 与 Windows 一键启动脚本
├── Dockerfile           # Node 22 Alpine 最小镜像构建文件
├── docker-compose.yml   # 一键容器编排配置（自动挂载 ./data 持久化卷）
├── .env.example         # 高德地图与安全访问环境变量模板
├── public/              # 纯白底 + 固定侧栏响应式前端（index.html, app.js, style.css, motion.js, map.svg）
└── docs/                # 操作截图与全新目录启动验证记录
```

### 技术栈

- **后端**：Node.js >= 22.5（内置 `node:sqlite`）、Hono 5、`@hono/node-server`、`exifr`（GPS 隐私校验）
- **前端**：原生 HTML5 / CSS3 / ES Modules（零框架构建成本）、高德地图 JS API 2.0（可选在线底图）+ Leaflet 1.9.4 + `simpleheat`（本地离线底图与热力图）

### 许可证与数据来源

- 本仓库代码遵循 **MIT License**。
- 第三方开源依赖：`Hono` (MIT)、`Leaflet` (BSD-2-Clause)、`simpleheat` (BSD-2-Clause)、`exifr` (MIT)。
- 演示截图所使用的所有场景示例图均来自公开非监控开源数据集（COCO val2017 / CC-BY-4.0）或带显式与隐式 AI 标识的合成图片，**未使用任何真实街面监控画面**。

</details>
