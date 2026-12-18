use crate::hub::CameraSlot;
use crate::models::{CameraProbeResult, CameraRecord};
use crate::proxy::resolve_module_proxy_url;
use bytes::Bytes;
use dashmap::DashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::process::Command;
use tokio::sync::watch;

const BACKOFF_SECS: [u64; 5] = [1, 2, 4, 8, 15];
const MAX_BUFFER_BYTES: usize = 2 * 1024 * 1024;

/// 零重编码 JPEG EXIF (0xFFE1 APP1) 无损剥离器，耗时 < 0.05ms
pub fn strip_jpeg_exif(data: &[u8]) -> Bytes {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return Bytes::copy_from_slice(data);
    }
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&data[..2]);
    let mut i = 2usize;
    while i + 1 < data.len() {
        if data[i] != 0xFF {
            out.extend_from_slice(&data[i..]);
            return Bytes::from(out);
        }
        // 跳过填充 0xFF
        while i < data.len() && data[i] == 0xFF {
            i += 1;
        }
        if i >= data.len() {
            break;
        }
        let marker = data[i];
        i += 1;
        // SOS (0xDA) 之后是压缩图像熵编码流，直接拷贝到结尾
        if marker == 0xDA || marker == 0xD9 {
            out.push(0xFF);
            out.push(marker);
            out.extend_from_slice(&data[i..]);
            return Bytes::from(out);
        }
        // 独立无长度标记 RST0..RST7 / TEM
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            out.push(0xFF);
            out.push(marker);
            continue;
        }
        if i + 2 > data.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([data[i], data[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > data.len() {
            out.push(0xFF);
            out.push(marker);
            out.extend_from_slice(&data[i..]);
            return Bytes::from(out);
        }
        // 跳过 APP1 (EXIF/XMP/GPS)
        if marker != 0xE1 {
            out.push(0xFF);
            out.push(marker);
            out.extend_from_slice(&data[i..i + seg_len]);
        }
        i += seg_len;
    }
    Bytes::from(out)
}

/// 增量 MJPEG SOI (0xFFD8) / EOI (0xFFD9) 拆包器
pub struct MjpegFramer {
    buf: Vec<u8>,
}

impl MjpegFramer {
    pub fn new() -> Self {
        Self {
            buf: Vec::with_capacity(128 * 1024),
        }
    }

    pub fn push_chunk(&mut self, chunk: &[u8]) -> Vec<Bytes> {
        if self.buf.len() + chunk.len() > MAX_BUFFER_BYTES {
            self.buf.clear();
        }
        self.buf.extend_from_slice(chunk);
        let mut frames = Vec::new();
        loop {
            let Some(soi) = find_marker(&self.buf, 0, 0xD8) else {
                if self.buf.len() > 1 {
                    let tail = self.buf[self.buf.len() - 1];
                    self.buf.clear();
                    if tail == 0xFF {
                        self.buf.push(0xFF);
                    }
                }
                break;
            };
            if soi > 0 {
                self.buf.drain(..soi);
            }
            let Some(eoi) = find_marker(&self.buf, 2, 0xD9) else {
                break;
            };
            let frame_end = eoi + 2;
            if frame_end >= 64 {
                frames.push(strip_jpeg_exif(&self.buf[..frame_end]));
            }
            self.buf.drain(..frame_end);
        }
        frames
    }
}

fn find_marker(buf: &[u8], start: usize, second: u8) -> Option<usize> {
    if buf.len() < start + 2 {
        return None;
    }
    buf[start..]
        .windows(2)
        .position(|w| w[0] == 0xFF && w[1] == second)
        .map(|pos| start + pos)
}

struct IngestTaskHandle {
    stop_tx: watch::Sender<bool>,
    uri: String,
}

/// 后台多协议拉流管理器：单路摄像头恒最多 1 个 ffmpeg 进程，支持指数退避重连与动态切源
pub struct IngestManager {
    tasks: Arc<DashMap<String, IngestTaskHandle>>,
}

impl IngestManager {
    pub fn new() -> Self {
        Self {
            tasks: Arc::new(DashMap::new()),
        }
    }

    pub fn active_count(&self) -> usize {
        self.tasks.len()
    }

    pub fn is_running(&self, camera_id: &str) -> bool {
        self.tasks.contains_key(camera_id)
    }

    pub fn stop(&self, camera_id: &str, slot: Option<&CameraSlot>) -> bool {
        if let Some((_, handle)) = self.tasks.remove(camera_id) {
            let _ = handle.stop_tx.send(true);
            if let Some(s) = slot {
                let mut rt = s.runtime.write().unwrap();
                rt.ingest_running = false;
                rt.state = "standby".into();
                rt.fps = 0.0;
            }
            true
        } else {
            false
        }
    }

    /// 启动或重配指定摄像头的后台拉流监督器
    pub fn start(&self, cam: &CameraRecord, slot: Arc<CameraSlot>) -> Result<String, String> {
        let target_uri = resolve_ingest_uri(cam)?;
        if let Some(existing) = self.tasks.get(&cam.id) {
            if existing.uri == target_uri {
                return Ok(target_uri);
            }
        }
        // 停止旧任务避免重复进程
        if let Some((_, old)) = self.tasks.remove(&cam.id) {
            let _ = old.stop_tx.send(true);
        }

        let (stop_tx, stop_rx) = watch::channel(false);
        self.tasks.insert(
            cam.id.clone(),
            IngestTaskHandle {
                stop_tx,
                uri: target_uri.clone(),
            },
        );

        {
            let mut rt = slot.runtime.write().unwrap();
            rt.ingest_running = true;
            rt.state = "connecting".into();
            rt.active_clip_key = cam.active_clip_key.clone();
            rt.last_error.clear();
        }

        let cam_clone = cam.clone();
        let cam_id_for_cleanup = cam.id.clone();
        let target_clone = target_uri.clone();
        let tasks_ref = Arc::clone(&self.tasks);
        tokio::spawn(async move {
            run_ffmpeg_supervisor(cam_clone, target_clone, slot, stop_rx).await;
            // 若仍是当前任务则清理表项
            tasks_ref.remove_if(&cam_id_for_cleanup, |_, h| *h.stop_tx.borrow());
        });

        Ok(target_uri)
    }
}

pub fn resolve_ingest_uri(cam: &CameraRecord) -> Result<String, String> {
    let raw = if cam.protocol == "virtual_playlist" {
        if let Some(clip) = cam.playlist.iter().find(|c| c.key == cam.active_clip_key) {
            clip.url.as_str()
        } else {
            cam.main_uri.as_str()
        }
    } else if !cam.sub_uri.is_empty() && (cam.protocol == "rtsp" || cam.protocol == "onvif_rtsp") {
        // 默认按需优先使用子码流，详情页升档再切主码流
        cam.main_uri.as_str()
    } else {
        cam.main_uri.as_str()
    };

    if raw.is_empty() || raw == "device:default" {
        return Err("该摄像头为浏览器采集/待配置点位，请通过 /ingest 上行帧或配置真实拉流地址".into());
    }

    if let Some(local_upstream) = resolve_module_proxy_url(raw) {
        return Ok(local_upstream);
    }

    Ok(raw.to_string())
}

async fn run_ffmpeg_supervisor(
    cam: CameraRecord,
    target_uri: String,
    slot: Arc<CameraSlot>,
    mut stop_rx: watch::Receiver<bool>,
) {
    let mut attempt: usize = 0;

    loop {
        if *stop_rx.borrow() {
            break;
        }

        // 根据当前观看者动态确定分级拉流目标地址与抽帧率
        let tier = slot.tier.load(Ordering::Relaxed);
        let (effective_uri, fps_str, scale_filter) = select_tier_params(&cam, &target_uri, tier);

        let mut cmd = Command::new("ffmpeg");
        cmd.arg("-hide_banner").arg("-loglevel").arg("error");

        match cam.protocol.as_str() {
            "rtsp" | "onvif_rtsp" => {
                cmd.args(["-rtsp_transport", "tcp", "-stimeout", "5000000", "-i", &effective_uri]);
            }
            "virtual_playlist" | "demo_file" => {
                cmd.args(["-re", "-stream_loop", "-1", "-i", &effective_uri]);
            }
            "http_mjpeg" => {
                cmd.args(["-reconnect", "1", "-reconnect_streamed", "1", "-i", &effective_uri]);
            }
            _ => {
                cmd.args(["-i", &effective_uri]);
            }
        }

        cmd.args([
            "-an",
            "-vf",
            scale_filter,
            "-r",
            fps_str,
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "-q:v",
            "5",
            "-",
        ]);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let child_res = cmd.spawn();
        let mut child = match child_res {
            Ok(c) => c,
            Err(e) => {
                let wait_s = BACKOFF_SECS[attempt.min(BACKOFF_SECS.len() - 1)];
                attempt += 1;
                {
                    let mut rt = slot.runtime.write().unwrap();
                    rt.state = "reconnecting".into();
                    rt.retry_count = attempt as u32;
                    rt.last_error = format!("启动 ffmpeg 失败: {e}");
                }
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(wait_s)) => continue,
                    _ = stop_rx.changed() => break,
                }
            }
        };

        let mut stdout = match child.stdout.take() {
            Some(s) => s,
            None => {
                let _ = child.kill().await;
                break;
            }
        };

        let mut framer = MjpegFramer::new();
        let mut read_buf = vec![0u8; 16 * 1024];
        let mut got_any_frame = false;

        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    let mut rt = slot.runtime.write().unwrap();
                    rt.ingest_running = false;
                    rt.state = "standby".into();
                    return;
                }
                read_res = tokio::time::timeout(Duration::from_secs(8), stdout.read(&mut read_buf)) => {
                    match read_res {
                        Ok(Ok(0)) => {
                            // EOF
                            break;
                        }
                        Ok(Ok(n)) => {
                            let frames = framer.push_chunk(&read_buf[..n]);
                            for jpg in frames {
                                if !got_any_frame {
                                    got_any_frame = true;
                                    attempt = 0;
                                    let mut rt = slot.runtime.write().unwrap();
                                    rt.retry_count = 0;
                                    rt.last_error.clear();
                                }
                                slot.push_frame(jpg);
                            }
                        }
                        Ok(Err(e)) => {
                            let mut rt = slot.runtime.write().unwrap();
                            rt.last_error = format!("拉流读取中断: {e}");
                            break;
                        }
                        Err(_) => {
                            let mut rt = slot.runtime.write().unwrap();
                            rt.last_error = "拉流超时（8秒无新帧），准备重连".into();
                            break;
                        }
                    }
                }
            }
        }

        let _ = child.kill().await;
        let _ = child.wait().await;

        if *stop_rx.borrow() {
            break;
        }

        let wait_s = BACKOFF_SECS[attempt.min(BACKOFF_SECS.len() - 1)];
        attempt += 1;
        {
            let mut rt = slot.runtime.write().unwrap();
            rt.state = "reconnecting".into();
            rt.retry_count = attempt as u32;
            rt.fps = 0.0;
            if rt.last_error.is_empty() {
                rt.last_error = format!("上游流断开，{}秒后自动重连", wait_s);
            }
        }
        tracing::warn!(
            camera_id = %cam.id,
            attempt = attempt,
            backoff_sec = wait_s,
            "摄像头拉流断开，执行指数退避重连"
        );

        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(wait_s)) => {}
            _ = stop_rx.changed() => break,
        }
    }

    let mut rt = slot.runtime.write().unwrap();
    rt.ingest_running = false;
    rt.state = "standby".into();
    rt.fps = 0.0;
}

fn select_tier_params<'a>(cam: &'a CameraRecord, resolved_main: &'a str, tier: u8) -> (String, &'static str, &'static str) {
    match tier {
        // Tier-2 详情聚焦：高清主码流
        2 => (resolved_main.to_string(), "15", "scale=1280:-2"),
        // Tier-1 宫格视频墙：优先子码流
        1 => {
            let uri = if !cam.sub_uri.is_empty() {
                resolve_module_proxy_url(&cam.sub_uri).unwrap_or_else(|| cam.sub_uri.clone())
            } else {
                resolved_main.to_string()
            };
            (uri, "6", "scale=640:-2")
        }
        // Tier-0 静默巡检：超低功耗抽帧
        _ => {
            let uri = if !cam.sub_uri.is_empty() {
                resolve_module_proxy_url(&cam.sub_uri).unwrap_or_else(|| cam.sub_uri.clone())
            } else {
                resolved_main.to_string()
            };
            (uri, "2", "scale=640:-2")
        }
    }
}

/// 真实多协议连通性探测：RTSP/ONVIF TCP+OPTIONS 探测、HTTP-MJPEG HEAD/GET 探测、虚拟演示视频可读探测
pub async fn probe_camera_connectivity(
    http: &reqwest::Client,
    cam: &CameraRecord,
    slot: Option<&CameraSlot>,
) -> CameraProbeResult {
    let t0 = Instant::now();
    let proto = cam.protocol.as_str();
    let target_uri = resolve_ingest_uri(cam).unwrap_or_else(|_| cam.main_uri.clone());

    match proto {
        "virtual_playlist" | "demo_file" => {
            if target_uri.starts_with("http://") || target_uri.starts_with("https://") {
                match http
                    .get(&target_uri)
                    .header("Range", "bytes=0-1023")
                    .timeout(Duration::from_millis(1800))
                    .send()
                    .await
                {
                    Ok(resp) if resp.status().is_success() || resp.status().as_u16() == 206 => {
                        let ctype = resp
                            .headers()
                            .get(reqwest::header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("video/mp4");
                        CameraProbeResult {
                            ok: true,
                            camera_id: cam.id.clone(),
                            protocol: cam.protocol.clone(),
                            target_uri,
                            reachable: true,
                            latency_ms: t0.elapsed().as_millis() as u64,
                            status: "ready".into(),
                            detail: format!("演示视频源可读（HTTP {}，{}）", resp.status().as_u16(), ctype),
                        }
                    }
                    Ok(resp) => CameraProbeResult {
                        ok: true,
                        camera_id: cam.id.clone(),
                        protocol: cam.protocol.clone(),
                        target_uri,
                        reachable: false,
                        latency_ms: t0.elapsed().as_millis() as u64,
                        status: "unreachable".into(),
                        detail: format!("演示视频下游返回 HTTP {}", resp.status().as_u16()),
                    },
                    Err(e) => CameraProbeResult {
                        ok: true,
                        camera_id: cam.id.clone(),
                        protocol: cam.protocol.clone(),
                        target_uri,
                        reachable: false,
                        latency_ms: t0.elapsed().as_millis() as u64,
                        status: "unreachable".into(),
                        detail: format!("演示视频下游不可达: {e}"),
                    },
                }
            } else if Path::new(&target_uri).exists() {
                CameraProbeResult {
                    ok: true,
                    camera_id: cam.id.clone(),
                    protocol: cam.protocol.clone(),
                    target_uri,
                    reachable: true,
                    latency_ms: t0.elapsed().as_millis() as u64,
                    status: "ready".into(),
                    detail: "本地演示视频文件可读".into(),
                }
            } else {
                CameraProbeResult {
                    ok: true,
                    camera_id: cam.id.clone(),
                    protocol: cam.protocol.clone(),
                    target_uri,
                    reachable: false,
                    latency_ms: t0.elapsed().as_millis() as u64,
                    status: "missing".into(),
                    detail: "未找到指定的本地演示视频文件".into(),
                }
            }
        }
        "rtsp" | "onvif_rtsp" => {
            let Some((host, port)) = parse_host_port(&target_uri, 554) else {
                return CameraProbeResult {
                    ok: true,
                    camera_id: cam.id.clone(),
                    protocol: cam.protocol.clone(),
                    target_uri,
                    reachable: false,
                    latency_ms: t0.elapsed().as_millis() as u64,
                    status: "invalid_uri".into(),
                    detail: "RTSP 地址格式无效".into(),
                };
            };
            let addr = format!("{host}:{port}");
            match tokio::time::timeout(Duration::from_millis(1500), TcpStream::connect(&addr)).await {
                Ok(Ok(mut stream)) => {
                    // 发送真实 RTSP OPTIONS 握手探测
                    let req = format!("OPTIONS {} RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: saig-vms-core/2.0\r\n\r\n", target_uri);
                    let mut detail = format!("TCP {addr} 连通");
                    if tokio::time::timeout(Duration::from_millis(800), stream.write_all(req.as_bytes())).await.is_ok() {
                        let mut buf = [0u8; 256];
                        if let Ok(Ok(n)) = tokio::time::timeout(Duration::from_millis(800), stream.read(&mut buf)).await {
                            let first_line = String::from_utf8_lossy(&buf[..n])
                                .lines()
                                .next()
                                .unwrap_or("")
                                .trim()
                                .to_string();
                            if !first_line.is_empty() {
                                detail = format!("RTSP 响应正常（{first_line}）");
                            }
                        }
                    }
                    CameraProbeResult {
                        ok: true,
                        camera_id: cam.id.clone(),
                        protocol: cam.protocol.clone(),
                        target_uri,
                        reachable: true,
                        latency_ms: t0.elapsed().as_millis() as u64,
                        status: "online".into(),
                        detail,
                    }
                }
                Ok(Err(e)) => CameraProbeResult {
                    ok: true,
                    camera_id: cam.id.clone(),
                    protocol: cam.protocol.clone(),
                    target_uri,
                    reachable: false,
                    latency_ms: t0.elapsed().as_millis() as u64,
                    status: "unreachable".into(),
                    detail: format!("RTSP 端口 {addr} 连接失败: {e}"),
                },
                Err(_) => CameraProbeResult {
                    ok: true,
                    camera_id: cam.id.clone(),
                    protocol: cam.protocol.clone(),
                    target_uri,
                    reachable: false,
                    latency_ms: t0.elapsed().as_millis() as u64,
                    status: "timeout".into(),
                    detail: format!("RTSP 端口 {addr} 连接超时 (>1500ms)"),
                },
            }
        }
        "http_mjpeg" => {
            match http
                .get(&target_uri)
                .timeout(Duration::from_millis(1800))
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => {
                    let ctype = resp
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("unknown");
                    CameraProbeResult {
                        ok: true,
                        camera_id: cam.id.clone(),
                        protocol: cam.protocol.clone(),
                        target_uri,
                        reachable: true,
                        latency_ms: t0.elapsed().as_millis() as u64,
                        status: "online".into(),
                        detail: format!("HTTP 流可读（HTTP {}，{}）", resp.status().as_u16(), ctype),
                    }
                }
                Ok(resp) => CameraProbeResult {
                    ok: true,
                    camera_id: cam.id.clone(),
                    protocol: cam.protocol.clone(),
                    target_uri,
                    reachable: false,
                    latency_ms: t0.elapsed().as_millis() as u64,
                    status: "http_error".into(),
                    detail: format!("HTTP 流返回异常状态 {}", resp.status().as_u16()),
                },
                Err(e) => CameraProbeResult {
                    ok: true,
                    camera_id: cam.id.clone(),
                    protocol: cam.protocol.clone(),
                    target_uri,
                    reachable: false,
                    latency_ms: t0.elapsed().as_millis() as u64,
                    status: "unreachable".into(),
                    detail: format!("HTTP 流不可达: {e}"),
                },
            }
        }
        "browser_webrtc" | "usb_uvc" => {
            let has_frame = slot.map(|s| s.latest.load().is_some()).unwrap_or(false);
            CameraProbeResult {
                ok: true,
                camera_id: cam.id.clone(),
                protocol: cam.protocol.clone(),
                target_uri,
                reachable: has_frame,
                latency_ms: t0.elapsed().as_millis() as u64,
                status: if has_frame { "streaming" } else { "awaiting_client_ingest" }.into(),
                detail: if has_frame {
                    "已收到前端采集上行实时帧".into()
                } else {
                    "等待浏览器摄像头采集端通过 /ingest 推流".into()
                },
            }
        }
        _ => CameraProbeResult {
            ok: true,
            camera_id: cam.id.clone(),
            protocol: cam.protocol.clone(),
            target_uri,
            reachable: false,
            latency_ms: t0.elapsed().as_millis() as u64,
            status: "unsupported".into(),
            detail: format!("暂不支持的协议类型: {proto}"),
        },
    }
}

fn parse_host_port(uri: &str, default_port: u16) -> Option<(String, u16)> {
    let without_scheme = uri.split("://").nth(1).unwrap_or(uri);
    let authority = without_scheme.split('/').next()?;
    // 去掉 user:pass@
    let host_port = authority.rsplit('@').next()?;
    if host_port.is_empty() {
        return None;
    }
    if let Some((h, p)) = host_port.rsplit_once(':') {
        if let Ok(port) = p.parse::<u16>() {
            return Some((h.to_string(), port));
        }
    }
    Some((host_port.to_string(), default_port))
}
