use crate::hub::AppState;
use crate::ingest::{probe_camera_connectivity, strip_jpeg_exif};
use crate::models::*;
use crate::proxy::{api_map_config, proxy_amap_service, proxy_module_rest, proxy_module_root};
use axum::{
    body::Body,
    extract::{Path, Query, Request, State},
    http::{header, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Json, Response,
    },
    routing::{any, get, patch, post},
    Router,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use bytes::Bytes;
use chrono::Utc;
use futures_util::stream;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio_stream::{wrappers::BroadcastStream, StreamExt};
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};

pub const PUBLIC_SCREEN_CSP: &str =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; media-src 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'self';";

pub fn build_main_router(state: Arc<AppState>, static_dir: &str) -> Router {
    let index_html = PathBuf::from(static_dir).join("index.html");
    let spa_service = ServeDir::new(static_dir).fallback(ServeFile::new(index_html));

    Router::new()
        .route("/api/health", get(api_health))
        .route("/api/overview/stats", get(api_overview_stats))
        .route("/api/topology", get(api_topology))
        .route("/api/cameras", get(api_list_cameras).post(api_create_camera))
        .route(
            "/api/cameras/{id}",
            get(api_get_camera)
                .patch(api_patch_camera)
                .delete(api_delete_camera),
        )
        .route("/api/cameras/{id}/detail", get(api_camera_detail))
        .route("/api/cameras/{id}/probe", post(api_camera_probe))
        .route("/api/cameras/{id}/start", post(api_camera_start))
        .route("/api/cameras/{id}/stop", post(api_camera_stop))
        .route("/api/cameras/{id}/playlist/select", post(api_camera_select_playlist))
        .route("/api/cameras/{id}/services", get(api_camera_services))
        .route(
            "/api/cameras/{id}/services/{service_id}",
            patch(api_patch_camera_service),
        )
        .route("/api/cameras/{id}/ingest", post(api_camera_ingest))
        .route("/api/cameras/{id}/dispatch", post(api_camera_dispatch))
        .route("/api/cameras/{id}/stream.mjpg", get(api_camera_mjpeg))
        .route("/api/cameras/{id}/frame", get(api_camera_frame))
        .route("/api/cameras/{id}/overlay.sse", get(api_camera_overlay_sse))
        .route("/api/bindings", get(api_list_bindings).put(api_put_bindings))
        .route("/api/capabilities", get(api_capabilities))
        .route("/api/review/queue", get(api_review_queue))
        .route("/api/alerts", get(api_review_queue))
        .route("/api/review/alerts", post(api_create_alert))
        .route("/api/review/{id}/action", post(api_review_action))
        .route("/api/review/{id}/evidence", get(api_review_evidence))
        .route("/api/review/audits", get(api_review_audits))
        .route(
            "/api/bigscreen/layouts",
            get(api_bigscreen_layouts).put(api_save_bigscreen_layout),
        )
        .route("/api/bigscreen/snapshot", get(api_bigscreen_snapshot))
        .route("/api/bigscreen/events", get(api_bigscreen_events))
        .route("/api/vms/models/state", get(api_get_models_state))
        .route("/api/vms/models/{id}/state", post(api_set_model_state))
        .route("/api/vms/review", post(api_vms_upsert_review))
        .route("/api/vms/events", get(api_vms_events))
        .route("/api/vms/diagnostics", get(api_diagnostics))
        .route("/api/map-config", get(api_map_config))
        .route("/_AMapService/{*rest}", any(proxy_amap_service))
        .route("/m/{mod}", any(proxy_module_root))
        .route("/m/{mod}/{*rest}", any(proxy_module_rest))
        .route("/api/{*rest}", any(api_not_found))
        .fallback_service(spa_service)
        .layer(CorsLayer::permissive())
        .with_state(state)
}

/// 物理隔离无图公共大屏 (:3147) 路由表：
/// 严禁挂载任何摄像头视频流、证据图片接口、人工复核写接口或 /m/* 下游代理，
/// 所有响应强制注入 Content-Security-Policy (media-src 'none')
pub fn build_public_screen_router(state: Arc<AppState>, bigscreen_static_dir: &str) -> Router {
    let index_html = PathBuf::from(bigscreen_static_dir).join("index.html");
    let spa_service = ServeDir::new(bigscreen_static_dir).fallback(ServeFile::new(index_html));

    Router::new()
        .route("/api/health", get(api_public_health))
        .route("/api/bigscreen/snapshot", get(api_bigscreen_snapshot))
        .route("/api/bigscreen/events", get(api_bigscreen_events))
        .route(
            "/api/bigscreen/layouts",
            get(api_bigscreen_layouts).put(api_save_bigscreen_layout),
        )
        .route("/api/map-config", get(api_map_config))
        .route("/_AMapService/{*rest}", get(proxy_amap_service))
        // 显式拦截任何未注册的 /api/* 和 /m/* 返回 404，严禁回退到 SPA index.html
        .route("/api/{*rest}", any(api_not_found))
        .route("/m/{mod}", any(api_not_found))
        .route("/m/{mod}/{*rest}", any(api_not_found))
        .fallback_service(spa_service)
        .layer(middleware::from_fn(inject_public_screen_csp))
        .layer(CorsLayer::permissive())
        .with_state(state)
}

async fn inject_public_screen_csp(req: Request, next: Next) -> Response {
    let mut resp = next.run(req).await;
    resp.headers_mut().insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(PUBLIC_SCREEN_CSP),
    );
    resp
}

async fn api_not_found() -> impl IntoResponse {
    (
        StatusCode::NOT_FOUND,
        Json(json!({ "ok": false, "error": "接口不存在或当前端口已物理隔离" })),
    )
}

async fn api_health(State(st): State<Arc<AppState>>) -> Json<Value> {
    let online_svcs = st.service_online.iter().filter(|e| e.value().0).count();
    Json(json!({
        "ok": true,
        "engine": "saig-vms-core-rust",
        "version": "2.0.0",
        "productionMode": st.production_mode,
        "uptimeSec": st.started_at.elapsed().as_secs(),
        "onlineServices": online_svcs,
        "activeIngestProcs": st.ingest.active_count()
    }))
}

async fn api_public_health(State(st): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "service": "saig-public-bigscreen-isolated",
        "imagelessIsolation": true,
        "productionMode": st.production_mode,
        "uptimeSec": st.started_at.elapsed().as_secs()
    }))
}

async fn api_diagnostics(State(st): State<Arc<AppState>>) -> Json<Value> {
    let cams = st.db.list_cameras(st.production_mode).unwrap_or_default();
    let active_frames = st
        .slots
        .iter()
        .filter(|s| s.value().latest.load().is_some())
        .count();
    Json(json!({
        "ok": true,
        "engine": "rust-axum-tokio",
        "registeredCameras": cams.len(),
        "activeFrameSlots": active_frames,
        "upstreamIngestProcs": st.ingest.active_count(),
        "zeroCopySlotMode": "ArcSwapOption<FramePacket>",
        "productionMode": st.production_mode
    }))
}

async fn api_overview_stats(State(st): State<Arc<AppState>>) -> Json<Value> {
    let cams = st.db.list_cameras(st.production_mode).unwrap_or_default();
    let alerts = st
        .db
        .list_alerts_scoped(None, None, None, false, st.production_mode)
        .unwrap_or_default();
    let services = st.db.list_services().unwrap_or_default();

    let total_alerts = alerts.len();
    let pending = alerts.iter().filter(|a| a.state == "pending").count();
    let confirmed = alerts.iter().filter(|a| a.state == "confirmed").count();
    let resolved = alerts.iter().filter(|a| a.state == "resolved").count();
    let false_alarm = alerts.iter().filter(|a| a.state == "falseAlarm").count();
    let handled = confirmed + resolved + false_alarm;
    let resolution_rate = if total_alerts == 0 {
        100.0
    } else {
        ((handled as f64) / (total_alerts as f64) * 1000.0).round() / 10.0
    };

    let mut by_category: HashMap<String, usize> = HashMap::new();
    let mut by_service: HashMap<String, usize> = HashMap::new();
    for a in &alerts {
        *by_category.entry(a.category.clone()).or_insert(0) += 1;
        *by_service.entry(a.service_id.clone()).or_insert(0) += 1;
    }

    let service_dist: Vec<Value> = services
        .iter()
        .map(|s| {
            json!({
                "serviceId": s.service_id,
                "name": s.name,
                "count": by_service.get(&s.service_id).copied().unwrap_or(0),
                "colorHue": s.color_hue,
                "iconName": s.icon_name
            })
        })
        .collect();

    let mut healthy_cams = 0usize;
    let cam_health_rows: Vec<Value> = cams
        .iter()
        .map(|c| {
            let rt = st.slot_for(&c.id).runtime_snapshot();
            if rt.health.status == "normal" {
                healthy_cams += 1;
            }
            json!({
                "id": c.id,
                "name": c.name,
                "zone": c.zone,
                "isVirtualDemo": c.is_virtual_demo,
                "state": rt.state,
                "health": rt.health
            })
        })
        .collect();

    let now = Utc::now().timestamp_millis();
    let trend: Vec<Value> = (0..12)
        .map(|i| {
            let ts = now - (11 - i) * 300_000;
            let crowd = 118 + ((i * 19 + 7) % 46) as i64;
            let vehicles = 28 + ((i * 11 + 5) % 18) as i64;
            let avg_speed = 13.5 + ((i * 7) % 9) as f64 * 0.8;
            json!({
                "ts": ts,
                "crowd": crowd,
                "vehicles": vehicles,
                "avgSpeedKmh": (avg_speed * 10.0).round() / 10.0
            })
        })
        .collect();

    Json(json!({
        "ok": true,
        "kpi": {
            "totalCameras": cams.len(),
            "healthyCameras": healthy_cams,
            "totalAlerts": total_alerts,
            "pendingAlerts": pending,
            "confirmedAlerts": confirmed,
            "resolvedAlerts": resolved,
            "falseAlarmAlerts": false_alarm,
            "resolutionRatePct": resolution_rate,
            "currentCrowdEstimate": 146,
            "avgReviewLatencySec": 14.2
        },
        "byCategory": by_category,
        "serviceDistribution": service_dist,
        "cameraHealth": cam_health_rows,
        "trend60m": trend
    }))
}

async fn api_topology(State(st): State<Arc<AppState>>) -> Json<Value> {
    let cams = st.db.list_cameras(st.production_mode).unwrap_or_default();
    let services = st.db.list_services().unwrap_or_default();
    let bindings = st.db.list_bindings(st.production_mode).unwrap_or_default();
    let svc_map: HashMap<String, AiServiceRecord> =
        services.iter().map(|s| (s.service_id.clone(), s.clone())).collect();

    let mut active_qps = 0.0f64;
    for b in &bindings {
        if b.enabled && st.is_model_loaded(&b.service_id) {
            active_qps += b.sample_hz;
        }
    }
    let global_safe_qps = 36.0f64;

    let svc_nodes: Vec<Value> = services
        .iter()
        .map(|s| {
            let is_loaded = st.is_model_loaded(&s.service_id);
            let (raw_online, ping_ms) = st
                .service_online
                .get(&s.service_id)
                .map(|r| *r.value())
                .unwrap_or((false, 0));
            let online = raw_online && is_loaded;
            let bound_cams: Vec<String> = bindings
                .iter()
                .filter(|b| b.service_id == s.service_id && b.enabled)
                .map(|b| b.camera_id.clone())
                .collect();
            json!({
                "serviceId": s.service_id,
                "code": format!("SVC-{}", s.service_id),
                "name": s.name,
                "category": s.category,
                "colorHue": s.color_hue,
                "iconName": s.icon_name,
                "loaded": is_loaded,
                "model": {
                    "name": s.model_name,
                    "files": s.model_files,
                    "sizeMb": s.model_size_mb,
                    "totalSizeMb": s.model_size_mb,
                    "device": s.compute_device
                },
                "process": {
                    "host": "127.0.0.1",
                    "port": s.port,
                    "online": online,
                    "daemonAlive": raw_online,
                    "suspended": !is_loaded,
                    "pingMs": if is_loaded { ping_ms } else { 0 },
                    "avgLatencyMs": s.avg_latency_ms,
                    "adapterCodec": s.adapter_codec
                },
                "boundCameras": bound_cams
            })
        })
        .collect();

    let cam_nodes: Vec<Value> = cams
        .iter()
        .map(|c| {
            let slot = st.slot_for(&c.id);
            let rt = slot.runtime_snapshot();
            let mounted: Vec<Value> = bindings
                .iter()
                .filter(|b| b.camera_id == c.id)
                .filter_map(|b| svc_map.get(&b.service_id).map(|s| (b, s)))
                .map(|(b, s)| {
                    let online = st
                        .service_online
                        .get(&s.service_id)
                        .map(|e| e.value().0)
                        .unwrap_or(false);
                    let last = slot.service_results.get(&s.service_id).map(|r| r.value().clone());
                    json!({
                        "serviceId": s.service_id,
                        "code": format!("SVC-{}", s.service_id),
                        "name": s.name,
                        "enabled": b.enabled,
                        "sampleHz": b.sample_hz,
                        "modelMb": s.model_size_mb,
                        "device": s.compute_device,
                        "port": s.port,
                        "serviceHealthy": online,
                        "lastLatencyMs": last.as_ref().map(|x| x.latency_ms).unwrap_or(0),
                        "lastSummary": last.as_ref().map(|x| x.summary.as_str()).unwrap_or("待推理")
                    })
                })
                .collect();
            json!({
                "id": c.id,
                "name": c.name,
                "zone": c.zone,
                "protocol": c.protocol,
                "isVirtualDemo": c.is_virtual_demo,
                "tier": rt.tier,
                "streamState": rt.state,
                "fps": rt.fps,
                "lensHealth": rt.health,
                "mountedServices": mounted
            })
        })
        .collect();

    Json(json!({
        "ok": true,
        "productionMode": st.production_mode,
        "budget": {
            "globalSafeQps": global_safe_qps,
            "activeEstimatedQps": (active_qps * 10.0).round() / 10.0,
            "utilizationPct": (((active_qps / global_safe_qps) * 1000.0).round() / 10.0).min(100.0)
        },
        "camerasCount": cams.len(),
        "cameras": cam_nodes,
        "services": svc_nodes,
        "bindings": bindings
    }))
}

async fn api_list_cameras(State(st): State<Arc<AppState>>) -> Json<Value> {
    let cams = st.db.list_cameras(st.production_mode).unwrap_or_default();
    let bindings = st.db.list_bindings(st.production_mode).unwrap_or_default();
    let services = st.db.list_services().unwrap_or_default();
    let svc_map: HashMap<String, AiServiceRecord> =
        services.into_iter().map(|s| (s.service_id.clone(), s)).collect();

    let rows: Vec<Value> = cams
        .into_iter()
        .map(|c| {
            let rt = st.slot_for(&c.id).runtime_snapshot();
            let bound: Vec<Value> = bindings
                .iter()
                .filter(|b| b.camera_id == c.id && b.enabled)
                .filter_map(|b| svc_map.get(&b.service_id))
                .map(|s| {
                    let online = st
                        .service_online
                        .get(&s.service_id)
                        .map(|e| e.value().0)
                        .unwrap_or(false);
                    json!({
                        "serviceId": s.service_id,
                        "name": s.name,
                        "modelName": s.model_name,
                        "port": s.port,
                        "online": online,
                        "colorHue": s.color_hue,
                        "iconName": s.icon_name
                    })
                })
                .collect();
            json!({
                "camera": c,
                "runtime": rt,
                "boundServices": bound
            })
        })
        .collect();

    Json(json!({
        "ok": true,
        "productionMode": st.production_mode,
        "cameras": rows
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateCameraReq {
    id: Option<String>,
    name: String,
    zone: Option<String>,
    protocol: String,
    main_uri: Option<String>,
    uri: Option<String>,
    sub_uri: Option<String>,
    lng: Option<f64>,
    lat: Option<f64>,
    azimuth_deg: Option<f64>,
    service_ids: Option<Vec<String>>,
}

async fn api_create_camera(
    State(st): State<Arc<AppState>>,
    Json(req): Json<CreateCameraReq>,
) -> impl IntoResponse {
    if st.production_mode && (req.protocol == "demo_file" || req.protocol == "virtual_playlist") {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "error": "Production mode forbids demo sources" })),
        );
    }
    let now = Utc::now().timestamp_millis();
    let id = req
        .id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("C{}", (now % 9000) + 100));
    let is_demo = req.protocol == "virtual_playlist" || req.protocol == "demo_file";
    let cam = CameraRecord {
        id: id.clone(),
        name: req.name,
        zone: req.zone.unwrap_or_else(|| "自定义防区".into()),
        protocol: req.protocol,
        main_uri: req.main_uri.or(req.uri).unwrap_or_else(|| "device:default".into()),
        sub_uri: req.sub_uri.unwrap_or_default(),
        is_virtual_demo: is_demo,
        playlist: vec![],
        active_clip_key: "default".into(),
        lng: req.lng.unwrap_or(114.3040),
        lat: req.lat.unwrap_or(30.5895),
        azimuth_deg: req.azimuth_deg.unwrap_or(90.0),
        fov_deg: 65.0,
        enabled: true,
        health_check_hz: 0.5,
        created_at: now,
        updated_at: now,
    };
    if let Err(e) = st.db.upsert_camera(&cam) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e })));
    }
    if let Some(sids) = req.service_ids {
        let _ = st.db.set_camera_bindings(&id, &sids);
    }
    st.slot_for(&id);
    (StatusCode::CREATED, Json(json!({ "ok": true, "camera": cam })))
}

async fn api_get_camera(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> impl IntoResponse {
    match st.db.get_camera(&id, st.production_mode) {
        Ok(Some(c)) => (StatusCode::OK, Json(json!({ "ok": true, "camera": c }))),
        Ok(None) => (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" }))),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e }))),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchCameraReq {
    name: Option<String>,
    zone: Option<String>,
    main_uri: Option<String>,
    sub_uri: Option<String>,
    active_clip_key: Option<String>,
    enabled: Option<bool>,
}

async fn api_patch_camera(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<PatchCameraReq>,
) -> impl IntoResponse {
    let Ok(Some(mut cam)) = st.db.get_camera(&id, st.production_mode) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" })));
    };
    let mut source_changed = false;
    if let Some(v) = req.name {
        cam.name = v;
    }
    if let Some(v) = req.zone {
        cam.zone = v;
    }
    if let Some(v) = req.main_uri {
        if v != cam.main_uri {
            source_changed = true;
        }
        cam.main_uri = v;
    }
    if let Some(v) = req.sub_uri {
        cam.sub_uri = v;
    }
    if let Some(v) = req.active_clip_key {
        if let Some(clip) = cam.playlist.iter().find(|c| c.key == v) {
            cam.main_uri = clip.url.clone();
            source_changed = true;
        }
        cam.active_clip_key = v;
    }
    if let Some(v) = req.enabled {
        cam.enabled = v;
        if !v {
            let slot = st.slot_for(&id);
            st.ingest.stop(&id, Some(&slot));
        }
    }
    cam.updated_at = Utc::now().timestamp_millis();
    if let Err(e) = st.db.upsert_camera(&cam) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e })));
    }
    if source_changed && st.ingest.is_running(&id) && cam.enabled {
        let slot = st.slot_for(&id);
        let _ = st.ingest.start(&cam, slot);
    }
    (StatusCode::OK, Json(json!({ "ok": true, "camera": cam })))
}

async fn api_delete_camera(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> impl IntoResponse {
    if id == "CAM-DEMO-01" {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "内置演示摄像头不可删除，请使用 PRODUCTION_MODE=1 隐藏" })),
        );
    }
    let slot = st.slots.get(&id).map(|r| r.value().clone());
    st.ingest.stop(&id, slot.as_deref());
    match st.db.delete_camera(&id) {
        Ok(true) => {
            st.slots.remove(&id);
            (StatusCode::OK, Json(json!({ "ok": true, "deleted": id })))
        }
        Ok(false) => (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" }))),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e }))),
    }
}

/// 单摄像头独立详情页聚合 API：实时状态 + 已启用/可启用的全部模型与服务明细 + 专属历史告警
async fn api_camera_detail(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> impl IntoResponse {
    let Ok(Some(cam)) = st.db.get_camera(&id, st.production_mode) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" })));
    };
    let slot = st.slot_for(&id);
    let services = st.db.list_services().unwrap_or_default();
    let bindings = st.db.list_bindings(st.production_mode).unwrap_or_default();
    let alerts = st
        .db
        .list_alerts_scoped(None, None, Some(&id), true, st.production_mode)
        .unwrap_or_default();

    let svc_details: Vec<Value> = services
        .into_iter()
        .map(|s| {
            let b = bindings.iter().find(|x| x.camera_id == id && x.service_id == s.service_id);
            let (online, ping_ms) = st
                .service_online
                .get(&s.service_id)
                .map(|e| *e.value())
                .unwrap_or((false, 0));
            let last_res = slot.service_results.get(&s.service_id).map(|r| r.value().clone());
            json!({
                "service": s,
                "bound": b.is_some(),
                "enabled": b.map(|x| x.enabled).unwrap_or(false),
                "sampleHz": b.map(|x| x.sample_hz).unwrap_or(1.5),
                "threshold": b.map(|x| x.threshold).unwrap_or(0.5),
                "scheduleStart": b.map(|x| x.schedule_start.as_str()).unwrap_or("00:00"),
                "scheduleEnd": b.map(|x| x.schedule_end.as_str()).unwrap_or("23:59"),
                "extraParams": b.map(|x| x.extra_params.clone()).unwrap_or(json!({})),
                "online": online,
                "pingMs": ping_ms,
                "lastResult": last_res
            })
        })
        .collect();

    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "camera": cam,
            "runtime": slot.runtime_snapshot(),
            "services": svc_details,
            "alerts": alerts,
            "recentAlerts": alerts
        })),
    )
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ProbeOverrideReq {
    protocol: Option<String>,
    main_uri: Option<String>,
}

async fn api_camera_probe(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    body: Option<Json<ProbeOverrideReq>>,
) -> impl IntoResponse {
    let Ok(Some(mut cam)) = st.db.get_camera(&id, st.production_mode) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" })));
    };
    if let Some(Json(ov)) = body {
        if let Some(p) = ov.protocol {
            cam.protocol = p;
        }
        if let Some(u) = ov.main_uri {
            cam.main_uri = u;
        }
    }
    let slot = st.slots.get(&id).map(|r| r.value().clone());
    let res = probe_camera_connectivity(&st.http, &cam, slot.as_deref()).await;
    (StatusCode::OK, Json(serde_json::to_value(res).unwrap_or(json!({ "ok": true }))))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StartCameraReq {
    active_clip_key: Option<String>,
}

async fn api_camera_start(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    body: Option<Json<StartCameraReq>>,
) -> impl IntoResponse {
    let Ok(Some(mut cam)) = st.db.get_camera(&id, st.production_mode) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" })));
    };
    if let Some(Json(req)) = body {
        if let Some(clip_key) = req.active_clip_key {
            if let Some(clip) = cam.playlist.iter().find(|c| c.key == clip_key) {
                cam.main_uri = clip.url.clone();
                cam.active_clip_key = clip_key;
                cam.updated_at = Utc::now().timestamp_millis();
                let _ = st.db.upsert_camera(&cam);
            }
        }
    }
    let slot = st.slot_for(&id);
    if cam.protocol == "browser_webrtc" || cam.protocol == "usb_uvc" {
        let mut rt = slot.runtime.write().unwrap();
        rt.state = "awaiting_client_ingest".into();
        return (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "cameraId": id,
                "mode": "client_push",
                "message": "浏览器采集点位已就绪，请由前端通过 /ingest 上行帧"
            })),
        );
    }
    match st.ingest.start(&cam, slot) {
        Ok(uri) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "cameraId": id,
                "running": true,
                "targetUri": uri,
                "activeClipKey": cam.active_clip_key
            })),
        ),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e }))),
    }
}

async fn api_camera_stop(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> impl IntoResponse {
    let Ok(Some(_)) = st.db.get_camera(&id, st.production_mode) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" })));
    };
    let slot = st.slots.get(&id).map(|r| r.value().clone());
    let stopped = st.ingest.stop(&id, slot.as_deref());
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "cameraId": id,
            "stopped": stopped
        })),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SelectPlaylistReq {
    key: Option<String>,
    active_clip_key: Option<String>,
}

async fn api_camera_select_playlist(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<SelectPlaylistReq>,
) -> impl IntoResponse {
    let Ok(Some(mut cam)) = st.db.get_camera(&id, st.production_mode) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" })));
    };
    let Some(target_key) = req.key.or(req.active_clip_key) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "请提供工况片段 key" })));
    };
    let Some(clip) = cam.playlist.iter().find(|c| c.key == target_key).cloned() else {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": format!("未找到工况片段: {target_key}") })));
    };
    cam.active_clip_key = clip.key.clone();
    cam.main_uri = clip.url.clone();
    cam.updated_at = Utc::now().timestamp_millis();
    if let Err(e) = st.db.upsert_camera(&cam) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e })));
    }
    let slot = st.slot_for(&id);
    {
        let mut rt = slot.runtime.write().unwrap();
        rt.active_clip_key = cam.active_clip_key.clone();
    }
    if st.ingest.is_running(&id) {
        let _ = st.ingest.start(&cam, slot);
    }
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "camera": cam,
            "activeClip": clip
        })),
    )
}

async fn api_camera_services(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> impl IntoResponse {
    let Ok(Some(_)) = st.db.get_camera(&id, st.production_mode) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" })));
    };
    let slot = st.slot_for(&id);
    let services = st.db.list_services().unwrap_or_default();
    let bindings = st.db.list_bindings(st.production_mode).unwrap_or_default();
    let list: Vec<Value> = services
        .into_iter()
        .map(|s| {
            let b = bindings.iter().find(|x| x.camera_id == id && x.service_id == s.service_id);
            let (online, ping_ms) = st
                .service_online
                .get(&s.service_id)
                .map(|e| *e.value())
                .unwrap_or((false, 0));
            let last_res = slot.service_results.get(&s.service_id).map(|r| r.value().clone());
            json!({
                "serviceId": s.service_id,
                "service": s,
                "enabled": b.map(|x| x.enabled).unwrap_or(false),
                "sampleHz": b.map(|x| x.sample_hz).unwrap_or(1.5),
                "threshold": b.map(|x| x.threshold).unwrap_or(0.5),
                "extraParams": b.map(|x| x.extra_params.clone()).unwrap_or(json!({})),
                "online": online,
                "pingMs": ping_ms,
                "lastResult": last_res
            })
        })
        .collect();
    (StatusCode::OK, Json(json!({ "ok": true, "cameraId": id, "services": list })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchCameraServiceReq {
    enabled: bool,
    sample_hz: Option<f64>,
    threshold: Option<f64>,
    schedule_start: Option<String>,
    schedule_end: Option<String>,
    extra_params: Option<Value>,
    auto_push_review: Option<bool>,
}

async fn api_patch_camera_service(
    State(st): State<Arc<AppState>>,
    Path((id, service_id)): Path<(String, String)>,
    Json(req): Json<PatchCameraServiceReq>,
) -> impl IntoResponse {
    let Ok(Some(_)) = st.db.get_camera(&id, st.production_mode) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" })));
    };
    if let Err(e) = st.db.set_binding_edge_full(
        &id,
        &service_id,
        req.enabled,
        req.sample_hz,
        req.threshold,
        req.schedule_start.as_deref(),
        req.schedule_end.as_deref(),
        req.extra_params.as_ref(),
        req.auto_push_review,
    ) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e })));
    }
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "cameraId": id,
            "service": {
                "serviceId": service_id,
                "enabled": req.enabled,
                "sampleHz": req.sample_hz.unwrap_or(1.5),
                "threshold": req.threshold.unwrap_or(0.5)
            }
        })),
    )
}

async fn api_camera_ingest(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    if st.db.get_camera(&id, st.production_mode).ok().flatten().is_none() {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" })));
    }
    if body.len() < 128 {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "无效帧数据" })));
    }
    let clean = strip_jpeg_exif(&body);
    let slot = st.slot_for(&id);
    let pkt = slot.push_frame(clean);
    (
        StatusCode::OK,
        Json(json!({ "ok": true, "seq": pkt.seq, "capturedAtMs": pkt.captured_at_ms })),
    )
}

async fn api_camera_dispatch(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> impl IntoResponse {
    if st.db.get_camera(&id, st.production_mode).ok().flatten().is_none() {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" })));
    }
    match st.dispatch_camera_frame(&id).await {
        Ok(v) => (StatusCode::OK, Json(json!({ "ok": true, "dispatch": v }))),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e }))),
    }
}

#[derive(Deserialize, Default)]
struct StreamQuery {
    tier: Option<String>,
}

async fn api_camera_mjpeg(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<StreamQuery>,
) -> Response {
    if st.db.get_camera(&id, st.production_mode).ok().flatten().is_none() {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "未找到该摄像头" })))
            .into_response();
    }
    let slot = st.slot_for(&id);
    let is_detail = q.tier.as_deref() == Some("main") || q.tier.as_deref() == Some("detail");
    let guard = slot.acquire_viewer(is_detail);

    let initial = slot.latest.load_full();
    let rx = slot.mjpeg_tx.subscribe();

    let init_stream = stream::iter(initial.into_iter().map(|pkt| Ok::<Bytes, Infallible>(format_mjpeg_chunk(&pkt.jpeg_bytes))));
    let live_stream = BroadcastStream::new(rx).filter_map(move |item| {
        let _keep_guard = &guard;
        match item {
            Ok(pkt) => Some(Ok::<Bytes, Infallible>(format_mjpeg_chunk(&pkt.jpeg_bytes))),
            Err(_) => None,
        }
    });

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "multipart/x-mixed-replace; boundary=frame")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from_stream(init_stream.chain(live_stream)))
        .unwrap()
}

fn format_mjpeg_chunk(jpeg: &Bytes) -> Bytes {
    let mut chunk = Vec::with_capacity(jpeg.len() + 96);
    chunk.extend_from_slice(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ");
    chunk.extend_from_slice(jpeg.len().to_string().as_bytes());
    chunk.extend_from_slice(b"\r\n\r\n");
    chunk.extend_from_slice(jpeg);
    chunk.extend_from_slice(b"\r\n");
    Bytes::from(chunk)
}

async fn api_camera_frame(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    if st.db.get_camera(&id, st.production_mode).ok().flatten().is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let slot = st.slot_for(&id);
    match slot.latest.load_full() {
        Some(pkt) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "image/jpeg")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(pkt.jpeg_bytes.clone()))
            .unwrap(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn api_camera_overlay_sse(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    if st.db.get_camera(&id, st.production_mode).ok().flatten().is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let slot = st.slot_for(&id);
    let init_payload = json!({
        "type": "overlay_init",
        "cameraId": id,
        "runtime": slot.runtime_snapshot(),
        "results": slot.results_snapshot(),
        "ts": Utc::now().timestamp_millis()
    });
    let rx = st.vms_events_tx.subscribe();
    let cam_filter = id.clone();
    let hello = stream::once(async move { Ok::<Event, Infallible>(Event::default().data(init_payload.to_string())) });
    let live = BroadcastStream::new(rx).filter_map(move |m| match m {
        Ok(v) if v.get("cameraId").and_then(|x| x.as_str()) == Some(cam_filter.as_str()) => {
            Some(Ok::<Event, Infallible>(Event::default().data(v.to_string())))
        }
        _ => None,
    });
    Sse::new(hello.chain(live))
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
        .into_response()
}

async fn api_list_bindings(State(st): State<Arc<AppState>>) -> Json<Value> {
    let bindings = st.db.list_bindings(st.production_mode).unwrap_or_default();
    let mut by_camera: HashMap<String, Vec<String>> = HashMap::new();
    let mut by_service: HashMap<String, Vec<String>> = HashMap::new();
    for b in &bindings {
        if b.enabled {
            by_camera
                .entry(b.camera_id.clone())
                .or_default()
                .push(b.service_id.clone());
            by_service
                .entry(b.service_id.clone())
                .or_default()
                .push(b.camera_id.clone());
        }
    }
    Json(json!({
        "ok": true,
        "edges": bindings,
        "byCamera": by_camera,
        "byService": by_service
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PutBindingsReq {
    camera_id: Option<String>,
    service_ids: Option<Vec<String>>,
    edge: Option<EdgeToggleReq>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EdgeToggleReq {
    camera_id: String,
    service_id: String,
    enabled: bool,
    sample_hz: Option<f64>,
    threshold: Option<f64>,
}

async fn api_put_bindings(
    State(st): State<Arc<AppState>>,
    Json(req): Json<PutBindingsReq>,
) -> impl IntoResponse {
    if let Some(edge) = req.edge {
        if let Err(e) = st.db.set_binding_edge(
            &edge.camera_id,
            &edge.service_id,
            edge.enabled,
            edge.sample_hz,
            edge.threshold,
        ) {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e })));
        }
    } else if let (Some(cid), Some(sids)) = (req.camera_id, req.service_ids) {
        if let Err(e) = st.db.set_camera_bindings(&cid, &sids) {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e })));
        }
    } else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "请提供 edge 或 cameraId+serviceIds" })),
        );
    }
    (StatusCode::OK, api_list_bindings(State(st)).await)
}

async fn api_capabilities(State(st): State<Arc<AppState>>) -> Json<Value> {
    api_topology(State(st)).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewQuery {
    state: Option<String>,
    category: Option<String>,
    camera_id: Option<String>,
    sort: Option<String>,
}

async fn api_review_queue(
    State(st): State<Arc<AppState>>,
    Query(q): Query<ReviewQuery>,
) -> Json<Value> {
    let smart = q.sort.as_deref() != Some("time") && q.sort.as_deref() != Some("latest");
    let alerts = st
        .db
        .list_alerts_scoped(
            q.state.as_deref(),
            q.category.as_deref(),
            q.camera_id.as_deref(),
            smart,
            st.production_mode,
        )
        .unwrap_or_default();
    let cams = st.db.list_cameras(st.production_mode).unwrap_or_default();
    Json(json!({
        "ok": true,
        "sortMode": if smart { "smart_priority" } else { "time_desc" },
        "alerts": alerts,
        "cameras": cams
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateAlertReq {
    camera_id: String,
    service_id: String,
    category: Option<String>,
    kind_label: String,
    severity: Option<i32>,
    confidence: Option<f64>,
    summary: String,
    boxes: Option<Value>,
    metrics: Option<Value>,
    jpeg_base64: Option<String>,
}

fn is_valid_camera_id(id: &str) -> bool {
    let trimmed = id.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 64
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.')
}

async fn api_create_alert(
    State(st): State<Arc<AppState>>,
    Json(req): Json<CreateAlertReq>,
) -> impl IntoResponse {
    if !is_valid_camera_id(&req.camera_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "无效的 cameraId（需为 1-64 位字母数字/短横线/下划线）" })),
        );
    }
    let event_id = format!(
        "VMS-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..10].to_uppercase()
    );
    let jpeg_bytes = req
        .jpeg_base64
        .as_deref()
        .and_then(|s| s.split(',').last())
        .and_then(|raw| B64.decode(raw).ok())
        .map(|b| strip_jpeg_exif(&b));
    let cat = req.category.unwrap_or_else(|| "security".into());
    let sev = req.severity.unwrap_or(75);
    let conf = req.confidence.unwrap_or(0.85);

    if let Err(e) = st.db.insert_alert(
        &event_id,
        req.camera_id.trim(),
        &req.service_id,
        &cat,
        &req.kind_label,
        sev,
        conf,
        &req.summary,
        &req.boxes.unwrap_or(json!([])),
        &req.metrics.unwrap_or(json!({})),
        jpeg_bytes.as_deref(),
    ) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e })));
    }

    let now_ms = Utc::now().timestamp_millis();
    st.broadcast_alert_created(
        &event_id,
        req.camera_id.trim(),
        &req.service_id,
        &cat,
        &req.kind_label,
        sev,
        now_ms,
    );

    (
        StatusCode::CREATED,
        Json(json!({ "ok": true, "eventId": event_id, "cameraId": req.camera_id.trim() })),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewActionReq {
    request_id: Option<String>,
    actor: Option<String>,
    action: String,
    reason: Option<String>,
    expected_version: i64,
}

async fn api_review_action(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<ReviewActionReq>,
) -> impl IntoResponse {
    let rid = req
        .request_id
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let actor = req.actor.unwrap_or_else(|| "值班席 A".into());
    let reason = req.reason.unwrap_or_default();
    match st
        .db
        .review_alert(&id, &rid, &actor, &req.action, &reason, req.expected_version)
    {
        Ok((after_state, version)) => {
            let _ = st.vms_events_tx.send(json!({
                "type": "alert_reviewed",
                "eventId": id,
                "state": after_state,
                "version": version
            }));
            let _ = st.public_events_tx.send(json!({
                "type": "public_alert_updated",
                "eventId": id,
                "stateLabel": match after_state.as_str() {
                    "pending" => "待人工核查",
                    "confirmed" => "已确认跟进",
                    "resolved" => "已处置闭环",
                    "falseAlarm" => "已排误归档",
                    _ => "记录归档"
                },
                "ts": Utc::now().timestamp_millis()
            }));
            (
                StatusCode::OK,
                Json(json!({ "ok": true, "eventId": id, "state": after_state, "version": version })),
            )
        }
        Err((code, msg)) => (
            StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST),
            Json(json!({ "ok": false, "error": msg })),
        ),
    }
}

async fn api_review_evidence(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    match st.db.get_alert_evidence(&id) {
        Ok(Some(bytes)) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "image/jpeg")
            .body(Body::from(bytes))
            .unwrap(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn api_review_audits(State(st): State<Arc<AppState>>) -> Json<Value> {
    let audits = st.db.list_reviews(100).unwrap_or_default();
    Json(json!({ "ok": true, "audits": audits }))
}

async fn api_bigscreen_layouts(State(st): State<Arc<AppState>>) -> Json<Value> {
    let layouts = st.db.list_bigscreen_layouts().unwrap_or_default();
    Json(json!({ "ok": true, "layouts": layouts }))
}

async fn api_save_bigscreen_layout(
    State(st): State<Arc<AppState>>,
    Json(layout): Json<BigScreenLayout>,
) -> impl IntoResponse {
    match st.db.save_bigscreen_layout(&layout) {
        Ok(()) => (StatusCode::OK, Json(json!({ "ok": true, "saved": layout.id }))),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e }))),
    }
}

/// 严格脱敏公共大屏快照（编译期零图片/零检测框字段）
async fn api_bigscreen_snapshot(State(st): State<Arc<AppState>>) -> Json<Value> {
    let stats = api_overview_stats(State(st.clone())).await.0;
    let public_alerts = st
        .db
        .list_public_sanitized_alerts(st.production_mode)
        .unwrap_or_default();
    let cams = st.db.list_cameras(st.production_mode).unwrap_or_default();
    let map_nodes: Vec<Value> = cams
        .iter()
        .map(|c| {
            let rt = st.slot_for(&c.id).runtime_snapshot();
            let active_alerts = public_alerts
                .iter()
                .filter(|a| a.camera_id == c.id && a.state_label == "待人工核查")
                .count();
            json!({
                "id": c.id,
                "name": c.name,
                "zone": c.zone,
                "lng": c.lng,
                "lat": c.lat,
                "azimuthDeg": c.azimuth_deg,
                "fovDeg": c.fov_deg,
                "healthStatus": rt.health.status,
                "healthLabel": rt.health.label,
                "activeAlertCount": active_alerts
            })
        })
        .collect();
    Json(json!({
        "ok": true,
        "imagelessIsolation": true,
        "kpi": stats["kpi"],
        "serviceDistribution": stats["serviceDistribution"],
        "trend60m": stats["trend60m"],
        "mapNodes": map_nodes,
        "alerts": public_alerts
    }))
}

async fn api_bigscreen_events(
    State(st): State<Arc<AppState>>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let rx = st.public_events_tx.subscribe();
    let hello = stream::once(async move {
        Ok(Event::default().data(
            json!({ "type": "hello", "imagelessIsolation": true, "ts": Utc::now().timestamp_millis() })
                .to_string(),
        ))
    });
    let live = BroadcastStream::new(rx).filter_map(|m| match m {
        Ok(v) => Some(Ok(Event::default().data(v.to_string()))),
        Err(_) => None,
    });
    Sse::new(hello.chain(live)).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
}

async fn api_vms_events(
    State(st): State<Arc<AppState>>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let rx = st.vms_events_tx.subscribe();
    let hello = stream::once(async move {
        Ok(Event::default().data(
            json!({ "type": "hello", "engine": "saig-vms-core-rust", "ts": Utc::now().timestamp_millis() })
                .to_string(),
        ))
    });
    let live = BroadcastStream::new(rx).filter_map(|m| match m {
        Ok(v) => Some(Ok(Event::default().data(v.to_string()))),
        Err(_) => None,
    });
    Sse::new(hello.chain(live)).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
}

async fn api_get_models_state(State(st): State<Arc<AppState>>) -> Json<Value> {
    let mut loaded_map: HashMap<String, bool> = HashMap::new();
    for sid in ["01", "02", "03", "04", "05", "06", "07", "08", "09"] {
        loaded_map.insert(sid.to_string(), st.is_model_loaded(sid));
    }
    Json(json!({
        "ok": true,
        "loaded": loaded_map
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetModelStateReq {
    loaded: bool,
}

async fn api_set_model_state(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<SetModelStateReq>,
) -> impl IntoResponse {
    let valid = matches!(
        id.as_str(),
        "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09"
    );
    if !valid {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": format!("无效模型编号: {id}") })),
        );
    }
    st.model_loaded.insert(id.clone(), req.loaded);
    let _ = st.vms_events_tx.send(json!({
        "type": "model_state_changed",
        "serviceId": id,
        "loaded": req.loaded,
        "ts": Utc::now().timestamp_millis()
    }));
    let mut loaded_map: HashMap<String, bool> = HashMap::new();
    for sid in ["01", "02", "03", "04", "05", "06", "07", "08", "09"] {
        loaded_map.insert(sid.to_string(), st.is_model_loaded(sid));
    }
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "serviceId": id,
            "loaded": req.loaded,
            "allLoaded": loaded_map
        })),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VmsUpsertReviewReq {
    event_id: String,
    camera_id: Option<String>,
    service_id: Option<String>,
    category: Option<String>,
    kind_label: Option<String>,
    severity: Option<i32>,
    confidence: Option<f64>,
    summary: Option<String>,
    captured_at_ms: Option<i64>,
    request_id: Option<String>,
    actor: Option<String>,
    action: String,
    reason: Option<String>,
    jpeg_base64: Option<String>,
}

async fn api_vms_upsert_review(
    State(st): State<Arc<AppState>>,
    Json(req): Json<VmsUpsertReviewReq>,
) -> impl IntoResponse {
    let event_id = req.event_id.trim();
    if event_id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "缺少 eventId" })),
        );
    }
    let rid = req
        .request_id
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let actor = req.actor.unwrap_or_else(|| "值班席-01".into());
    let reason = req.reason.unwrap_or_default();
    let cam_id = req.camera_id.unwrap_or_else(|| "CAM-DEMO-01".into());
    let svc_id = req.service_id.unwrap_or_else(|| "06".into());
    let cat = req.category.unwrap_or_else(|| "security".into());
    let kind_label = req.kind_label.unwrap_or_else(|| "现场复核预警".into());
    let sev = req.severity.unwrap_or(85);
    let conf = req.confidence.unwrap_or(0.85);
    let summary = req.summary.unwrap_or_else(|| kind_label.clone());
    let jpeg_bytes = req
        .jpeg_base64
        .as_deref()
        .and_then(|s| s.split(',').last())
        .and_then(|raw| B64.decode(raw).ok())
        .map(|b| strip_jpeg_exif(&b));

    match st.db.upsert_and_review_alert(
        event_id,
        &cam_id,
        &svc_id,
        &cat,
        &kind_label,
        sev,
        conf,
        &summary,
        req.captured_at_ms,
        &rid,
        &actor,
        &req.action,
        &reason,
        jpeg_bytes.as_deref(),
    ) {
        Ok((after_state, version)) => {
            let _ = st.vms_events_tx.send(json!({
                "type": "alert_reviewed",
                "eventId": event_id,
                "state": after_state,
                "version": version
            }));
            let _ = st.public_events_tx.send(json!({
                "type": "public_alert_updated",
                "eventId": event_id,
                "stateLabel": match after_state.as_str() {
                    "pending" => "待人工核查",
                    "confirmed" => "已确认跟进",
                    "resolved" => "已处置闭环",
                    "falseAlarm" => "已排误归档",
                    _ => "记录归档"
                },
                "ts": Utc::now().timestamp_millis()
            }));
            (
                StatusCode::OK,
                Json(json!({ "ok": true, "eventId": event_id, "state": after_state, "version": version })),
            )
        }
        Err((code, msg)) => (
            StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST),
            Json(json!({ "ok": false, "error": msg })),
        ),
    }
}
