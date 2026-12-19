use crate::db::Db;
use crate::ingest::{strip_jpeg_exif, IngestManager};
use crate::models::*;
use crate::proxy::AmapConfig;
use arc_swap::ArcSwapOption;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use bytes::Bytes;
use chrono::Utc;
use dashmap::DashMap;
use futures_util::future::join_all;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::broadcast;

#[derive(Debug, Clone)]
pub struct FramePacket {
    pub seq: u64,
    pub captured_at_ms: i64,
    pub jpeg_bytes: Bytes,
}

pub struct CameraSlot {
    pub camera_id: String,
    pub tier: AtomicU8,
    pub seq: AtomicU64,
    pub grid_viewers: AtomicUsize,
    pub detail_viewers: AtomicUsize,
    pub latest: ArcSwapOption<FramePacket>,
    pub clip_ring_16: Mutex<VecDeque<Bytes>>,
    pub fps_window: Mutex<VecDeque<i64>>,
    pub mjpeg_tx: broadcast::Sender<Arc<FramePacket>>,
    pub runtime: RwLock<CameraRuntimeInfo>,
    pub service_results: DashMap<String, ServiceRuntimeResult>,
}

/// RAII 观看者引用计数守卫：自动按观看层级升降级 Tier-0 / Tier-1 / Tier-2
pub struct ViewerGuard {
    slot: Arc<CameraSlot>,
    is_detail: bool,
}

impl Drop for ViewerGuard {
    fn drop(&mut self) {
        if self.is_detail {
            self.slot.detail_viewers.fetch_sub(1, Ordering::Relaxed);
        } else {
            self.slot.grid_viewers.fetch_sub(1, Ordering::Relaxed);
        }
        self.slot.recompute_tier();
    }
}

impl CameraSlot {
    pub fn new(camera_id: String) -> Self {
        let (mjpeg_tx, _) = broadcast::channel(4);
        Self {
            camera_id,
            tier: AtomicU8::new(0),
            seq: AtomicU64::new(0),
            grid_viewers: AtomicUsize::new(0),
            detail_viewers: AtomicUsize::new(0),
            latest: ArcSwapOption::from(None),
            clip_ring_16: Mutex::new(VecDeque::with_capacity(16)),
            fps_window: Mutex::new(VecDeque::with_capacity(64)),
            mjpeg_tx,
            runtime: RwLock::new(CameraRuntimeInfo::default()),
            service_results: DashMap::new(),
        }
    }

    pub fn acquire_viewer(self: &Arc<Self>, is_detail: bool) -> ViewerGuard {
        if is_detail {
            self.detail_viewers.fetch_add(1, Ordering::Relaxed);
        } else {
            self.grid_viewers.fetch_add(1, Ordering::Relaxed);
        }
        self.recompute_tier();
        ViewerGuard {
            slot: self.clone(),
            is_detail,
        }
    }

    pub fn recompute_tier(&self) {
        let next = if self.detail_viewers.load(Ordering::Relaxed) > 0 {
            2
        } else if self.grid_viewers.load(Ordering::Relaxed) > 0 {
            1
        } else {
            0
        };
        self.tier.store(next, Ordering::Relaxed);
    }

    pub fn push_frame(&self, jpeg: Bytes) -> Arc<FramePacket> {
        let now = Utc::now().timestamp_millis();
        let seq = self.seq.fetch_add(1, Ordering::Relaxed) + 1;
        let pkt = Arc::new(FramePacket {
            seq,
            captured_at_ms: now,
            jpeg_bytes: jpeg.clone(),
        });
        self.latest.store(Some(pkt.clone()));
        {
            let mut ring = self.clip_ring_16.lock().unwrap();
            if ring.len() >= 16 {
                ring.pop_front();
            }
            ring.push_back(jpeg);
        }
        let computed_fps = {
            let mut win = self.fps_window.lock().unwrap();
            win.push_back(now);
            while let Some(&front) = win.front() {
                if now - front > 2000 {
                    win.pop_front();
                } else {
                    break;
                }
            }
            let n = win.len() as f64;
            if n <= 1.0 {
                1.0
            } else {
                let span_s = ((now - *win.front().unwrap_or(&now)).max(200) as f64) / 1000.0;
                ((n / span_s).min(60.0) * 10.0).round() / 10.0
            }
        };
        {
            let mut rt = self.runtime.write().unwrap();
            rt.state = "streaming".into();
            rt.frame_seq = seq;
            rt.has_frame = true;
            rt.fps = computed_fps;
        }
        let _ = self.mjpeg_tx.send(pkt.clone());
        pkt
    }

    pub fn runtime_snapshot(&self) -> CameraRuntimeInfo {
        let mut rt = self.runtime.read().unwrap().clone();
        rt.tier = self.tier.load(Ordering::Relaxed);
        rt
    }

    pub fn results_snapshot(&self) -> Vec<ServiceRuntimeResult> {
        let mut out: Vec<_> = self.service_results.iter().map(|r| r.value().clone()).collect();
        out.sort_by(|a, b| a.service_id.cmp(&b.service_id));
        out
    }
}

pub struct AppState {
    pub db: Db,
    pub production_mode: bool,
    pub slots: DashMap<String, Arc<CameraSlot>>,
    pub service_online: DashMap<String, (bool, u64)>,
    pub model_loaded: DashMap<String, bool>,
    pub http: reqwest::Client,
    pub proxy_http: reqwest::Client,
    pub ingest: Arc<IngestManager>,
    pub amap: Arc<AmapConfig>,
    pub amap_reachability: RwLock<Option<(Instant, bool)>>,
    pub alert_cooldowns: DashMap<String, i64>,
    pub vms_events_tx: broadcast::Sender<Value>,
    pub public_events_tx: broadcast::Sender<Value>,
    pub started_at: Instant,
}

impl AppState {
    pub fn new(db: Db, production_mode: bool) -> Arc<Self> {
        Self::new_with_amap(db, production_mode, AmapConfig::load())
    }

    pub fn new_with_amap(db: Db, production_mode: bool, amap: AmapConfig) -> Arc<Self> {
        let (vms_events_tx, _) = broadcast::channel(256);
        let (public_events_tx, _) = broadcast::channel(256);
        let http = reqwest::Client::builder()
            .pool_idle_timeout(Duration::from_secs(60))
            .tcp_nodelay(true)
            .timeout(Duration::from_millis(2500))
            .build()
            .expect("reqwest client");
        let proxy_http = reqwest::Client::builder()
            .pool_idle_timeout(Duration::from_secs(60))
            .connect_timeout(Duration::from_secs(3))
            .build()
            .expect("reqwest proxy client");
        let model_loaded = DashMap::new();
        for sid in ["01", "02", "03", "04", "05", "06", "07", "08", "09"] {
            model_loaded.insert(sid.to_string(), true);
        }
        let st = Arc::new(Self {
            db,
            production_mode,
            slots: DashMap::new(),
            service_online: DashMap::new(),
            model_loaded,
            http,
            proxy_http,
            ingest: Arc::new(IngestManager::new()),
            amap: Arc::new(amap),
            amap_reachability: RwLock::new(None),
            alert_cooldowns: DashMap::new(),
            vms_events_tx,
            public_events_tx,
            started_at: Instant::now(),
        });
        if let Ok(cams) = st.db.list_cameras(production_mode) {
            for c in cams {
                let slot = Arc::new(CameraSlot::new(c.id.clone()));
                {
                    let mut rt = slot.runtime.write().unwrap();
                    rt.active_clip_key = c.active_clip_key.clone();
                }
                st.slots.insert(c.id, slot);
            }
        }
        st
    }

    pub fn slot_for(&self, camera_id: &str) -> Arc<CameraSlot> {
        self.slots
            .entry(camera_id.to_string())
            .or_insert_with(|| Arc::new(CameraSlot::new(camera_id.to_string())))
            .clone()
    }

    pub fn is_model_loaded(&self, service_id: &str) -> bool {
        self.model_loaded
            .get(service_id)
            .map(|r| *r.value())
            .unwrap_or(true)
    }

    pub async fn refresh_service_health(&self) {
        let Ok(services) = self.db.list_services() else { return };
        let futs = services.into_iter().map(|svc| {
            let client = self.http.clone();
            async move {
                let url = format!("http://127.0.0.1:{}{}", svc.port, svc.health_path);
                let t0 = Instant::now();
                let ok = match client.get(&url).timeout(Duration::from_millis(900)).send().await {
                    Ok(r) => r.status().is_success(),
                    Err(_) => false,
                };
                (svc.service_id, ok, t0.elapsed().as_millis() as u64)
            }
        });
        for (sid, ok, ms) in join_all(futs).await {
            self.service_online.insert(sid, (ok, ms));
        }
    }

    /// 同步读取 #10 (端口 3047) 存量演示/本地告警，幂等合入本地 SQLite（绝不覆盖本地已复核状态）
    pub async fn sync_module10_alerts(&self) -> usize {
        let sources: &[&str] = if self.production_mode {
            &["local"]
        } else {
            &["local", "mock"]
        };
        let mut imported = 0usize;
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();

        for src in sources {
            let url = format!(
                "http://127.0.0.1:3047/api/reports/daily?date={}&source={}",
                today, src
            );
            let Ok(resp) = self
                .http
                .get(&url)
                .header("Origin", "http://127.0.0.1:3047")
                .timeout(Duration::from_millis(1200))
                .send()
                .await
            else {
                continue;
            };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(body) = resp.json::<Value>().await else {
                continue;
            };
            let Some(list) = body.get("list").and_then(|v| v.as_array()) else {
                continue;
            };
            for item in list {
                let Some(eid) = item.get("eventId").and_then(|v| v.as_str()) else {
                    continue;
                };
                let raw_cam = item.get("cameraId").and_then(|v| v.as_str()).unwrap_or("C01");
                let cam_id = match raw_cam {
                    "C1" => "C01",
                    "C2" => "C02",
                    "C3" => "C03",
                    "C4" => "C04",
                    other => other,
                };
                let sid = item.get("orderId").and_then(|v| v.as_str()).unwrap_or("01");
                let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("智能预警");
                let state = item.get("state").and_then(|v| v.as_str()).unwrap_or("pending");
                let captured_ms = item
                    .get("capturedAt")
                    .and_then(|v| v.as_str())
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|dt| dt.timestamp_millis())
                    .unwrap_or_else(|| Utc::now().timestamp_millis());
                let (cat, sev) = infer_category_severity(sid, kind);
                let summary = format!("[#10 存量同步] {cam_id} · {kind}");
                if let Ok(true) = self.db.import_external_alert_if_absent(
                    eid,
                    cam_id,
                    sid,
                    cat,
                    kind,
                    sev,
                    0.82,
                    &summary,
                    state,
                    captured_ms,
                ) {
                    imported += 1;
                }
            }
        }
        imported
    }

    /// 协议自适应并发异步扇出推理分发器：
    /// 使用 futures_util::future::join_all 同时并发调用该摄像头绑定的全部下游服务 + #06 镜头健康体检，
    /// 单服务超时 1500ms 互不阻塞，命中高风险时可选自动入库 alerts 并推送 vms_events_tx & public_events_tx（脱敏）
    pub async fn dispatch_camera_frame(&self, camera_id: &str) -> Result<Value, String> {
        let slot = self.slot_for(camera_id);
        let Some(pkt) = slot.latest.load_full() else {
            return Err("该摄像头尚未收到最新帧".into());
        };
        let jpeg = pkt.jpeg_bytes.clone();

        // 查出该摄像头已启用的绑定服务及其参数
        let bindings = self.db.list_bindings(self.production_mode)?;
        let services = self.db.list_services()?;
        let active_edges: Vec<(BindingRecord, AiServiceRecord)> = bindings
            .into_iter()
            .filter(|b| b.camera_id == camera_id && b.enabled)
            .filter_map(|b| {
                services
                    .iter()
                    .find(|s| s.service_id == b.service_id)
                    .cloned()
                    .map(|svc| (b, svc))
            })
            .collect();

        // 并发异步扇出：镜头健康体检 + 全部已启用算法服务同时执行，单路硬超时 1500ms
        let health_fut = self.call_lens_health(&jpeg);
        let svc_futs = active_edges.iter().map(|(binding, svc)| {
            self.call_single_service(&slot, svc, binding, &jpeg)
        });
        let (health, results) = tokio::join!(health_fut, join_all(svc_futs));

        {
            let mut rt = slot.runtime.write().unwrap();
            rt.health = health.clone();
        }

        let mut created_alerts: Vec<String> = Vec::new();
        let now_ms = Utc::now().timestamp_millis();

        // 若镜头健康异常，推送事件并按冷却期自动入库运维告警
        if health.status != "normal" {
            let _ = self.vms_events_tx.send(json!({
                "type": "lens_health",
                "cameraId": camera_id,
                "status": health.status,
                "label": health.label,
                "action": health.action,
                "ts": now_ms
            }));
            if self.try_acquire_alert_cooldown(camera_id, "lens_health", now_ms) {
                let eid = format!("VMS-LH-{}", &uuid::Uuid::new_v4().simple().to_string()[..8].to_uppercase());
                let clean_jpg = strip_jpeg_exif(&jpeg);
                let kind_label = format!("设备维护 · {}", health.label);
                let summary = format!("{}（建议：{}）", health.label, health.action);
                if self
                    .db
                    .insert_alert(
                        &eid,
                        camera_id,
                        "06",
                        "maintenance",
                        &kind_label,
                        45,
                        (health.score / 100.0).clamp(0.5, 1.0),
                        &summary,
                        &json!([]),
                        &json!({ "healthStatus": health.status, "score": health.score }),
                        Some(&clean_jpg),
                    )
                    .is_ok()
                {
                    self.broadcast_alert_created(&eid, camera_id, "06", "maintenance", &kind_label, 45, now_ms);
                    created_alerts.push(eid);
                }
            }
        }

        for ((binding, svc), res) in active_edges.into_iter().zip(results.iter()) {
            slot.service_results.insert(svc.service_id.clone(), res.clone());
            if res.ok && res.alert && binding.auto_push_review {
                if self.try_acquire_alert_cooldown(camera_id, &svc.service_id, now_ms) {
                    let eid = format!(
                        "VMS-{}-{}",
                        svc.service_id,
                        &uuid::Uuid::new_v4().simple().to_string()[..8].to_uppercase()
                    );
                    let clean_jpg = strip_jpeg_exif(&jpeg);
                    let conf = extract_confidence(&res.metrics, binding.threshold);
                    let kind_label = format!("疑似{}", svc.name);
                    if self
                        .db
                        .insert_alert(
                            &eid,
                            camera_id,
                            &svc.service_id,
                            &svc.category,
                            &kind_label,
                            svc.base_severity,
                            conf,
                            &res.summary,
                            &res.boxes,
                            &res.metrics,
                            Some(&clean_jpg),
                        )
                        .is_ok()
                    {
                        self.broadcast_alert_created(
                            &eid,
                            camera_id,
                            &svc.service_id,
                            &svc.category,
                            &kind_label,
                            svc.base_severity,
                            now_ms,
                        );
                        created_alerts.push(eid);
                    }
                }
            }
        }

        let payload = json!({
            "type": "frame_metrics",
            "cameraId": camera_id,
            "seq": pkt.seq,
            "health": health,
            "results": results,
            "createdAlerts": created_alerts,
            "ts": now_ms
        });
        let _ = self.vms_events_tx.send(payload.clone());
        Ok(payload)
    }

    fn try_acquire_alert_cooldown(&self, camera_id: &str, service_id: &str, now_ms: i64) -> bool {
        let key = format!("{camera_id}:{service_id}");
        if let Some(last) = self.alert_cooldowns.get(&key) {
            if now_ms - *last < 60_000 {
                return false;
            }
        }
        self.alert_cooldowns.insert(key, now_ms);
        true
    }

    #[allow(clippy::too_many_arguments)]
    pub fn broadcast_alert_created(
        &self,
        event_id: &str,
        camera_id: &str,
        service_id: &str,
        category: &str,
        kind_label: &str,
        severity: i32,
        ts_ms: i64,
    ) {
        let _ = self.vms_events_tx.send(json!({
            "type": "alert_created",
            "eventId": event_id,
            "cameraId": camera_id,
            "serviceId": service_id,
            "category": category,
            "kindLabel": kind_label,
            "severity": severity,
            "ts": ts_ms
        }));

        // 严格脱敏推送至 :3147 无图大屏（编译期无 jpeg / image / boxes 字段）
        let cam_meta = self.db.get_camera(camera_id, self.production_mode).ok().flatten();
        let dto = PublicSanitizedAlert {
            event_id: event_id.to_string(),
            camera_id: camera_id.to_string(),
            camera_name: cam_meta
                .as_ref()
                .map(|c| c.name.clone())
                .unwrap_or_else(|| camera_id.to_string()),
            zone: cam_meta
                .as_ref()
                .map(|c| c.zone.clone())
                .unwrap_or_else(|| "监控区域".into()),
            lng: cam_meta.as_ref().map(|c| c.lng).unwrap_or(114.3042),
            lat: cam_meta.as_ref().map(|c| c.lat).unwrap_or(30.5896),
            service_id: service_id.to_string(),
            service_name: service_id.to_string(),
            category: category.to_string(),
            kind_label: kind_label.to_string(),
            severity,
            state_label: "待人工核查".into(),
            captured_at_ms: ts_ms,
        };
        if let Ok(mut v) = serde_json::to_value(dto) {
            if let Some(obj) = v.as_object_mut() {
                obj.insert("type".into(), json!("public_alert"));
            }
            let _ = self.public_events_tx.send(v);
        }
    }

    async fn call_lens_health(&self, jpeg: &Bytes) -> LensHealthSnapshot {
        let part = reqwest::multipart::Part::bytes(jpeg.to_vec())
            .file_name("frame.jpg")
            .mime_str("image/jpeg")
            .unwrap();
        let form = reqwest::multipart::Form::new().part("file", part);
        match self
            .http
            .post("http://127.0.0.1:3046/api/camera-health")
            .multipart(form)
            .timeout(Duration::from_millis(1500))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(v) = resp.json::<Value>().await {
                    let status = v.get("status").and_then(|x| x.as_str()).unwrap_or("normal").to_string();
                    let label = v.get("label").and_then(|x| x.as_str()).unwrap_or("镜头清晰").to_string();
                    let action = v.get("action").and_then(|x| x.as_str()).unwrap_or("正常运行").to_string();
                    let score = v.get("score").and_then(|x| x.as_f64()).unwrap_or(96.0);
                    return LensHealthSnapshot {
                        status,
                        label,
                        score,
                        action,
                        checked_at_ms: Utc::now().timestamp_millis(),
                    };
                }
            }
            _ => {}
        }
        LensHealthSnapshot {
            checked_at_ms: Utc::now().timestamp_millis(),
            ..Default::default()
        }
    }

    async fn call_single_service(
        &self,
        slot: &CameraSlot,
        svc: &AiServiceRecord,
        binding: &BindingRecord,
        jpeg: &Bytes,
    ) -> ServiceRuntimeResult {
        let t0 = Instant::now();
        let timeout = Duration::from_millis(1500);
        let url = format!("http://127.0.0.1:{}{}", svc.port, svc.infer_path);

        let resp_res = match svc.adapter_codec.as_str() {
            "multipart_frame" => {
                let part = reqwest::multipart::Part::bytes(jpeg.to_vec())
                    .file_name("frame.jpg")
                    .mime_str("image/jpeg")
                    .unwrap();
                let form = reqwest::multipart::Form::new().part("frame", part);
                self.http.post(&url).multipart(form).timeout(timeout).send().await
            }
            "multipart_file" => {
                let part = reqwest::multipart::Part::bytes(jpeg.to_vec())
                    .file_name("frame.jpg")
                    .mime_str("image/jpeg")
                    .unwrap();
                let mut form = reqwest::multipart::Form::new()
                    .part("file", part)
                    .text("camera_id", slot.camera_id.clone())
                    .text("camera", slot.camera_id.clone())
                    .text("threshold", binding.threshold.to_string());
                if svc.service_id == "09" {
                    let watch_text = binding
                        .extra_params
                        .get("watch_text")
                        .or_else(|| binding.extra_params.get("watchText"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("红衣背包");
                    form = form.text("text", watch_text.to_string());
                }
                self.http.post(&url).multipart(form).timeout(timeout).send().await
            }
            "json_b64_cam" => {
                let b64 = format!("data:image/jpeg;base64,{}", B64.encode(jpeg));
                let cam_alias = match slot.camera_id.as_str() {
                    "C01" | "C1" => "C1",
                    "C02" | "C2" => "C2",
                    "C03" | "C3" => "C3",
                    "C04" | "C4" => "C4",
                    _ => "C1",
                };
                self.http
                    .post(&url)
                    .header("Origin", format!("http://127.0.0.1:{}", svc.port))
                    .json(&json!({ "cameraId": cam_alias, "data": b64 }))
                    .timeout(timeout)
                    .send()
                    .await
            }
            "json_jpeg" => {
                let b64 = B64.encode(jpeg);
                self.http
                    .post(&url)
                    .json(&json!({ "jpeg": b64 }))
                    .timeout(timeout)
                    .send()
                    .await
            }
            "json_jpeg_sched" => {
                let b64 = B64.encode(jpeg);
                let now_hm = chrono::Local::now().format("%H:%M").to_string();
                self.http
                    .post(&url)
                    .json(&json!({
                        "jpeg": b64,
                        "enabled": binding.enabled,
                        "start": binding.schedule_start,
                        "end": binding.schedule_end,
                        "checkTime": now_hm
                    }))
                    .timeout(timeout)
                    .send()
                    .await
            }
            "json_clip16" => {
                let frames: Vec<String> = {
                    let ring = slot.clip_ring_16.lock().unwrap();
                    let mut v: Vec<String> = ring.iter().map(|b| B64.encode(b)).collect();
                    while v.len() < 16 {
                        v.push(B64.encode(jpeg));
                    }
                    v
                };
                self.http
                    .post(&url)
                    .json(&json!({ "frames": frames }))
                    .timeout(timeout)
                    .send()
                    .await
            }
            _ => {
                let part = reqwest::multipart::Part::bytes(jpeg.to_vec())
                    .file_name("frame.jpg")
                    .mime_str("image/jpeg")
                    .unwrap();
                self.http
                    .post(&url)
                    .multipart(reqwest::multipart::Form::new().part("file", part))
                    .timeout(timeout)
                    .send()
                    .await
            }
        };

        let latency_ms = t0.elapsed().as_millis() as u64;
        match resp_res {
            Ok(resp) if resp.status().is_success() => {
                let v = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
                let (alert, summary, boxes) = interpret_service_output(&svc.service_id, &v);
                ServiceRuntimeResult {
                    service_id: svc.service_id.clone(),
                    ok: true,
                    latency_ms,
                    skipped_frames: 0,
                    alert,
                    summary,
                    boxes,
                    metrics: v,
                    updated_at_ms: Utc::now().timestamp_millis(),
                }
            }
            Ok(resp) => ServiceRuntimeResult {
                service_id: svc.service_id.clone(),
                ok: false,
                latency_ms,
                skipped_frames: 0,
                alert: false,
                summary: format!("下游返回 HTTP {}", resp.status().as_u16()),
                boxes: json!([]),
                metrics: json!({}),
                updated_at_ms: Utc::now().timestamp_millis(),
            },
            Err(e) => ServiceRuntimeResult {
                service_id: svc.service_id.clone(),
                ok: false,
                latency_ms,
                skipped_frames: 0,
                alert: false,
                summary: if e.is_timeout() {
                    "下游推理超时 (>1500ms)".into()
                } else {
                    format!("下游暂不可达: {e}")
                },
                boxes: json!([]),
                metrics: json!({}),
                updated_at_ms: Utc::now().timestamp_millis(),
            },
        }
    }
}

fn interpret_service_output(service_id: &str, v: &Value) -> (bool, String, Value) {
    let raw_boxes = v
        .get("boxes")
        .or_else(|| v.get("detections"))
        .or_else(|| v.get("objects"))
        .or_else(|| v.get("targets"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    let box_cnt = raw_boxes.as_array().map(|a| a.len()).unwrap_or(0);

    let bool_field = |k: &str| v.get(k).and_then(|x| x.as_bool()).unwrap_or(false);
    let str_field = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("");

    let (alert, summary) = match service_id {
        "01" => {
            let cnt = v
                .get("count")
                .or_else(|| v.get("people_count"))
                .or_else(|| v.get("total"))
                .and_then(|x| x.as_i64())
                .unwrap_or(box_cnt as i64);
            let lvl = str_field("level");
            let is_alert = bool_field("alert") || lvl == "orange" || lvl == "red";
            (is_alert, format!("{cnt} 人"))
        }
        "02" => {
            let spd = v
                .get("max_speed_kmh")
                .or_else(|| v.get("avg_speed_kmh"))
                .and_then(|x| x.as_f64());
            let is_alert = bool_field("intrusion") || bool_field("overspeed") || bool_field("alert");
            let msg = match spd {
                Some(s) => format!("{s:.1} km/h"),
                None => format!("{box_cnt} 目标"),
            };
            (is_alert, msg)
        }
        "03" => {
            let is_alert = bool_field("fall_detected") || bool_field("alert");
            (is_alert, if is_alert { "疑似人员跌倒".into() } else { "姿态正常".into() })
        }
        "04" => {
            let is_alert = bool_field("conflict") || bool_field("fight") || bool_field("alert");
            (is_alert, if is_alert { "疑似激烈冲突".into() } else { "互动正常".into() })
        }
        "05" => {
            let cnt = v.get("count").and_then(|x| x.as_i64()).unwrap_or(box_cnt as i64);
            let is_alert = bool_field("gathering") || bool_field("alert");
            (
                is_alert,
                if is_alert {
                    format!("异常聚集 ({cnt}人)")
                } else {
                    format!("{cnt} 人正常")
                },
            )
        }
        "06" => {
            let is_alert = bool_field("detected") || bool_field("alert") || box_cnt > 0;
            (
                is_alert,
                if is_alert {
                    format!("疑似重点长条危险物 ({box_cnt})")
                } else {
                    "无异常物品".into()
                },
            )
        }
        "08" => {
            let is_alert = bool_field("alert") || box_cnt > 0;
            (
                is_alert,
                if is_alert {
                    format!("检出遮面/大件 {box_cnt} 项")
                } else {
                    "正常".into()
                },
            )
        }
        _ => {
            let is_alert = bool_field("alert") || bool_field("matched");
            let msg = v
                .get("summary")
                .or_else(|| v.get("status"))
                .and_then(|x| x.as_str())
                .unwrap_or("推理正常")
                .to_string();
            (is_alert, msg)
        }
    };

    (alert, summary, raw_boxes)
}

fn extract_confidence(v: &Value, default_val: f64) -> f64 {
    v.get("confidence")
        .or_else(|| v.get("score"))
        .or_else(|| v.get("max_score"))
        .and_then(|x| x.as_f64())
        .unwrap_or(default_val.max(0.75))
        .clamp(0.0, 1.0)
}

fn infer_category_severity(service_id: &str, kind: &str) -> (&'static str, i32) {
    if kind.contains("设备维护") || kind.contains("镜头") {
        return ("maintenance", 45);
    }
    match service_id {
        "01" => ("crowd", 78),
        "02" => ("traffic", 64),
        "03" => ("safety", 90),
        "04" => ("security", 92),
        "05" => ("crowd", 75),
        "06" => ("security", 95),
        "07" => ("search", 62),
        "08" => ("security", 60),
        "09" => ("search", 58),
        _ => ("security", 70),
    }
}
