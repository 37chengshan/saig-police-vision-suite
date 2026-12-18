# 多形态边缘设备部署指南与脚本矩阵

> 所属总平台：[江岸街区公安视觉安防总平台（SAIG #01–#10）](../README.md) · 脚本目录：[`scripts/edge/`](../scripts/edge/)

本平台采用 **「Rust 原生零依赖中枢 + 双档权重自适应（240 MB GPU 主战 / ≤20 MB CPU/NPU 兜底）」** 架构，一套代码可无痛覆盖从派出所单机、GPU 边缘盒子到国产信创 NPU 板卡的全谱系终端设备。

---

## 一、5 大边缘硬件平台横向对比与一键脚本

| 边缘设备形态 | 典型硬件与算力 | 推荐模型档位 | 单帧估算耗时 | 一键部署脚本 |
| :--- | :--- | :--- | :---: | :--- |
| **Apple Silicon 工作站** | Mac M1/M2/M3/M4 (≥16 GB) | `D-FINE-XL 240MB (MPS FP16)` + `Chinese-CLIP 359MB` | **133–310 ms** | [`scripts/setup-and-run.sh`](../scripts/setup-and-run.sh) |
| **NVIDIA Jetson 边缘盒** | Orin Nano (40 TOPS) / Orin NX (100 TOPS) | `D-FINE-XL 240MB (CUDA FP16)` + `Chinese-CLIP 359MB` | **45–110 ms** | [`scripts/edge/deploy-jetson.sh`](../scripts/edge/deploy-jetson.sh) |
| **国产瑞芯微 NPU 盒子** | **RK3588 / RK3588S / RK3568** (6 TOPS NPU) | `W8A8 .rknn` 量化导出 + 内置 ≤20 MB 轻量档 | **25–85 ms (NPU)** | [`scripts/edge/deploy-rk3588.sh`](../scripts/edge/deploy-rk3588.sh) |
| **Intel x86 无独显工控机** | i5/i7/Xeon 4–8 核 (AVX2/VNNI) | OpenVINO / ONNX Runtime + 内置 ≤20 MB INT8 档 | **85–220 ms** | [`scripts/edge/deploy-x86-openvino.sh`](../scripts/edge/deploy-x86-openvino.sh) |
| **ARM64 低功耗板卡** | 树莓派 5 / 鲲鹏 / 飞腾 (4–8 GB RAM) | 内置 ≤20 MB 纯 CPU 极简档（限制 2 线程防 OOM） | **150–450 ms** | [`scripts/edge/deploy-arm-sbc.sh`](../scripts/edge/deploy-arm-sbc.sh) |
| **Windows 11 值班机** | 派出所台式机 / RTX 独显笔记本 | CUDA 自动启 240 MB 档，无独显自动降级轻量档 | **40–260 ms** | [`scripts/edge/deploy-windows.ps1`](../scripts/edge/deploy-windows.ps1) |

---

## 二、国产瑞芯微 RK3588 NPU 转换实操（内置 `rknn_convert.py`）

仓库内 `#03`、`#04`、`#06`、`#08` 均已自带标准 `export/export_all.py`（PyTorch → ONNX）与 `export/rknn_convert.py`（ONNX → W8A8 `.rknn`）：

```bash
# 1. 在 x86_64 Linux 开发机（已安装 rknn-toolkit2>=2.1.0）一键批量导出 RK3588 NPU 权重
RK_PLATFORM=rk3588 bash scripts/edge/deploy-rk3588.sh --convert

# 2. 将仓库连同 export/out/rknn/ 拷贝至 RK3588 板端，一键离线拉起
bash scripts/edge/deploy-rk3588.sh
```

支持目标芯片：`rk3588` / `rk3568` / `rk3566` / `rk3576`。

---

## 三、完全断网内网（Air-Gapped）U 盘离线交付流程

针对公安内网完全隔离外网的现场，只需在联网机上打包一次即可全脱网部署：

```bash
# 在联网准备机执行：
git clone https://github.com/37chengshan/saig-police-vision-suite.git
cd saig-police-vision-suite
bash scripts/download-models.sh                        # 下载 240MB + 359MB 权重并校验 SHA-256
(cd core/web-v2 && npm ci && npm run build)            # 预构建主控台静态包
(cd core/bigscreen-v2 && npm ci && npm run build)      # 预构建无图大屏静态包
(cd core/vms-rust && cargo build --release)            # 预编译单文件 Rust 二进制
pip download -d offline-wheels torch torchvision transformers safetensors opencv-python-headless pillow flask fastapi uvicorn onnxruntime httpx

# 将整个目录拷入内网机器，无需任何外网连接即可直接运行：
pip install --no-index --find-links=offline-wheels -r <(ls offline-wheels)
bash scripts/setup-and-run.sh
```
