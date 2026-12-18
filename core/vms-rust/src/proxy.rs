use crate::hub::AppState;
use axum::{
    body::{to_bytes, Body},
    extract::{Path, Request, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Json, Response},
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const DEFAULT_MAP_CENTER: [f64; 2] = [114.3042, 30.5896];

/// 下游子模块端口映射（支持环境变量 VMS_MOD_<ID>_PORT 覆盖便于测试）
pub fn module_port(module_id: &str) -> Option<u16> {
    let env_key = format!("VMS_MOD_{}_PORT", module_id.to_uppercase());
    if let Ok(val) = std::env::var(&env_key) {
        if let Ok(port) = val.parse::<u16>() {
            return Some(port);
        }
    }
    match module_id {
        "01" => Some(3171),
        "02" => Some(3048),
        "03" => Some(4303),
        "04" => Some(4304),
        "05" => Some(3175),
        "06" => Some(3046),
        "07" => Some(3177),
        "08" => Some(4308),
        "09" => Some(3146),
        "10" => Some(3047),
        _ => None,
    }
}

/// 对齐下游模块真实演示视频路由（不改动 #01-#10 分仓源码，兼容 /m/{mod}/demos/* 路径）
fn map_module_rest_path<'a>(module_id: &str, rest_clean: &'a str) -> &'a str {
    match (module_id, rest_clean) {
        ("01", "demos/crowd_gathering.mp4") => "api/demo-video/crowd",
        ("01", "demos/normal_walk.mp4") => "api/demo-video/normal",
        ("01", "demos/lens_dark.mp4") => "api/demo-video/lens_dark",
        ("02", "demos/ped_street.webm") => "ped_street.webm",
        ("02", "demos/lens_raindrops.mp4") => "lens_raindrops.mp4",
        ("02", "demos/traffic.webm") => "traffic.webm",
        ("02", "demos/crosswalk_mix.webm") => "crosswalk_mix.webm",
        ("03", "demos/fall_demo.mp4") => "api/demo-video/fall",
        ("03", "demos/normal_demo.mp4") => "api/demo-video/normal",
        ("03", "demos/lens_occluded_demo.mp4") => "api/demo-video/lens_occluded",
        ("05", "demos/crowd_gathering.mp4") => "api/demo-video/crowd",
        ("05", "demos/normal_walk.mp4") => "api/demo-video/normal",
        ("05", "demos/lens_occluded_half.mp4") => "api/demo-video/lens_occluded",
        _ => rest_clean,
    }
}

/// 将 `/m/{mod}/{rest}` 内部路径解析为真实回环下游 URL
pub fn resolve_module_proxy_url(path: &str) -> Option<String> {
    let trimmed = path.strip_prefix("/m/")?;
    let (mod_id, rest) = match trimmed.split_once('/') {
        Some((m, r)) => (m, r),
        None => (trimmed, ""),
    };
    let port = module_port(mod_id)?;
    let mapped = map_module_rest_path(mod_id, rest.trim_start_matches('/'));
    if mapped.is_empty() {
        Some(format!("http://127.0.0.1:{port}/"))
    } else {
        Some(format!("http://127.0.0.1:{port}/{mapped}"))
    }
}

/// 透明流式反代 `/m/{mod}` 和 `/m/{mod}/{*rest}`，完整透传 Range / Content-Range / Content-Type
pub async fn proxy_module_root(
    State(st): State<Arc<AppState>>,
    Path(module_id): Path<String>,
    req: Request,
) -> Response {
    proxy_module_impl(st, &module_id, "", req).await
}

pub async fn proxy_module_rest(
    State(st): State<Arc<AppState>>,
    Path((module_id, rest)): Path<(String, String)>,
    req: Request,
) -> Response {
    proxy_module_impl(st, &module_id, &rest, req).await
}

async fn proxy_module_impl(
    st: Arc<AppState>,
    module_id: &str,
    rest: &str,
    req: Request,
) -> Response {
    let Some(port) = module_port(module_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "ok": false, "error": format!("未知下游模块: {module_id}") })),
        )
            .into_response();
    };

    let (parts, body) = req.into_parts();
    let query = parts.uri.query().map(|q| format!("?{q}")).unwrap_or_default();
    let rest_clean = map_module_rest_path(module_id, rest.trim_start_matches('/'));
    let target_url = if rest_clean.is_empty() {
        format!("http://127.0.0.1:{port}/{query}")
    } else {
        format!("http://127.0.0.1:{port}/{rest_clean}{query}")
    };

    let method = match reqwest::Method::from_bytes(parts.method.as_str().as_bytes()) {
        Ok(m) => m,
        Err(_) => {
            return (StatusCode::METHOD_NOT_ALLOWED, "Unsupported method").into_response();
        }
    };

    let mut upstream_req = st.proxy_http.request(method.clone(), &target_url);

    // 透传视频拖动与内容协商关键请求头
    for key in [
        header::RANGE,
        header::IF_RANGE,
        header::IF_NONE_MATCH,
        header::IF_MODIFIED_SINCE,
        header::ACCEPT,
        header::CONTENT_TYPE,
        header::USER_AGENT,
    ] {
        if let Some(val) = parts.headers.get(&key) {
            if let Ok(v) = reqwest::header::HeaderValue::from_bytes(val.as_bytes()) {
                upstream_req = upstream_req.header(key.as_str(), v);
            }
        }
    }
    if let Some(desk) = parts.headers.get("x-desk") {
        if let Ok(v) = reqwest::header::HeaderValue::from_bytes(desk.as_bytes()) {
            upstream_req = upstream_req.header("x-desk", v);
        }
    }
    // 满足 #02/#10 同源安全校验
    upstream_req = upstream_req.header("Origin", format!("http://127.0.0.1:{port}"));

    if method != reqwest::Method::GET && method != reqwest::Method::HEAD {
        if let Ok(body_bytes) = to_bytes(body, 25 * 1024 * 1024).await {
            if !body_bytes.is_empty() {
                upstream_req = upstream_req.body(body_bytes);
            }
        }
    }

    match upstream_req.send().await {
        Ok(resp) => {
            let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            let mut out_headers = HeaderMap::new();
            for name in [
                "content-type",
                "content-length",
                "content-range",
                "accept-ranges",
                "etag",
                "last-modified",
                "cache-control",
                "content-disposition",
            ] {
                if let Some(val) = resp.headers().get(name) {
                    if let (Ok(hn), Ok(hv)) = (
                        HeaderName::from_bytes(name.as_bytes()),
                        HeaderValue::from_bytes(val.as_bytes()),
                    ) {
                        out_headers.insert(hn, hv);
                    }
                }
            }
            let stream = resp.bytes_stream();
            let mut builder = Response::builder().status(status);
            if let Some(h) = builder.headers_mut() {
                *h = out_headers;
            }
            builder
                .body(Body::from_stream(stream))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "ok": false,
                "error": format!("下游模块 #{module_id} (:{port}) 暂不可达: {e}")
            })),
        )
            .into_response(),
    }
}

/// 高德 JS API 2.0 服务端安全配置（严禁硬编码密钥，运行时从 env / #10 .env 加载）
#[derive(Debug, Clone)]
pub struct AmapConfig {
    pub enabled: bool,
    pub js_key: String,
    pub js_security_code: String,
    pub force_offline: bool,
}

impl AmapConfig {
    pub fn load() -> Self {
        let force_offline = std::env::var("AMAP_OFFLINE").unwrap_or_default() == "1";
        let mut file_env = HashMap::new();

        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(explicit) = std::env::var("AMAP_ENV_FILE") {
            if !explicit.trim().is_empty() {
                candidates.push(PathBuf::from(explicit));
            }
        }
        candidates.push(PathBuf::from("../../10/repo/.env"));
        candidates.push(PathBuf::from("../10/repo/.env"));
        candidates.push(PathBuf::from("/Users/cc/产物/45-saig-orders/submit/10/repo/.env"));
        candidates.push(PathBuf::from("../.env"));
        candidates.push(PathBuf::from(".env"));

        for path in candidates {
            if path.exists() {
                file_env = parse_dotenv(&path);
                if file_env.contains_key("AMAP_CC_KEY") && file_env.contains_key("AMAP_CC_SECURITY_CODE") {
                    break;
                }
            }
        }

        let js_key = std::env::var("AMAP_CC_KEY")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| file_env.get("AMAP_CC_KEY").cloned())
            .unwrap_or_default()
            .trim()
            .to_string();

        let js_security_code = std::env::var("AMAP_CC_SECURITY_CODE")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| file_env.get("AMAP_CC_SECURITY_CODE").cloned())
            .unwrap_or_default()
            .trim()
            .to_string();

        let valid_key = !js_key.is_empty() && !js_key.starts_with("your_");
        let valid_code = !js_security_code.is_empty() && !js_security_code.starts_with("your_");

        Self {
            enabled: valid_key && valid_code && !force_offline,
            js_key: if valid_key { js_key } else { String::new() },
            js_security_code: if valid_code { js_security_code } else { String::new() },
            force_offline,
        }
    }

    pub fn offline() -> Self {
        Self {
            enabled: false,
            js_key: String::new(),
            js_security_code: String::new(),
            force_offline: true,
        }
    }
}

fn parse_dotenv(path: &PathBuf) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Ok(content) = fs::read_to_string(path) else {
        return out;
    };
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim();
        let mut val = v.trim();
        if (val.starts_with('"') && val.ends_with('"')) || (val.starts_with('\'') && val.ends_with('\'')) {
            if val.len() >= 2 {
                val = &val[1..val.len() - 1];
            }
        }
        if !key.is_empty() && !val.is_empty() {
            out.insert(key.to_string(), val.to_string());
        }
    }
    out
}

pub fn build_amap_upstream_url(rest_path: &str, raw_query: Option<&str>, security_code: &str) -> String {
    let normalized = if rest_path.starts_with('/') {
        rest_path.to_string()
    } else {
        format!("/{rest_path}")
    };
    let base = if normalized.starts_with("/v4/map/styles") {
        "https://webapi.amap.com"
    } else if normalized.starts_with("/v3/vectormap") {
        "https://fmap01.amap.com"
    } else {
        "https://restapi.amap.com"
    };

    let mut pairs: Vec<String> = raw_query
        .unwrap_or("")
        .split('&')
        .filter(|seg| !seg.is_empty())
        .filter(|seg| {
            let k = seg.split('=').next().unwrap_or("");
            !k.eq_ignore_ascii_case("jscode")
        })
        .map(|s| s.to_string())
        .collect();
    pairs.push(format!("jscode={security_code}"));
    format!("{base}{normalized}?{}", pairs.join("&"))
}

/// `GET /api/map-config`：有 Key 且外网可达返回高德配置；无 Key 或断网返回 offline_vector 无缝降级
pub async fn api_map_config(State(st): State<Arc<AppState>>) -> Json<Value> {
    if !st.amap.enabled {
        return Json(json!({
            "ok": true,
            "enabled": false,
            "mode": "offline_vector",
            "center": DEFAULT_MAP_CENTER,
            "zoom": 16.5
        }));
    }

    let reachable = check_amap_reachable(&st).await;
    if !reachable {
        return Json(json!({
            "ok": true,
            "enabled": false,
            "mode": "offline_vector",
            "center": DEFAULT_MAP_CENTER,
            "zoom": 16.5
        }));
    }

    Json(json!({
        "ok": true,
        "enabled": true,
        "mode": "amap",
        "key": st.amap.js_key,
        "style": "amap://styles/whitesmoke",
        "center": DEFAULT_MAP_CENTER,
        "zoom": 16.5,
        "serviceHost": "/_AMapService"
    }))
}

async fn check_amap_reachable(st: &AppState) -> bool {
    {
        let guard = st.amap_reachability.read().unwrap();
        if let Some((checked_at, ok)) = *guard {
            if checked_at.elapsed() < Duration::from_secs(60) {
                return ok;
            }
        }
    }

    let probe_url = format!(
        "https://restapi.amap.com/v3/ip?key={}&jscode={}",
        st.amap.js_key, st.amap.js_security_code
    );
    let ok = match st
        .http
        .get(&probe_url)
        .timeout(Duration::from_millis(1600))
        .send()
        .await
    {
        Ok(r) => r.status().is_success(),
        Err(_) => false,
    };

    let mut guard = st.amap_reachability.write().unwrap();
    *guard = Some((Instant::now(), ok));
    ok
}

/// `ANY /_AMapService/{*rest}`：安全密钥仅服务端注入，永不下发前端
pub async fn proxy_amap_service(
    State(st): State<Arc<AppState>>,
    Path(rest): Path<String>,
    req: Request,
) -> Response {
    if !st.amap.enabled {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "ok": false, "error": "地图代理未配置，已切换离线矢量模式" })),
        )
            .into_response();
    }

    let (parts, body) = req.into_parts();
    let target = build_amap_upstream_url(&rest, parts.uri.query(), &st.amap.js_security_code);
    let method = reqwest::Method::from_bytes(parts.method.as_str().as_bytes())
        .unwrap_or(reqwest::Method::GET);

    let mut upstream_req = st
        .http
        .request(method.clone(), &target)
        .timeout(Duration::from_secs(8));

    let ua = parts
        .headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("saig-vms-core/2.0");
    upstream_req = upstream_req.header("User-Agent", ua);

    if let Some(referer) = parts.headers.get(header::REFERER).and_then(|v| v.to_str().ok()) {
        upstream_req = upstream_req.header("Referer", referer);
    }
    if let Some(ctype) = parts.headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()) {
        upstream_req = upstream_req.header("Content-Type", ctype);
    }
    if method != reqwest::Method::GET && method != reqwest::Method::HEAD {
        if let Ok(b) = to_bytes(body, 2 * 1024 * 1024).await {
            if !b.is_empty() {
                upstream_req = upstream_req.body(b);
            }
        }
    }

    match upstream_req.send().await {
        Ok(resp) => {
            let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            let ctype = resp
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("application/octet-stream")
                .to_string();
            match resp.bytes().await {
                Ok(bytes) => Response::builder()
                    .status(status)
                    .header(header::CONTENT_TYPE, ctype)
                    .body(Body::from(bytes))
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
                Err(_) => (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "ok": false, "error": "地图响应读取失败，已切换离线模式" })),
                )
                    .into_response(),
            }
        }
        Err(_) => {
            let mut guard = st.amap_reachability.write().unwrap();
            *guard = Some((Instant::now(), false));
            (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "ok": false, "error": "地图底图服务暂不可用，已切换离线模式" })),
            )
                .into_response()
        }
    }
}
