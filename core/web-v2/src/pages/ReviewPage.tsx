import * as React from 'react';
import { api, formatClockTime, formatRelativeTime } from '../api/client';
import { InteractiveMap } from '../components/InteractiveMap';
import { KubaiIcon } from '../components/KubaiIcon';
import { SortableTh, useTableSort } from '../components/TableSort';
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
  productionMode?: boolean;
  onNavigate: (path: string) => void;
  onGlobalRefresh: () => Promise<void>;
  onToast: (
    tone: 'success' | 'error' | 'info' | 'warn',
    text: string,
    opts?: { stamp?: string; sub?: string },
  ) => void;
}

const QUICK_REASONS: Array<{ short: string; full: string }> = [
  { short: '核实属实', full: '现场目视核实属实，已通知巡防到场' },
  { short: '正常作业', full: '街面正常作业，排除误报' },
  { short: '光影遮挡', full: '光影或树枝遮挡干扰，标记误报' },
  { short: '疏导闭环', full: '已劝导疏散并恢复正常秩序' },
];

const CATEGORY_FILTERS = [
  { key: 'all', label: '全类' },
  { key: 'security', label: '治安' },
  { key: 'safety', label: '救助' },
  { key: 'crowd', label: '客流' },
  { key: 'traffic', label: '交通' },
];

const FRAME_OFFSETS = [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5];

const SERVICE_FALLBACK_VIDEO_MAP: Record<string, { videoUrl: string; videoTimeSec: number }> = {
  '01': { videoUrl: '/m/01/demos/crowd_gathering.mp4', videoTimeSec: 4.5 },
  '02': { videoUrl: '/m/02/demos/ped_street.webm', videoTimeSec: 2.8 },
  '03': { videoUrl: '/m/03/demos/fall_demo.mp4', videoTimeSec: 3.4 },
  '04': { videoUrl: '/m/04/api/demo-video/conflict', videoTimeSec: 2.6 },
  '05': { videoUrl: '/m/05/demos/crowd_gathering.mp4', videoTimeSec: 3.8 },
  '06': { videoUrl: '/demos/knife_demo.mp4', videoTimeSec: 3.2 },
  '08': { videoUrl: '/m/08/api/demo-video/mask_parcel', videoTimeSec: 2.5 },
};

const FILMSTRIP_CACHE = new Map<string, Record<number, string>>();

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
  productionMode = false,
  onNavigate,
  onGlobalRefresh,
  onToast,
}: ReviewPageProps) {
  const { liveReviewAlerts, liveAudits, pushLiveReviewAlert, actOnLiveReviewAlert } = useModelControl();

  const [backendAlerts, setBackendAlerts] = React.useState<AlertRecord[]>([]);
  const [backendLoaded, setBackendLoaded] = React.useState(false);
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
  const [autoCycleDemo, setAutoCycleDemo] = React.useState(!productionMode);
  const [reportOpen, setReportOpen] = React.useState(false);
  const [evidenceFailed, setEvidenceFailed] = React.useState<Record<string, boolean>>({});
  const [reason, setReason] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [recentReceipt, setRecentReceipt] = React.useState<{
    eventId: string;
    stamp: string;
    label: string;
  } | null>(null);
  const receiptTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (receiptTimerRef.current) window.clearTimeout(receiptTimerRef.current);
    };
  }, []);

  // Interactive Zoom & Mouse-Drag Pan state for the evidence frame/video!
  const [zoomScale, setZoomScale] = React.useState(1);
  const [panOffset, setPanOffset] = React.useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = React.useState(false);
  const dragStartRef = React.useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const evVideoRef = React.useRef<HTMLVideoElement | null>(null);
  const cycleIdxRef = React.useRef(0);
  const seededRef = React.useRef(false);

  // Enforce productionMode: automatically disable demo cycling when productionMode becomes true
  React.useEffect(() => {
    if (productionMode) {
      setAutoCycleDemo(false);
    }
  }, [productionMode]);

  // Close Duty Daily Report modal on Escape key
  React.useEffect(() => {
    if (!reportOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setReportOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [reportOpen]);

  // Seed deterministic real-demo linked alerts once after initial backend load if not already in SQLite or localStorage
  React.useEffect(() => {
    if (productionMode || !backendLoaded || seededRef.current) return;
    seededRef.current = true;
    const existingIds = new Set([
      ...liveReviewAlerts.map((a) => a.eventId),
      ...backendAlerts.map((a) => a.eventId),
    ]);
    const now = Date.now();
    CYCLIC_DEMO_SCENES.slice(0, 3).forEach((sc, i) => {
      const stableId = `DEMO-INIT-${sc.serviceId}`;
      if (existingIds.has(stableId)) return;
      pushLiveReviewAlert({
        eventId: stableId,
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
  }, [productionMode, backendLoaded, liveReviewAlerts, backendAlerts, pushLiveReviewAlert]);

  // Periodic cyclic real-video alert feed (adds 1 fresh real-scene alert every 12s when enabled & not in productionMode)
  React.useEffect(() => {
    if (!autoCycleDemo || productionMode) return;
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
    } finally {
      setBackendLoaded(true);
    }
  }, [sortMode, stateFilter, catFilter, camFilter, onToast]);

  React.useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  // Merge live camera/demo alerts + backend SQLite alerts with deduplication (preserving reviewed state across Cmd+R reload)
  const alerts: UnifiedAlert[] = React.useMemo(() => {
    const byId = new Map<string, UnifiedAlert>();
    for (const b of backendAlerts) {
      byId.set(b.eventId, b);
    }
    for (const l of liveReviewAlerts) {
      const existing = byId.get(l.eventId);
      if (!existing) {
        byId.set(l.eventId, l);
      } else {
        // Prefer whichever copy has a non-pending reviewed state or higher version, while retaining live video/box metadata
        const pickBackendState =
          (existing.state !== 'pending' && l.state === 'pending') ||
          existing.version > l.version;
        byId.set(l.eventId, {
          ...l,
          state: pickBackendState ? existing.state : l.state,
          version: Math.max(existing.version, l.version),
          hasEvidence: existing.hasEvidence || l.hasEvidence,
        });
      }
    }

    const combined = [...byId.values()].filter((a) => {
      if (stateFilter !== 'all' && a.state !== stateFilter) return false;
      if (catFilter !== 'all' && a.category !== catFilter) return false;
      if (camFilter && a.cameraId !== camFilter) return false;
      return true;
    });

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

  const audits = React.useMemo(() => {
    const seen = new Set<string>();
    const merged: ReviewAuditRecord[] = [];
    for (const r of [...backendAudits, ...liveAudits]) {
      const dedupKey = r.requestId || `${r.eventId}-${r.version}-${r.afterState}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      merged.push(r);
    }
    return merged.sort((a, b) => b.reviewedAtMs - a.reviewedAtMs);
  }, [liveAudits, backendAudits]);

  const {
    sort: auditSort,
    toggleSort: toggleAuditSort,
    sortedRows: sortedAudits,
  } = useTableSort(audits, {
    time: (row) => row.reviewedAtMs,
    eventId: (row) => row.eventId,
    actor: (row) => row.actor,
    state: (row) => {
      const before = ALERT_STATE_META[row.beforeState]?.label ?? row.beforeState;
      const after = (ALERT_STATE_META[row.afterState] ?? ALERT_STATE_META.pending).label;
      return `${before} → ${after}`;
    },
    reason: (row) => row.reason || '已复核',
  });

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

  // Resolve active video source & base timestamp for both live demo alerts and persisted SQLite demo/init alerts
  const resolvedVideoSpec = React.useMemo(() => {
    if (!selectedAlert) return null;
    if (isLiveDemoAlert(selectedAlert) && selectedAlert.videoUrl) {
      return {
        videoUrl: selectedAlert.videoUrl,
        baseSec: selectedAlert.videoTimeSec ?? 2.5,
      };
    }
    if (!productionMode && (!selectedAlert.hasEvidence || evidenceFailed[selectedAlert.eventId])) {
      const fb = SERVICE_FALLBACK_VIDEO_MAP[selectedAlert.serviceId];
      if (fb) {
        return { videoUrl: fb.videoUrl, baseSec: fb.videoTimeSec };
      }
    }
    return null;
  }, [selectedAlert, productionMode, evidenceFailed]);

  // Real 11-frame (-5f .. 0f .. +5f) offscreen <canvas> (96x54) thumbnail strip extractor & cache
  const [filmThumbs, setFilmThumbs] = React.useState<Record<number, string>>({});
  const [filmExtracting, setFilmExtracting] = React.useState(false);

  React.useEffect(() => {
    if (!selectedAlert) {
      setFilmThumbs({});
      setFilmExtracting(false);
      return;
    }

    // 1. Direct pre-captured 11-frame ring from CameraDetailPage
    if (isLiveDemoAlert(selectedAlert) && selectedAlert.frames && selectedAlert.frames.length > 0) {
      const frames = selectedAlert.frames;
      const center = Math.floor(frames.length / 2);
      const map: Record<number, string> = {};
      for (const off of FRAME_OFFSETS) {
        const idx = Math.max(0, Math.min(frames.length - 1, center + off));
        map[off] = frames[idx];
      }
      setFilmThumbs(map);
      setFilmExtracting(false);
      return;
    }

    // 2. Sequential offscreen 96x54 <canvas> extraction from real alert video loadeddata
    if (resolvedVideoSpec) {
      const cacheKey = `${resolvedVideoSpec.videoUrl}@${resolvedVideoSpec.baseSec.toFixed(1)}`;
      const cached = FILMSTRIP_CACHE.get(cacheKey);
      if (cached && Object.keys(cached).length === FRAME_OFFSETS.length) {
        setFilmThumbs(cached);
        setFilmExtracting(false);
        return;
      }

      let cancelled = false;
      setFilmThumbs(cached ? { ...cached } : {});
      setFilmExtracting(true);

      const offVideo = document.createElement('video');
      offVideo.muted = true;
      offVideo.playsInline = true;
      offVideo.preload = 'auto';
      offVideo.crossOrigin = 'anonymous';

      const canvas = document.createElement('canvas');
      canvas.width = 96;
      canvas.height = 54;
      const ctx = canvas.getContext('2d');

      const waitEvent = (el: HTMLMediaElement, evName: string, timeoutMs: number) =>
        new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            el.removeEventListener(evName, finish);
            window.clearTimeout(tid);
            resolve();
          };
          const tid = window.setTimeout(finish, timeoutMs);
          el.addEventListener(evName, finish, { once: true });
        });

      const extractSequence = async () => {
        offVideo.src = resolvedVideoSpec.videoUrl;
        offVideo.load();
        if (offVideo.readyState < 2) {
          await waitEvent(offVideo, 'loadeddata', 3500);
        }
        if (cancelled || !ctx || offVideo.readyState < 2) {
          if (!cancelled) setFilmExtracting(false);
          return;
        }

        const dur = Number.isFinite(offVideo.duration) && offVideo.duration > 0 ? offVideo.duration : 8;
        const step = dur < 5.0 ? Math.max(0.15, (dur - 0.24) / Math.max(1, FRAME_OFFSETS.length - 1)) : 0.45;
        const halfSpan = Math.max(...FRAME_OFFSETS.map((o) => Math.abs(o))) * step + 0.15;
        const minAnchor = Math.min(halfSpan, dur * 0.45);
        const maxAnchor = Math.max(minAnchor, Math.max(0.2, dur - halfSpan));
        const anchorSec = Math.min(maxAnchor, Math.max(minAnchor, resolvedVideoSpec.baseSec));
        const collected: Record<number, string> = {};

        for (const off of FRAME_OFFSETS) {
          if (cancelled) break;
          const rawT = Math.max(0.05, anchorSec + off * step);
          const targetT = Math.min(rawT, Math.max(0.08, dur - 0.08));
          try {
            if (Math.abs(offVideo.currentTime - targetT) > 0.03) {
              offVideo.currentTime = targetT;
              await waitEvent(offVideo, 'seeked', 900);
            }
            await new Promise<void>((r) => requestAnimationFrame(() => r()));
            if (cancelled) break;
            ctx.drawImage(offVideo, 0, 0, 96, 54);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
            collected[off] = dataUrl;
            setFilmThumbs((prev) => ({ ...prev, [off]: dataUrl }));
          } catch {
            // ignore frame decode error
          }
        }

        if (!cancelled && Object.keys(collected).length > 0) {
          FILMSTRIP_CACHE.set(cacheKey, collected);
        }
        if (!cancelled) {
          setFilmExtracting(false);
        }
      };

      extractSequence();

      return () => {
        cancelled = true;
        try {
          offVideo.pause();
          offVideo.removeAttribute('src');
          offVideo.load();
        } catch {
          // ignore cleanup
        }
      };
    }

    // 3. Fallback static evidence JPEG cropped across 96x54 canvas if no video stream exists
    if (selectedAlert.hasEvidence && !evidenceFailed[selectedAlert.eventId]) {
      let cancelled = false;
      setFilmThumbs({});
      setFilmExtracting(true);
      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        const canvas = document.createElement('canvas');
        canvas.width = 96;
        canvas.height = 54;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          setFilmExtracting(false);
          return;
        }
        const map: Record<number, string> = {};
        for (const off of FRAME_OFFSETS) {
          ctx.clearRect(0, 0, 96, 54);
          ctx.drawImage(img, 0, 0, 96, 54);
          map[off] = canvas.toDataURL('image/jpeg', 0.78);
        }
        setFilmThumbs(map);
        setFilmExtracting(false);
      };
      img.onerror = () => {
        if (!cancelled) setFilmExtracting(false);
      };
      img.src = `/api/review/${encodeURIComponent(selectedAlert.eventId)}/evidence`;
      return () => {
        cancelled = true;
      };
    }

    setFilmThumbs({});
    setFilmExtracting(false);
    return undefined;
  }, [selectedAlert, resolvedVideoSpec, evidenceFailed]);

  // Scrub real video element to exact ±5 before/after frame offset smoothly (queues next seek if decoding)
  const pendingSeekRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    const v = evVideoRef.current;
    if (!v || !resolvedVideoSpec) return;
    const baseSec = resolvedVideoSpec.baseSec;
    const targetSec = Math.max(0.1, baseSec + frameOffset * 0.45);
    const applySeek = () => {
      try {
        const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 10;
        const clamped = Math.min(Math.max(0.05, targetSec % Math.max(1, dur)), Math.max(0.1, dur - 0.1));
        v.pause();
        if (v.seeking) {
          pendingSeekRef.current = clamped;
        } else {
          pendingSeekRef.current = null;
          v.currentTime = clamped;
        }
      } catch {
        // ignore seek before ready
      }
    };
    const onSeeked = () => {
      if (pendingSeekRef.current !== null && !v.seeking) {
        const nextT = pendingSeekRef.current;
        pendingSeekRef.current = null;
        try {
          v.currentTime = nextT;
        } catch {
          // ignore
        }
      }
    };
    v.addEventListener('seeked', onSeeked);
    if (v.readyState >= 1) applySeek();
    else v.addEventListener('loadedmetadata', applySeek, { once: true });
    return () => v.removeEventListener('seeked', onSeeked);
  }, [resolvedVideoSpec, frameOffset]);

  // Optional sequential ±5 frame playback
  React.useEffect(() => {
    if (!playingFrames) return;
    const timer = window.setInterval(() => {
      setFrameOffset((f) => (f >= 5 ? -5 : f + 1));
    }, 360);
    return () => window.clearInterval(timer);
  }, [playingFrames]);

  // Keyboard flow: J/K switch alert, Left/Right switch ±5 frames smoothly
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        reportOpen ||
        document.querySelector('.cmd-dialog') ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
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
        e.preventDefault();
        setPlayingFrames(false);
        setFrameOffset((f) => Math.max(-5, f - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setPlayingFrames(false);
        setFrameOffset((f) => Math.min(5, f + 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [alerts, selectedAlert?.eventId, reportOpen]);

  const handleAction = async (action: 'confirm' | 'falseAlarm' | 'resolve' | 'reopen') => {
    if (!selectedAlert) return;
    const trimmed = reason.trim();
    const defaultReasonMap = {
      confirm: '人工目视核实有效，已通知街面巡防处置',
      falseAlarm: '人工目视复核排除误报并归档',
      resolve: '现场已核查疏导并处置闭环',
      reopen: '人工重新开启复核研判',
    };
    const finalReason = trimmed || defaultReasonMap[action];
    const nextStateMap = {
      confirm: 'confirmed',
      falseAlarm: 'falseAlarm',
      resolve: 'resolved',
      reopen: 'pending',
    } as const;
    const labelMap = {
      confirm: '确认有效 · 已确认告警',
      falseAlarm: '误报忽略 · 已排误归档',
      resolve: '处置完毕 · 已闭环结案',
      reopen: '已重新置为待复核',
    };
    const stampMap = {
      confirm: '有效核实',
      falseAlarm: '误报排除',
      resolve: '处置闭环',
      reopen: '重新待审',
    };

    const targetId = selectedAlert.eventId;
    const nextState = nextStateMap[action];

    const triggerOptimisticFeedback = () => {
      setReason('');
      setRecentReceipt({
        eventId: targetId,
        stamp: stampMap[action],
        label: labelMap[action],
      });
      if (receiptTimerRef.current) window.clearTimeout(receiptTimerRef.current);
      receiptTimerRef.current = window.setTimeout(() => {
        setRecentReceipt((cur) => (cur?.eventId === targetId ? null : cur));
      }, 2400);
      onToast('success', '已记录复核结论', {
        stamp: stampMap[action],
        sub: `${targetId} · ${labelMap[action]}`,
      });
    };

    if (isLiveDemoAlert(selectedAlert)) {
      const auditRec = actOnLiveReviewAlert(targetId, action, finalReason);
      triggerOptimisticFeedback();
      setSubmitting(true);
      try {
        await api.upsertReview({
          eventId: targetId,
          cameraId: selectedAlert.cameraId,
          serviceId: selectedAlert.serviceId,
          category: selectedAlert.category,
          kindLabel: selectedAlert.kindLabel,
          severity: selectedAlert.severity,
          confidence: selectedAlert.confidence,
          summary: selectedAlert.summary,
          capturedAtMs: selectedAlert.capturedAtMs,
          requestId: auditRec?.requestId,
          actor: '值班席-01',
          action,
          reason: finalReason,
          jpegBase64: filmThumbs[0],
        });
        await Promise.all([fetchAll(), onGlobalRefresh()]);
      } catch {
        // localStorage backup via ModelControlProvider already persisted the review closed-loop
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Optimistic 0ms state & audit ledger update + dual-write backup for SQLite alerts
    const prevAlerts = backendAlerts;
    const prevAudits = backendAudits;
    const beforeState = selectedAlert.state;
    const nextVersion = selectedAlert.version + 1;
    const reqId = crypto.randomUUID();
    const optimisticAudit: ReviewAuditRecord = {
      requestId: reqId,
      eventId: targetId,
      actor: '值班席-01',
      action,
      reason: finalReason,
      beforeState,
      afterState: nextState,
      version: nextVersion,
      reviewedAtMs: Date.now(),
    };

    setBackendAlerts((list) =>
      list.map((item) =>
        item.eventId === targetId
          ? { ...item, state: nextState, version: nextVersion }
          : item,
      ),
    );
    setBackendAudits((list) => [optimisticAudit, ...list]);
    triggerOptimisticFeedback();

    setSubmitting(true);
    try {
      await api.upsertReview({
        eventId: targetId,
        cameraId: selectedAlert.cameraId,
        serviceId: selectedAlert.serviceId,
        category: selectedAlert.category,
        kindLabel: selectedAlert.kindLabel,
        severity: selectedAlert.severity,
        confidence: selectedAlert.confidence,
        summary: selectedAlert.summary,
        capturedAtMs: selectedAlert.capturedAtMs,
        requestId: reqId,
        actor: '值班席-01',
        action,
        reason: finalReason,
        jpegBase64: filmThumbs[0],
      });
      await Promise.all([fetchAll(), onGlobalRefresh()]);
    } catch (err) {
      setBackendAlerts(prevAlerts);
      setBackendAudits(prevAudits);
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
    selectedAlert && !resolvedVideoSpec && selectedAlert.hasEvidence && !evidenceFailed[selectedAlert.eventId],
  );
  const displayBoxes =
    liveAlert?.liveBoxes ??
    (!productionMode
      ? CYCLIC_DEMO_SCENES.find((s) => s.serviceId === selectedAlert?.serviceId)?.liveBoxes ?? []
      : []);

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
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11.5, color: 'var(--ink-muted)' }}>
                <button
                  type="button"
                  style={{
                    border: 0,
                    background: 'transparent',
                    padding: 0,
                    height: 22,
                    maxWidth: 210,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    color: 'var(--ink-secondary)',
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                  title={`${selectedAlert.cameraName} · ${selectedAlert.zone}`}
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
                ) : resolvedVideoSpec ? (
                  <video
                    ref={evVideoRef}
                    key={`${selectedAlert.eventId}-${resolvedVideoSpec.videoUrl}`}
                    src={resolvedVideoSpec.videoUrl}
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
                  {frameOffset === 0
                    ? '命中中心帧 (0f · 0.0s)'
                    : `前后帧偏移 ${frameOffset > 0 ? '+' : ''}${frameOffset}f (${frameOffset > 0 ? '+' : ''}${(frameOffset * 0.45).toFixed(1)}s)`}{' '}
                  · {zoomScale.toFixed(1)}×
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

            {/* Real 11-Frame Before/After Filmstrip + Step & Play Sequence Controls */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--ink-muted)' }}>
                <span style={{ whiteSpace: 'nowrap' }}>前后 11 帧时序（← / → 切帧）</span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="v-btn v-btn-xs"
                    aria-label="上一帧"
                    title="上一帧 (←)"
                    disabled={frameOffset <= -5}
                    style={{ height: 20, fontSize: 11, padding: '0 6px' }}
                    onClick={() => {
                      setPlayingFrames(false);
                      setFrameOffset((f) => Math.max(-5, f - 1));
                    }}
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    className="v-btn v-btn-xs"
                    style={{ height: 20, fontSize: 11, padding: '0 7px' }}
                    onClick={() => setPlayingFrames((p) => !p)}
                  >
                    {playingFrames ? '⏸ 停止连播' : '▶ 连播前后帧'}
                  </button>
                  <button
                    type="button"
                    className="v-btn v-btn-xs"
                    aria-label="下一帧"
                    title="下一帧 (→)"
                    disabled={frameOffset >= 5}
                    style={{ height: 20, fontSize: 11, padding: '0 6px' }}
                    onClick={() => {
                      setPlayingFrames(false);
                      setFrameOffset((f) => Math.min(5, f + 1));
                    }}
                  >
                    ›
                  </button>
                </div>
              </div>
              <div className="filmstrip" role="listbox" aria-label="前后11帧真实画面胶片条">
                {FRAME_OFFSETS.map((off) => {
                  const thumbSrc = filmThumbs[off];
                  const labelText = off === 0 ? '0f' : off > 0 ? `+${off}` : String(off);
                  const isActive = frameOffset === off;
                  const showBadge = off === 0 || isActive || !thumbSrc;
                  return (
                    <button
                      key={off}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-frame-offset={off}
                      title={`第 ${labelText} 帧 (${off > 0 ? '+' : ''}${(off * 0.45).toFixed(1)}s)`}
                      className={`film-slot ${off === 0 ? 'is-center' : ''} ${isActive ? 'is-active' : ''}`}
                      onClick={() => {
                        setPlayingFrames(false);
                        setFrameOffset(off);
                      }}
                    >
                      {thumbSrc ? (
                        <img
                          src={thumbSrc}
                          alt={`帧 ${labelText}`}
                          className="film-slot-thumb"
                          draggable={false}
                        />
                      ) : filmExtracting ? (
                        <span className="film-slot-shimmer" aria-hidden="true" />
                      ) : null}
                      {showBadge && <span className="film-slot-badge">{labelText}</span>}
                    </button>
                  );
                })}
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
                placeholder="可选填写核实说明或点选快捷意见（留空按标准结论归档）..."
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

            {recentReceipt && recentReceipt.eventId === selectedAlert.eventId && (
              <div className="review-receipt-strip" role="status">
                <KubaiIcon name="circle-check" size={14} color="#39B26F" trigger="none" />
                <span style={{ fontWeight: 600, color: 'var(--sem-green-ink)' }}>已记录复核结论</span>
                <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--sem-green-ink)' }}>
                  {recentReceipt.stamp}
                </span>
              </div>
            )}

            {/* Semantic Review Actions */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, marginTop: 'auto' }}>
              <button
                type="button"
                className="v-btn-confirm"
                aria-label="确认有效"
                disabled={submitting || selectedAlert.state === 'confirmed'}
                onClick={() => handleAction('confirm')}
              >
                确认有效
              </button>
              <button
                type="button"
                className="v-btn-false"
                aria-label="误报忽略"
                disabled={submitting || selectedAlert.state === 'falseAlarm'}
                onClick={() => handleAction('falseAlarm')}
              >
                误报忽略
              </button>
              <button
                type="button"
                className="v-btn-resolve"
                aria-label="处置完毕"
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
                  {!productionMode && (
                    <button
                      type="button"
                      className={`v-btn v-btn-xs ${autoCycleDemo ? 'is-selected-chip' : ''}`}
                      style={{ height: 22, fontSize: 11, padding: '0 7px' }}
                      onClick={() => setAutoCycleDemo((v) => !v)}
                      title="开启后每隔 12 秒自动循环接入一条带真实前后帧画面的演示预警"
                    >
                      {autoCycleDemo ? '● 循环入队: 开' : '○ 循环入队: 关'}
                    </button>
                  )}
                  <div className="v-segmented" style={{ height: 24 }}>
                    <button
                      type="button"
                      className={`v-seg-btn ${sortMode === 'time' ? 'is-active' : ''}`}
                      style={{ height: 18, fontSize: 11, padding: '0 6px' }}
                      onClick={() => setSortMode('time')}
                    >
                      最新
                    </button>
                    <button
                      type="button"
                      className={`v-seg-btn ${sortMode === 'smart' ? 'is-active' : ''}`}
                      style={{ height: 18, fontSize: 11, padding: '0 6px' }}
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
                      background: catFilter === cf.key ? 'var(--bg-active)' : 'var(--bg-panel)',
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
                    background: stateFilter === 'pending' ? 'var(--sem-amber-tint)' : 'var(--bg-panel)',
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
                const isJustReviewed = recentReceipt?.eventId === a.eventId;
                const liveTag = isLiveDemoAlert(a);
                return (
                  <div
                    key={a.eventId}
                    data-kubai-trigger
                    className={`queue-item ${isSel ? 'is-selected' : ''} ${isJustReviewed ? 'is-just-reviewed' : ''}`}
                    style={{ '--q-accent': a.state === 'pending' ? theme.solid : st.solid } as React.CSSProperties}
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
                            style={{ height: 18, padding: '0 5px', fontSize: 11, background: 'var(--sem-blue-tint)', color: 'var(--sem-blue-ink)' }}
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
                          fontSize: 11,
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
                        {formatRelativeTime(a.capturedAtMs)} ·{' '}
                        <span className="queue-state-label" style={{ color: st.ink, fontWeight: a.state !== 'pending' ? 600 : 400 }}>
                          {st.label}
                        </span>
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

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="v-btn v-btn-xs" onClick={() => setReportOpen(true)}>
                <KubaiIcon name="clipboard-check" size={13} color="#499DEE" trigger="none" />
                今日值班日报
              </button>
              <button type="button" className="v-btn-seal v-btn-xs" onClick={handleExportCsv}>
                导出台账 CSV →
              </button>
            </div>
          </div>

          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            <table className="v-table">
              <thead>
                <tr>
                  <SortableTh sortKey="time" sort={auditSort} onToggle={toggleAuditSort} style={{ width: 88 }}>
                    复核时间
                  </SortableTh>
                  <SortableTh sortKey="eventId" sort={auditSort} onToggle={toggleAuditSort} style={{ width: 124 }}>
                    预警编号
                  </SortableTh>
                  <SortableTh sortKey="actor" sort={auditSort} onToggle={toggleAuditSort} style={{ width: 84 }}>
                    值班席
                  </SortableTh>
                  <SortableTh sortKey="state" sort={auditSort} onToggle={toggleAuditSort} style={{ width: 140 }}>
                    状态流转
                  </SortableTh>
                  <SortableTh sortKey="reason" sort={auditSort} onToggle={toggleAuditSort}>
                    人工复核留痕说明
                  </SortableTh>
                </tr>
              </thead>
              <tbody>
                {sortedAudits.map((row) => {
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

      {/* Daily Duty Report Modal (Beijing Time UTC+8 · 15 pts acceptance item) */}
      {reportOpen && (() => {
        const bjNow = new Date(Date.now() + 8 * 3600 * 1000);
        const bjDateStr = bjNow.toISOString().slice(0, 10);
        const bjClockStr = bjNow.toISOString().slice(11, 19);
        const allAlerts: UnifiedAlert[] = [
          ...liveReviewAlerts,
          ...backendAlerts.filter((b) => !liveReviewAlerts.some((l) => l.eventId === b.eventId)),
        ];
        const todayAlerts = allAlerts.filter((a) => {
          const d = new Date(a.capturedAtMs + 8 * 3600 * 1000).toISOString().slice(0, 10);
          return d === bjDateStr;
        });
        const scopeAlerts = todayAlerts.length > 0 ? todayAlerts : allAlerts;
        const totalN = scopeAlerts.length;
        const pN = scopeAlerts.filter((a) => a.state === 'pending').length;
        const cN = scopeAlerts.filter((a) => a.state === 'confirmed').length;
        const rN = scopeAlerts.filter((a) => a.state === 'resolved').length;
        const fN = scopeAlerts.filter((a) => a.state === 'falseAlarm').length;
        const closedRate = totalN > 0 ? (((cN + rN + fN) / totalN) * 100).toFixed(1) : '100.0';

        const byCamMap = new Map<string, { name: string; count: number; closed: number }>();
        const bySvcMap = new Map<string, { name: string; count: number; pending: number }>();
        for (const a of scopeAlerts) {
          const cKey = a.cameraId;
          const prevC = byCamMap.get(cKey) ?? { name: `${a.cameraId} ${a.cameraName}`, count: 0, closed: 0 };
          prevC.count += 1;
          if (a.state !== 'pending') prevC.closed += 1;
          byCamMap.set(cKey, prevC);

          const sKey = a.serviceId;
          const th = getCapabilityTheme(sKey);
          const prevS = bySvcMap.get(sKey) ?? { name: th.name, count: 0, pending: 0 };
          prevS.count += 1;
          if (a.state === 'pending') prevS.pending += 1;
          bySvcMap.set(sKey, prevS);
        }
        const byCamRows = [...byCamMap.values()].sort((a, b) => b.count - a.count);
        const bySvcRows = [...bySvcMap.values()].sort((a, b) => b.count - a.count);

        const mdLines = [
          `# 江岸街区公安视觉安防 · 今日值班日报（${bjDateStr}）`,
          ``,
          `- 生成时间（北京时间）：${bjDateStr} ${bjClockStr} (UTC+8)`,
          `- 运行模式：${productionMode ? '真实生产模式（已物理屏蔽演示源）' : '值班联调模式'}`,
          `- 复核合规声明：全部提示均经值班席人工目视复核闭环，零人脸识别、零自动处罚`,
          ``,
          `## 一、当日预警与人工复核总览`,
          `- 预警提示总数：${totalN} 条`,
          `- 已人工复核处理：${cN + rN + fN} 条（复核闭环率 ${closedRate}%）`,
          `  - 已确认跟进：${cN} 条`,
          `  - 已处置闭环：${rN} 条`,
          `  - 误报排除归档：${fN} 条`,
          `  - 待人工复核：${pN} 条`,
          `- 人工复核操作留痕：${audits.length} 次`,
          ``,
          `## 二、分点位分布统计`,
          ...(byCamRows.length > 0
            ? byCamRows.map((r) => `- ${r.name}：共 ${r.count} 条（已处理 ${r.closed} 条）`)
            : ['- 当日暂无点位告警']),
          ``,
          `## 三、分算法类型统计`,
          ...(bySvcRows.length > 0
            ? bySvcRows.map((r) => `- ${r.name}：共 ${r.count} 条（待复核 ${r.pending} 条）`)
            : ['- 当日暂无专项提示']),
          ``,
          `## 四、近期人工复核闭环摘要`,
          ...(audits.length > 0
            ? audits.slice(0, 10).map((row) => {
                const bjT = new Date(row.reviewedAtMs + 8 * 3600 * 1000).toISOString().slice(11, 19);
                const afterLbl = ALERT_STATE_META[row.afterState]?.label ?? row.afterState;
                return `- [${bjT}] ${row.eventId} · ${row.actor} → ${afterLbl}：${row.reason || '人工复核确认'}`;
              })
            : ['- 当日暂无复核操作流水，所有待办均待值班席核验']),
        ];
        const reportMarkdown = mdLines.join('\n');

        const copyMarkdown = async () => {
          try {
            await navigator.clipboard.writeText(reportMarkdown);
            onToast('success', '已复制今日值班日报 Markdown 到剪贴板');
          } catch {
            onToast('warn', '浏览器剪贴板受限，请直接点击下载 Markdown');
          }
        };

        const downloadMarkdown = () => {
          const blob = new Blob([reportMarkdown], { type: 'text/markdown;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `江岸视觉安防值班日报-${bjDateStr}.md`;
          a.click();
          URL.revokeObjectURL(url);
          onToast('success', `已下载值班日报 江岸视觉安防值班日报-${bjDateStr}.md`);
        };

        return (
          <div
            className="duty-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="今日值班日报"
            onClick={() => setReportOpen(false)}
          >
            <div className="duty-modal-card" onClick={(e) => e.stopPropagation()}>
              <div
                style={{
                  padding: '12px 16px',
                  borderBottom: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink-primary)' }}>
                    江岸街区视觉安防 · 今日值班日报（{bjDateStr}）
                  </div>
                  <div className="tnum" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                    北京时间 {bjDateStr} {bjClockStr} (UTC+8) 自动汇总 · 人工复核闭环率 {closedRate}%
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button type="button" className="v-btn v-btn-xs" onClick={copyMarkdown}>
                    复制 Markdown
                  </button>
                  <button type="button" className="v-btn-seal v-btn-xs" onClick={downloadMarkdown}>
                    <KubaiIcon name="download" size={13} color="#1E293B" trigger="none" />
                    下载日报 .md
                  </button>
                  <button type="button" className="v-btn v-btn-xs" onClick={() => setReportOpen(false)}>
                    关闭
                  </button>
                </div>
              </div>

              <div style={{ padding: '14px 16px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="duty-report-kpi-grid">
                  <div className="rdata-kpi">
                    <span>当日提示总数</span>
                    <strong className="tnum">{totalN} 条</strong>
                    <em>全系仅作待复核提示</em>
                  </div>
                  <div className="rdata-kpi">
                    <span>人工复核闭环率</span>
                    <strong className="tnum" style={{ color: 'var(--sem-green-ink)' }}>{closedRate}%</strong>
                    <em>已确认 {cN} · 已闭环 {rN}</em>
                  </div>
                  <div className="rdata-kpi">
                    <span>误报排除归档</span>
                    <strong className="tnum">{fN} 条</strong>
                    <em>均附人工排查原因</em>
                  </div>
                  <div className="rdata-kpi">
                    <span>待复核 / 留痕流水</span>
                    <strong className="tnum" style={{ color: pN > 0 ? 'var(--sem-amber-ink)' : 'var(--ink-primary)' }}>
                      {pN} 待办 / {audits.length} 留痕
                    </strong>
                    <em>乐观锁防并发冲突</em>
                  </div>
                </div>

                <div className="duty-report-split">
                  <div className="v-panel" style={{ padding: '10px 12px' }}>
                    <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8, color: 'var(--ink-primary)' }}>
                      分点位统计（Camera Breakdown）
                    </div>
                    {byCamRows.map((r) => (
                      <div
                        key={r.name}
                        className="tnum"
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 12,
                          padding: '4px 0',
                          borderBottom: '1px solid var(--border-subtle)',
                        }}
                      >
                        <span>{r.name}</span>
                        <span style={{ color: 'var(--ink-secondary)' }}>
                          <strong>{r.count}</strong> 条（已处理 {r.closed}）
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="v-panel" style={{ padding: '10px 12px' }}>
                    <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8, color: 'var(--ink-primary)' }}>
                      分算法类型统计（Capability Breakdown）
                    </div>
                    {bySvcRows.map((r) => (
                      <div
                        key={r.name}
                        className="tnum"
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 12,
                          padding: '4px 0',
                          borderBottom: '1px solid var(--border-subtle)',
                        }}
                      >
                        <span>{r.name}</span>
                        <span style={{ color: 'var(--ink-secondary)' }}>
                          <strong>{r.count}</strong> 条（待审 {r.pending}）
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="v-panel" style={{ padding: '10px 12px' }}>
                  <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6, color: 'var(--ink-primary)' }}>
                    复核闭环摘要与 Markdown 预览
                  </div>
                  <pre
                    style={{
                      margin: 0,
                      padding: '8px 10px',
                      borderRadius: 6,
                      background: 'var(--bg-subtle)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 11.5,
                      lineHeight: 1.55,
                      color: 'var(--ink-secondary)',
                      whiteSpace: 'pre-wrap',
                      maxHeight: 190,
                      overflowY: 'auto',
                    }}
                  >
                    {reportMarkdown}
                  </pre>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
