use saig_vms_core::db::Db;
use saig_vms_core::hub::AppState;
use saig_vms_core::router::{build_main_router, build_public_screen_router};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

fn resolve_static_dir(env_key: &str, candidates: &[&str], fallback: &str) -> String {
    if let Ok(val) = std::env::var(env_key) {
        if !val.trim().is_empty() {
            return val;
        }
    }
    for cand in candidates {
        if Path::new(cand).is_dir() {
            return (*cand).to_string();
        }
    }
    fallback.to_string()
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "info".into()))
        .init();

    let production_mode = std::env::var("PRODUCTION_MODE").unwrap_or_default() == "1"
        || std::env::var("NO_DEMO").unwrap_or_default() == "1";
    let main_port: u16 = std::env::var("PORT")
        .or_else(|_| std::env::var("SUITE_PORT"))
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(3000);
    let public_port: u16 = std::env::var("PUBLIC_SCREEN_PORT")
        .or_else(|_| std::env::var("SCREEN_PORT"))
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(3147);

    let db_path = std::env::var("VMS_DB_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("../data/vms.sqlite"));
    let db = Db::open(&db_path).expect("failed to open sqlite db");
    let state = AppState::new(db, production_mode);

    // 后台每 8 秒并发探活一次 9 路下游引擎
    let bg_health = state.clone();
    tokio::spawn(async move {
        loop {
            bg_health.refresh_service_health().await;
            tokio::time::sleep(Duration::from_secs(8)).await;
        }
    });

    // 后台同步 #10 (3047) 存量演示/本地告警（不影响本机自治与启动速度）
    if std::env::var("VMS_DISABLE_M10_SYNC").unwrap_or_default() != "1" {
        let bg_m10 = state.clone();
        tokio::spawn(async move {
            loop {
                let n = bg_m10.sync_module10_alerts().await;
                if n > 0 {
                    tracing::info!("已从 #10 (3047) 同步 {n} 条存量告警至本地 SQLite");
                }
                tokio::time::sleep(Duration::from_secs(30)).await;
            }
        });
    }

    let main_static_dir = resolve_static_dir(
        "VMS_STATIC_DIR",
        &["../web-v2/dist", "./web-v2/dist", "../public", "./public"],
        "../public",
    );
    let bigscreen_static_dir = resolve_static_dir(
        "BIGSCREEN_STATIC_DIR",
        &[
            "../bigscreen-v2/dist",
            "./bigscreen-v2/dist",
            "../public",
            "./public",
        ],
        "../bigscreen-v2/dist",
    );

    let main_app = build_main_router(state.clone(), &main_static_dir);
    let public_app = build_public_screen_router(state.clone(), &bigscreen_static_dir);

    let main_addr = SocketAddr::from(([127, 0, 0, 1], main_port));
    let public_addr = SocketAddr::from(([127, 0, 0, 1], public_port));

    tracing::info!(
        "SAIG Rust VMS 核心启动 | 主控台 http://{} (static={}) | 无图公共投屏 http://{} (static={}) | PRODUCTION_MODE={} | AMAP_ENABLED={}",
        main_addr,
        main_static_dir,
        public_addr,
        bigscreen_static_dir,
        production_mode,
        state.amap.enabled
    );

    let main_listener = tokio::net::TcpListener::bind(main_addr)
        .await
        .expect("bind main port");
    let pub_listener = tokio::net::TcpListener::bind(public_addr)
        .await
        .expect("bind public port");

    tokio::select! {
        r = axum::serve(main_listener, main_app) => { r.expect("main serve"); }
        r = axum::serve(pub_listener, public_app) => { r.expect("public serve"); }
    }
}
