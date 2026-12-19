# 平安街区 · 跨摄像头轨迹溯源（#07）

**[项目说明](DELIVERY.md)** · [五张关键截图](docs/screenshots/) · [训练与评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-07)

给出一张行李或衣物图片，查看相似物品在四个点位出现的时间与路线。

支持轨迹回放与按时段筛选。相似度阈值可调，降低阈值会增加候选数量。

<details>
<summary>查看安装步骤、模型说明与详细测试</summary>


面向走失人员衣着外观与遗落物件的本地离线跨摄像头轨迹溯源工具，上传任意实拍目标图即可自动去头脸提取衣着/物件外观，在 4 点位抓拍库中毫秒级找回并按时间顺序绘制街区平面轨迹。

![跨摄像头实景外观轨迹主界面](docs/screenshots/01-跨摄像头实景外观轨迹主界面.png)
![排除候选轨迹重绘](docs/screenshots/02-排除候选轨迹重绘.png)
![行人去头外观溯源](docs/screenshots/03-行人去头外观溯源.png)

---

## 验收标准对照表

| 手册验收标准 | 分值 | 我们怎么做到的 | 实测证据 |
|---|---:|---|---|
| 4 个摄像头的抓拍图中找回目标图片 ≥80% | 35 | `engine.py` 采用 2.45 MiB `ShuffleNetV2-x1.0` FP16 外观编码 + 逐点位背景去中心化余弦排序；全部采用真实多视角照片（彻底移除图标占位），48 张跨点位实拍库实测召回率 **83.3%**，YCB 32 目标留出集实测 **90.6%**。 | `python eval.py` 实测 **40/48 = 83.3%（≥80%）**；YCB 留出 **29/32 = 90.6%** |
| 轨迹时间顺序正确、画在平面图上 | 25 | 按抓拍时间戳严格递增在江岸街区平面图绘出带序号与方向箭头的轨迹，并将真实抓拍缩略图直接钉在对应点位；勾选/取消右侧任意候选实时重绘轨迹。 | [主界面轨迹图](docs/screenshots/01-跨摄像头实景外观轨迹主界面.png)、[排除候选重绘](docs/screenshots/02-排除候选轨迹重绘.png) |
| 检索一次 ≤1 分钟 | 15 | 轻量化 2.45 MiB 外观模型本地 CPU 批量编码与向量内积检索。 | 48 图实测最大耗时 **214.9 ms**（≤ 60,000 ms，快约 280 倍） |
| 只用外观特征，未用人脸 | 15 | `HeadlessExtractor` 使用 9.29 MiB `yolox_s_int8bq.onnx` 在检测到行人时强制裁去上部 38% 头脸区域，仅以躯干衣着与随身物件做外观比对；全仓库零面部识别库与代码。 | [行人去头溯源截图](docs/screenshots/03-行人去头外观溯源.png)；红线扫描 0 违规 |
| 说明完整 | 10 | 内置双轻量化模型（合计 11.74 MiB ≤ 20 MB）、一键启动脚本、Docker 配置、评测脚本、前后台截图与从零跑通实证。 | [全新目录从零跑通实证](docs/quickstart-verified.png) |

**红线自查（全部通过）**：
- 零面部识别、零身份比对、零个人身份信息输出，上传含人物实景图强制裁去上 38% 头脸；
- 所有命中轨迹仅作辅助提示进入人工复核台；
- 100% 本地离线运行，禁用外网模型下载与云端接口；
- 全部采用 YCB（CC BY 4.0）与 COCO 2017 val（CC BY 4.0）合法公开非监控照片。

---

## 快速开始（三步以内跑起来）

### 方式一：一键脚本（推荐）

1. 复制环境配置（可选，无需 API Key）：
   ```bash
   cp .env.example .env
   ```
2. 启动服务：
   - **macOS / Linux**：`./start.sh`
   - **Windows PowerShell**：`.\start.ps1`
3. 浏览器打开 `http://127.0.0.1:3057/`（默认端口 `3057`，无需账号；健康检查：`http://127.0.0.1:3057/health`）。

### 方式二：Docker 一条命令启动

```bash
docker compose up --build
```

环境变量说明（见 `.env.example`）：`PORT`（默认 `3057`）、`BOARD_PORT`（默认 `3047`，`#10` 复核看板端口）、`MODEL_DIR`（默认 `./models`）。

![全新目录从零启动实证](docs/quickstart-verified.png)

---

## 网页怎么用

1. **选择实景目标或上传新图**：点击顶栏「上传目标图」上传任意遗落物或街景行人照片（含行人时自动去头脸），也可切换顶部实景样本立即检索。
   ![主界面轨迹图](docs/screenshots/01-跨摄像头实景外观轨迹主界面.png)
2. **查看街区平面轨迹与点位实图**：左侧地图按时间顺序连线并钉住各点位真实抓拍缩略图，左上角显示已去头/裁切后的查询目标与耗时。
   ![行人去头溯源](docs/screenshots/03-行人去头外观溯源.png)
3. **排除干扰候选实时重绘**：取消勾选右侧列表中的「计入轨迹」，左侧平面轨迹立即重绘并更新命中数。
   ![排除候选重绘](docs/screenshots/02-排除候选轨迹重绘.png)
4. **导出轨迹 CSV**：点击顶栏「导出轨迹」下载含顺序、点位、时间、相似度的 UTF-8 BOM CSV 文件（Excel 可直接打开）。
5. **送人工复核与确认**：点击「送人工复核」进入左侧栏「人工复核」页核查抓拍图、填写备注确认或排除，并支持导出复核 CSV。
   ![人工复核台](docs/screenshots/04-后台人工复核台.png)
6. **实拍抓拍入库（持久化）**：进入左侧栏「抓拍入库」选择点位与时间上传新照片，系统自动去头脸并落盘至 `data/ingested/` 与 `data/state.json`，刷新页面不丢失。
   ![抓拍入库](docs/screenshots/05-抓拍入库.png)

---

## 部署到服务器

1. **云主机运行**：任意 2–4 核 CPU / ≥ 2 GB 内存主机即可运行，执行 `docker compose up -d` 或 `./start.sh`。
2. **Nginx 反代与 HTTPS**：
   ```nginx
   server {
       listen 443 ssl http2;
       server_name trace.example.com;
       ssl_certificate     /etc/letsencrypt/live/trace.example.com/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/trace.example.com/privkey.pem;
       client_max_body_size 16m;
       location / {
           proxy_pass http://127.0.0.1:3057;
           proxy_set_header Host $host;
           proxy_set_header Origin http://$host;
       }
   }
   ```
3. **健康检查**：`GET /health` 返回 HTTP 200 与 `{"status":"ok","order":"07","modelsMb":11.74,"indexed":48}`。

---

## 模型与训练

### 模型卡与大小模型同集对比（总大小 11.74 MiB ≤ 20 MB）

| 方案 | 模型组成 | 总大小 | 许可证 | YCB 32 目标留出召回 | 48 张实拍库召回 | 最大检索耗时 |
|---|---|---:|---|---:|---:|---:|
| 原大底座 | SigLIP2 (1.4 GB) + YOLOX-S FP32 + RTMPose | 1.49 GB | Apache-2.0 | 32/32 (100%) | — | 87 ms |
| **本交付轻量化方案** | **ShuffleNetV2-x1.0 FP16 (2.45 MiB) + YOLOX-S INT8BQ (9.29 MiB)** | **11.74 MiB** | **BSD-3-Clause / Apache-2.0** | **29/32 (90.6% ≥ 80%)** | **40/48 (83.3% ≥ 80%)** | **67.8–214.9 ms** |

- 外观模型为 ImageNet-1K 预训练 `ShuffleNetV2-x1.0` 截断特征提取器（经 FP16 导出并 SHA-256 校验，无需额外微调即可满足 ≥80% 召回），搭配 OpenCV Zoo `yolox_s_int8bq.onnx` 完成自动去头脸裁切。

### 数据集与复现命令

- 48 张多点位实拍底库（总计 <3 MB，CC BY 4.0 允许再分发）已随仓库内置于 `fixtures/real_gallery/` 与 `fixtures/real_queries/`（来源：YCB Object Set + COCO 2017 val 去头衣着）。
- **一键复现召回率与耗时**：
  ```bash
  python eval.py
  ```

---

## 目录结构、技术栈与许可证

```text
.
├── app.py                  # Flask 离线服务（去头检索、抓拍入库持久化、复核、CSV 导出、/health）
├── engine.py               # 2.45 MiB ShuffleNetV2 FP16 外观编码器与逐点位检索索引
├── eval.py                 # 48 张跨点位实拍召回率与耗时复现脚本
├── download_data.sh        # 公开数据集说明脚本
├── models/                 # appearance_shufflenet_fp16.safetensors (2.45 MiB) + yolox_s_int8bq.onnx (9.29 MiB)
├── fixtures/               # real_gallery/ (48 张跨点位实拍) + real_queries/ + real_manifest.json
├── static/                 # shadcn-admin 精简前端 + 锁定淡蓝侧栏 + Kubai 图标
├── docs/                   # 截图与从零启动实证
├── start.sh / start.ps1 / Dockerfile / docker-compose.yml / .env.example
```

- **技术栈**：Python 3.12、PyTorch、TorchVision、safetensors、OpenCV DNN、Flask。
- **许可证**：代码 MIT；`appearance_shufflenet_fp16.safetensors` BSD-3-Clause；`yolox_s_int8bq.onnx` Apache-2.0；界面参考 `shadcn-admin`（MIT）。
- **致谢**：YCB Benchmarks、COCO、PyTorch/TorchVision、OpenCV Zoo、shadcn-admin。

</details>
