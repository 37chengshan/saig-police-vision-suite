# Rust 核心中枢（`saig-vms-core`）与系统工程加分项说明

> 源码目录：[`core/vms-rust/`](../core/vms-rust/) · 所属总平台：[江岸街区公安视觉安防总平台（SAIG #01–#10）](../README.md)

---

## 一、为什么用 Rust 重构 VMS 核心调度中枢？

传统安防 Demo 常采用 Python Flask / Node.js 单进程既做视频流转发又做数据库读写，在多路 RTSP 并发、频繁帧上传与大屏 SSE 推送时极易出现 GC 停顿、内存膨胀或 GIL 阻塞。本平台核心网关采用 **Rust 2021 + Tokio + Axum 0.8** 编写，编译为单一零依赖原生二进制（`saig-vms-core`），带来五项生产级优势：

| 工程维度 | 实现细节（对应真实源码） | 带来的生产级收益 |
| :--- | :--- | :--- |
| **零拷贝并发帧管线** | `bytes::Bytes` + `arc-swap` + `dashmap`（[`ingest.rs`](../core/vms-rust/src/ingest.rs) / [`hub.rs`](../core/vms-rust/src/hub.rs)） | 多路抓拍与预览流共享只读内存切片，无锁并发读取，无 GC 卡顿 |
| **`< 0.05 ms` 字节级 EXIF/GPS 剥离** | [`strip_jpeg_exif()`](../core/vms-rust/src/ingest.rs#L20-L73) 直接解析 JPEG 标记段跳过 `0xFFE1 APP1` | 无需解码重编码画质零损失，物理清除抓拍图中的定位与设备隐私元数据 |
| **增量 MJPEG 拆包与指数退避重连** | `MjpegFramer` (`0xFFD8`/`0xFFD9`) + `BACKOFF_SECS = [1, 2, 4, 8, 15]`（[`ingest.rs`](../core/vms-rust/src/ingest.rs#L16-L80)） | 现场摄像机抖动断网自动指数退避重连，避免重连风暴 |
| **双端口编译期/路由级物理无图隔离** | [`build_main_router(:3000)` 与 `build_public_screen_router(:3147)`](../core/vms-rust/src/main.rs#L86-L90) | `:3147` 公共大屏监听独立端口，路由表完全不含抓拍图、视频流与复核写入接口 |
| **嵌入式零依赖持久化与全并发探活** | `rusqlite (bundled)` SQLite WAL 模式（[`db.rs`](../core/vms-rust/src/db.rs)）+ 后台每 8 秒并发探活 9 路引擎 | 无需安装 MySQL/Redis；任何单路 AI 进程宕机立即被前端感知且不拖垮总中枢 |
| **50 ms 异步动态微批处理聚合器** | [`DynamicFrameBatcher`](../core/vms-rust/src/batcher.rs) 按 `service_id` 聚合 `≤8 帧 / ≤50 ms`（满批或超时即发射） | >16 路多摄像头并发时显著降低 HTTP/GPU 调度抖动，Rust 单测 100% 通过 |

---

## 二、核心加分项与差异化亮点

### 1. 无限摄像头动态接入 + 单点位独立算法开关 + 多模型融合并发
- **不限路数扩展**：主控台支持通过表单动态新增任意数量的 RTSP / ONVIF / 局域网摄像机点位（写入 SQLite `cameras` 表），并支持在真实江岸区街区地图上手动落点、拖动校准朝向与锁定坐标。
- **每路点位独立算法绑定**：不同点位可按实际治安需求精细勾选启用哪几项算法（如商业街出入口开 `#01+#02`，夜市广场开 `#04+#05`，重点通道开 `#06+#08`），互不干扰。
- **单模型精测 ↔ 多模型融合并发**：在摄像头详情页可一键切换「单模型精测」与「多模型融合并发」，让同一监控画面同时送入多个已加载模型并发推理，并叠加联合框选与超阈值自动入队复核。
- **Claude Context 风格全局模型热卸载/热加载**：值班员可在总控台与侧栏随时卸载暂时不用的模型立刻释放显存/内存，卸载状态实时同步到所有摄像头的可用算法列表。

### 2. 全天候 8 维光学/极端天气自检 + 实时自愈增强 + ONVIF 硬件联动（已全部实装验证）
全平台 10 个模块共享一套 **0 MB 额外权重、CPU 耗时仅 ~3–6 ms/帧** 的全天候光学诊断与自愈引擎（[`services/01-crowd-flow/camera_health.py`](../services/01-crowd-flow/camera_health.py)），已在主控台与自测套件 [`scripts/test-weather-health.py`](../scripts/test-weather-health.py) 中全部实测通过：

- **已实装检测的 8 类镜头与极端天气异常**：
  1. **大雾 / 团雾低能见度（`fog_haze`）**：基于暗通道先验（Dark Channel Prior）与动态范围/饱和度压缩计算量化 `haze_index`。
  2. **暴雨雨幕干扰（`heavy_rain`）**：基于水平高通与垂直/斜向雨丝梯度各向异性特征，精准区分倾盆暴雨与镜头挂水珠。
  3. **夜间强眩光致盲（`glare`）**：检测高光过饱和光斑（`≥246`）与暗背景 `p99–p05` 动态反差，识别远光灯直射致盲。
  4. **雨滴与水渍附着（`raindrop`）**：霍夫圆环内外梯度折射特征，精准提示擦拭镜头或开启雨刷/加热。
  5. **镜头遮挡与半遮挡（`occlusion`）**：`6×8` 网格低纹理连通域检测，过滤纯色墙面/天空误报。
  6. **镜头模糊与脏污（`blur`）**：非遮挡可见区 Laplacian 方差中位数判别。
  7. **低照度暗光与强光过曝（`dark / overexposed`）**：均值亮度 + 动态范围双判别。
  8. **画面冻结与卡帧（`frozen`）**：连续帧间差分近零判定。

- **已实装的实时软件自愈预处理 `enhance_frame_for_weather(rgb, health)`**：
  - **浓雾自动去雾（`dcp_dehaze_clahe`）**：暗通道透射率恢复 + Lab CLAHE，实测将浓雾画面对比度标准差从 `14.3` 恢复至 **`51.6`**（+3.6×）；
  - **极暗低光自适应提亮（`adaptive_night_gamma_clahe`）**：自动计算 γ 校正 + Lab CLAHE，耗时 **`1.45 ms`** 将暗图均亮从 `19.4` 提至 **`104.7`**；
  - **强眩光软膝抑制（`soft_knee_glare_wdr`）**：平滑压缩过曝车灯核同时拉升暗区细节。

- **已实装的 ONVIF 硬件自愈指令生成 `build_onvif_self_heal_command()`**：
  - 持续命中雨滴/暴雨自动生成 `tt:Wiper|On`（雨刷）、大雾生成 `tt:Defog|On`（透雾加热）、强眩光生成 `tt:WideDynamicRange|ON`（宽动态 WDR）、暗光生成 `tt:IrCutFilter|AUTO`、遮挡生成 `GotoPreset:1` 云台复位指令载荷（离线默认 `dryRun: true` 安全锁，内网配齐球机凭据即可联动下发）。
