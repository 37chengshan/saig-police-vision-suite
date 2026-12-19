use axum::{
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    routing::get,
    Router,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use bytes::Bytes;
use futures_util::future::join_all;
use saig_vms_core::db::Db;
use saig_vms_core::hub::AppState;
use saig_vms_core::ingest::{strip_jpeg_exif, MjpegFramer};
use saig_vms_core::proxy::AmapConfig;
use saig_vms_core::router::{build_main_router, build_public_screen_router};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;
use tokio::net::TcpListener;

struct TempEnv {
    dir: PathBuf,
    db_path: PathBuf,
    static_dir: PathBuf,
    bigscreen_dir: PathBuf,
}

impl TempEnv {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("saig-vms-test-{prefix}-{}", uuid::Uuid::new_v4()));
        let static_dir = dir.join("web-dist");
        let bigscreen_dir = dir.join("bigscreen-dist");
        fs::create_dir_all(&static_dir).unwrap();
        fs::create_dir_all(&bigscreen_dir).unwrap();
        fs::write(
            static_dir.join("index.html"),
            "<!doctype html><html><body><div id=\"root\">WEB-V2-SPA</div></body></html>",
        )
        .unwrap();
        fs::write(
            bigscreen_dir.join("index.html"),
            "<!doctype html><html><body><div id=\"root\">BIGSCREEN-V2-SPA</div></body></html>",
        )
        .unwrap();
        let db_path = dir.join("test.sqlite");
        Self {
            dir,
            db_path,
            static_dir,
            bigscreen_dir,
        }
    }
}

impl Drop for TempEnv {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn make_fake_jpeg(payload_len: usize, with_exif: bool) -> Vec<u8> {
    let mut buf = Vec::with_capacity(payload_len + 64);
    buf.extend_from_slice(&[0xFF, 0xD8]); // SOI
    if with_exif {
        // APP1 EXIF segment: marker FF E1, length = 14 (2 + 12 bytes)
        buf.extend_from_slice(&[0xFF, 0xE1, 0x00, 0x0E]);
        buf.extend_from_slice(b"Exif\0\0GPS123");
    }
    // SOS marker FF DA
    buf.extend_from_slice(&[0xFF, 0xDA]);
    for i in 0..payload_len {
        buf.push(((i % 200) + 1) as u8);
    }
    buf.extend_from_slice(&[0xFF, 0xD9]); // EOI
    buf
}

async fn spawn_router(router: Router) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    format!("http://{addr}")
}

/// 测试 1：注册 64 路摄像头并发写入零拷贝帧槽无积压压测
#[tokio::test]
async fn test_64_cameras_concurrent_zero_backlog() {
    let env = TempEnv::new("stress64");
    let db = Db::open(&env.db_path).unwrap();
    let state = AppState::new_with_amap(db, false, AmapConfig::offline());
    let base = spawn_router(build_main_router(state.clone(), env.static_dir.to_str().unwrap())).await;
    let client = reqwest::Client::new();

    // 1. 并发注册 64 路摄像头
    let reg_futs = (1..=64).map(|i| {
        let c = client.clone();
        let u = format!("{base}/api/cameras");
        async move {
            let cid = format!("STRESS-{i:02}");
            let resp = c
                .post(&u)
                .json(&json!({
                    "id": cid,
                    "name": format!("压力测试点位 {i:02}"),
                    "zone": "并发压测区",
                    "protocol": "rtsp",
                    "mainUri": format!("rtsp://10.0.0.{i}:554/stream1")
                }))
                .send()
                .await
                .unwrap();
            assert_eq!(resp.status().as_u16(), 201, "camera {cid} registration failed");
            cid
        }
    });
    let cam_ids: Vec<String> = join_all(reg_futs).await;
    assert_eq!(cam_ids.len(), 64);

    // 2. 64 路同时高并发写入 50 帧/路（总计 3200 帧），并在写入期间测量无锁读取延迟
    let sample_jpeg = Bytes::from(make_fake_jpeg(4096, false));
    let t_start = Instant::now();
    let write_futs = cam_ids.iter().map(|cid| {
        let st = state.clone();
        let id = cid.clone();
        let jpg = sample_jpeg.clone();
        tokio::spawn(async move {
            let slot = st.slot_for(&id);
            let mut max_read_us = 0u128;
            for _ in 0..50 {
                slot.push_frame(jpg.clone());
                let t0 = Instant::now();
                let loaded = slot.latest.load_full();
                max_read_us = max_read_us.max(t0.elapsed().as_micros());
                assert!(loaded.is_some());
            }
            max_read_us
        })
    });
    let read_latencies: Vec<u128> = join_all(write_futs)
        .await
        .into_iter()
        .map(|r| r.unwrap())
        .collect();
    let elapsed_ms = t_start.elapsed().as_millis();
    let max_read_us = read_latencies.into_iter().max().unwrap_or(0);

    // 3. 断言 64 路每路均无积压：latest 恒为 1 帧、clip_ring_16 上限恒为 16 帧、seq == 50
    for cid in &cam_ids {
        let slot = state.slot_for(cid);
        let rt = slot.runtime_snapshot();
        assert_eq!(rt.frame_seq, 50, "camera {cid} frame_seq mismatch");
        assert!(slot.latest.load().is_some());
        let ring_len = slot.clip_ring_16.lock().unwrap().len();
        assert_eq!(ring_len, 16, "clip_ring_16 must cap at 16 frames");
    }

    let diag: Value = client
        .get(format!("{base}/api/vms/diagnostics"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(diag["activeFrameSlots"].as_u64().unwrap() >= 64);
    assert!(max_read_us < 5000, "lock-free read too slow: {max_read_us}us");
    eprintln!(
        "[PASS] 64路并发写入3200帧耗时 {}ms | 最大无锁读取延迟 {}us | activeFrameSlots={}",
        elapsed_ms, max_read_us, diag["activeFrameSlots"]
    );
}

/// 测试 2：PRODUCTION_MODE=1 隐藏 CAM-DEMO-01 且拦截 demo_file / virtual_playlist 返回 403
#[tokio::test]
async fn test_production_mode_hides_demo_and_forbids_demo_source() {
    let env = TempEnv::new("prodmode");
    let db = Db::open(&env.db_path).unwrap();
    let state = AppState::new_with_amap(db, true, AmapConfig::offline());
    let base = spawn_router(build_main_router(state, env.static_dir.to_str().unwrap())).await;
    let client = reqwest::Client::new();

    // 1. /api/cameras 与 /api/topology 均彻底不含 CAM-DEMO-01
    let cams_json: Value = client
        .get(format!("{base}/api/cameras"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(cams_json["productionMode"], json!(true));
    let cam_text = cams_json.to_string();
    assert!(!cam_text.contains("CAM-DEMO-01"), "CAM-DEMO-01 leaked in /api/cameras");

    let topo_json: Value = client
        .get(format!("{base}/api/topology"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(!topo_json.to_string().contains("CAM-DEMO-01"), "CAM-DEMO-01 leaked in /api/topology");

    // 2. 直连 CAM-DEMO-01 返回 404
    let detail_resp = client
        .get(format!("{base}/api/cameras/CAM-DEMO-01/detail"))
        .send()
        .await
        .unwrap();
    assert_eq!(detail_resp.status().as_u16(), 404);

    // 3. POST /api/cameras 传 demo_file 与 virtual_playlist 必须返回 403
    for proto in ["demo_file", "virtual_playlist"] {
        let resp = client
            .post(format!("{base}/api/cameras"))
            .json(&json!({
                "name": "非法演示源",
                "protocol": proto,
                "mainUri": "/m/01/demos/crowd_gathering.mp4"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status().as_u16(), 403, "protocol {proto} must be forbidden in production mode");
    }

    // 4. 真实 RTSP 摄像头允许创建 (201)
    let ok_resp = client
        .post(format!("{base}/api/cameras"))
        .json(&json!({
            "id": "C88",
            "name": "真实路口球机",
            "protocol": "rtsp",
            "mainUri": "rtsp://192.168.10.88:554/stream1"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_resp.status().as_u16(), 201);
}

/// 测试 3：预警复核乐观锁（同版本双提交 1 成功 + 1 返回 409；误报缺原因返回 400）及任意 cameraId 录入
#[tokio::test]
async fn test_review_optimistic_lock_and_arbitrary_camera_id() {
    let env = TempEnv::new("reviewlock");
    let db = Db::open(&env.db_path).unwrap();
    let state = AppState::new_with_amap(db, false, AmapConfig::offline());
    let base = spawn_router(build_main_router(state, env.static_dir.to_str().unwrap())).await;
    let client = reqwest::Client::new();

    // 1. 突破原 C1-C4 限制，录入任意合法 cameraId 告警并附带 JPEG 证据
    let jpg_b64 = B64.encode(make_fake_jpeg(512, true));
    let create_resp = client
        .post(format!("{base}/api/review/alerts"))
        .json(&json!({
            "cameraId": "CAM-NORTH-99",
            "serviceId": "06",
            "category": "security",
            "kindLabel": "疑似管制刀具",
            "severity": 95,
            "confidence": 0.91,
            "summary": "北大门 99 号球机检出疑似长条危险物",
            "jpegBase64": format!("data:image/jpeg;base64,{jpg_b64}")
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(create_resp.status().as_u16(), 201);
    let created: Value = create_resp.json().await.unwrap();
    let event_id = created["eventId"].as_str().unwrap().to_string();

    // 校验主控端口证据图可正常拉取且已剥离 EXIF
    let ev_resp = client
        .get(format!("{base}/api/review/{event_id}/evidence"))
        .send()
        .await
        .unwrap();
    assert_eq!(ev_resp.status().as_u16(), 200);
    let ev_bytes = ev_resp.bytes().await.unwrap();
    assert!(!ev_bytes.windows(4).any(|w| w == b"Exif"), "EXIF must be stripped before storage");

    // 2. 误报缺原因必返 400
    let bad_false_alarm = client
        .post(format!("{base}/api/review/{event_id}/action"))
        .json(&json!({
            "requestId": "req-missing-reason-1",
            "actor": "值班席 A",
            "action": "falseAlarm",
            "reason": "   ",
            "expectedVersion": 0
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_false_alarm.status().as_u16(), 400);

    // 3. 同版本并发双提交：恰好 1 个 200 + 1 个 409
    let url = format!("{base}/api/review/{event_id}/action");
    let req1 = client
        .post(&url)
        .json(&json!({
            "requestId": "req-concurrent-a",
            "actor": "值班席 A",
            "action": "confirm",
            "reason": "现场确认",
            "expectedVersion": 0
        }))
        .send();
    let req2 = client
        .post(&url)
        .json(&json!({
            "requestId": "req-concurrent-b",
            "actor": "值班席 B",
            "action": "confirm",
            "reason": "重复确认",
            "expectedVersion": 0
        }))
        .send();
    let (r1, r2) = tokio::join!(req1, req2);
    let mut codes = vec![r1.unwrap().status().as_u16(), r2.unwrap().status().as_u16()];
    codes.sort();
    assert_eq!(codes, vec![200, 409], "concurrent review must yield one 200 and one 409");
}

/// 测试 4：:3147 无图公共大屏物理隔离 + CSP media-src 'none' + 禁止图像/流/写接口
#[tokio::test]
async fn test_public_screen_physical_isolation() {
    let env = TempEnv::new("public3147");
    let db = Db::open(&env.db_path).unwrap();
    let state = AppState::new_with_amap(db, false, AmapConfig::offline());
    let pub_base = spawn_router(build_public_screen_router(
        state,
        env.bigscreen_dir.to_str().unwrap(),
    ))
    .await;
    let client = reqwest::Client::new();

    // 1. /api/health 返回 200 且强制携带 CSP media-src 'none'
    let health = client.get(format!("{pub_base}/api/health")).send().await.unwrap();
    assert_eq!(health.status().as_u16(), 200);
    let csp = health
        .headers()
        .get("content-security-policy")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(csp.contains("media-src 'none'"), "missing CSP media-src 'none': {csp}");

    // 2. /api/bigscreen/snapshot 返回脱敏数据，递归扫描全部 JSON 键名绝不含 jpeg/boxes/image/evidence/base64
    let snap_resp = client
        .get(format!("{pub_base}/api/bigscreen/snapshot"))
        .send()
        .await
        .unwrap();
    assert_eq!(snap_resp.status().as_u16(), 200);
    let snap_csp = snap_resp
        .headers()
        .get("content-security-policy")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(snap_csp.contains("media-src 'none'"));
    let snap_val: Value = snap_resp.json().await.unwrap();
    assert_eq!(snap_val["imagelessIsolation"], json!(true));
    fn assert_no_media_keys(v: &Value) {
        match v {
            Value::Object(map) => {
                for (k, child) in map {
                    let kl = k.to_lowercase();
                    if kl != "imagelessisolation" {
                        for forbidden in ["jpeg", "boxes", "image", "base64", "evidence", "assetid"] {
                            assert!(
                                !kl.contains(forbidden),
                                "public bigscreen snapshot leaked forbidden key `{k}`"
                            );
                        }
                    }
                    assert_no_media_keys(child);
                }
            }
            Value::Array(arr) => {
                for item in arr {
                    assert_no_media_keys(item);
                }
            }
            _ => {}
        }
    }
    assert_no_media_keys(&snap_val);

    // 3. 证据图、视频流、复核写接口、/m/* 反代全部必返 404
    let r_ev = client
        .get(format!("{pub_base}/api/review/VMS-INIT-01/evidence"))
        .send()
        .await
        .unwrap();
    assert_eq!(r_ev.status().as_u16(), 404);

    let r_stream = client
        .get(format!("{pub_base}/api/cameras/C01/stream.mjpg"))
        .send()
        .await
        .unwrap();
    assert_eq!(r_stream.status().as_u16(), 404);

    let r_action = client
        .post(format!("{pub_base}/api/review/VMS-INIT-01/action"))
        .json(&json!({ "action": "confirm", "expectedVersion": 0 }))
        .send()
        .await
        .unwrap();
    assert_eq!(r_action.status().as_u16(), 404);

    let r_mod = client
        .get(format!("{pub_base}/m/01/demos/crowd_gathering.mp4"))
        .send()
        .await
        .unwrap();
    assert_eq!(r_mod.status().as_u16(), 404);

    // 4. 大屏 SPA 路由返回 200 + 大屏 index.html 并带 CSP
    let r_spa = client
        .get(format!("{pub_base}/layout/holiday"))
        .send()
        .await
        .unwrap();
    assert_eq!(r_spa.status().as_u16(), 200);
    assert!(r_spa
        .headers()
        .get("content-security-policy")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .contains("media-src 'none'"));
    let html = r_spa.text().await.unwrap();
    assert!(html.contains("BIGSCREEN-V2-SPA"));
}

/// 测试 5：SPA History Fallback + 高德离线降级 + /m/{mod}/{*rest} Range 透明流式反代 + MJPEG/EXIF 单元测试
#[tokio::test]
async fn test_spa_fallback_amap_offline_and_range_proxy() {
    let env = TempEnv::new("proxyspa");
    let db = Db::open(&env.db_path).unwrap();
    let state = AppState::new_with_amap(db, false, AmapConfig::offline());
    let base = spawn_router(build_main_router(state, env.static_dir.to_str().unwrap())).await;
    let client = reqwest::Client::new();

    // 1. SPA History Fallback
    for path in ["/overview", "/cameras/CAM-DEMO-01", "/review"] {
        let resp = client.get(format!("{base}{path}")).send().await.unwrap();
        assert_eq!(resp.status().as_u16(), 200, "SPA fallback failed for {path}");
        assert!(resp.text().await.unwrap().contains("WEB-V2-SPA"));
    }
    let bad_api = client.get(format!("{base}/api/no-such-route")).send().await.unwrap();
    assert_eq!(bad_api.status().as_u16(), 404);

    // 2. 高德无 Key / 离线降级契约
    let map_cfg: Value = client
        .get(format!("{base}/api/map-config"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(map_cfg["ok"], json!(true));
    assert_eq!(map_cfg["mode"], json!("offline_vector"));
    assert_eq!(map_cfg["center"], json!([114.3042, 30.5896]));

    // 3. 本地 Mock 上游测试 /m/01/demos/sample.mp4 Range 透明反代
    let mock_video: Arc<Vec<u8>> = Arc::new((0..100u8).collect());
    let mv = mock_video.clone();
    let mock_upstream = Router::new().route(
        "/demos/sample.mp4",
        get(move |headers: HeaderMap| {
            let data = mv.clone();
            async move {
                if let Some(r) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
                    if r == "bytes=10-19" {
                        return (
                            StatusCode::PARTIAL_CONTENT,
                            [
                                (header::CONTENT_TYPE, "video/mp4"),
                                (header::CONTENT_RANGE, "bytes 10-19/100"),
                                (header::ACCEPT_RANGES, "bytes"),
                            ],
                            data[10..20].to_vec(),
                        )
                            .into_response();
                    }
                }
                (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "video/mp4")],
                    data.as_ref().clone(),
                )
                    .into_response()
            }
        }),
    );
    let mock_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_port = mock_listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let _ = axum::serve(mock_listener, mock_upstream).await;
    });
    std::env::set_var("VMS_MOD_01_PORT", mock_port.to_string());

    let proxied = client
        .get(format!("{base}/m/01/demos/sample.mp4"))
        .header("Range", "bytes=10-19")
        .send()
        .await
        .unwrap();
    std::env::remove_var("VMS_MOD_01_PORT");

    assert_eq!(proxied.status().as_u16(), 206);
    assert_eq!(
        proxied.headers().get("content-range").and_then(|v| v.to_str().ok()),
        Some("bytes 10-19/100")
    );
    assert_eq!(
        proxied.headers().get("content-type").and_then(|v| v.to_str().ok()),
        Some("video/mp4")
    );
    let body = proxied.bytes().await.unwrap();
    assert_eq!(&body[..], &(10u8..20u8).collect::<Vec<u8>>()[..]);

    // 4. EXIF 剥离与 MJPEG 增量拆包单测
    let f1 = make_fake_jpeg(120, true);
    let f2 = make_fake_jpeg(160, false);
    let stripped = strip_jpeg_exif(&f1);
    assert_eq!(&stripped[..2], &[0xFF, 0xD8]);
    assert_eq!(&stripped[stripped.len() - 2..], &[0xFF, 0xD9]);
    assert!(!stripped.windows(4).any(|w| w == b"Exif"));

    let mut combined = Vec::new();
    combined.extend_from_slice(b"junk-header");
    combined.extend_from_slice(&f1);
    combined.extend_from_slice(b"--frame\r\n");
    combined.extend_from_slice(&f2);

    let mut framer = MjpegFramer::new();
    let mut out_frames = Vec::new();
    for chunk in combined.chunks(37) {
        out_frames.extend(framer.push_chunk(chunk));
    }
    assert_eq!(out_frames.len(), 2);
}

/// 测试 6：#08 合规默认关闭（CAM-DEMO-01 与真实点位冷启动均 enabled=false + 时段可配）与双档模型元数据核验
#[tokio::test]
async fn test_order08_default_disabled_and_dual_tier_metadata() {
    let env = TempEnv::new("order08");
    let db = Db::open(&env.db_path).unwrap();
    let state = AppState::new_with_amap(db, false, AmapConfig::offline());
    let base = spawn_router(build_main_router(state, env.static_dir.to_str().unwrap())).await;
    let client = reqwest::Client::new();

    let topo: Value = client
        .get(format!("{base}/api/topology"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();

    // 1. 验证双档模型元数据包含 D-FINE-XL 240MB 与 Chinese-CLIP 359.55MB，且 #08 boundCameras 默认为空
    let svcs = topo["services"].as_array().unwrap();
    let svc01 = svcs.iter().find(|s| s["serviceId"] == "01").unwrap();
    assert!(svc01["model"]["name"].as_str().unwrap().contains("D-FINE-XL"));
    let svc08 = svcs.iter().find(|s| s["serviceId"] == "08").unwrap();
    assert!(svc08["model"]["name"].as_str().unwrap().contains("D-FINE-XL"));
    assert_eq!(svc08["boundCameras"], json!([]));
    let svc09 = svcs.iter().find(|s| s["serviceId"] == "09").unwrap();
    assert!(svc09["model"]["name"].as_str().unwrap().contains("Chinese-CLIP"));
    assert_eq!(svc09["model"]["sizeMb"], json!(359.55));

    // 2. 验证所有摄像头的 #08 初始绑定均为关闭 (enabled == false)，含 CAM-DEMO-01 与 C01
    let bindings = topo["bindings"].as_array().unwrap();
    let edges_08: Vec<&Value> = bindings.iter().filter(|e| e["serviceId"] == "08").collect();
    assert!(!edges_08.is_empty());
    for e in edges_08 {
        assert_eq!(
            e["enabled"],
            json!(false),
            "#08 binding on camera {} must default to disabled",
            e["cameraId"]
        );
    }

    // 3. 验证值班员可手动开启特定时段并生效
    let put_resp = client
        .patch(format!("{base}/api/cameras/CAM-DEMO-01/services/08"))
        .json(&json!({
            "enabled": true,
            "scheduleStart": "22:00",
            "scheduleEnd": "06:00"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(put_resp.status().as_u16(), 200);
}
