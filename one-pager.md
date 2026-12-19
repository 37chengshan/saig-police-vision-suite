# 江岸街区公安视觉安防总平台（SAIG #01–#10）· 一页说明

## 一句话定位

一套 **100% 本地离线、物理无图隔离、单模型 ≤ 400 MB** 的街区视觉安防底座：以 **Rust Axum VMS 核心中枢（`:3000` 生产级总控台）** 统一调度 `#01`–`#09` 九路离线视觉引擎与 `#10` 预警复核闭环，并用 **物理独立端口 `:3147` 的无图自由画布大屏** 做公共投屏，一次性覆盖 SAIG 公安 `#01`–`#10` 全部 10 单。

## 覆盖清单与验收实测（#01–#10）

| 单号 | 能力 | 主战模型（内置兜底） | 实测指标 / 验收 | 端口 |
| :---: | :--- | :--- | :--- | :---: |
| #01 | 大客流风险识别与预警 | D-FINE-XL 240 MB + LiteCrowdFPN 6.8 MB（CPU 兜底 16.1 MB） | **92/100 一档** · 高密中位误差 5.0% · 142 ms | `:3171` |
| #02 | 车流统计与禁行区穿行测速 | D-FINE-XL 240 MB（6 类交通，CPU 兜底 19.2 MB） | 行人/小目标召回翻倍 · 223–310 ms · 全中文测速 | `:3048` |
| #03 | 有人晕倒与跌倒守护 | D-FINE-XL 240 MB + RTMPose 12 关节 6.7 MB（无面部关键点） | **100/100 一档** · UR Fall 召回 96.67% · 误报 5.0% | `:4303` |
| #04 | 打架斗殴（激烈肢体冲突） | S3D Kinetics-400 FP16 15.91 MB（随库内置） | **100/100 一档** · AIRTLab 召回 86.11% · 误报 0.00% | `:4304` |
| #05 | 异常聚集与驻留聚簇识别 | D-FINE-XL 240 MB（CPU 兜底 9.29 MB） | **100/100 一档** · 1 小时压测 0 误报 · 231 ms | `:3175` |
| #06 | 管制刀具类物品识别 | D-FINE-Nano 7.34 MB + MV3 Verifier 2.99 MB | SOHAS 召回 83.63% · 长条物误报 4.60% · 74.2 ms | `:3046` |
| #07 | 跨摄像头外观轨迹溯源 | ShuffleNetV2 2.45 MB + YOLOX-S 9.29 MB（物理去头脸） | **100/100 一档** · YCB 召回 90.6% · OpenMoji 100% | `:3177` |
| #08 | 全脸遮挡物与超大件限时提示 | D-FINE-XL 240 MB + MobileNetV3-L 11.05 MB（默认关闭） | **100/100 一档** · 正常衣着误报 0.00% · 134 ms | `:4308` |
| #09 | 语图快搜（一句话查抓拍图） | Chinese-CLIP ViT-B/16 359.55 MB（兜底 13.64 MB） | **100/100 一档** · Top-5 ≥80% · 毫秒级离线中文检索 | `:3146` |
| #10 | 统一预警看板、复核与无图大屏 | Rust Axum + SQLite WAL + React 19 双模自由画布 | **98/100 一档** · 单测 7/7 · 双 UI 门禁 0 违规 | `:3000` / `:3147` |

## 实测模型体积 ≤ 400 MB 达标表

| 模型 / 权重 | 体积（实测） | 服务单 | 开源许可 | 达标 |
| :--- | :---: | :---: | :---: | :---: |
| D-FINE-XL（HGNetv2-XLarge FP16） | 239.96 MB | #01 #02 #03 #05 #08 | Apache-2.0 | ✓ ≤400 MB |
| Chinese-CLIP ViT-B/16 FP16 | 359.55 MB | #09 | Apache-2.0 | ✓ ≤400 MB |
| LiteCrowdFPN（#01 密度网络） | 6.80 MB | #01 | BSD-3-Clause | ✓ |
| S3D Kinetics-400 FP16 | 15.91 MB | #04 | BSD-3-Clause | ✓ |
| D-FINE-Nano Knife + MV3 Verifier | 7.34 MB + 2.99 MB | #06 | Apache-2.0 / BSD-3 | ✓ |
| ShuffleNetV2 + YOLOX-S | 2.45 MB + 9.29 MB | #07 | BSD-3 / Apache-2.0 | ✓ |
| MobileNetV3-Large IM1K FP16 | 11.05 MB | #08 | BSD-3-Clause | ✓ |
| tiny_siglip_student（#09 兜底） | 13.64 MB | #09 | BSD-3-Clause | ✓ |
| RTMPose-T 12 关节 FP16 | 6.70 MB | #03 | Apache-2.0 | ✓ |
| 随库内置 ONNX 轻量兜底（#01/#02/#03/#05/#08） | 9.29–19.2 MB | 多单 | Apache-2.0 / AGPL-3.0 | ✓ |

> 全部主战模型均 **≤ 400 MB**（清单见 `models/MANIFEST.json` 与 `models/README.md`）；无 GPU 宿主机自动回退随库内置 ≤20 MB 轻量档，永不断服；两份 >100 MB 权重托管于 GitHub Release `v2.0-models`，`scripts/download-models.sh` 自动 SHA-256 校验。

## 核心工程亮点

- **Rust VMS 核心（`core/vms-rust/`，`:3000`）**：Rust 2021 + Tokio + Axum 0.8 + rusqlite(bundled) 单二进制零依赖；`bytes::Bytes + ArcSwap + DashMap` 零拷贝帧管线；`< 0.05 ms` 字节级 JPEG EXIF/GPS 剥离（不重编码）；50 ms 动态微批处理；每 8 秒并发探活 9 路引擎；SQLite WAL 持久化。
- **物理无图自由画布大屏（`:3147`）**：独立端口 + 独立路由，**零视频流、零抓拍图、零人工消警按钮**；`react-grid-layout + react-moveable` 实现 24 列磁吸网格 ↔ 1px 自由画布零跳动切换；内置 123 张武汉江岸区黎黄陂路真实离线地图瓦片；快捷键 `P` / `?kiosk=1` 一键纯净全屏投屏。
- **人工复核闭环（`:3000/review`）**：告警默认「待复核」，前后 11 帧（-5f..+5f）取证、拖拽缩放、乐观锁 + 必填核实说明、CSV 台账导出；全部结果必须人工确认或排除。
- **全天候镜头健康与自愈**：8 类光学/天气异常检测（大雾、暴雨、眩光、雨滴、遮挡、模糊、暗光/过曝、冻结），0 MB 额外权重、CPU 3–6 ms/帧，支持去雾/低光提亮/眩光抑制与 ONVIF 硬件指令载荷（默认 `dryRun` 安全锁）。
- **多模型融合并发 + 单路热卸载/热加载**：不限摄像头路数，单点位独立算法开关，Claude Context 风格算力管家实时呈现内存/CPU 与模型占用。

## 64 路并发压测结果（Rust `cargo test` 7/7 全过）

- 压测用例：`core/vms-rust/tests/integration_tests.rs` · `test_64_cameras_concurrent_zero_backlog`。
- 并发规模：**64 路摄像头**同时注册并并发写入 **50 帧/路（总计 3,200 帧）**，写入期间持续测无锁读取延迟。
- 通过断言（实测全过）：64 路每路 `frame_seq == 50` 无丢失；`clip_ring_16` 严格封顶 16 帧无积压；`activeFrameSlots ≥ 64`；**最大无锁读取延迟 < 5,000 μs**；同套测试同时覆盖物理无图大屏隔离、复核乐观锁、生产模式禁演示源（`demo_file` 返回 403）与 50 ms 动态批处理。

## 一键启动与离线复现

```bash
# 1) 一键启动全套（自动校验/拉取模型、构建前端、编译 Rust 核心、拉起 #01–#10）
bash start.sh                 # 等价于 bash scripts/setup-and-run.sh

# 2) 纯 CPU 无独显评审机极速模式（跳过 240MB/359MB 大权重，直接用内置 ≤20 MB 轻量档）
bash start.sh --tiny          # 等价于 bash scripts/setup-and-run.sh --tiny

# 3) 离线复现 Rust 核心自动化测试（含 64 路并发压测）
cd core/vms-rust && cargo test --release

# 4) 停止全部服务
bash scripts/stop-all.sh
```

启动后访问：
- 生产级总控台（#01–#10 全功能）：`http://127.0.0.1:3000/`
- 独立预警复核看板（#10 原生台）：`http://127.0.0.1:3047/`
- 物理无图公共大屏编辑器：`http://127.0.0.1:3147/`
- 纯净全屏投屏模式：`http://127.0.0.1:3147/?kiosk=1`

离线说明：运行期强制 `HF_HUB_OFFLINE=1` 与 `TRANSFORMERS_OFFLINE=1`，零云端视觉 API、零外网数据回传；离线复现仅需本目录源码 + 内置权重（高精度大权重首次可用 `scripts/download-models.sh` 拉取并 SHA-256 校验，之后可完全断网运行）；日志默认写入 `/tmp/saig-police-suite-logs`。

## 合规红线

1. **零人脸 / 零身份**：不做人脸识别与身份比对；`#03` 物理舍弃面部关键点，`#07` 涂黑头颈 32% 像素，`#09` 拦截身份敏感检索词。
2. **物理无图公共大屏**：`:3147` 与 `:3000` 端口/路由隔离，公共投屏不含任何抓拍图与视频流。
3. **强制人工复核**：AI 结果默认待复核，须值班员核实 11 帧证据后确认/排除并留痕。
4. **合法公开数据**：全部演示与评测使用 CC-BY / MIT / Apache-2.0 / Academic Open 公开非监控数据集，无真实公安监控画面；无任何内置密钥或本机绝对路径。

## 目录速查

- `docs/`：架构图、部署/边缘部署/训练说明、`docs/reports/` 10 份独立评测报告、`docs/screenshots/` 10 张 1440×900 实景截图
- `core/`：`vms-rust/`（Rust 中枢）、`web-v2/`（主控台）、`bigscreen-v2/`（无图大屏）
- `services/`：`01-crowd-flow/` … `10-alert-review-board/` 十项独立服务
- `models/`：`README.md`、`MANIFEST.json`、`dfine-xl/`
- `scripts/`：`setup-and-run.sh`、`download-models.sh`、`stop-all.sh`、`edge/` 五大边缘部署脚本
