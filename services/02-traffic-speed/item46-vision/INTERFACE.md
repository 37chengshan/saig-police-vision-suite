# 车辆穿行 · 本地接口

仅在本机离线使用。`POST /api/analyze`：JSON 中的 `mode` 固定为 `02`，`cameraId` 取 `C1`–`C4`；`data` 为 JPEG/PNG 字节的 Base64，最多 12 MiB、2400 万像素，不接收 GPS 定位。`zone`、`walk` 为禁行区和步行区顶点数组，原点是校正方向后的图片左上角，每个顶点是 [横向比例, 纵向比例]，范围 0–1。`batch` 为本次回放编号；同组 `capturedAt` 为递增、带时区的 ISO 时间，间隔超过 2 秒中断跟踪。单图可省略时间。通用 `limits` 取 `[5,10,15]`，只为共用计数逻辑保留。`threshold` 是置信度下限；`electric` 只切换摩托车候选的统计归类，不能判断真实车辆动力类型。

响应：`motor`、`bike`、`walk`、`riders` 分别是机动车、非机动车、步行者和骑乘候选；`occupied` 是禁行区内车辆数，`flow` 为累计跨区统计，`events` 为待复核提示，`objects` 是带框和分数的候选，`ms` 为本机后端耗时。`noPreview=true` 时不返回图片。提示从检测页通过 `POST /api/alerts` 写入本机 SQLite，仅供人工复核。手动复核经 `POST /api/alerts/:id/reviews` 追加记录，带 `expectedVersion` 和唯一 `requestId`。大屏不提供图片与写操作。
