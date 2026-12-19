# 本地运行与硬件要求

## 硬件与本地程序

[下载源码 ZIP](https://github.com/37chengshan/saig-police-vision-suite/archive/refs/heads/main.zip) · [项目总览与 50 张关键截图](../one-pager.md) · [数据集](DATASETS.md) · [模型权重](../models/README.md)

交付的是 **可在本机运行的源码程序**。GitHub Pages 只展示评测和架构，不接收图片。无需 Docker；仓内 Compose 为编排示例，不是可直接加载的成品镜像。以下配置为演示建议，不是最低配置或并发承诺。

| 用途 | 处理器和内存 | 可用磁盘 | 显卡与软件 |
|---|---|---|---|
| #01–09 单项 | 64 位 4 核、8 GB | 10 GB | 轻量档无需独显；Python 3.12，#02 另需 Node.js 24 LTS |
| #10 独立看板 | 64 位双核、4 GB | 2 GB | 无需显卡；Node.js 24 LTS、现代浏览器。仅看板无需 Python |
| 全套本地运行 | 8 核、32 GB | 30 GB | Python 3.12、Node.js 24 LTS、Rust stable、C/C++ 编译工具、Bash、curl、lsof |
| 高精度推理 | 在相应档位上增加加速设备 | 另留 2 GB 供分卷合并 | Apple Silicon（建议 16 GB 以上统一内存）或 NVIDIA CUDA（建议 ≥8 GB 显存），安装匹配的 PyTorch |

**运行环境示例**：Apple M1 Pro，8 核、16 GB，macOS 27.3，Node.js 24.14。已安装依赖后，十个工作台分别启动，首页和健康检查均能访问。#06 在不启动 USB 后台任务的图片模式加载 Nano 与复核器；#09 使用轻量模型。这项检查不代表十路并发性能，识别效果请用现场换图验证。

## 第一次安装（联网准备）

以下为 macOS / Linux 的 Bash 命令。解压后进入包含 `start.sh` 的根目录；也可使用 Git 克隆。只演示 #10 可跳过 Python 部分。安装前先检查端口空闲，使用独立演示目录，勿覆盖已有数据。

~~~bash
git clone https://github.com/37chengshan/saig-police-vision-suite.git
cd saig-police-vision-suite
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install torch torchvision 'transformers>=4.46,<6' safetensors opencv-python-headless pillow numpy 'flask>=3.1' fastapi 'uvicorn[standard]' python-multipart onnx onnxruntime pyyaml httpx sentencepiece
npm ci --prefix services/02-traffic-speed/item47-board
npm ci --prefix services/10-alert-review-board
~~~

#10 单独安装只需运行上面的最后一行 npm 命令。单项依赖详见各目录的 requirements.txt 或 package-lock.json。高精档须在联网时运行 `bash scripts/download-models.sh`；轻量档使用仓内权重。完整平台首次启动还会下载 npm 与 Cargo 依赖并编译，须在演示前完成。保留 .venv、node_modules、dist、Rust 构建结果和模型，断网后重启再换图确认。部分独立 start.sh 每次都会尝试 pip 安装，断网请用下表直接启动。

## 单项启动与现场换图

每次新开终端从仓库根目录执行。#01–09 先运行以下命令；#10 直接用表中命令。每行在独立终端运行，按 Ctrl+C 停止。浏览器访问 `http://127.0.0.1:端口/`，#02 使用 `/vision.html`。健康路径附在端口后，例如 `curl -f http://127.0.0.1:3146/health`。

~~~bash
source .venv/bin/activate
export USE_TINY_ONNX=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
~~~

| 任务 | 从根目录运行 | 端口与健康路径 | 演示检查 |
|---|---|---|---|
| [01 客流统计](reports/01-crowd-flow.md) | `(cd services/01-crowd-flow && PORT=3171 python app.py)` | `3171/health` | 换三张已知人数图片，核对计数、热力图并调整阈值 |
| [02 车流与禁行区](reports/02-traffic-speed.md) | `(cd services/02-traffic-speed && BOARD_PORT=3048 DISABLE_LEGACY_SCREEN=1 PYTHON="$VIRTUAL_ENV/bin/python" node item47-board/server.js)` | `3048/api/health` | 切换车型，划定禁行区，核对穿行记录 |
| [03 跌倒提示](reports/03-fall-detection.md) | `(cd services/03-fall-detection && PORT=4303 python app.py)` | `4303/api/health` | 比较倒地和蹲坐序列，查看时间与点位 |
| [04 冲突提示](reports/04-fight-detection.md) | `(cd services/04-fight-detection && PORT=4304 python app.py)` | `4304/api/health` | 对比冲突和日常互动，检查前后各五帧 |
| [05 异常聚集](reports/05-crowd-gathering.md) | `(cd services/05-crowd-gathering && PORT=3175 python app.py)` | `3175/health` | 对比突增与围聚，开启白名单再试 |
| [06 刀具提示](reports/06-knife-detection.md) | `(cd services/06-knife-detection && python -m uvicorn server.app:app --host 127.0.0.1 --port 3046 --lifespan off)` | `3046/api/health` | 换道具刀和雨伞，检查置信度与局部放大 |
| [07 跨镜外观检索](reports/07-cross-camera-track.md) | `(cd services/07-cross-camera-track && PORT=3177 python app.py)` | `3177/health` | 换物品图，按点位和时间检查轨迹 |
| [08 遮挡与包裹](reports/08-mask-parcel.md) | `(cd services/08-mask-parcel && PORT=4308 python app.py)` | `4308/api/health` | 确认默认关闭，设置时段后对照面具、行李和日常衣着 |
| [09 中文查图](reports/09-visual-search.md) | `(cd services/09-visual-search && PORT=3146 RETRIEVAL_MODE=tiny python app.py)` | `3146/health` | 更换中文描述，查看前五候选并导出图片 |
| [10 预警复核看板](reports/10-alert-review-board.md) | `(cd services/10-alert-review-board && BOARD_ONLY=1 BOARD_PORT=3047 node server.js)` | `3047/api/health` | 使用模拟提示，核对地图、列表、截图，复核后查看日报 |

#06 的 `--lifespan off` 跳过启动预热与 USB 监听，首次健康请求加载模型。仅用单图接口，不启用视频流。#09 高精模式需先下载权重，再将 tiny 改为 chinese_clip。#10 的独立看板在 3047，无图页在 3147；与全套平台二选一，避免占用同一端口。

## 全套程序（可选）

~~~bash
source .venv/bin/activate
PYTHON_BIN="$VIRTUAL_ENV/bin/python" RETRIEVAL_MODE=tiny bash start.sh --tiny
~~~

高精模式请新开终端、激活环境，取消轻量环境变量后执行 `bash start.sh`。主控台 3000，无图大屏 3147，独立看板 3047。#01、#05、#07 单独执行子目录 start.sh 时默认端口为 3051、3055、3057，上表显式指定为总平台端口。脚本会跳过已有监听端口，须逐一核对返回内容。检查 /tmp/saig-police-suite-logs 下对应日志。仅当所有这些端口都属于本次运行时，才可用 `bash scripts/stop-all.sh`（按端口停止进程）。

全套启动会启用 #06 USB 接收端口 3049，监听所有网卡。只在隔离演示环境使用；仅需图片测试请用单项启动。不要使用真实监控、开启外网地图或上传图片到第三方。使用公开授权、生成或已获同意的图片及图片序列；提示必须人工复核，公共投屏只用无图页。

## 容器说明

[Compose 示例](../docker-compose.yml) 依赖源码挂载、预构建前端和网络安装，未覆盖独立 #10 服务，不作为完整镜像交付。
