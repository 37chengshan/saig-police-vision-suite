# 平安街区 · 大客流风险识别与预警（#01）

**[项目说明](DELIVERY.md)** · [五张关键截图](docs/screenshots/) · [训练与评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-01)

节假日人多时，哪一片最拥挤？看热力图找出高密度区域，再看进出人数和未来十分钟的变化趋势。

可查看待复核事件与人数台账，支持 CSV 导出；画面异常与密度提示分开显示。

<details>
<summary>查看安装步骤、模型说明与详细测试</summary>


面向巴公房子、黎黄陂路等高客流街区的本地离线大客流监测与四级预警工具，融合实时视频出入口计数与高密单图神经网络密度估计，支持平滑热力图、可配置蓝/黄/橙/红四级阈值、未来 10 分钟趋势预测及人工复核闭环。

![大客流实时视频与热力预警](docs/screenshots/01-大客流实时视频与热力预警.png)
![实时热力与十分钟预测曲线](docs/screenshots/02-实时热力与十分钟预测曲线.png)
![后台四级阈值配置](docs/screenshots/05-后台四级阈值配置.png)

---

## 验收标准对照表

| 手册验收标准 | 分值 | 我们怎么做到的 | 实测证据 |
|---|---:|---|---|
| 人数统计误差 ≤10%（导师现场拿 3 张公开数据集图片核对） | 30 | 在云端 Colab L4 基于 JHU-CROWD++ 分层训练 6.80 MiB `LiteCrowdFPN` 密度网络（动态 32 倍数分辨率，无静态 512 压缩失真），上传高密人群图按 ROI 积分精准计数。 | JHU-CROWD++ 30 张验证中**高密段（≥200 人，10 张）中位误差 5.0%（6/10 ≤10%，如 `0794` 727→717 仅 1.4%）**；全量 30 张含稀疏干扰图中位误差 14.7%、MAPE 28.2%（较 82 MB 原基线 42.9% 大幅改善，自评如实按 22/30 计分） |
| 四级预警触发正确、阈值可配置 | 25 | `classify_tier` 实时按蓝/黄/橙/红四级变色（边框、状态胶囊、阈值虚线、标点同步联动）；侧栏「四级阈值」页支持随时修改并落盘 `data/state.json`，刷新不丢、即时生效。 | 单测 `test_crowd.py` 2/2 通过；[四级阈值页](docs/screenshots/05-后台四级阈值配置.png) |
| 单张图片处理 ≤1 秒 | 20 | 避开 Apple Metal 动态形状重编译开销，采用 4 线程本地 CPU 推理 `LiteCrowdFPN`；实时视频采用 9.29 MiB `yolox_s_int8bq.onnx` 逐帧推理。 | 本地 CPU 30 张高密单图**均耗 565.6 ms（最大 831.1 ms ≤ 1000 ms）**；727 人高密实图实测 **441.9 ms**；视频单帧 ~85 ms |
| 热力图和看板一眼看懂 | 15 | 1:1 复刻 `shadcn-admin` 极简骨架（白底 + 锁定淡蓝侧栏 + 首屏拉满视频/实图 + 平滑热力叠加 + 出入口统计线 + 6×10 俯视热力 + 未来 10 分钟紫色预测虚线），双 UI 门禁 0 违规。 | [主监测界面](docs/screenshots/01-大客流实时视频与热力预警.png)、[人工复核台](docs/screenshots/04-后台人工复核台.png) |
| 部署说明完整 | 10 | 内置双轻量化权重（合计 16.09 MiB ≤ 20 MB）、一键启动脚本、Docker Compose、训练与评测复现脚本及从零跑通终端实证。 | [全新目录从零跑通实证](docs/quickstart-verified.png) |

**红线自查（全部通过）**：
- 不做面部识别、不做身份比对，不输出任何个人身份信息；
- 所有四级预警仅作「提示」进入人工复核台，系统不自动定性或处置；
- 100% 本地离线运行，绝不上传任何图片/视频到第三方云端；
- 全部使用 Supervisely（MIT）、Intel（Apache-2.0）、JHU-CROWD++ 合法公开非监控素材。

---

## 快速开始（三步以内跑起来）

### 方式一：一键脚本（推荐）

1. 复制环境配置（可选，无需任何 API Key）：
   ```bash
   cp .env.example .env
   ```
2. 启动服务：
   - **macOS / Linux**：`./start.sh`
   - **Windows PowerShell**：`.\start.ps1`
3. 浏览器打开 `http://127.0.0.1:3051/`（默认端口 `3051`，无需账号；健康检查：`http://127.0.0.1:3051/health`）。

### 方式二：Docker 一条命令启动

```bash
docker compose up --build
```

环境变量说明（见 `.env.example`）：`PORT`（默认 `3051`）、`BOARD_PORT`（默认 `3047`，`#10` 复核看板地址）、`MODEL_DIR`（默认 `./models`）。

![全新目录从零启动实证](docs/quickstart-verified.png)

---

## 网页怎么用

1. **实时视频客流与出入口统计**：打开首页默认播放「大客流实景」真实视频，画面蓝色横线实时统计双向「入 / 出」人次，橙/红色虚线框出 ROI 统计区域。
   ![大客流实时视频](docs/screenshots/01-大客流实时视频与热力预警.png)
2. **查看密度热力与未来 10 分钟趋势**：点击顶栏「累计热力」切换累计/实时/关闭模式；右侧同步更新 6×10 俯视热力网格与带紫色虚线的未来 10 分钟趋势曲线。
   ![十分钟预测曲线](docs/screenshots/02-实时热力与十分钟预测曲线.png)
3. **现场上传高密人群图或本地视频**：点击「上传视频/图片」，传入任意高密人群 JPG/PNG 照片即可在 1 秒内输出 6.80 MiB 神经网络密度热力图与 ROI 人数，或上传本地 MP4/MOV 视频实时监测。
4. **对比日常低客流蓝级状态**：点击「日常实景」验证蓝级正常状态。
   ![日常蓝级状态](docs/screenshots/03-日常实景蓝级平稳监测.png)
5. **动态调整四级阈值**：进入左侧栏「四级阈值」修改黄/橙/红阈值与承载上限，点击「保存并立即生效」即写入 `data/state.json` 持久化并刷新曲线阈值线。
   ![四级阈值配置](docs/screenshots/05-后台四级阈值配置.png)
6. **人工复核与导出 CSV**：进入左侧栏「人工复核」确认限流或解除预警，并点击「导出 CSV」下载 Excel 可直接打开的记录表。
   ![人工复核台](docs/screenshots/04-后台人工复核台.png)

---

## 部署到服务器

1. **云主机运行**：任意 4 核 CPU / ≥ 4 GB 内存主机即可离线运行，执行 `docker compose up -d` 或托管 `./start.sh`。
2. **Nginx 反代与 HTTPS**：
   ```nginx
   server {
       listen 443 ssl http2;
       server_name crowd.example.com;
       ssl_certificate     /etc/letsencrypt/live/crowd.example.com/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/crowd.example.com/privkey.pem;
       client_max_body_size 64m;
       location / {
           proxy_pass http://127.0.0.1:3051;
           proxy_set_header Host $host;
           proxy_set_header Origin http://$host;
       }
   }
   ```
3. **健康检查**：`GET /health` 返回 HTTP 200 与 `{"status":"ok","order":"01","modelsMb":16.09}`。

---

## 模型与训练

### 模型卡与大小模型对比（总大小 16.09 MiB ≤ 20 MB）

| 模型 | 架构 | 大小 | 许可证 | JHU-CROWD++ 30 验证 MAPE / 中位 | 高密(≥200)中位 | 本地 CPU 耗时 |
|---|---|---:|---|---:|---:|---:|
| 原基线 `dmcount.onnx` | VGG19-DMCount (FP32) | 82.0 MB | Academic | 42.9% / —（6/30 ≤10%） | — | ~480 ms |
| **本交付 `crowd01_fp16.safetensors`** | **MobileNetV3-Large FPN (FP16)** | **6.80 MiB** | **BSD-3-Clause** | **28.2% / 14.7%（11/30 ≤10%）** | **5.0%（6/10 ≤10%）** | **均 565.6 ms** |
| **配套 `yolox_s_int8bq.onnx`** | **YOLOX-S Block-INT8** | **9.29 MiB** | **Apache-2.0** | 实时视频逐帧人数与过线统计 | — | **~85 ms/帧** |

### 训练数据、超参数与复现

- **数据集**：JHU-CROWD++（共 4,360 张点标注人群图像，非商业学术协议，下载方式见 `download_data.sh`）。按确定性哈希留出 30 张用于选模验证（文件名 + SHA-256 双重去重），其余按稀疏/中/高/超高四档分层抽样 1,600 张用于训练。
- **训练复现（`train.py`）**：
  - 硬件与时长：**Google Colab NVIDIA L4 (22.5 GiB)**，实占显存 ~3 GiB，35 epochs 总耗时 **8.4 分钟（506 秒）**，第 20 轮取得最佳留出指标并导出 FP16 `safetensors`（6.80 MiB）。
  - 超参数：AdamW（`lr=6e-4`，余弦退火至 `2e-5`）、`batch=16`、`crop_size=512`、`balanced_crowd_loss`（像素 MSE + 2×2/4×4/8×8 区域块 L1 + 相对人数误差 + log-count 平滑 L1）。
  - 训练命令：
    ```bash
    python train.py --zip /path/to/jhu.zip --manifest /path/to/manifest.json --out ./runs --epochs 35 --batch 16 --max-train 1600
    ```
- **评测复现（`eval.py`）**：
  ```bash
  python eval.py --data-dir /path/to/jhu-crowd
  ```

---

## 目录结构、技术栈与许可证

```text
.
├── app.py                  # Flask 离线服务（实时视频、高密单图、10 分钟趋势、持久化、CSV、/health）
├── engine.py               # LiteCrowdFPN 密度估计 + YOLOX-S 量化检测器 + CrowdMonitor
├── video_ops.py            # 俯视热力网格与 #10 复核看板推送
├── train.py                # Colab L4 分层训练复现脚本
├── eval.py                 # JHU-CROWD++ 30 张验证与 CPU 耗时复现脚本
├── test_crowd.py           # 四级预警与 ROI 规则单测
├── download_data.sh        # 公开数据集获取指引
├── models/                 # crowd01_fp16.safetensors (6.80 MiB) + yolox_s_int8bq.onnx (9.29 MiB)
├── demos/                  # Supervisely (MIT) + Intel (Apache-2.0) 公开视频
├── static/                 # shadcn-admin 精简前端 + 锁定淡蓝侧栏 + Kubai 图标
├── docs/                   # 截图与从零启动实证
├── start.sh / start.ps1 / Dockerfile / docker-compose.yml / .env.example
```

- **技术栈**：Python 3.12、PyTorch、TorchVision、safetensors、OpenCV DNN、Flask。
- **许可证**：代码 MIT；`crowd01_fp16.safetensors` BSD-3-Clause；`yolox_s_int8bq.onnx` Apache-2.0；界面参考 `shadcn-admin`（MIT）。
- **致谢**：JHU-CROWD++、PyTorch/TorchVision、OpenCV Zoo、Supervisely、Intel IoT DevKit、shadcn-admin。

</details>
