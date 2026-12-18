use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraRecord {
    pub id: String,
    pub name: String,
    pub zone: String,
    pub protocol: String,
    pub main_uri: String,
    pub sub_uri: String,
    pub is_virtual_demo: bool,
    pub playlist: Vec<DemoClip>,
    pub active_clip_key: String,
    pub lng: f64,
    pub lat: f64,
    pub azimuth_deg: f64,
    pub fov_deg: f64,
    pub enabled: bool,
    pub health_check_hz: f64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoClip {
    pub key: String,
    pub label: String,
    pub url: String,
    pub scenario: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiServiceRecord {
    pub service_id: String,
    pub name: String,
    pub category: String,
    pub port: u16,
    pub health_path: String,
    pub infer_path: String,
    pub adapter_codec: String,
    pub model_name: String,
    pub model_files: Vec<String>,
    pub model_size_mb: f64,
    pub compute_device: String,
    pub avg_latency_ms: f64,
    pub base_severity: i32,
    pub default_enabled: bool,
    pub color_hue: u16,
    pub icon_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindingRecord {
    pub camera_id: String,
    pub service_id: String,
    pub enabled: bool,
    pub sample_hz: f64,
    pub threshold: f64,
    pub schedule_start: String,
    pub schedule_end: String,
    pub extra_params: Value,
    pub auto_push_review: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertRecord {
    pub event_id: String,
    pub camera_id: String,
    pub camera_name: String,
    pub zone: String,
    pub lng: f64,
    pub lat: f64,
    pub service_id: String,
    pub service_name: String,
    pub category: String,
    pub kind_label: String,
    pub severity: i32,
    pub confidence: f64,
    pub priority_score: f64,
    pub priority_reasons: Vec<String>,
    pub summary: String,
    pub boxes: Value,
    pub metrics: Value,
    pub state: String,
    pub version: i64,
    pub captured_at_ms: i64,
    pub last_burst_count: i32,
    pub has_evidence: bool,
}

/// 物理隔离无图公共大屏 (:3147) 专用 DTO：
/// 编译期不存在任何 jpeg / image_url / boxes / review_token 字段，从底层杜绝图像外泄
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicSanitizedAlert {
    pub event_id: String,
    pub camera_id: String,
    pub camera_name: String,
    pub zone: String,
    pub lng: f64,
    pub lat: f64,
    pub service_id: String,
    pub service_name: String,
    pub category: String,
    pub kind_label: String,
    pub severity: i32,
    pub state_label: String,
    pub captured_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewAuditRecord {
    pub request_id: String,
    pub event_id: String,
    pub actor: String,
    pub action: String,
    pub reason: String,
    pub before_state: String,
    pub after_state: String,
    pub version: i64,
    pub reviewed_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BigScreenLayout {
    pub id: String,
    pub name: String,
    pub theme: String,
    pub snap_mode: String,
    pub is_active: bool,
    pub widgets: Value,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LensHealthSnapshot {
    pub status: String,
    pub label: String,
    pub score: f64,
    pub action: String,
    pub checked_at_ms: i64,
}

impl Default for LensHealthSnapshot {
    fn default() -> Self {
        Self {
            status: "normal".into(),
            label: "镜头清晰".into(),
            score: 98.0,
            action: "正常运行".into(),
            checked_at_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraRuntimeInfo {
    pub state: String,
    pub tier: u8,
    pub fps: f64,
    pub frame_seq: u64,
    pub retry_count: u32,
    pub last_error: String,
    pub has_frame: bool,
    pub ingest_running: bool,
    pub active_clip_key: String,
    pub health: LensHealthSnapshot,
}

impl Default for CameraRuntimeInfo {
    fn default() -> Self {
        Self {
            state: "standby".into(),
            tier: 0,
            fps: 0.0,
            frame_seq: 0,
            retry_count: 0,
            last_error: String::new(),
            has_frame: false,
            ingest_running: false,
            active_clip_key: String::new(),
            health: LensHealthSnapshot::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceRuntimeResult {
    pub service_id: String,
    pub ok: bool,
    pub latency_ms: u64,
    pub skipped_frames: u64,
    pub alert: bool,
    pub summary: String,
    pub boxes: Value,
    pub metrics: Value,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraProbeResult {
    pub ok: bool,
    pub camera_id: String,
    pub protocol: String,
    pub target_uri: String,
    pub reachable: bool,
    pub latency_ms: u64,
    pub status: String,
    pub detail: String,
}
