//! Multi-camera dynamic micro-batcher for high-concurrency GPU inference.
//!
//! Aggregates incoming camera frames per `service_id` inside a configurable
//! time window (default `50 ms`) or batch capacity (default `8` frames),
//! whichever fires first, keeping latency bounded while maximizing GPU/MPS
//! throughput when >16 RTSP streams run concurrently.

use bytes::Bytes;
use dashmap::DashMap;
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};

#[derive(Debug, Clone)]
pub struct BatcherConfig {
    pub max_batch_size: usize,
    pub window_ms: u64,
    pub channel_capacity: usize,
}

impl Default for BatcherConfig {
    fn default() -> Self {
        Self {
            max_batch_size: 8,
            window_ms: 50,
            channel_capacity: 128,
        }
    }
}

#[derive(Debug)]
pub struct FrameJob<R> {
    pub camera_id: String,
    pub frame_jpeg: Bytes,
    pub reply: oneshot::Sender<Result<R, String>>,
}

#[derive(Debug, Clone, Default)]
pub struct BatcherStats {
    pub total_jobs: u64,
    pub total_batches: u64,
}

impl BatcherStats {
    pub fn avg_batch_size(&self) -> f64 {
        if self.total_batches == 0 {
            0.0
        } else {
            self.total_jobs as f64 / self.total_batches as f64
        }
    }
}

/// Lock-free per-service dynamic frame batcher backed by Tokio tasks.
pub struct DynamicFrameBatcher<R: Send + 'static> {
    config: BatcherConfig,
    queues: DashMap<String, mpsc::Sender<FrameJob<R>>>,
    total_jobs: Arc<AtomicU64>,
    total_batches: Arc<AtomicU64>,
}

impl<R: Send + 'static> DynamicFrameBatcher<R> {
    pub fn new(config: BatcherConfig) -> Self {
        Self {
            config,
            queues: DashMap::new(),
            total_jobs: Arc::new(AtomicU64::new(0)),
            total_batches: Arc::new(AtomicU64::new(0)),
        }
    }

    /// Register a batch executor for a downstream AI `service_id` (e.g. `"01"`, `"02"`).
    pub fn register_service<F, Fut>(&self, service_id: impl Into<String>, executor: F)
    where
        F: Fn(String, Vec<(String, Bytes)>) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Vec<Result<R, String>>> + Send + 'static,
    {
        let sid = service_id.into();
        let (tx, mut rx) = mpsc::channel::<FrameJob<R>>(self.config.channel_capacity);
        self.queues.insert(sid.clone(), tx);

        let max_batch = self.config.max_batch_size.max(1);
        let window = Duration::from_millis(self.config.window_ms.max(1));
        let total_jobs = self.total_jobs.clone();
        let total_batches = self.total_batches.clone();
        let exec = Arc::new(executor);

        tokio::spawn(async move {
            while let Some(first) = rx.recv().await {
                let mut batch = Vec::with_capacity(max_batch);
                batch.push(first);

                let deadline = tokio::time::Instant::now() + window;
                while batch.len() < max_batch {
                    match tokio::time::timeout_at(deadline, rx.recv()).await {
                        Ok(Some(job)) => batch.push(job),
                        _ => break,
                    }
                }

                let n = batch.len() as u64;
                total_jobs.fetch_add(n, Ordering::Relaxed);
                total_batches.fetch_add(1, Ordering::Relaxed);

                let mut payloads = Vec::with_capacity(batch.len());
                let mut replies = Vec::with_capacity(batch.len());
                for job in batch {
                    payloads.push((job.camera_id, job.frame_jpeg));
                    replies.push(job.reply);
                }

                let results = (exec)(sid.clone(), payloads).await;
                for (reply, res) in replies.into_iter().zip(results.into_iter()) {
                    let _ = reply.send(res);
                }
            }
        });
    }

    /// Submit one frame into the dynamic batch queue and await its individual result.
    pub async fn submit(
        &self,
        service_id: &str,
        camera_id: impl Into<String>,
        frame_jpeg: Bytes,
    ) -> Result<R, String> {
        let tx = self
            .queues
            .get(service_id)
            .map(|r| r.value().clone())
            .ok_or_else(|| format!("未注册批处理服务: {service_id}"))?;
        let (reply_tx, reply_rx) = oneshot::channel();
        tx.send(FrameJob {
            camera_id: camera_id.into(),
            frame_jpeg,
            reply: reply_tx,
        })
        .await
        .map_err(|_| "批处理队列已关闭".to_string())?;
        reply_rx
            .await
            .map_err(|_| "批处理执行器未返回结果".to_string())?
    }

    pub fn stats(&self) -> BatcherStats {
        BatcherStats {
            total_jobs: self.total_jobs.load(Ordering::Relaxed),
            total_batches: self.total_batches.load(Ordering::Relaxed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn batches_concurrent_frames_within_50ms_window() {
        let batcher = Arc::new(DynamicFrameBatcher::<String>::new(BatcherConfig {
            max_batch_size: 4,
            window_ms: 50,
            channel_capacity: 32,
        }));
        batcher.register_service("01", |_sid, items| async move {
            let sz = items.len();
            items
                .into_iter()
                .map(|(cam, _)| Ok(format!("{cam}:batch={sz}")))
                .collect()
        });

        let mut handles = Vec::new();
        for i in 0..4 {
            let b = batcher.clone();
            handles.push(tokio::spawn(async move {
                b.submit("01", format!("CAM-{i}"), Bytes::from_static(b"jpg"))
                    .await
                    .unwrap()
            }));
        }

        let mut outs = Vec::new();
        for h in handles {
            outs.push(h.await.unwrap());
        }
        assert_eq!(outs.len(), 4);
        assert!(outs.iter().all(|s| s.ends_with("batch=4")));
        let st = batcher.stats();
        assert_eq!(st.total_jobs, 4);
        assert_eq!(st.total_batches, 1);
    }

    #[tokio::test]
    async fn flushes_partial_batch_on_window_timeout() {
        let batcher = DynamicFrameBatcher::<usize>::new(BatcherConfig {
            max_batch_size: 8,
            window_ms: 25,
            channel_capacity: 16,
        });
        batcher.register_service("02", |_sid, items| async move {
            let sz = items.len();
            (0..sz).map(|_| Ok(sz)).collect()
        });

        let r = batcher
            .submit("02", "CAM-SINGLE", Bytes::from_static(b"frame"))
            .await
            .unwrap();
        assert_eq!(r, 1);
        assert_eq!(batcher.stats().total_batches, 1);
    }
}
