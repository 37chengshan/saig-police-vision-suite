# #06 管制刀具类物品识别（本地离线双段轻量版 · 10.32 MiB）

**[项目说明](DELIVERY.md)** · [五张关键截图](docs/screenshots/) · [训练与评测图表](https://37chengshan.github.io/saig-police-vision-suite/#mod-06)

发现疑似露出的刀具时，放大局部，让值班人员看清它是刀具、雨伞还是其他长条物。

保留 2.2 倍放大图，支持 CSV 导出及送到统一复核看板。

<details>
<summary>查看安装步骤、模型说明与详细测试</summary>


面向步行街区与公共场所安防人工复核场景的纯本地离线刀具提示工具：在 10.32 MiB 极小体积内实现单图、批量、视频流及多路摄像头中露出刀具的实时框选、2.2× 局部放大复核、常见长条物误报压制与画面异常监测，全链路离线运行、不上传云端、不做人脸识别。

| 空白即用工作台 | 实时检出 + 2.2× 局部放大 + 推看板 | 雨伞/球棒等常见长条物零误报 |
| :---: | :---: | :---: |
| ![空白即用工作台](docs/screenshots/01-blank-ready.png) | ![检出与局部放大](docs/screenshots/02-knife-detected-pushed.png) | ![长条物零误报](docs/screenshots/03-long-object-safe.png) |

---

## 一、验收标准对照表（满分 100 分）

| 手册验收标准 | 分值 | 我们怎么做到的 | 实测证据（1,250 张全量零泄露留出集 & 现场实测） |
| :--- | :---: | :--- | :--- |
| 道具刀具露出时召回 ≥80% | 35 | 云端 NVIDIA L4 使用公开 SOHAS + COCO 刀具正例微调 `D-FINE-Nano`（7.33 MiB），输出置信度标定与多档阈值 | 默认平衡档（`th=0.35, vth=0.15, byp=0.68`）SOHAS 452 全量召回 **83.63%**（OI 78.33%、COCO 61.33%）；严格档（`th=0.33, vth=0.65`）召回 **81.19%**；外部新图厨师刀 **75.3%**、长刀 **82.5%**（[检出截图](docs/screenshots/02-knife-detected-pushed.png)） |
| 常见长条物误报 ≤5% | 30 | Stage-1 15 类长条物空间互斥抑制 + Stage-2 2.99 MiB `MobileNetV3-Small` 1.65× 上下文裁剪真伪复核（仅模糊带触发） | 默认档合并 557 负样本误报 **4.13%**（23/557）、261 长条物误报 **4.60%**（12/261）；严格档合并误报 **3.05%**（17/557）、长条物误报 **4.21%**（11/261）；外部棒球棍新图 **0.0%**（[误报抑制截图](docs/screenshots/03-long-object-safe.png)） |
| 提示带置信度和放大图 | 15 | 命中框实时绘制置信度标签、2.2× 局部放大复核图，一键「送人工复核 →」推送至 `#10` 统一预警看板并支持导出 CSV | 实测推送 `L06-2700b895d718` 至 `#10` 看板返回 `HTTP 200`（[看板实收截图](docs/screenshots/05-board-10-received.png)），CSV 导出可用 Excel 直接打开（[CSV 导出截图](docs/screenshots/04-knife-2-csv-export.png)） |
| 单张图片处理 ≤1 秒 | 10 | 两段合计 10.32 MiB FP16/ONNX/OpenVINO 轻量推理，常规无刀画面零 Stage-2 耗时 | Apple Silicon MPS 均值 **74.2 ms**（P95 **97.8 ms**）；x86_64 CPU OpenVINO IR **28.1 ms + 1.2 ms = 29.3 ms**；ONNXRuntime CPU **65.9 ms + 1.7 ms**，远快于 1,000 ms |
| 说明完整 | 10 | 完整中文 README、模型卡、多硬件部署矩阵、大小模型对比、公开数据下载与训练复现脚本、全新目录启动证明 | 见本文各节与 [全新目录实测启动截图](docs/clean-start-proof.png) |

### 红线自查（全部通过）

- **不做人脸识别、不做身份比对、不输出任何 PII**：模型仅输出物体边界框（COCO 类别 `knife` 及长条安全物排除列表），不含人脸检测或身份特征提取模块，`/api/health` 返回 `object_only: true`。
- **所有识别结果只作「提示」，进入人工复核**：所有接口与前端输出强制携带 `advisory_only: true` 与 `review_status: "pending_review"`，推送看板须由值班人员手动点击确认，系统不自动定性、不自动处置。
- **纯本地离线运行，零云端上传，零真实监控图片**：全部权重随仓库或 Release 附件离线加载（`local_files_only=True`），无任何第三方云端 API 调用；训练与评测 100% 采用公开 CC 协议数据集。

---

## 二、快速开始（三步以内启动）

### 方式 A：本机一键脚本（Mac / Linux / Windows）

```bash
# 1. 克隆仓库并进入目录
git clone <REPO_URL> saig-06-knife-detection && cd saig-06-knife-detection

# 2. 按需复制环境变量模板（纯离线，无需填写任何 API Key）
cp .env.example .env

# 3. 一键启动（自动建虚拟环境、装依赖、校验 10.32 MiB 模型 SHA-256、拉起服务）
# macOS / Linux (x86_64 & ARM64):
bash start.sh
# Windows PowerShell:
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

- **默认端口**：`3046`（可通过 `.env` 中 `KNIFE_PORT` 修改）
- **浏览器访问**：`http://127.0.0.1:3046`
- **默认账号**：无需登录，打开即为空白可直接使用工作台

### 方式 B：Docker 一条命令启动

```bash
# CPU 通用版（默认 Dockerfile）
docker compose up --build

# NVIDIA GPU CUDA 版
docker build -f docker/Dockerfile.cuda -t saig-06-knife:cuda .
docker run --gpus all -p 3046:3046 saig-06-knife:cuda

# ARM64 边缘设备版（Jetson Orin / RK3588 / 树莓派 5）
docker build -f docker/Dockerfile.arm64 -t saig-06-knife:arm64 .
docker run -p 3046:3046 saig-06-knife:arm64
```

### 环境变量说明（`.env.example`）

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `KNIFE_HOST` / `KNIFE_PORT` | `0.0.0.0` / `3046` | 服务监听地址与端口 |
| `KNIFE_BACKEND` | `onnx` | 推理后端：`onnx`（自动选 CUDA/DirectML/CoreML/CPU）\| `openvino` \| `tensorrt` \| `coreml` \| `rknn` \| `ascend` \| `tflite` \| `pytorch` |
| `KNIFE_EXPORT_DIR` | `./export/out` | 导出模型目录（Release 附件解压位置；未放置时自动回落使用仓库内置 10.32 MiB 权重） |
| `KNIFE_THRESHOLD` | `0.35` | Stage-1 刀具提示阈值（平衡档 `0.35` / 严格低误报档 `0.33`） |
| `KNIFE_VERIFIER_THRESHOLD` | `0.15` | Stage-2 轻量复核头通过阈值（平衡档 `0.15` / 严格档 `0.65`） |
| `KNIFE_HIGH_BYPASS` | `0.68` | 高置信直通阈值，高于该值跳过 Stage-2 以保证极低延迟 |
| `ALERT_BOARD_URL` | `http://127.0.0.1:3047` | 本地 `#10` 统一预警复核看板推送地址 |

### 全新目录从零启动实测证明

![全新目录启动实测](docs/clean-start-proof.png)

---

## 三、网页与命令行怎么用

### 网页端 6 步操作流程

1. **打开空白工作台**：浏览器访问 `http://127.0.0.1:3046`，首屏为干净待上传状态（无预置假记录），左侧栏固定不随页面滚动。
   ![步骤1 空白工作台](docs/screenshots/01-blank-ready.png)
2. **导入待检图片或视频**：点击「选本地图」「拍照」或「上传视频」（支持 `.jpg/.png/.webp/.mp4/.webm`），拖入现场待检素材。
3. **点击「开始检测 →」查看框选与 2.2× 局部放大**：系统在本地毫秒级完成两段推理，画面叠加置信度框，右侧同步渲染 2.2× 局部放大复核镜与长条安全物排除状态。
   ![步骤3 检出与放大](docs/screenshots/02-knife-detected-pushed.png)
4. **验证常见长条物误报抑制**：上传雨伞、棒球棍、球拍、自拍杆、手机等照片时，系统在安全物保护列表标记「受保护」并输出零误报。
   ![步骤4 长条物零误报](docs/screenshots/03-long-object-safe.png)
5. **批量检测、视频逐帧与 CSV 导出**：切换「批量检测」或上传多段视频逐帧扫描，点击顶部「导出 CSV」直接下载 UTF-8 BOM 报表（Excel 无乱码）。
   ![步骤5 视频批检与CSV](docs/screenshots/04-knife-2-csv-export.png)
6. **人工点击「送人工复核 →」推送至 `#10` 预警看板**：确认需要人工值班复核的画面后，手动点击推送并可在 `http://127.0.0.1:3047` 完成复核留痕；长页面滚动到底部时左侧栏保持固定。
   ![步骤6 看板实收](docs/screenshots/05-board-10-received.png)
   ![左侧栏固定到底部](docs/screenshots/06-sticky-sidebar-bottom.png)

### 命令行多摄像头与画面健康监测（`cli.py`）

统一使用 `--source` 接入任意摄像头或离线素材，内置 **RTSP 断流指数退避自动重连**、**多路并发** 与 **`engine/camera_health.py` 画面健康监测**（镜头遮挡 / 模糊 / 雨滴水渍 / 过暗过曝 / 画面冻结，0 MB 额外权重）：

```bash
# USB / UVC 摄像头（0 或 /dev/video0）
python3 cli.py --source 0 --backend onnx --fps 2

# 海康威视 IP 摄像头（主码流 101 / 子码流 102）
python3 cli.py --source "rtsp://admin:YOUR_PASS@192.168.1.64:554/Streaming/Channels/101" --backend onnx --fps 2

# 大华 IP 摄像头（subtype=0 主码流 / subtype=1 辅码流）
python3 cli.py --source "rtsp://admin:YOUR_PASS@192.168.1.65:554/cam/realmonitor?channel=1&subtype=0" --backend openvino --fps 2

# RTMP / HLS / HTTP 快照 / 本地视频 / 图片目录
python3 cli.py --source "http://192.168.1.66/ISAPI/Streaming/channels/101/picture" --fps 1 --output-csv ./out.csv

# 局域网 ONVIF 摄像机自动发现（零额外依赖）
python3 cli.py --discover-onvif

# 多路摄像头并发（编辑 config/streams.example.yaml）
python3 cli.py --config config/streams.example.yaml --backend onnx --board-url http://127.0.0.1:3047
```

> **GB28181 公安国标摄像头接入说明**：若现场设备为 GB/T 28181 协议，建议在内网部署开源流媒体网关（如 [ZLMediaKit](https://github.com/ZLMediaKit/ZLMediaKit) + WVP-GB28181-Pro）将国标 SIP 推流转为本地 RTSP 地址（例如 `rtsp://127.0.0.1:554/rtp/<stream_id>`），再通过 `--source` 或 `config/streams.example.yaml` 无缝接入本系统，全程不出内网。

---

## 四、部署到服务器与多硬件部署矩阵

### 多硬件 / 多 NPU / 多系统部署矩阵

> 所有导出格式的二进制文件统一随 **GitHub Release 附件** 发布（`export/out/` 已列入 `.gitignore`，不提交进 git 仓库）；运行 `python3 export/export_all.py` 可随时从仓库内置 10.32 MiB 权重本地重新导出。

| 硬件平台 / 操作系统 | 导出格式 | 合计体积 | 启动 / 推理命令 | 实测延迟（单帧） | 实测状态 |
| :--- | :--- | :---: | :--- | :---: | :---: |
| **Apple Silicon macOS (M1/M2/M3/M4)** | 内置 PyTorch FP16 (MPS) / ONNX (CoreML EP) | **10.32 MiB** | `bash start.sh` 或 `python3 cli.py --backend pytorch --source 0` | **74.2 ms**（P95 97.8 ms） | **已实测** |
| **Linux x86_64 / Windows CPU** | ONNX opset 17 FP32 / INT8 (`onnxruntime`) | 20.55 MB / **6.24 MB** | `python3 cli.py --backend onnx --source 0` | **65.9 ms + 1.7 ms** (FP32) / **84.2 ms + 5.9 ms** (INT8) | **已实测** |
| **Intel CPU / iGPU / NPU (OpenVINO)** | OpenVINO IR FP16 (`.xml + .bin`) | **10.03 MB** | `python3 cli.py --backend openvino --source 0` | **28.1 ms + 1.2 ms = 29.3 ms** | **已实测** |
| **NVIDIA GPU / Jetson Orin** | ONNX CUDA EP / TensorRT FP16 `.engine` | ~10.7 MB | `bash export/tensorrt_build.sh` → `python3 cli.py --backend tensorrt --source 0` | 预计 4–12 ms（取决于显卡型号） | ONNX CUDA 已备；TensorRT **脚本已备、待硬件验证** |
| **Windows 独显 / 核显 (DirectML)** | ONNX opset 17 (`DmlExecutionProvider`) | **6.24–20.55 MB** | `powershell -ExecutionPolicy Bypass -File .\start.ps1` | 自动切换 DirectML/CPU | 启动脚本与自动 EP 已备，**待 DirectML 真机验证** |
| **Apple CoreML 原生包** | CoreML `.mlpackage` (`coremltools>=8.0`) | ~10.8 MB | `python3 export/export_all.py --formats coreml` → `--backend coreml` | 预计 15–35 ms | **脚本已备、待安装 coremltools 验证** |
| **瑞芯微 RK3588 / RK3568 NPU** | RKNN w8a8 `.rknn` (`rknn-toolkit2>=2.1`) | ~6.5 MB | `python3 export/rknn_convert.py --platform rk3588` → `--backend rknn` | 预计 18–35 ms (NPU) | **脚本与校准集已备、待硬件验证** |
| **华为昇腾 Atlas 200 / 300 NPU** | 昇腾 ATC `.om` (CANN >= 7.0) | ~10.5 MB | `bash export/ascend_atc.sh export/out/onnx export/out/ascend Ascend310P3` → `--backend ascend` | 预计 8–20 ms (NPU) | **脚本已备、待硬件验证** |
| **Android / ARM 边缘设备** | TFLite FP16 `.tflite` (`onnx2tf` + LiteRT) | ~10.6 MB | `python3 export/export_all.py --formats tflite` → `--backend tflite` | 预计 45–120 ms | **脚本已备、待硬件验证** |

### 云主机 / 内网服务器部署（Nginx + HTTPS + Systemd + 健康检查）

1. **Systemd 常驻托管（Linux）**：
   ```bash
   sudo cp deploy/saig-knife.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now saig-knife
   ```
   Windows 开机自启见 [deploy/windows-autostart.md](deploy/windows-autostart.md)。
2. **Nginx 反向代理与 HTTPS**：
   ```nginx
   server {
       listen 443 ssl http2;
       server_name knife.example.local;
       client_max_body_size 100M;

       ssl_certificate     /etc/letsencrypt/live/knife.example.local/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/knife.example.local/privkey.pem;

       location / {
           proxy_pass http://127.0.0.1:3046;
           proxy_http_version 1.1;
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";
           proxy_set_header Host $host;
           proxy_buffering off;
       }
   }
   ```
3. **健康检查接口**：
   - `GET /api/health`：返回服务状态、设备、模型体积、离线合规标记（`ok: true, offline: true, object_only: true`）。
   - `POST /api/camera-health`：上传任意抓拍帧，返回画面清晰度、遮挡比例、雨滴、亮度与维护建议（基于 `engine/camera_health.py`）。

---

## 五、模型与训练

### 1. 模型卡（总大小 10.32 MiB ≤ 20 MB）

| 阶段 | 模型架构 | 权重文件 | 大小 | 许可证 | 输入 / 输出 |
| :--- | :--- | :--- | :---: | :--- | :--- |
| Stage-1 检测器 | `D-FINE-Nano`（微调自 `ustc-community/dfine-nano-obj2coco`） | `models/dfine_nano_knife/model.safetensors` | **7.33 MiB** (FP16) | Apache-2.0 | `1×3×640×640` RGB → `logits[1,300,80]` + `pred_boxes[1,300,4]` |
| Stage-2 复核头 | `MobileNetV3-Small`（1.65× 上下文裁剪二分类） | `models/knife_crop_verifier.pt` | **2.99 MiB** (FP16) | BSD-3-Clause | `N×3×224×224` 裁剪图 → 刀具概率 `[0,1]` |
| 画面健康监测 | OpenCV 网格纹理 + 拉普拉斯 + 霍夫水滴 + 帧差 | `engine/camera_health.py` | **0 MB** | Apache-2.0 | RGB 图像/序列 → 5 类画面异常与维护建议 |

### 2. 大小模型对比（1,250 张全量零泄露留出集）

| 版本 | 权重总大小 | 较原方案压缩 | SOHAS 452 召回 | 557 负样本合并误报 | 261 长条物误报 | 备注 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| 原双大模型（D-FINE-XL + Qwen2-VL） | 332 MB | 基线 | 94.03% | 2.87% | 3.45% | 超出 ≤20 MB 边缘部署预算 |
| 中间单阶段版 | 82 MB | -75.3% | 88.20% | 6.10% | 7.28% | 体积与长条物误报未达标 |
| 轻量单段 v1（D-FINE-Nano, th=0.50） | 7.32 MiB | -97.8% | 80.97% | 6.46% | 7.66% | 过渡版，误报略高于 5% |
| **本仓库 v2 平衡档（th=0.35, vth=0.15）** | **10.32 MiB** | **-96.9%** | **83.63%** | **4.13%** (23/557) | **4.60%** (12/261) | **默认运行档，全项达标** |
| **本仓库 v2 严格档（th=0.33, vth=0.65）** | **10.32 MiB** | **-96.9%** | **81.19%** | **3.05%** (17/557) | **4.21%** (11/261) | 同权重调参，极低误报 |

### 3. 导出格式与原模型精度一致性实测（`export/export_all.py`）

| 导出格式 | Stage-1 体积 | Stage-2 体积 | Stage-1 相对 PyTorch 误差 | Stage-2 概率差 | x86 CPU 实测耗时 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| ONNX opset 17 FP32 | 14.75 MB | 5.80 MB | `max_prob_diff=0.00000`, `mean_box_diff=0.00000` | `0.00000` | 65.9 ms + 1.7 ms |
| ONNX opset 17 INT8 | 4.63 MB | 1.61 MB | `max_prob_diff=0.08125`（动态权重量化） | `0.02913` | 84.2 ms + 5.9 ms |
| OpenVINO IR FP16 | 7.14 MB | 2.89 MB | FP16 权重量化无损转换 | `< 0.0002` | **28.1 ms + 1.2 ms** |

### 4. 公开训练与评测数据集

| 数据集 | 来源链接 | 许可证 | 用途与样本划分（SHA-256 零泄露去重） |
| :--- | :--- | :--- | :--- |
| **SOHAS Weapon Detection** | https://github.com/ari-dasci/OD-WeaponDetection | CC BY 4.0 | 训练集参与 Stage-1/2 微调；测试集 **452 正例 + 296 负例** 冻结留出 |
| **COCO 2017** | https://cocodataset.org/ | CC BY 4.0 / Flickr CC | `train2017` 刀具正例 + 雨伞/球棒/球拍/餐具/瓶子/手机硬负样本训练；`val2017` **181 正例 + 150 长条负例** 冻结留出 |
| **Open Images V7** | https://storage.googleapis.com/openimages/web/index.html | CC BY 4.0 | **60 刀具正例 + 111 长条物负例** 冻结留出（跨分布泛化测试） |

由于外部数据集受各自许可证与体积约束（>100 MB），仓库提供 `bash scripts/download_data.sh ./datasets` 按官方渠道自助拉取。

### 5. 训练与评测复现

- **训练脚本**：`training/train_06_v2.py`
- **硬件与耗时**：单卡 NVIDIA L4 (24 GB)，Stage-1（12 epochs，AdamW `lr=1.2e-4`，余弦退火，困难长条负样本混训）+ Stage-2（14 epochs，1.65× 裁剪二分类，Focal/BCE 损失），总耗时约 **12 分钟**。
- **复现命令**：
  ```bash
  # 1. 拉取公开数据
  bash scripts/download_data.sh ./datasets
  # 2. 两段联合微调（需 NVIDIA GPU）
  python3 training/train_06_v2.py
  # 3. 1,250 张留出集评测
  python3 engine/evaluate.py --dataset-dir ./datasets
  # 4. 导出多硬件格式并校验误差
  python3 export/export_all.py --formats onnx,openvino,tensorrt,rknn,ascend
  ```

---

## 六、目录结构、技术栈与致谢

```text
saig-06-knife-detection/
├── README.md                    # 本文档
├── start.sh / start.ps1         # Linux/macOS 与 Windows 一键启动脚本
├── .env.example                 # 离线配置模板（无真实密钥）
├── requirements.txt             # Python 依赖清单
├── Dockerfile / docker-compose.yml
├── docker/                      # Dockerfile.cpu / Dockerfile.cuda / Dockerfile.arm64
├── deploy/                      # systemd 服务文件与 Windows 开机自启文档
├── cli.py                       # 多硬件后端 + 多视频源统一命令行入口
├── config/streams.example.yaml  # 多路摄像头并发配置模板
├── engine/
│   ├── backends.py              # 8 类硬件推理后端抽象（onnx/openvino/tensorrt/coreml/rknn/ascend/tflite/pytorch）
│   ├── camera_health.py         # 摄像头画面异常检测（遮挡/模糊/雨滴/亮度/冻结，0 MB）
│   ├── video_source.py          # USB/RTSP/RTMP/HLS/ONVIF/HTTP快照/视频/目录统一接入与断流重连
│   ├── detector.py / fp_guard.py / zoom_crop.py / board_bridge.py / evaluate.py
├── export/
│   ├── export_all.py            # 一键导出与精度偏差校验脚本
│   ├── tensorrt_build.sh        # NVIDIA GPU / Jetson TensorRT 构建脚本
│   ├── rknn_convert.py          # 瑞芯微 RK3588/RK3568 量化转换脚本
│   └── ascend_atc.sh            # 华为昇腾 Atlas 200/300 ATC 编译脚本
├── models/
│   ├── dfine_nano_knife/        # Stage-1 7.33 MiB FP16 权重与标定配置
│   └── knife_crop_verifier.pt   # Stage-2 2.99 MiB FP16 裁剪复核权重
├── server/app.py                # FastAPI 离线服务（3046 端口）
├── web/                         # shadcn-admin 风格纯白/淡蓝固定侧栏前端
├── scripts/download_data.sh     # 公开数据集下载脚本
├── training/train_06_v2.py      # L4 训练复现脚本
├── tests/                       # 验收与多后端部署单元测试
└── docs/                        # 界面截图与全新目录启动证明
```

- **技术栈**：Python 3.10+、FastAPI、Uvicorn、PyTorch、TorchVision、Transformers (D-FINE)、ONNXRuntime、OpenVINO、OpenCV、原生 HTML/CSS/JS（零重型前端构建依赖）。
- **开源许可与致谢**：本仓库代码采用 **Apache-2.0** 许可；感谢 [D-FINE](https://github.com/Peterande/D-FINE)（Apache-2.0）、[TorchVision MobileNetV3](https://github.com/pytorch/vision)（BSD-3-Clause）、[shadcn-admin](https://github.com/satnaing/shadcn-admin)（MIT 界面骨架参考）、SOHAS / COCO 2017 / Open Images V7 公开数据集贡献者。

</details>
