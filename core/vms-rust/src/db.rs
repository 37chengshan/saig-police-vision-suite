use crate::models::*;
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Mutex;

pub struct Db {
    conn: Mutex<Connection>,
}

impl Db {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS cameras (
                id                TEXT PRIMARY KEY,
                name              TEXT NOT NULL,
                zone              TEXT NOT NULL,
                protocol          TEXT NOT NULL,
                main_uri          TEXT NOT NULL,
                sub_uri           TEXT NOT NULL DEFAULT '',
                is_virtual_demo   INTEGER NOT NULL DEFAULT 0,
                playlist_json     TEXT NOT NULL DEFAULT '[]',
                active_clip_key   TEXT NOT NULL DEFAULT 'default',
                lng               REAL NOT NULL DEFAULT 114.3036,
                lat               REAL NOT NULL DEFAULT 30.5892,
                azimuth_deg       REAL NOT NULL DEFAULT 90.0,
                fov_deg           REAL NOT NULL DEFAULT 65.0,
                enabled           INTEGER NOT NULL DEFAULT 1,
                health_check_hz   REAL NOT NULL DEFAULT 0.5,
                created_at        INTEGER NOT NULL,
                updated_at        INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ai_services (
                service_id        TEXT PRIMARY KEY,
                name              TEXT NOT NULL,
                category          TEXT NOT NULL,
                port              INTEGER NOT NULL,
                health_path       TEXT NOT NULL,
                infer_path        TEXT NOT NULL,
                adapter_codec     TEXT NOT NULL,
                model_name        TEXT NOT NULL,
                model_files_json  TEXT NOT NULL,
                model_size_mb     REAL NOT NULL,
                compute_device    TEXT NOT NULL,
                avg_latency_ms    REAL NOT NULL DEFAULT 0.0,
                base_severity     INTEGER NOT NULL DEFAULT 60,
                default_enabled   INTEGER NOT NULL DEFAULT 1,
                color_hue         INTEGER NOT NULL DEFAULT 250,
                icon_name         TEXT NOT NULL DEFAULT 'activity'
            );

            CREATE TABLE IF NOT EXISTS camera_service_bindings (
                camera_id         TEXT NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
                service_id        TEXT NOT NULL REFERENCES ai_services(service_id) ON DELETE CASCADE,
                enabled           INTEGER NOT NULL DEFAULT 1,
                sample_hz         REAL NOT NULL DEFAULT 1.5,
                threshold         REAL NOT NULL DEFAULT 0.5,
                schedule_start    TEXT NOT NULL DEFAULT '00:00',
                schedule_end      TEXT NOT NULL DEFAULT '23:59',
                extra_params_json TEXT NOT NULL DEFAULT '{}',
                auto_push_review  INTEGER NOT NULL DEFAULT 1,
                updated_at        INTEGER NOT NULL,
                PRIMARY KEY (camera_id, service_id)
            );

            CREATE TABLE IF NOT EXISTS alerts (
                event_id          TEXT PRIMARY KEY,
                camera_id         TEXT NOT NULL,
                service_id        TEXT NOT NULL,
                category          TEXT NOT NULL,
                kind_label        TEXT NOT NULL,
                severity          INTEGER NOT NULL,
                confidence        REAL NOT NULL,
                summary           TEXT NOT NULL,
                boxes_json        TEXT NOT NULL DEFAULT '[]',
                metrics_json      TEXT NOT NULL DEFAULT '{}',
                state             TEXT NOT NULL DEFAULT 'pending',
                version           INTEGER NOT NULL DEFAULT 0,
                captured_at_ms    INTEGER NOT NULL,
                last_burst_count  INTEGER NOT NULL DEFAULT 1
            );
            CREATE INDEX IF NOT EXISTS idx_alerts_state_time ON alerts(state, captured_at_ms DESC);
            CREATE INDEX IF NOT EXISTS idx_alerts_cam_time   ON alerts(camera_id, captured_at_ms DESC);

            CREATE TABLE IF NOT EXISTS alert_assets (
                asset_id          TEXT PRIMARY KEY,
                event_id          TEXT NOT NULL REFERENCES alerts(event_id) ON DELETE CASCADE,
                role_offset       INTEGER NOT NULL DEFAULT 0,
                mime_type         TEXT NOT NULL DEFAULT 'image/jpeg',
                jpeg_blob         BLOB NOT NULL,
                captured_at_ms    INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS alert_reviews (
                request_id        TEXT PRIMARY KEY,
                event_id          TEXT NOT NULL REFERENCES alerts(event_id),
                actor             TEXT NOT NULL,
                action            TEXT NOT NULL,
                reason            TEXT NOT NULL,
                before_state      TEXT NOT NULL,
                after_state       TEXT NOT NULL,
                version           INTEGER NOT NULL,
                reviewed_at_ms    INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS bigscreen_layouts (
                id                TEXT PRIMARY KEY,
                name              TEXT NOT NULL,
                theme             TEXT NOT NULL DEFAULT 'obsidian',
                snap_mode         TEXT NOT NULL DEFAULT 'grid',
                is_active         INTEGER NOT NULL DEFAULT 0,
                widgets_json      TEXT NOT NULL,
                updated_at        INTEGER NOT NULL
            );
            ",
        )
        .map_err(|e| e.to_string())?;

        let db = Self {
            conn: Mutex::new(conn),
        };
        db.seed_defaults()?;
        Ok(db)
    }

    fn seed_defaults(&self) -> Result<(), String> {
        let now = Utc::now().timestamp_millis();
        let conn = self.conn.lock().unwrap();

        // 1. 始终同步 9 项真实 AI 服务元数据（对齐真实端口、协议与双档模型元数据：D-FINE-XL 240MB / ONNX 轻量兜底 + Chinese-CLIP 359.55MB）
        let services = vec![
            ("01", "大客流", "crowd", 3171u16, "/health", "/api/detect-frame", "multipart_frame", "D-FINE-XL 240MB + LiteCrowdFPN / ONNX 轻量兜底", json!(["dfine-xl/model.safetensors","crowd01_fp16.safetensors","yolox_s_int8bq.onnx"]), 246.76, "Apple MPS / CPU (ONNX)", 138.0, 78, 1, 250, "users"),
            ("02", "车流测速", "traffic", 3048u16, "/api/health", "/api/analyze", "json_b64_cam", "D-FINE-XL 240MB + 透视测速 / ONNX 轻量兜底", json!(["dfine-xl/model.safetensors","traffic.onnx"]), 239.96, "Apple MPS / CPU (ONNX)", 225.0, 64, 1, 205, "gauge"),
            ("03", "跌倒守护", "safety", 4303u16, "/api/health", "/api/detect-frame", "json_jpeg", "D-FINE-XL 240MB + RTMPose-T (12关节无脸) / ONNX 轻量兜底", json!(["dfine-xl/model.safetensors","rtmpose_t_fp16.onnx","yolox_s_int8bq.onnx"]), 246.66, "Apple MPS / OpenCV CPU", 120.5, 90, 1, 55, "heart-pulse"),
            ("04", "激烈冲突", "security", 4304u16, "/api/health", "/api/detect-frame", "json_clip16", "S3D Kinetics400 FP16 (16帧滑窗 · 11帧锁证)", json!(["conflict04_model.safetensors"]), 15.91, "Apple MPS / CPU", 142.0, 92, 1, 10, "zap"),
            ("05", "异常聚集", "crowd", 3175u16, "/health", "/api/detect-frame", "multipart_frame", "D-FINE-XL 240MB + 空间聚簇 / ONNX 轻量兜底", json!(["dfine-xl/model.safetensors","yolox_s_int8bq.onnx"]), 239.96, "Apple MPS / CPU (ONNX)", 135.0, 75, 1, 80, "radar"),
            ("06", "管制刀具", "security", 3046u16, "/api/health", "/api/detect-upload", "multipart_file", "D-FINE-Nano + MV3 双段核验", json!(["dfine_nano_knife/model.safetensors","knife_crop_verifier.pt"]), 10.33, "Apple MPS / CPU", 74.2, 95, 1, 355, "shield-alert"),
            ("07", "跨镜轨迹", "search", 3177u16, "/health", "/api/ingest", "multipart_file", "YOLOX-S + ShuffleNetV2 (无头脸 ReID)", json!(["yolox_s_int8bq.onnx","shufflenetv2_fp16.onnx"]), 11.74, "CPU (ONNX)", 55.0, 62, 1, 292, "route"),
            ("08", "遮面与大件", "security", 4308u16, "/api/health", "/api/detect-frame", "json_jpeg_sched", "D-FINE-XL 240MB + MV3-Large (1.7m标尺) / ONNX 轻量兜底", json!(["dfine-xl/model.safetensors","mv3_large_im1k_fp16.safetensors","yolox_s_int8_640.onnx"]), 251.01, "Apple MPS / CPU (ONNX)", 145.0, 60, 0, 325, "package"),
            ("09", "语图快搜", "search", 3146u16, "/health", "/api/live-match", "multipart_file", "Chinese-CLIP ViT-B/16 FP16 (359.55MB) / 轻量蒸馏兜底", json!(["chinese_clip_vit_b16_fp16/model.safetensors","tiny_siglip_student.pt"]), 359.55, "Apple MPS / CPU", 83.5, 58, 1, 155, "search"),
        ];
        for s in services {
            conn.execute(
                "INSERT INTO ai_services (service_id, name, category, port, health_path, infer_path, adapter_codec, model_name, model_files_json, model_size_mb, compute_device, avg_latency_ms, base_severity, default_enabled, color_hue, icon_name)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)
                 ON CONFLICT(service_id) DO UPDATE SET
                   name=excluded.name, port=excluded.port, health_path=excluded.health_path,
                   infer_path=excluded.infer_path, adapter_codec=excluded.adapter_codec,
                   model_name=excluded.model_name, model_files_json=excluded.model_files_json,
                   model_size_mb=excluded.model_size_mb, compute_device=excluded.compute_device,
                   avg_latency_ms=excluded.avg_latency_ms, default_enabled=excluded.default_enabled,
                   color_hue=excluded.color_hue, icon_name=excluded.icon_name",
                params![s.0, s.1, s.2, s.3, s.4, s.5, s.6, s.7, s.8.to_string(), s.9, s.10, s.11, s.12, s.13, s.14, s.15],
            )
            .map_err(|e| e.to_string())?;
        }

        // 2. 摄像头初始化（仅表为空时注入：首台为 CAM-DEMO-01 全功能虚拟演示摄像头 + 6 路真实街区点位）
        let cam_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM cameras", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;

        if cam_count == 0 {
            let demo_playlist = json!([
                {"key": "crowd", "label": "黎黄陂路高峰人流", "url": "/m/01/demos/crowd_gathering.mp4", "scenario": "大客流与异常聚集"},
                {"key": "traffic", "label": "步行街人车混行测速", "url": "/m/02/demos/ped_street.webm", "scenario": "车流统计与超速穿行"},
                {"key": "fall", "label": "路人跌倒守护实拍", "url": "/m/03/demos/fall_demo.mp4", "scenario": "跌倒识别与自主起身"},
                {"key": "raindrops", "label": "雨滴镜头异常工况", "url": "/m/02/demos/lens_raindrops.mp4", "scenario": "纯 OpenCV 雨滴水渍预警"},
                {"key": "occluded", "label": "半遮挡镜头异常工况", "url": "/m/05/demos/lens_occluded_half.mp4", "scenario": "镜头遮挡预警"}
            ])
            .to_string();

            let cams = vec![
                ("CAM-DEMO-01", "黎黄陂路全景演示机", "演示专区 · 全功能接入", "virtual_playlist", "/m/01/demos/crowd_gathering.mp4", "", 1, demo_playlist, "crowd", 114.3042, 30.5896, 135.0, 75.0),
                ("C01", "北入口广场", "黎黄陂路北段", "browser_webrtc", "device:default", "", 0, "[]".into(), "default", 114.3031, 30.5905, 160.0, 65.0),
                ("C02", "中心商业步行街", "黎黄陂路中段", "rtsp", "rtsp://192.168.1.52:554/Streaming/Channels/101", "rtsp://192.168.1.52:554/Streaming/Channels/102", 0, "[]".into(), "default", 114.3039, 30.5898, 210.0, 65.0),
                ("C03", "巴公房子广场", "巴公房子片区", "http_mjpeg", "http://192.168.1.53:8080/video", "", 0, "[]".into(), "default", 114.3051, 30.5891, 45.0, 70.0),
                ("C04", "南出口沿江通道", "沿江大道南口", "onvif_rtsp", "rtsp://192.168.1.54:554/onvif/profile1", "rtsp://192.168.1.54:554/onvif/profile2", 0, "[]".into(), "default", 114.3060, 30.5882, 315.0, 65.0),
                ("C05", "鄱阳街西口人行道", "鄱阳街片区", "rtsp", "rtsp://192.168.1.55:554/Streaming/Channels/101", "rtsp://192.168.1.55:554/Streaming/Channels/102", 0, "[]".into(), "default", 114.3026, 30.5889, 85.0, 60.0),
                ("C06", "兰陵路夜市入口", "兰陵路片区", "rtsp", "rtsp://192.168.1.56:554/Streaming/Channels/101", "rtsp://192.168.1.56:554/Streaming/Channels/102", 0, "[]".into(), "default", 114.3046, 30.5910, 240.0, 65.0),
            ];
            for c in cams {
                conn.execute(
                    "INSERT INTO cameras (id, name, zone, protocol, main_uri, sub_uri, is_virtual_demo, playlist_json, active_clip_key, lng, lat, azimuth_deg, fov_deg, enabled, health_check_hz, created_at, updated_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,1,0.5,?14,?14)",
                    params![c.0, c.1, c.2, c.3, c.4, c.5, c.6, c.7, c.8, c.9, c.10, c.11, c.12, now],
                )
                .map_err(|e| e.to_string())?;
            }

            // CAM-DEMO-01 接入全部 9 项功能（#08 按公安合规红线默认关闭，由值班员在核准时段手动开启）
            for sid in ["01", "02", "03", "04", "05", "06", "07", "08", "09"] {
                let en = if sid == "08" { 0 } else { 1 };
                let (sched_s, sched_e) = if sid == "08" { ("22:00", "06:00") } else { ("00:00", "23:59") };
                conn.execute(
                    "INSERT OR IGNORE INTO camera_service_bindings (camera_id, service_id, enabled, sample_hz, threshold, schedule_start, schedule_end, updated_at)
                     VALUES ('CAM-DEMO-01', ?1, ?2, 1.5, 0.5, ?3, ?4, ?5)",
                    params![sid, en, sched_s, sched_e, now],
                )
                .map_err(|e| e.to_string())?;
            }

            let default_edges = vec![
                ("C01", "01", 1), ("C01", "06", 1), ("C01", "08", 0),
                ("C02", "02", 1), ("C02", "05", 1),
                ("C03", "04", 1), ("C03", "05", 1), ("C03", "03", 1),
                ("C04", "03", 1), ("C04", "07", 1), ("C04", "09", 1),
                ("C05", "02", 1), ("C05", "06", 1),
                ("C06", "01", 1), ("C06", "05", 1),
            ];
            for (cid, sid, en) in default_edges {
                let (sched_s, sched_e) = if sid == "08" { ("22:00", "06:00") } else { ("00:00", "23:59") };
                conn.execute(
                    "INSERT OR IGNORE INTO camera_service_bindings (camera_id, service_id, enabled, sample_hz, threshold, schedule_start, schedule_end, updated_at)
                     VALUES (?1, ?2, ?3, 1.2, 0.5, ?4, ?5, ?6)",
                    params![cid, sid, en, sched_s, sched_e, now],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        // 合规红线：#08 每次冷启动均强制默认关闭，须由值班人员在特定时段手动开启
        conn.execute(
            "UPDATE camera_service_bindings SET enabled = 0 WHERE service_id = '08'",
            [],
        )
        .map_err(|e| e.to_string())?;

        // 3. 预置 2 套大屏自由画布布局模板（常规指挥总览 + 大客流应急专题）
        let bs_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM bigscreen_layouts", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if bs_count == 0 {
            let tpl_default = json!([
                {"uid":"w-clock","type":"duty-clock-placard","title":"勤务时钟与系统状态","grid":{"x":0,"y":0,"w":24,"h":3},"free":{"pxX":16,"pxY":14,"pxW":1888,"pxH":74,"zIndex":5},"config":{}},
                {"uid":"w-kpi-crowd","type":"kpi-stat-card","title":"街区实时客流","grid":{"x":0,"y":3,"w":6,"h":5},"free":{"pxX":16,"pxY":102,"pxW":460,"pxH":136,"zIndex":10},"config":{"metric":"today_crowd"}},
                {"uid":"w-kpi-online","type":"kpi-stat-card","title":"摄像头在线与健康","grid":{"x":6,"y":3,"w":6,"h":5},"free":{"pxX":492,"pxY":102,"pxW":460,"pxH":136,"zIndex":10},"config":{"metric":"online_cameras"}},
                {"uid":"w-kpi-pending","type":"kpi-stat-card","title":"待人工复核预警","grid":{"x":12,"y":3,"w":6,"h":5},"free":{"pxX":968,"pxY":102,"pxW":460,"pxH":136,"zIndex":10},"config":{"metric":"pending_reviews"}},
                {"uid":"w-kpi-sla","type":"kpi-stat-card","title":"人工复核闭环率","grid":{"x":18,"y":3,"w":6,"h":5},"free":{"pxX":1444,"pxY":102,"pxW":460,"pxH":136,"zIndex":10},"config":{"metric":"resolution_rate"}},
                {"uid":"w-map","type":"amap-alert-pulse","title":"江岸街区实时报警脉冲地图","grid":{"x":0,"y":8,"w":15,"h":18},"free":{"pxX":16,"pxY":252,"pxW":1180,"pxH":520,"zIndex":1},"config":{}},
                {"uid":"w-ticker","type":"alert-ticker-stream","title":"实时报警动态流（无图隔离）","grid":{"x":15,"y":8,"w":9,"h":18},"free":{"pxX":1212,"pxY":252,"pxW":692,"pxH":520,"zIndex":12},"config":{}},
                {"uid":"w-trend","type":"flow-trend-area","title":"客流与车流 60 分钟走势","grid":{"x":0,"y":26,"w":12,"h":10},"free":{"pxX":16,"pxY":786,"pxW":936,"pxH":278,"zIndex":8},"config":{}},
                {"uid":"w-health","type":"camera-health-matrix","title":"全街区镜头健康矩阵","grid":{"x":12,"y":26,"w":12,"h":10},"free":{"pxX":968,"pxY":786,"pxW":936,"pxH":278,"zIndex":8},"config":{}}
            ]);

            let tpl_crowd = json!([
                {"uid":"w-clock","type":"duty-clock-placard","title":"节假日大客流安保响应屏","grid":{"x":0,"y":0,"w":24,"h":3},"free":{"pxX":16,"pxY":14,"pxW":1888,"pxH":74,"zIndex":5},"config":{}},
                {"uid":"w-map","type":"amap-alert-pulse","title":"全域热力与脉冲地图","grid":{"x":0,"y":3,"w":16,"h":21},"free":{"pxX":16,"pxY":102,"pxW":1260,"pxH":640,"zIndex":1},"config":{}},
                {"uid":"w-bars","type":"zone-crowding-bars","title":"重点路口承载饱和度排行","grid":{"x":16,"y":3,"w":8,"h":11},"free":{"pxX":1292,"pxY":102,"pxW":612,"pxH":312,"zIndex":10},"config":{}},
                {"uid":"w-ticker","type":"alert-ticker-stream","title":"实时紧急告警滚动","grid":{"x":16,"y":14,"w":8,"h":10},"free":{"pxX":1292,"pxY":430,"pxW":612,"pxH":312,"zIndex":10},"config":{}},
                {"uid":"w-trend","type":"flow-trend-area","title":"大客流净流入与车流趋势","grid":{"x":0,"y":24,"w":14,"h":12},"free":{"pxX":16,"pxY":758,"pxW":1100,"pxH":306,"zIndex":8},"config":{}},
                {"uid":"w-cat","type":"alert-category-chart","title":"告警类别占比分布","grid":{"x":14,"y":24,"w":10,"h":12},"free":{"pxX":1132,"pxY":758,"pxW":772,"pxH":306,"zIndex":8},"config":{}}
            ]);

            conn.execute(
                "INSERT INTO bigscreen_layouts (id, name, theme, snap_mode, is_active, widgets_json, updated_at) VALUES (?1,?2,'obsidian','grid',1,?3,?4)",
                params!["default-command", "常规指挥总览", tpl_default.to_string(), now],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT INTO bigscreen_layouts (id, name, theme, snap_mode, is_active, widgets_json, updated_at) VALUES (?1,?2,'daylight','grid',0,?3,?4)",
                params!["holiday-crowd", "大客流应急专题", tpl_crowd.to_string(), now],
            )
            .map_err(|e| e.to_string())?;
        }

        // 4. 若告警表为空，注入初始演练记录（用于立即验证总览图表、智能排序与大屏脉冲）
        let alert_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM alerts", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if alert_count == 0 {
            let seeds = vec![
                ("VMS-INIT-01", "C03", "04", "security", "疑似激烈肢体冲突", 92, 0.87, "巴公房子广场检出持续剧烈肢体推搡，已锁存前后 11 帧", "pending", now - 95_000, 2),
                ("VMS-INIT-02", "C01", "06", "security", "疑似重点长条危险物", 95, 0.84, "北入口广场双段核验命中疑似管制锐器特征，待值班员人工核查", "pending", now - 180_000, 1),
                ("VMS-INIT-03", "C02", "02", "traffic", "非机动车超速穿行步行街", 68, 0.91, "中心商业步行街电动车实测 23.4 km/h 闯入步行禁行区", "pending", now - 260_000, 3),
                ("VMS-INIT-04", "C04", "03", "safety", "疑似人员跌倒未起", 88, 0.89, "南出口通道 12 躯干关节持续低位 >4.5 秒，请确认是否需救助", "confirmed", now - 540_000, 1),
                ("VMS-INIT-05", "C06", "05", "crowd", "异常人群聚簇滞留", 76, 0.82, "兰陵路夜市入口检出 14 人紧邻聚簇滞留超 45 秒", "pending", now - 420_000, 1),
                ("VMS-INIT-06", "C05", "01", "crowd", "重点路口客流密度升高", 72, 0.86, "鄱阳街西口断面客流较 10 分钟前净增 +38%", "resolved", now - 1_200_000, 1),
            ];
            for a in seeds {
                conn.execute(
                    "INSERT INTO alerts (event_id, camera_id, service_id, category, kind_label, severity, confidence, summary, state, version, captured_at_ms, last_burst_count)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,0,?10,?11)",
                    params![a.0, a.1, a.2, a.3, a.4, a.5, a.6, a.7, a.8, a.9, a.10],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        // 清洗任何存量告警中遗留的 (#01)..(#09) 内部题号括号，严守零题号泄露红线
        conn.execute(
            "UPDATE alerts
             SET summary = TRIM(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(summary, '(#01)', ''), '(#02)', ''), '(#03)', ''), '(#04)', ''), '(#05)', ''), '(#06)', ''), '(#07)', ''), '(#08)', ''), '(#09)', '')),
                 kind_label = TRIM(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(kind_label, '(#01)', ''), '(#02)', ''), '(#03)', ''), '(#04)', ''), '(#05)', ''), '(#06)', ''), '(#07)', ''), '(#08)', ''), '(#09)', ''))
             WHERE summary LIKE '%(#0%' OR kind_label LIKE '%(#0%'",
            [],
        )
        .map_err(|e| e.to_string())?;

        Ok(())
    }

    pub fn list_cameras(&self, production_mode: bool) -> Result<Vec<CameraRecord>, String> {
        let conn = self.conn.lock().unwrap();
        let sql = if production_mode {
            "SELECT id,name,zone,protocol,main_uri,sub_uri,is_virtual_demo,playlist_json,active_clip_key,lng,lat,azimuth_deg,fov_deg,enabled,health_check_hz,created_at,updated_at
             FROM cameras WHERE is_virtual_demo = 0 ORDER BY id ASC"
        } else {
            "SELECT id,name,zone,protocol,main_uri,sub_uri,is_virtual_demo,playlist_json,active_clip_key,lng,lat,azimuth_deg,fov_deg,enabled,health_check_hz,created_at,updated_at
             FROM cameras ORDER BY is_virtual_demo DESC, id ASC"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let pjson: String = r.get(7)?;
                let playlist: Vec<DemoClip> = serde_json::from_str(&pjson).unwrap_or_default();
                Ok(CameraRecord {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    zone: r.get(2)?,
                    protocol: r.get(3)?,
                    main_uri: r.get(4)?,
                    sub_uri: r.get(5)?,
                    is_virtual_demo: r.get::<_, i32>(6)? != 0,
                    playlist,
                    active_clip_key: r.get(8)?,
                    lng: r.get(9)?,
                    lat: r.get(10)?,
                    azimuth_deg: r.get(11)?,
                    fov_deg: r.get(12)?,
                    enabled: r.get::<_, i32>(13)? != 0,
                    health_check_hz: r.get(14)?,
                    created_at: r.get(15)?,
                    updated_at: r.get(16)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn get_camera(&self, id: &str, production_mode: bool) -> Result<Option<CameraRecord>, String> {
        let conn = self.conn.lock().unwrap();
        let sql = if production_mode {
            "SELECT id,name,zone,protocol,main_uri,sub_uri,is_virtual_demo,playlist_json,active_clip_key,lng,lat,azimuth_deg,fov_deg,enabled,health_check_hz,created_at,updated_at
             FROM cameras WHERE id = ?1 AND is_virtual_demo = 0"
        } else {
            "SELECT id,name,zone,protocol,main_uri,sub_uri,is_virtual_demo,playlist_json,active_clip_key,lng,lat,azimuth_deg,fov_deg,enabled,health_check_hz,created_at,updated_at
             FROM cameras WHERE id = ?1"
        };
        conn.query_row(sql, params![id], |r| {
            let pjson: String = r.get(7)?;
            let playlist: Vec<DemoClip> = serde_json::from_str(&pjson).unwrap_or_default();
            Ok(CameraRecord {
                id: r.get(0)?,
                name: r.get(1)?,
                zone: r.get(2)?,
                protocol: r.get(3)?,
                main_uri: r.get(4)?,
                sub_uri: r.get(5)?,
                is_virtual_demo: r.get::<_, i32>(6)? != 0,
                playlist,
                active_clip_key: r.get(8)?,
                lng: r.get(9)?,
                lat: r.get(10)?,
                azimuth_deg: r.get(11)?,
                fov_deg: r.get(12)?,
                enabled: r.get::<_, i32>(13)? != 0,
                health_check_hz: r.get(14)?,
                created_at: r.get(15)?,
                updated_at: r.get(16)?,
            })
        })
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn upsert_camera(&self, cam: &CameraRecord) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        let pjson = serde_json::to_string(&cam.playlist).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "INSERT INTO cameras (id,name,zone,protocol,main_uri,sub_uri,is_virtual_demo,playlist_json,active_clip_key,lng,lat,azimuth_deg,fov_deg,enabled,health_check_hz,created_at,updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)
             ON CONFLICT(id) DO UPDATE SET
               name=excluded.name, zone=excluded.zone, protocol=excluded.protocol,
               main_uri=excluded.main_uri, sub_uri=excluded.sub_uri,
               active_clip_key=excluded.active_clip_key, lng=excluded.lng, lat=excluded.lat,
               azimuth_deg=excluded.azimuth_deg, fov_deg=excluded.fov_deg,
               enabled=excluded.enabled, health_check_hz=excluded.health_check_hz,
               updated_at=excluded.updated_at",
            params![
                cam.id, cam.name, cam.zone, cam.protocol, cam.main_uri, cam.sub_uri,
                if cam.is_virtual_demo { 1 } else { 0 }, pjson, cam.active_clip_key,
                cam.lng, cam.lat, cam.azimuth_deg, cam.fov_deg,
                if cam.enabled { 1 } else { 0 }, cam.health_check_hz,
                cam.created_at, cam.updated_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_camera(&self, id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().unwrap();
        let n = conn
            .execute("DELETE FROM cameras WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(n > 0)
    }

    pub fn list_services(&self) -> Result<Vec<AiServiceRecord>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT service_id,name,category,port,health_path,infer_path,adapter_codec,model_name,model_files_json,model_size_mb,compute_device,avg_latency_ms,base_severity,default_enabled,color_hue,icon_name
                 FROM ai_services ORDER BY service_id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let mf: String = r.get(8)?;
                Ok(AiServiceRecord {
                    service_id: r.get(0)?,
                    name: r.get(1)?,
                    category: r.get(2)?,
                    port: r.get::<_, u16>(3)?,
                    health_path: r.get(4)?,
                    infer_path: r.get(5)?,
                    adapter_codec: r.get(6)?,
                    model_name: r.get(7)?,
                    model_files: serde_json::from_str(&mf).unwrap_or_default(),
                    model_size_mb: r.get(9)?,
                    compute_device: r.get(10)?,
                    avg_latency_ms: r.get(11)?,
                    base_severity: r.get(12)?,
                    default_enabled: r.get::<_, i32>(13)? != 0,
                    color_hue: r.get::<_, u16>(14)?,
                    icon_name: r.get(15)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn list_bindings(&self, production_mode: bool) -> Result<Vec<BindingRecord>, String> {
        let conn = self.conn.lock().unwrap();
        let sql = if production_mode {
            "SELECT b.camera_id,b.service_id,b.enabled,b.sample_hz,b.threshold,b.schedule_start,b.schedule_end,b.extra_params_json,b.auto_push_review,b.updated_at
             FROM camera_service_bindings b JOIN cameras c ON c.id = b.camera_id WHERE c.is_virtual_demo = 0"
        } else {
            "SELECT camera_id,service_id,enabled,sample_hz,threshold,schedule_start,schedule_end,extra_params_json,auto_push_review,updated_at
             FROM camera_service_bindings"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let ej: String = r.get(7)?;
                Ok(BindingRecord {
                    camera_id: r.get(0)?,
                    service_id: r.get(1)?,
                    enabled: r.get::<_, i32>(2)? != 0,
                    sample_hz: r.get(3)?,
                    threshold: r.get(4)?,
                    schedule_start: r.get(5)?,
                    schedule_end: r.get(6)?,
                    extra_params: serde_json::from_str(&ej).unwrap_or(json!({})),
                    auto_push_review: r.get::<_, i32>(8)? != 0,
                    updated_at: r.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn set_binding_edge_full(
        &self,
        camera_id: &str,
        service_id: &str,
        enabled: bool,
        sample_hz: Option<f64>,
        threshold: Option<f64>,
        schedule_start: Option<&str>,
        schedule_end: Option<&str>,
        extra_params: Option<&Value>,
        auto_push_review: Option<bool>,
    ) -> Result<(), String> {
        let now = Utc::now().timestamp_millis();
        let extra_str = extra_params.map(|v| v.to_string());
        let auto_i = auto_push_review.map(|b| if b { 1 } else { 0 });
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO camera_service_bindings (camera_id, service_id, enabled, sample_hz, threshold, schedule_start, schedule_end, extra_params_json, auto_push_review, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(camera_id, service_id) DO UPDATE SET
               enabled = excluded.enabled,
               sample_hz = COALESCE(?11, sample_hz),
               threshold = COALESCE(?12, threshold),
               schedule_start = COALESCE(?13, schedule_start),
               schedule_end = COALESCE(?14, schedule_end),
               extra_params_json = COALESCE(?15, extra_params_json),
               auto_push_review = COALESCE(?16, auto_push_review),
               updated_at = excluded.updated_at",
            params![
                camera_id,
                service_id,
                if enabled { 1 } else { 0 },
                sample_hz.unwrap_or(1.5),
                threshold.unwrap_or(0.5),
                schedule_start.unwrap_or("00:00"),
                schedule_end.unwrap_or("23:59"),
                extra_str.as_deref().unwrap_or("{}"),
                auto_i.unwrap_or(1),
                now,
                sample_hz,
                threshold,
                schedule_start,
                schedule_end,
                extra_str.as_deref(),
                auto_i
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_binding_edge(
        &self,
        camera_id: &str,
        service_id: &str,
        enabled: bool,
        sample_hz: Option<f64>,
        threshold: Option<f64>,
    ) -> Result<(), String> {
        self.set_binding_edge_full(camera_id, service_id, enabled, sample_hz, threshold, None, None, None, None)
    }

    pub fn set_camera_bindings(&self, camera_id: &str, service_ids: &[String]) -> Result<(), String> {
        let now = Utc::now().timestamp_millis();
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM camera_service_bindings WHERE camera_id = ?1", params![camera_id])
            .map_err(|e| e.to_string())?;
        for sid in service_ids {
            conn.execute(
                "INSERT OR REPLACE INTO camera_service_bindings (camera_id, service_id, enabled, sample_hz, threshold, updated_at)
                 VALUES (?1, ?2, 1, 1.5, 0.5, ?3)",
                params![camera_id, sid, now],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn insert_alert(
        &self,
        event_id: &str,
        camera_id: &str,
        service_id: &str,
        category: &str,
        kind_label: &str,
        severity: i32,
        confidence: f64,
        summary: &str,
        boxes: &Value,
        metrics: &Value,
        jpeg_opt: Option<&[u8]>,
    ) -> Result<(), String> {
        let now = Utc::now().timestamp_millis();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO alerts (event_id, camera_id, service_id, category, kind_label, severity, confidence, summary, boxes_json, metrics_json, state, version, captured_at_ms, last_burst_count)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'pending',0,?11,1)",
            params![event_id, camera_id, service_id, category, kind_label, severity, confidence, summary, boxes.to_string(), metrics.to_string(), now],
        )
        .map_err(|e| e.to_string())?;
        if let Some(blob) = jpeg_opt {
            let aid = format!("asset-{}", uuid::Uuid::new_v4());
            conn.execute(
                "INSERT INTO alert_assets (asset_id, event_id, role_offset, mime_type, jpeg_blob, captured_at_ms) VALUES (?1,?2,0,'image/jpeg',?3,?4)",
                params![aid, event_id, blob, now],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// 幂等导入 #10 端口 3047 的存量告警（若本地已有同 event_id 则跳过，保留本地复核状态）
    #[allow(clippy::too_many_arguments)]
    pub fn import_external_alert_if_absent(
        &self,
        event_id: &str,
        camera_id: &str,
        service_id: &str,
        category: &str,
        kind_label: &str,
        severity: i32,
        confidence: f64,
        summary: &str,
        state: &str,
        captured_at_ms: i64,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().unwrap();
        let valid_state = match state {
            "pending" | "confirmed" | "resolved" | "falseAlarm" => state,
            _ => "pending",
        };
        let n = conn
            .execute(
                "INSERT OR IGNORE INTO alerts (event_id, camera_id, service_id, category, kind_label, severity, confidence, summary, boxes_json, metrics_json, state, version, captured_at_ms, last_burst_count)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'[]','{}',?9,0,?10,1)",
                params![event_id, camera_id, service_id, category, kind_label, severity, confidence, summary, valid_state, captured_at_ms],
            )
            .map_err(|e| e.to_string())?;
        Ok(n > 0)
    }

    /// 智能优先级排序算法 S(e, t)：
    /// 基础风险*置信度 + 12*ln(1+wait_min)防饥饿 + 4*min(burst-1,4)连发加权 - 状态沉底惩罚
    pub fn list_alerts(
        &self,
        state_filter: Option<&str>,
        category_filter: Option<&str>,
        camera_filter: Option<&str>,
        smart_sort: bool,
    ) -> Result<Vec<AlertRecord>, String> {
        self.list_alerts_scoped(state_filter, category_filter, camera_filter, smart_sort, false)
    }

    pub fn list_alerts_scoped(
        &self,
        state_filter: Option<&str>,
        category_filter: Option<&str>,
        camera_filter: Option<&str>,
        smart_sort: bool,
        production_mode: bool,
    ) -> Result<Vec<AlertRecord>, String> {
        let now = Utc::now().timestamp_millis();
        let conn = self.conn.lock().unwrap();
        let sql = if production_mode {
            "SELECT a.event_id, a.camera_id, COALESCE(c.name, a.camera_id), COALESCE(c.zone, '未知防区'),
                    COALESCE(c.lng, 114.304), COALESCE(c.lat, 30.589),
                    a.service_id, COALESCE(s.name, a.service_id),
                    a.category, a.kind_label, a.severity, a.confidence, a.summary,
                    a.boxes_json, a.metrics_json, a.state, a.version, a.captured_at_ms, a.last_burst_count,
                    EXISTS(SELECT 1 FROM alert_assets aa WHERE aa.event_id = a.event_id)
             FROM alerts a
             LEFT JOIN cameras c ON c.id = a.camera_id
             LEFT JOIN ai_services s ON s.service_id = a.service_id
             WHERE COALESCE(c.is_virtual_demo, 0) = 0 AND a.camera_id != 'CAM-DEMO-01'
             ORDER BY a.captured_at_ms DESC LIMIT 200"
        } else {
            "SELECT a.event_id, a.camera_id, COALESCE(c.name, a.camera_id), COALESCE(c.zone, '未知防区'),
                    COALESCE(c.lng, 114.304), COALESCE(c.lat, 30.589),
                    a.service_id, COALESCE(s.name, a.service_id),
                    a.category, a.kind_label, a.severity, a.confidence, a.summary,
                    a.boxes_json, a.metrics_json, a.state, a.version, a.captured_at_ms, a.last_burst_count,
                    EXISTS(SELECT 1 FROM alert_assets aa WHERE aa.event_id = a.event_id)
             FROM alerts a
             LEFT JOIN cameras c ON c.id = a.camera_id
             LEFT JOIN ai_services s ON s.service_id = a.service_id
             ORDER BY a.captured_at_ms DESC LIMIT 200"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let mut list: Vec<AlertRecord> = stmt
            .query_map([], |r| {
                let svc_id: String = r.get(6)?;
                let sev: i32 = r.get(10)?;
                let conf: f64 = r.get(11)?;
                let state: String = r.get(15)?;
                let cap_ms: i64 = r.get(17)?;
                let burst: i32 = r.get(18)?;
                let wait_min = ((now - cap_ms).max(0) as f64) / 60_000.0;

                let base_score = (sev as f64) * (0.65 + 0.35 * conf.clamp(0.0, 1.0));
                let wait_boost = if state == "pending" {
                    (12.0 * (1.0 + wait_min).ln()).min(45.0)
                } else {
                    0.0
                };
                let burst_boost = (burst.saturating_sub(1).min(4) as f64) * 4.0;
                let state_penalty = match state.as_str() {
                    "pending" => 0.0,
                    "confirmed" => 35.0,
                    _ => 200.0,
                };
                let priority = (base_score + wait_boost + burst_boost - state_penalty + 200.0).max(0.0);

                let mut reasons = Vec::new();
                if sev >= 90 {
                    reasons.push("一级高危".into());
                } else if sev >= 75 {
                    reasons.push("群体风险".into());
                } else if sev >= 60 {
                    reasons.push("秩序巡检".into());
                } else {
                    reasons.push("设备运维".into());
                }
                if burst > 1 {
                    reasons.push(format!("连发{}次", burst));
                }
                if state == "pending" && wait_min >= 1.0 {
                    reasons.push(format!("待复核{}分钟", wait_min.round() as i64));
                }

                let bjson: String = r.get(13)?;
                let mjson: String = r.get(14)?;
                Ok(AlertRecord {
                    event_id: r.get(0)?,
                    camera_id: r.get(1)?,
                    camera_name: r.get(2)?,
                    zone: r.get(3)?,
                    lng: r.get(4)?,
                    lat: r.get(5)?,
                    service_id: svc_id,
                    service_name: r.get(7)?,
                    category: r.get(8)?,
                    kind_label: r.get(9)?,
                    severity: sev,
                    confidence: conf,
                    priority_score: (priority * 10.0).round() / 10.0,
                    priority_reasons: reasons,
                    summary: r.get(12)?,
                    boxes: serde_json::from_str(&bjson).unwrap_or(json!([])),
                    metrics: serde_json::from_str(&mjson).unwrap_or(json!({})),
                    state,
                    version: r.get(16)?,
                    captured_at_ms: cap_ms,
                    last_burst_count: burst,
                    has_evidence: r.get::<_, i32>(19)? != 0,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        if let Some(st) = state_filter {
            if !st.is_empty() && st != "all" {
                list.retain(|a| a.state == st);
            }
        }
        if let Some(cat) = category_filter {
            if !cat.is_empty() && cat != "all" {
                list.retain(|a| a.category == cat);
            }
        }
        if let Some(cam) = camera_filter {
            if !cam.is_empty() && cam != "all" {
                list.retain(|a| a.camera_id == cam);
            }
        }
        if smart_sort {
            list.sort_by(|a, b| {
                b.priority_score
                    .partial_cmp(&a.priority_score)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| b.captured_at_ms.cmp(&a.captured_at_ms))
            });
        }
        Ok(list)
    }

    /// 3147 物理无图公共大屏专用查询：SQL 层不 JOIN alert_assets，不读取 boxes_json
    pub fn list_public_sanitized_alerts(&self, production_mode: bool) -> Result<Vec<PublicSanitizedAlert>, String> {
        let conn = self.conn.lock().unwrap();
        let sql = if production_mode {
            "SELECT a.event_id, a.camera_id, COALESCE(c.name, a.camera_id), COALESCE(c.zone, '未知防区'),
                    COALESCE(c.lng, 114.304), COALESCE(c.lat, 30.589),
                    a.service_id, COALESCE(s.name, a.service_id),
                    a.category, a.kind_label, a.severity, a.state, a.captured_at_ms
             FROM alerts a
             LEFT JOIN cameras c ON c.id = a.camera_id
             LEFT JOIN ai_services s ON s.service_id = a.service_id
             WHERE COALESCE(c.is_virtual_demo, 0) = 0 AND a.camera_id != 'CAM-DEMO-01'
             ORDER BY a.captured_at_ms DESC LIMIT 40"
        } else {
            "SELECT a.event_id, a.camera_id, COALESCE(c.name, a.camera_id), COALESCE(c.zone, '未知防区'),
                    COALESCE(c.lng, 114.304), COALESCE(c.lat, 30.589),
                    a.service_id, COALESCE(s.name, a.service_id),
                    a.category, a.kind_label, a.severity, a.state, a.captured_at_ms
             FROM alerts a
             LEFT JOIN cameras c ON c.id = a.camera_id
             LEFT JOIN ai_services s ON s.service_id = a.service_id
             ORDER BY a.captured_at_ms DESC LIMIT 40"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let state: String = r.get(11)?;
                Ok(PublicSanitizedAlert {
                    event_id: r.get(0)?,
                    camera_id: r.get(1)?,
                    camera_name: r.get(2)?,
                    zone: r.get(3)?,
                    lng: r.get(4)?,
                    lat: r.get(5)?,
                    service_id: r.get(6)?,
                    service_name: r.get(7)?,
                    category: r.get(8)?,
                    kind_label: r.get(9)?,
                    severity: r.get(10)?,
                    state_label: match state.as_str() {
                        "pending" => "待人工核查".into(),
                        "confirmed" => "已确认跟进".into(),
                        "resolved" => "已处置闭环".into(),
                        "falseAlarm" => "已排误归档".into(),
                        _ => "记录归档".into(),
                    },
                    captured_at_ms: r.get(12)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn review_alert(
        &self,
        event_id: &str,
        request_id: &str,
        actor: &str,
        action: &str,
        reason: &str,
        expected_version: i64,
    ) -> Result<(String, i64), (u16, String)> {
        let now = Utc::now().timestamp_millis();
        let conn = self.conn.lock().unwrap();

        let existing: Option<(String, i64)> = conn
            .query_row(
                "SELECT after_state, version FROM alert_reviews WHERE request_id = ?1",
                params![request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| (500, e.to_string()))?;
        if let Some(hit) = existing {
            return Ok(hit);
        }

        let current: Option<(String, i64)> = conn
            .query_row(
                "SELECT state, version FROM alerts WHERE event_id = ?1",
                params![event_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| (500, e.to_string()))?;
        let (before_state, cur_ver) = current.ok_or((404, "未找到该预警记录".to_string()))?;
        if cur_ver != expected_version {
            return Err((409, format!("版本冲突：当前版本 {cur_ver}，请刷新后再复核")));
        }

        let after_state = match action {
            "confirm" => "confirmed",
            "falseAlarm" => {
                if reason.trim().is_empty() {
                    return Err((400, "标记误报必须填写排查说明".into()));
                }
                "falseAlarm"
            }
            "resolve" | "confirmResolve" => {
                if reason.trim().is_empty() {
                    return Err((400, "标记已处置必须填写处置结果".into()));
                }
                "resolved"
            }
            "reopen" => "pending",
            _ => return Err((400, "不支持的复核动作".into())),
        };

        let next_ver = cur_ver + 1;
        let updated = conn
            .execute(
                "UPDATE alerts SET state = ?1, version = ?2 WHERE event_id = ?3 AND version = ?4",
                params![after_state, next_ver, event_id, cur_ver],
            )
            .map_err(|e| (500, e.to_string()))?;
        if updated == 0 {
            return Err((409, "并发复核冲突，请重试".into()));
        }

        conn.execute(
            "INSERT INTO alert_reviews (request_id, event_id, actor, action, reason, before_state, after_state, version, reviewed_at_ms)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![request_id, event_id, actor, action, reason, before_state, after_state, next_ver, now],
        )
        .map_err(|e| (500, e.to_string()))?;

        Ok((after_state.into(), next_ver))
    }

    /// 兼容实景联动/演示告警与存量告警的幂等落库复核：
    /// 若 event_id 尚未写入 SQLite alerts 表，则先写入告警主记录，再原子更新状态与审计台账，确保刷新页面 100% 保留。
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_and_review_alert(
        &self,
        event_id: &str,
        camera_id: &str,
        service_id: &str,
        category: &str,
        kind_label: &str,
        severity: i32,
        confidence: f64,
        summary: &str,
        captured_at_ms: Option<i64>,
        request_id: &str,
        actor: &str,
        action: &str,
        reason: &str,
        jpeg_opt: Option<&[u8]>,
    ) -> Result<(String, i64), (u16, String)> {
        let now = Utc::now().timestamp_millis();
        let cap_ms = captured_at_ms.unwrap_or(now);
        let conn = self.conn.lock().unwrap();

        let existing_req: Option<(String, i64)> = conn
            .query_row(
                "SELECT after_state, version FROM alert_reviews WHERE request_id = ?1",
                params![request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| (500, e.to_string()))?;
        if let Some(hit) = existing_req {
            return Ok(hit);
        }

        let after_state = match action {
            "confirm" => "confirmed",
            "falseAlarm" => {
                if reason.trim().is_empty() {
                    return Err((400, "标记误报必须填写排查说明".into()));
                }
                "falseAlarm"
            }
            "resolve" | "confirmResolve" => {
                if reason.trim().is_empty() {
                    return Err((400, "标记已处置必须填写处置结果".into()));
                }
                "resolved"
            }
            "reopen" => "pending",
            _ => return Err((400, "不支持的复核动作".into())),
        };

        conn.execute(
            "INSERT OR IGNORE INTO alerts (event_id, camera_id, service_id, category, kind_label, severity, confidence, summary, boxes_json, metrics_json, state, version, captured_at_ms, last_burst_count)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'[]','{}','pending',0,?9,1)",
            params![event_id, camera_id, service_id, category, kind_label, severity, confidence, summary, cap_ms],
        )
        .map_err(|e| (500, e.to_string()))?;

        if let Some(blob) = jpeg_opt {
            let has_asset: Option<i32> = conn
                .query_row(
                    "SELECT 1 FROM alert_assets WHERE event_id = ?1 LIMIT 1",
                    params![event_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| (500, e.to_string()))?;
            if has_asset.is_none() {
                let aid = format!("asset-{}", uuid::Uuid::new_v4());
                let _ = conn.execute(
                    "INSERT INTO alert_assets (asset_id, event_id, role_offset, mime_type, jpeg_blob, captured_at_ms) VALUES (?1,?2,0,'image/jpeg',?3,?4)",
                    params![aid, event_id, blob, cap_ms],
                );
            }
        }

        let (before_state, cur_ver): (String, i64) = conn
            .query_row(
                "SELECT state, version FROM alerts WHERE event_id = ?1",
                params![event_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| (500, e.to_string()))?;

        let next_ver = cur_ver + 1;
        conn.execute(
            "UPDATE alerts SET state = ?1, version = ?2 WHERE event_id = ?3",
            params![after_state, next_ver, event_id],
        )
        .map_err(|e| (500, e.to_string()))?;

        conn.execute(
            "INSERT INTO alert_reviews (request_id, event_id, actor, action, reason, before_state, after_state, version, reviewed_at_ms)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![request_id, event_id, actor, action, reason, before_state, after_state, next_ver, now],
        )
        .map_err(|e| (500, e.to_string()))?;

        Ok((after_state.into(), next_ver))
    }

    pub fn get_alert_evidence(&self, event_id: &str) -> Result<Option<Vec<u8>>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT jpeg_blob FROM alert_assets WHERE event_id = ?1 ORDER BY ABS(role_offset) ASC LIMIT 1",
            params![event_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_reviews(&self, limit: i64) -> Result<Vec<ReviewAuditRecord>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT request_id,event_id,actor,action,reason,before_state,after_state,version,reviewed_at_ms FROM alert_reviews ORDER BY reviewed_at_ms DESC LIMIT ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit], |r| {
                Ok(ReviewAuditRecord {
                    request_id: r.get(0)?,
                    event_id: r.get(1)?,
                    actor: r.get(2)?,
                    action: r.get(3)?,
                    reason: r.get(4)?,
                    before_state: r.get(5)?,
                    after_state: r.get(6)?,
                    version: r.get(7)?,
                    reviewed_at_ms: r.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn list_bigscreen_layouts(&self) -> Result<Vec<BigScreenLayout>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT id,name,theme,snap_mode,is_active,widgets_json,updated_at FROM bigscreen_layouts ORDER BY is_active DESC, updated_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let wj: String = r.get(5)?;
                Ok(BigScreenLayout {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    theme: r.get(2)?,
                    snap_mode: r.get(3)?,
                    is_active: r.get::<_, i32>(4)? != 0,
                    widgets: serde_json::from_str(&wj).unwrap_or(json!([])),
                    updated_at: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn save_bigscreen_layout(&self, layout: &BigScreenLayout) -> Result<(), String> {
        let now = Utc::now().timestamp_millis();
        let conn = self.conn.lock().unwrap();
        if layout.is_active {
            conn.execute("UPDATE bigscreen_layouts SET is_active = 0", [])
                .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "INSERT INTO bigscreen_layouts (id, name, theme, snap_mode, is_active, widgets_json, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(id) DO UPDATE SET
               name=excluded.name, theme=excluded.theme, snap_mode=excluded.snap_mode,
               is_active=excluded.is_active, widgets_json=excluded.widgets_json, updated_at=excluded.updated_at",
            params![
                layout.id, layout.name, layout.theme, layout.snap_mode,
                if layout.is_active { 1 } else { 0 },
                layout.widgets.to_string(), now
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }
}
