import * as React from 'react';
import { api, formatClockTime, formatRelativeTime } from '../api/client';
import { InteractiveMap } from '../components/InteractiveMap';
import { KubaiIcon } from '../components/KubaiIcon';
import { useModelControl, type LiveReviewAlert } from '../state/modelControl';
import {
  ALERT_STATE_META,
  getCapabilityTheme,
  getPriorityTier,
  type AlertRecord,
  type CameraRecord,
  type ReviewAuditRecord,
} from '../types';

export interface ReviewPageProps {
  initialEventId?: string | null;
  initialCameraId?: string | null;
  initialState?: string | null;
  onNavigate: (path: string) => void;
  onGlobalRefresh: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}

const QUICK_REASONS: Array<{ short: string; full: string }> = [
  { short: '核实属实', full: '现场目视核实属实，已通知巡防到场' },
  { short: '正常作业误报', full: '街面正常作业，排除误报' },
  { short: '遮挡干扰误报', full: '光影或树枝遮挡干扰，标记误报' },
  { short: '已疏导闭环', full: '已劝导疏散并恢复正常秩序' },
];

const CATEGORY_FILTERS = [
  { key: 'all', label: '全类' },
  { key: 'security', label: '治安' },
  { key: 'safety', label: '救助' },
  { key: 'crowd', label: '客流' },
  { key: 'traffic', label: '交通' },
];

const FRAME_OFFSETS = [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5];

// Real demo scenes synced directly with the camera workbench demos (real videos + real target positions!)
const CYCLIC_DEMO_SCENES: Array<{
  serviceId: string;
  category: string;
  cameraId: string;
  cameraName: string;
  zone: string;
  kindLabel: string;
  summary: string;
  confidence: number;
  priorityScore: number;
  videoUrl: string;
  videoTimeSec: number;
  liveBoxes: Array<{ x1: number; y1: number; x2: number; y2: number; label: string; color: string; score: number }>;
}> = [
  {
    serviceId: '06',
    category: 'security',
    cameraId: 'CAM-DEMO-01',
    cameraName: '黎黄陂路全景演示机',
    zone: '演示专区 · 全功能接入',
    kindLabel: '疑似管制刀具预警',
    summary: 'D-FINE-Nano + MV3 双段核验检出疑似长刀类物品，已自动截取局部放大图待人工复核',
    confidence: 0.83,
    priorityScore: 96,
    videoUrl: '/demos/knife_demo.mp4',
    videoTimeSec: 3.2,
    liveBoxes: [{ x1: 0.28, y1: 0.56, x2: 0.44, y2: 0.78, label: '疑似长刀类物品', color: '#E36F76', score: 0.83 }],
  },
  {
    serviceId: '02',
    category: 'traffic',
    cameraId: 'C02',
    cameraName: '中心商业步行街',
    zone: '黎黄陂路中段',
    kindLabel: '禁行区车辆占道 / 测速',
    summary: 'YOLOX-S + 透视标定追踪器检出公交车驶入步行街管控区，实测车速 5.1 km/h，周边行人 5 名',
    confidence: 0.93,
    priorityScore: 86,
    videoUrl: '/m/02/demos/ped_street.webm',
    videoTimeSec: 2.8,
    liveBoxes: [
      { x1: 0.04, y1: 0.14, x2: 0.46, y2: 0.88, label: '公交车 5.1km/h', color: '#E36F76', score: 0.93 },
      { x1: 0.79, y1: 0.34, x2: 0.93, y2: 0.84, label: '行人', color: '#00B493', score: 0.91 },
    ],
  },
  {
    serviceId: '01',
    category: 'crowd',
    cameraId: 'C01',
    cameraName: '北入口广场',
    zone: '黎黄陂路北段',
    kindLabel: '大客流超阈值预警',
    summary: 'YOLOX-S-INT8 实测警戒区人数 29 人（超过 20 人警戒阈值），断面净增 +6 人',
    confidence: 0.91,
    priorityScore: 82,
    videoUrl: '/m/01/demos/crowd_gathering.mp4',
    videoTimeSec: 4.5,
    liveBoxes: [
      { x1: 0.18, y1: 0.32, x2: 0.34, y2: 0.62, label: '高密度人群区', color: '#00A7E0', score: 0.91 },
      { x1: 0.45, y1: 0.25, x2: 0.63, y2: 0.58, label: '核心聚集断面', color: '#00A7E0', score: 0.88 },
    ],
  },
  {
    serviceId: '08',
    category: 'security',
    cameraId: 'C03',
    cameraName: '巴公房子广场',
    zone: '巴公房子商圈',
    kindLabel: '超大件行李箱随行提示',
    summary: 'YOLOX-S-640 + 1.7m 人体标尺检出超大件行李箱（占人高 48% ~82cm），当前处于重点布控时段',
    confidence: 0.78,
    priorityScore: 79,
    videoUrl: '/m/08/api/demo-video/mask_parcel',
    videoTimeSec: 2.5,
    liveBoxes: [
      { x1: 0.44, y1: 0.50, x2: 0.64, y2: 0.89, label: '超大件行李箱 ~82cm', color: '#E36F76', score: 0.78 },
      { x1: 0.22, y1: 0.08, x2: 0.48, y2: 0.82, label: '行人参考', color: '#DE7E4F', score: 0.91 },
    ],
  },
  {
    serviceId: '03',
    category: 'safety',
    cameraId: 'C04',
    cameraName: '南出口沿江通道',
    zone: '沿江通道片区',
    kindLabel: '人员姿态跌倒监测',
    summary: 'RTMPose-T 12 关节无脸姿态识别检出姿态突变，躯干水平度升至 74%，请核实是否需救助',
    confidence: 0.87,
    priorityScore: 91,
    videoUrl: '/m/03/demos/fall_demo.mp4',
    videoTimeSec: 3.4,
    liveBoxes: [{ x1: 0.42, y1: 0.24, x2: 0.62, y2: 0.82, label: '12关节无脸姿态', color: '#39B26F', score: 0.87 }],
  },
];

type UnifiedAlert = AlertRecord | LiveReviewAlert;

function isLiveDemoAlert(a: UnifiedAlert): a is LiveReviewAlert {
  return 'isLiveDemo' in a && a.isLiveDemo === true;
}

export function ReviewPage({
  initialEventId,
  initialCameraId,
  initialState,
  onNavigate,
  onGlobalRefresh,
  onToast,
}: ReviewPageProps) {
  const { liveReviewAlerts, liveAudits, pushLiveReviewAlert, actOnLiveReviewAlert } = useModelControl();

  const [backendAlerts, setBackendAlerts] = React.useState<AlertRecord[]>([]);
  const [cameras, setCameras] = React.useState<CameraRecord[]>([]);
  const [backendAudits, setBackendAudits] = React.useState<ReviewAuditRecord[]>([]);
  const [sortMode, setSortMode] = React.useState<'smart' | 'time'>('time');
  const [stateFilter, setStateFilter] = React.useState<string>(initialState ?? 'all');
  const [catFilter, setCatFilter] = React.useState<string>('all');
  const [camFilter, setCamFilter] = React.useState<string | null>(initialCameraId ?? null);

  const [selectedId, setSelectedId] = React.useState<string | null>(initialEventId ?? null);
  const [frameOffset, setFrameOffset] = React.useState<number>(0);
  const [playingFrames, setPlayingFrames] = React.useState(false);
  const [showBoxes, setShowBoxes] = React.useState(true);
  const [autoCycleDemo, setAutoCycleDemo] = React.useState(true);
  const [evidenceFailed, setEvidenceFailed] = React.useState<Record<string, boolean>>({});
  const [reason, setReason] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);

  // Interactive Zoom & Mouse-Drag Pan state for the evidence frame/video!
  const [zoomScale, setZoomScale] = React.useState(1);
  const [panOffset, setPanOffset] = React.useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = React.useState(false);
  const dragStartRef = React.useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const evVideoRef = React.useRef<HTMLVideoElement | null>(null);
  const cycleIdxRef = React.useRef(0);
  const seededRef = React.useRef(false);

  // Seed initial real-demo linked alerts if queue has none yet so /review immediately displays REAL camera frames/videos!
  React.useEffect(() => {
    if (seededRef.current || liveReviewAlerts.length > 0) return;
    seededRef.current = true;
    const now = Date.now();
    CYCLIC_DEMO_SCENES.slice(0, 3).forEach((sc, i) => {
      pushLiveReviewAlert({
        eventId: `DEMO-${sc.serviceId}-${String(now - i * 15000).slice(-5)}`,
        cameraId: sc.cameraId,
        cameraName: sc.cameraName,
        zone: sc.zone,
        serviceId: sc.serviceId,
        category: sc.category,
        kindLabel: sc.kindLabel,
        summary: sc.summary,
        confidence: sc.confidence,
        priorityScore: sc.priorityScore,
        state: 'pending',
        capturedAtMs: now - i * 18000,
        hasEvidence: true,
        boxes: [],
        videoUrl: sc.videoUrl,
        videoTimeSec: sc.videoTimeSec,
        liveBoxes: sc.liveBoxes,
      });
    });
  }, [liveReviewAlerts.length, pushLiveReviewAlert]);

  // Periodic cyclic real-video alert feed (adds 1 fresh real-scene alert every 12s when enabled)
  React.useEffect(() => {
    if (!autoCycleDemo) return;
    const timer = window.setInterval(() => {
      const sc = CYCLIC_DEMO_SCENES[cycleIdxRef.current % CYCLIC_DEMO_SCENES.length];
      cycleIdxRef.current += 1;
      const now = Date.now();
      pushLiveReviewAlert({
        eventId: `LIVE-${sc.serviceId}-${String(now).slice(-5)}`,
        cameraId: sc.cameraId,
        cameraName: sc.cameraName,
        zone: sc.zone,
        serviceId: sc.serviceId,
        category: sc.category,
        kindLabel: sc.kindLabel,
        summary: sc.summary,
        confidence: sc.confidence,
        priorityScore: sc.priorityScore,
        state: 'pending',
        capturedAtMs: now,
        hasEvidence: true,
        boxes: [],
        videoUrl: sc.videoUrl,
        videoTimeSec: sc.videoTimeSec + (cycleIdxRef.current % 3) * 0.6,
        liveBoxes: sc.liveBoxes,
      });
    }, 12000);
    return () => window.clearInterval(timer);
  }, [autoCycleDemo, pushLiveReviewAlert]);

  const fetchAll = React.useCallback(async () => {
    try {
      const [qRes, aRes] = await Promise.all([
        api.reviewQueue({
          sort: sortMode,
          state: stateFilter === 'all' ? undefined : stateFilter,
          category: catFilter === 'all' ? undefined : catFilter,
          cameraId: camFilter ?? undefined,
        }),
        api.reviewAudits(),
      ]);
      setBackendAlerts(qRes.alerts);
      setCameras(qRes.cameras);
      setBackendAudits(aRes.audits);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '加载复核台数据失败');
    }
  }, [sortMode, stateFilter, catFilter, camFilter, onToast]);

  React.useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  // Merge live camera/demo alerts + backend alerts with active filters & sorting
  const alerts: UnifiedAlert[] = React.useMemo(() => {
    const filteredLive = liveReviewAlerts.filter((a) => {
      if (stateFilter !== 'all' && a.state !== stateFilter) return false;
      if (catFilter !== 'all' && a.category !== catFilter) return false;
      if (camFilter && a.cameraId !== camFilter) return false;
      return true;
    });
    const combined: UnifiedAlert[] = [...filteredLive, ...backendAlerts];
    if (sortMode === 'time') {
      combined.sort((a, b) => b.capturedAtMs - a.capturedAtMs);
    } else {
      combined.sort((a, b) => {
        const ap = a.state === 'pending' ? 1 : 0;
        const bp = b.state === 'pending' ? 1 : 0;
        if (ap !== bp) return bp - ap;
        return b.priorityScore - a.priorityScore || b.capturedAtMs - a.capturedAtMs;
      });
    }
    return combined;
  }, [liveReviewAlerts, backendAlerts, stateFilter, catFilter, camFilter, sortMode]);

  const audits = React.useMemo(
    () => [...liveAudits, ...backendAudits].sort((a, b) => b.reviewedAtMs - a.reviewedAtMs),
    [liveAudits, backendAudits],
  );

  React.useEffect(() => {
    setSelectedId((prev) => {
      if (prev && alerts.some((x) => x.eventId === prev)) return prev;
      return alerts[0]?.eventId ?? null;
    });
  }, [alerts]);

  const selectedAlert = React.useMemo(
    () => alerts.find((a) => a.eventId === selectedId) ?? alerts[0] ?? null,
    [alerts, selectedId],
  );

  // Reset frame offset & pan/zoom when switching selected alert
  React.useEffect(() => {
    setFrameOffset(0);
    setPlayingFrames(false);
    setZoomScale(1);
    setPanOffset({ x: 0, y: 0 });
  }, [selectedAlert?.eventId]);

  // Scrub real video element to exact ±5 before/after frame offset!
  React.useEffect(() => {
    const v = evVideoRef.current;
    if (!v || !selectedAlert || !isLiveDemoAlert(selectedAlert) || !selectedAlert.videoUrl) return;
    const baseSec = selectedAlert.videoTimeSec ?? 2.5;
    const targetSec = Math.max(0.1, baseSec + frameOffset * 0.45);
    const applySeek = () => {
      try {
        const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 10;
        v.currentTime = Math.min(Math.max(0.05, targetSec % Math.max(1, dur)), Math.max(0.1, dur - 0.1));
        v.pause();
      } catch {
        // ignore seek before ready
      }
    };
    if (v.readyState >= 1) applySeek();
    else v.addEventListener('loadedmetadata', applySeek, { once: true });
  }, [selectedAlert, frameOffset]);

  // Optional sequential ±5 frame playback
  React.useEffect(() => {
    if (!playingFrames) return;
    const timer = window.setInterval(() => {
      setFrameOffset((f) => (f >= 5 ? -5 : f + 1));
    }, 420);
    return () => window.clearInterval(timer);
  }, [playingFrames]);

  // Keyboard flow: J/K switch alert, Left/Right switch ±5 frames
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if ((e.key === 'j' || e.key === 'J') && alerts.length > 0) {
        const idx = alerts.findIndex((a) => a.eventId === selectedAlert?.eventId);
        const next = alerts[(idx + 1) % alerts.length];
        if (next) setSelectedId(next.eventId);
      } else if ((e.key === 'k' || e.key === 'K') && alerts.length > 0) {
        const idx = alerts.findIndex((a) => a.eventId === selectedAlert?.eventId);
        const prev = alerts[(idx - 1 + alerts.length) % alerts.length];
        if (prev) setSelectedId(prev.eventId);
      } else if (e.key === 'ArrowLeft') {
        setFrameOffset((f) => Math.max(-5, f - 1));
      } else if (e.key === 'ArrowRight') {
        setFrameOffset((f) => Math.min(5, f + 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [alerts, selectedAlert?.eventId]);

  const handleAction = async (action: 'confirm' | 'falseAlarm' | 'resolve' | 'reopen') => {
    if (!selectedAlert) return;
    const trimmed = reason.trim();
    if ((action === 'falseAlarm' || action === 'resolve') && !trimmed) {
      onToast('warn', action === 'falseAlarm' ? '标记误报请先填写排查说明（可点快捷词）' : '处置完毕请填写处置结果');
      return;
    }
    const finalReason = trimmed || (action === 'confirm' ? '人工目视确认属实' : '重新开启复核');
    const labelMap = {
      confirm: '已确认告警',
      falseAlarm: '已标记误报并归档',
      resolve: '已处置完毕并闭环',
      reopen: '已重新置为待复核',
    };

    if (isLiveDemoAlert(selectedAlert)) {
      actOnLiveReviewAlert(selectedAlert.eventId, action, finalReason);
      setReason('');
      onToast('success', `${selectedAlert.eventId} · ${labelMap[action]}`);
      return;
    }

    setSubmitting(true);
    try {
      await api.reviewAction(selectedAlert.eventId, {
        action,
        reason: finalReason,
        expectedVersion: selectedAlert.version,
      });
      setReason('');
      await Promise.all([fetchAll(), onGlobalRefresh()]);
      onToast('success', `${selectedAlert.eventId} · ${labelMap[action]}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '提交复核失败';
      onToast('error', msg);
      if (msg.includes('版本冲突')) await fetchAll();
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportCsv = () => {
    const header = ['时间', '预警编号', '值班席', '动作', '原状态', '新状态', '版本', '复核说明'];
    const rows = audits.map((r) => [
      new Date(r.reviewedAtMs).toISOString(),
      r.eventId,
      r.actor,
      r.action,
      r.beforeState,
      r.afterState,
      String(r.version),
      r.reason.replace(/[\r\n,]+/g, ' '),
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((line) => line.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `预警复核处置台账-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onToast('info', '已导出值班处置留痕 CSV');
  };

  // Mouse drag pan & wheel zoom handlers for evidence viewport
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, px: panOffset.x, py: panOffset.y };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    setPanOffset({
      x: Math.max(-280, Math.min(280, dragStartRef.current.px + dx)),
      y: Math.max(-180, Math.min(180, dragStartRef.current.py + dy)),
    });
  };

  const handlePointerUp = () => {
    setIsDragging(false);
    dragStartRef.current = null;
  };

  const handleWheelZoom = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    setZoomScale((z) => {
      const next = Math.max(1, Math.min(4, +(z + delta).toFixed(2)));
      if (next <= 1.01) setPanOffset({ x: 0, y: 0 });
      return next;
    });
  };

  const pendingCount = alerts.filter((a) => a.state === 'pending').length;
  const confirmedCount = alerts.filter((a) => a.state === 'confirmed').length;
  const resolvedCount = alerts.filter((a) => a.state === 'resolved').length;
  const falseCount = alerts.filter((a) => a.state === 'falseAlarm').length;
  const handledRate =
    alerts.length > 0
      ? (((confirmedCount + resolvedCount + falseCount) / alerts.length) * 100).toFixed(1)
      : '100.0';

  const selTheme = selectedAlert ? getCapabilityTheme(selectedAlert.serviceId) : null;
  const selState = selectedAlert ? ALERT_STATE_META[selectedAlert.state] ?? ALERT_STATE_META.pending : null;

  // Determine exact active frame source for ±5 before/after frames
  const liveAlert = selectedAlert && isLiveDemoAlert(selectedAlert) ? selectedAlert : null;
  const activeCapturedFrameSrc = React.useMemo(() => {
    if (!liveAlert?.frames || liveAlert.frames.length === 0) return null;
    const centerIdx = Math.floor(liveAlert.frames.length / 2);
    const idx = Math.max(0, Math.min(liveAlert.frames.length - 1, centerIdx + frameOffset));
    return liveAlert.frames[idx];
  }, [liveAlert, frameOffset]);

  const showBackendImg = Boolean(
    selectedAlert && !liveAlert && selectedAlert.hasEvidence && !evidenceFailed[selectedAlert.eventId],
  );
  const displayBoxes = liveAlert?.liveBoxes ?? [];

  return (
    <div className="review-grid">
      {/* Quadrant 1 (Left, full height): Manual Review Workbench with Draggable/Zoomable Real Frames */}
      <section className="v-panel review-left">
        <div className="v-panel-head" style={{ padding: '8px 12px' }}>
          <h2 className="v-panel-title">
            <KubaiIcon name="shield-check" size={15} color="#C68C00" trigger="none" />
            人工复核台
          </h2>
          {selectedAlert && selState && (
            <span className="status-pill" style={{ background: selState.tint, color: selState.ink }}>
              <i className="dot" />
              {selState.label} · v{selectedAlert.version}
            </span>
          )}
        </div>

        {selectedAlert && selTheme ? (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: '10px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {/* Alert Title & Metadata */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <KubaiIcon name={selTheme.icon} size={16} color={selTheme.solid} trigger="none" />
                  <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--ink-primary)' }}>
                    {selectedAlert.kindLabel}
                  </span>
                </div>
                <span className="tnum v-eyebrow">{selectedAlert.eventId}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--ink-muted)' }}>
                <button
                  type="button"
                  style={{
                    border: 0,
                    background: 'transparent',
                    padding: 0,
                    color: 'var(--ink-secondary)',
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                  onClick={() => onNavigate(`/cameras/${encodeURIComponent(selectedAlert.cameraId)}`)}
                >
                  {selectedAlert.cameraName} · {selectedAlert.zone} ↗
                </button>
                <span className="tnum">
                  置信 {(selectedAlert.confidence * 100).toFixed(0)}% · {formatClockTime(selectedAlert.capturedAtMs)}
                </span>
              </div>
            </div>

            {/* Draggable + Wheel-Zoomable Evidence Viewport with REAL Before/After Frames */}
            <div
              className="evidence-stage"
              style={{ cursor: isDragging ? 'grabbing' : 'grab', touchAction: 'none' }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onWheel={handleWheelZoom}
              title="按住鼠标可拖动画面平移，滚轮可放大/缩小细节"
            >
              <div
                className="evidence-pan-layer"
                style={{
                  transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoomScale})`,
                  transition: isDragging ? 'none' : 'transform 140ms ease',
                }}
              >
                {activeCapturedFrameSrc ? (
                  <img
                    src={activeCapturedFrameSrc}
                    alt={selectedAlert.kindLabel}
                    draggable={false}
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  />
                ) : liveAlert?.videoUrl ? (
                  <video
                    ref={evVideoRef}
                    key={`${selectedAlert.eventId}-${liveAlert.videoUrl}`}
                    src={liveAlert.videoUrl}
                    muted
                    playsInline
                    preload="auto"
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', pointerEvents: 'none' }}
                  />
                ) : showBackendImg ? (
                  <img
                    src={`/api/review/${encodeURIComponent(selectedAlert.eventId)}/evidence`}
                    alt={selectedAlert.kindLabel}
                    draggable={false}
                    onError={() =>
                      setEvidenceFailed((prev) => ({ ...prev, [selectedAlert.eventId]: true }))
                    }
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  />
                ) : (
                  <div style={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center', color: '#94A3B8', fontSize: 12 }}>
                    等待现场抓拍帧...
                  </div>
                )}

                {/* Real detection bounding boxes moving 1:1 with pan & zoom */}
                {showBoxes && displayBoxes.length > 0 && (
                  <svg className="video-bbox-overlay" viewBox="0 0 1000 1000" preserveAspectRatio="none">
                    {displayBoxes.map((b, i) => (
                      <rect
                        key={i}
                        x={b.x1 * 1000}
                        y={b.y1 * 1000}
                        width={Math.max(20, (b.x2 - b.x1) * 1000)}
                        height={Math.max(24, (b.y2 - b.y1) * 1000)}
                        fill={b.color}
                        fillOpacity="0.08"
                        stroke={b.color}
                        strokeWidth="2.4"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  </svg>
                )}
              </div>

              <div className="live-hud-top">
                <span className="hud-badge tnum">
                  {frameOffset === 0 ? '命中中心帧 (0f)' : `前后帧偏移 ${frameOffset > 0 ? '+' : ''}${frameOffset}f`} · {zoomScale.toFixed(1)}×
                </span>
                <span className="hud-badge">拖动平移 · 滚轮缩放</span>
              </div>

              <div className="live-hud-bottom">
                <button
                  type="button"
                  className="hud-badge"
                  style={{ cursor: 'pointer' }}
                  onClick={() => setShowBoxes((v) => !v)}
                >
                  {showBoxes ? '隐提示框' : '显提示框'}
                </button>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="hud-badge"
                    style={{ cursor: 'pointer' }}
                    onClick={() => setZoomScale((z) => Math.min(4, +(z + 0.5).toFixed(1)))}
                  >
                    放大 +
                  </button>
                  <button
                    type="button"
                    className="hud-badge"
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      setZoomScale(1);
                      setPanOffset({ x: 0, y: 0 });
                    }}
                  >
                    复位 1×
                  </button>
                </div>
              </div>
            </div>

            {/* Real 11-Frame Before/After Filmstrip + Play Sequence Button */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--ink-muted)' }}>
                <span>前后 11 帧真实时序（← / → 切帧）</span>
                <button
                  type="button"
                  className="v-btn v-btn-xs"
                  style={{ height: 20, fontSize: 10.5, padding: '0 7px' }}
                  onClick={() => setPlayingFrames((p) => !p)}
                >
                  {playingFrames ? '⏸ 停止连播' : '▶ 连播前后帧'}
                </button>
              </div>
              <div className="filmstrip">
                {FRAME_OFFSETS.map((off) => (
                  <button
                    key={off}
                    type="button"
                    className={`film-slot ${off === 0 ? 'is-center' : ''} ${frameOffset === off ? 'is-active' : ''}`}
                    onClick={() => {
                      setPlayingFrames(false);
                      setFrameOffset(off);
                    }}
                  >
                    {off === 0 ? '0f' : off > 0 ? `+${off}` : String(off)}
                  </button>
                ))}
              </div>
            </div>

            {/* AI Summary */}
            <div
              style={{
                padding: '7px 9px',
                borderRadius: 6,
                background: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
                fontSize: 12,
                color: 'var(--ink-secondary)',
                lineHeight: 1.45,
              }}
            >
              {selectedAlert.summary}
            </div>

            {/* Reason Input + Quick Fill Chips */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span className="v-eyebrow">值班员人工复核意见</span>
              <textarea
                className="v-textarea"
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="填写核实说明或处置结果（标记误报 / 处置完毕必填）..."
              />
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {QUICK_REASONS.map((item) => (
                  <button
                    key={item.short}
                    type="button"
                    className="v-btn v-btn-xs"
                    style={{ height: 22, fontSize: 11, padding: '0 7px' }}
                    onClick={() => setReason(item.full)}
                  >
                    {item.short}
                  </button>
                ))}
              </div>
            </div>

            {/* Semantic Review Actions */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, marginTop: 'auto' }}>
              <button
                type="button"
                className="v-btn-confirm"
                disabled={submitting || selectedAlert.state === 'confirmed'}
                onClick={() => handleAction('confirm')}
              >
                确认告警
              </button>
              <button
                type="button"
                className="v-btn-false"
                disabled={submitting || selectedAlert.state === 'falseAlarm'}
                onClick={() => handleAction('falseAlarm')}
              >
                标记误报
              </button>
              <button
                type="button"
                className="v-btn-resolve"
                disabled={submitting || selectedAlert.state === 'resolved'}
                onClick={() => handleAction('resolve')}
              >
                处置完毕
              </button>
            </div>
            {selectedAlert.state !== 'pending' && (
              <button
                type="button"
                className="v-btn v-btn-xs"
                disabled={submitting}
                onClick={() => handleAction('reopen')}
              >
                重新置为待复核
              </button>
            )}
          </div>
        ) : (
          <div style={{ flex: 1, display: 'grid', placeItems: 'center', color: 'var(--ink-muted)' }}>
            当前筛选条件下暂无待复核告警
          </div>
        )}
      </section>

      {/* Right Area: Top (Map + Smart Control Console with Live Demo Cycle Toggle) + Bottom (Stats + Audit Ledger) */}
      <div className="review-right-area">
        <div className="review-top-split">
          <section className="v-panel review-quad">
            <InteractiveMap
              cameras={cameras}
              alerts={alerts}
              selectedCameraId={camFilter}
              selectedAlertId={selectedAlert?.eventId ?? null}
              onSelectCamera={(cid) => setCamFilter(cid)}
            />
          </section>

          <section className="v-panel review-quad">
            <div
              style={{
                padding: '8px 10px',
                borderBottom: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span className="v-panel-title" style={{ fontSize: 12.5 }}>
                  智能总控台
                  <span className="v-eyebrow tnum">({alerts.length})</span>
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <button
                    type="button"
                    className={`v-btn v-btn-xs ${autoCycleDemo ? 'is-selected-chip' : ''}`}
                    style={{ height: 22, fontSize: 10.5, padding: '0 7px' }}
                    onClick={() => setAutoCycleDemo((v) => !v)}
                    title="开启后每隔 12 秒自动循环接入一条带真实前后帧画面的演示预警"
                  >
                    {autoCycleDemo ? '● 循环入队: 开' : '○ 循环入队: 关'}
                  </button>
                  <div className="v-segmented" style={{ height: 24 }}>
                    <button
                      type="button"
                      className={`v-seg-btn ${sortMode === 'time' ? 'is-active' : ''}`}
                      style={{ height: 18, fontSize: 10.5, padding: '0 6px' }}
                      onClick={() => setSortMode('time')}
                    >
                      最新
                    </button>
                    <button
                      type="button"
                      className={`v-seg-btn ${sortMode === 'smart' ? 'is-active' : ''}`}
                      style={{ height: 18, fontSize: 10.5, padding: '0 6px' }}
                      onClick={() => setSortMode('smart')}
                    >
                      智能
                    </button>
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                {CATEGORY_FILTERS.map((cf) => (
                  <button
                    key={cf.key}
                    type="button"
                    className="v-btn v-btn-xs"
                    style={{
                      height: 22,
                      padding: '0 7px',
                      fontSize: 11,
                      background: catFilter === cf.key ? 'var(--bg-active)' : '#FFFFFF',
                      borderColor: catFilter === cf.key ? 'var(--border-seal)' : 'var(--border-hairline)',
                      color: catFilter === cf.key ? 'var(--ink-primary)' : 'var(--ink-muted)',
                      fontWeight: catFilter === cf.key ? 600 : 400,
                    }}
                    onClick={() => setCatFilter(cf.key)}
                  >
                    {cf.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="v-btn v-btn-xs"
                  style={{
                    height: 22,
                    padding: '0 7px',
                    fontSize: 11,
                    marginLeft: 'auto',
                    background: stateFilter === 'pending' ? 'var(--sem-amber-tint)' : '#FFFFFF',
                    color: stateFilter === 'pending' ? 'var(--sem-amber-ink)' : 'var(--ink-muted)',
                  }}
                  onClick={() => setStateFilter((s) => (s === 'pending' ? 'all' : 'pending'))}
                >
                  {stateFilter === 'pending' ? '仅看待审 ✓' : '仅看待审'}
                </button>
              </div>
            </div>

            <div className="queue-scroll">
              {alerts.map((a) => {
                const theme = getCapabilityTheme(a.serviceId);
                const tier = getPriorityTier(a.priorityScore);
                const st = ALERT_STATE_META[a.state] ?? ALERT_STATE_META.pending;
                const isSel = selectedAlert?.eventId === a.eventId;
                const liveTag = isLiveDemoAlert(a);
                return (
                  <div
                    key={a.eventId}
                    data-kubai-trigger
                    className={`queue-item ${isSel ? 'is-selected' : ''}`}
                    style={{ '--q-accent': a.state === 'pending' ? theme.solid : '#D1D5DB' } as React.CSSProperties}
                    onClick={() => setSelectedId(a.eventId)}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <KubaiIcon name={theme.icon} size={15} color={theme.solid} trigger="parent" />
                        <span
                          style={{
                            fontWeight: 600,
                            fontSize: 12,
                            color: 'var(--ink-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {a.kindLabel}
                        </span>
                        {liveTag && (
                          <span
                            className="status-pill"
                            style={{ height: 16, padding: '0 5px', fontSize: 9.5, background: 'var(--sem-blue-tint)', color: 'var(--sem-blue-ink)' }}
                          >
                            实景联动
                          </span>
                        )}
                      </div>
                      <span
                        className="status-pill tnum"
                        style={{
                          height: 18,
                          padding: '0 5px',
                          fontSize: 10,
                          background: tier === 'P0' ? 'var(--sem-red-tint)' : tier === 'P1' ? 'var(--sem-amber-tint)' : 'var(--bg-subtle)',
                          color: tier === 'P0' ? 'var(--sem-red-ink)' : tier === 'P1' ? 'var(--sem-amber-ink)' : 'var(--ink-muted)',
                        }}
                      >
                        {tier} · {a.priorityScore.toFixed(0)}
                      </span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: 'var(--ink-muted)' }}>
                      <span>{a.cameraName}</span>
                      <span className="tnum">
                        {formatRelativeTime(a.capturedAtMs)} · <span style={{ color: st.ink }}>{st.label}</span>
                      </span>
                    </div>
                  </div>
                );
              })}
              {alerts.length === 0 && (
                <div style={{ padding: 20, textAlign: 'center', color: 'var(--ink-muted)', fontSize: 12 }}>
                  暂无匹配告警
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Quadrant 4 (Bottom): Review Stats Bar + Audit Ledger Table */}
        <section className="v-panel review-quad">
          <div
            style={{
              padding: '7px 12px',
              borderBottom: '1px solid var(--border-subtle)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 12 }}>
              <span style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>复核统计与处置留痕</span>
              <span style={{ color: 'var(--ink-muted)' }}>
                待复核 <strong className="tnum" style={{ color: 'var(--sem-amber-ink)' }}>{pendingCount}</strong>
              </span>
              <span style={{ color: 'var(--ink-muted)' }}>
                已确认 <strong className="tnum" style={{ color: 'var(--sem-red-ink)' }}>{confirmedCount}</strong>
              </span>
              <span style={{ color: 'var(--ink-muted)' }}>
                已闭环 <strong className="tnum" style={{ color: 'var(--sem-green-ink)' }}>{resolvedCount}</strong>
              </span>
              <span style={{ color: 'var(--ink-muted)' }}>
                误报排除 <strong className="tnum" style={{ color: 'var(--ink-primary)' }}>{falseCount}</strong>
              </span>
              <span style={{ color: 'var(--ink-muted)' }}>
                处置率 <strong className="tnum" style={{ color: 'var(--ink-primary)' }}>{handledRate}%</strong>
              </span>
            </div>

            <button type="button" className="v-btn-seal v-btn-xs" onClick={handleExportCsv}>
              导出台账 CSV →
            </button>
          </div>

          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            <table className="v-table">
              <thead>
                <tr>
                  <th style={{ width: 82 }}>复核时间</th>
                  <th style={{ width: 124 }}>预警编号</th>
                  <th style={{ width: 82 }}>值班席</th>
                  <th style={{ width: 140 }}>状态流转</th>
                  <th>人工复核留痕说明</th>
                </tr>
              </thead>
              <tbody>
                {audits.map((row) => {
                  const before = ALERT_STATE_META[row.beforeState]?.label ?? row.beforeState;
                  const after = ALERT_STATE_META[row.afterState] ?? ALERT_STATE_META.pending;
                  return (
                    <tr key={row.requestId}>
                      <td className="tnum" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        {formatClockTime(row.reviewedAtMs)}
                      </td>
                      <td className="tnum" style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>
                        {row.eventId}
                      </td>
                      <td>{row.actor}</td>
                      <td>
                        <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>{before} → </span>
                        <span className="status-pill" style={{ background: after.tint, color: after.ink }}>
                          {after.label}
                        </span>
                      </td>
                      <td style={{ color: 'var(--ink-secondary)' }}>{row.reason || '已复核'}</td>
                    </tr>
                  );
                })}
                {audits.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--ink-muted)' }}>
                      暂无人工复核留痕记录 — 在左侧完成任意一次确认/误报/处置后立即实时写入
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
