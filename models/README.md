# 模型权重清单与双模自适应说明

本平台严格满足**单模型体积 ≤ 400 MB、100% 本地离线推理（零云端 API 调用）**要求，同时兼顾高精度与边缘轻量化部署：

1. **所有 ≤ 20 MB 专用/兜底权重已随 Git 仓库直接打包**，克隆仓库后零下载即可离线启动；
2. **两份 >100 MB 高精度主战权重**（因 GitHub 单文件 100 MB 限制）托管于本仓库 **GitHub Release [`v2.0-models`](https://github.com/37chengshan/saig-police-vision-suite/releases/tag/v2.0-models)**，执行一条命令即可自动拉取并校验 SHA-256：

```bash
bash scripts/download-models.sh
```

## 完整模型矩阵

| 模块 | 主战高精度权重（推荐） | 内置轻量兜底权重（纯 CPU 可跑） | 开源许可 | Apple MPS 实测耗时 |
| :--- | :--- | :--- | :---: | :---: |
| `#01 大客流` | `D-FINE-XL (240.0 MB, FP16)` + `LiteCrowdFPN (6.8 MB)` | `yolox_s_int8bq.onnx (9.29 MB)` + `LiteCrowdFPN (6.8 MB)` | Apache-2.0 / BSD-3 | **133–142 ms** |
| `#02 车流测速` | `D-FINE-XL (240.0 MB, FP16 · 6类交通)` | `traffic.onnx + aux (19.2 MB)` | Apache-2.0 | **223–310 ms** |
| `#03 跌倒守护` | `D-FINE-XL (240.0 MB, FP16)` + `RTMPose-T 12关节 (6.7 MB)` | `yolox_s_int8bq.onnx (9.74 MB)` + `RTMPose-T (6.7 MB)` | Apache-2.0 | **~258 ms** |
| `#04 激烈冲突` | `S3D Kinetics-400 FP16 (15.91 MB)`（随库内置） | 同左 | BSD-3-Clause | **≤571 ms** |
| `#05 异常聚集` | `D-FINE-XL (240.0 MB, FP16)` | `yolox_s_int8bq.onnx (9.29 MB)` | Apache-2.0 | **231–291 ms** |
| `#06 管制刀具` | `D-FINE-Nano Knife (7.34 MB)` + `MV3 Verifier (2.99 MB)`（随库内置） | 同左 | Apache-2.0 / BSD-3 | **74.2 ms** |
| `#07 跨镜轨迹` | `ShuffleNetV2-x1.0 (2.45 MB)` + `YOLOX-S (9.29 MB)`（随库内置） | 同左 | BSD-3 / Apache-2.0 | **≤68 ms** |
| `#08 遮面大件` | `D-FINE-XL (240.0 MB, FP16)` + `MobileNetV3-L (11.05 MB)` | `yolox_s_int8bq.onnx (9.33 MB)` + `MobileNetV3-L (11.05 MB)` | Apache-2.0 / BSD-3 | **134–144 ms** |
| `#09 语图快搜` | `Chinese-CLIP ViT-B/16 FP16 (359.55 MB)` | `tiny_siglip_student.pt (13.64 MB)` | Apache-2.0 / BSD-3 | **~580 ms / 2 ms** |

> 切换开关：设置环境变量 `USE_TINY_ONNX=1` 可强制切回纯 CPU 超轻量档；在具备 Apple Silicon MPS 或 NVIDIA CUDA 的宿主机上默认自动启用 240 MB `D-FINE-XL` FP16。
