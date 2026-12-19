import * as React from 'react';
import { api, formatClockTime } from '../api/client';
import { KubaiIcon } from '../components/KubaiIcon';
import { SortableTh, useTableSort } from '../components/TableSort';
import { useLocalWebcam } from '../state/localWebcam';
import { useModelControl } from '../state/modelControl';
import {
  ALERT_STATE_META,
  PROTOCOL_LABELS,
  getCapabilityTheme,
  getStandaloneWorkbenchUrl,
  type CameraDetailResponse,
} from '../types';

export interface CameraDetailPageProps {
  cameraId: string;
  initialDemoKey?: string | null;
  onBack: () => void;
  onNavigate: (path: string) => void;
  onGlobalRefresh: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}

interface RealBox {
  id: string;
  serviceId: string;
  x1: number; // 0..1 exact normalized to video frame
  y1: number;
  x2: number;
  y2: number;
  label: string;
  score?: number;
  color: string;
  dashed?: boolean;
  priority?: 'alert' | 'normal';
}

interface RealSkeleton {
  joints: Array<[number, number, number]>;
  edges: Array<[number, number]>;
  color: string;
}

interface RealCluster {
  cx: number;
  cy: number;
  r: number;
  count: number;
  dwellSec: number;
  confirmed: boolean;
}

interface LiveInferenceState {
  serviceId: string;
  ok: boolean;
  ms: number;
  ts: number;
  error?: string;
  exceededThreshold: boolean;
  alertText: string;
  summaryText: string;
  boxes: RealBox[];
  skeleton?: RealSkeleton | null;
  roiPoly?: Array<[number, number]>;
  gateY?: number | null;
  clusters?: RealCluster[];
  heatGrid?: number[][] | null;
  zoomCropB64?: string | null;
  raw: Record<string, unknown>;
}

interface LiveEventLog {
  id: string;
  ts: number;
  serviceId: string;
  algoName: string;
  summary: string;
  detail: string;
  boxCount: number;
  ms: number;
  isAlert: boolean;
}

interface DemoSceneSpec {
  key: string;
  serviceId: string; // '01'..'08' | 'health'
  label: string;
  scenario: string;
  videoUrl: string;
  clipKeyForBackend?: string;
}

// Clean demo bar: strictly visual monitoring & optical health scenes (no 07 track / 09 clip search here)
const CAMERA_DEMOS: DemoSceneSpec[] = [
  {
    key: 'crowd',
    serviceId: '01',
    label: '大客流态势',
    scenario: '高峰人流密度与净增量统计',
    videoUrl: '/m/01/demos/crowd_gathering.mp4',
    clipKeyForBackend: 'crowd',
  },
  {
    key: 'traffic',
    serviceId: '02',
    label: '车流测速',
    scenario: '人车混行计数与车速标定',
    videoUrl: '/m/02/demos/ped_street.webm',
    clipKeyForBackend: 'traffic',
  },
  {
    key: 'fall',
    serviceId: '03',
    label: '跌倒守护',
    scenario: '12关节无脸姿态跌倒识别',
    videoUrl: '/m/03/demos/fall_demo.mp4',
    clipKeyForBackend: 'fall',
  },
  {
    key: 'conflict',
    serviceId: '04',
    label: '激烈冲突',
    scenario: 'S3D 16帧滑窗动作冲突识别',
    videoUrl: '/m/04/api/demo-video/conflict',
  },
  {
    key: 'gather',
    serviceId: '05',
    label: '异常聚集',
    scenario: '归一化空间聚簇与滞留预警',
    videoUrl: '/m/05/demos/crowd_gathering.mp4',
  },
  {
    key: 'knife',
    serviceId: '06',
    label: '管制刀具',
    scenario: 'D-FINE-Nano 危险长条物核验',
    videoUrl: '/demos/knife_demo.mp4',
  },
  {
    key: 'mask_parcel',
    serviceId: '08',
    label: '遮面与大件',
    scenario: '蒙面遮挡与超大件携行识别',
    videoUrl: '/m/08/api/demo-video/mask_parcel',
  },
  {
    key: 'raindrops',
    serviceId: 'health',
    label: '雨滴异常',
    scenario: '镜头光学体检 · 水渍雨滴检测',
    videoUrl: '/m/02/demos/lens_raindrops.mp4',
    clipKeyForBackend: 'raindrops',
  },
  {
    key: 'occluded',
    serviceId: 'health',
    label: '半遮挡异常',
    scenario: '镜头光学体检 · 镜头遮挡检测',
    videoUrl: '/m/05/demos/lens_occluded_half.mp4',
    clipKeyForBackend: 'occluded',
  },
];

// All English class names translated into crisp Chinese
const LABEL_ZH_MAP: Record<string, string> = {
  person: '行人',
  pedestrian: '行人',
  bus: '公交车',
  car: '小轿车',
  truck: '货车',
  van: '面包车',
  motorcycle: '电动车',
  motorbike: '电动车',
  ebike: '电动车',
  bicycle: '自行车',
  bike: '非机动车',
  motor: '机动车',
  rider: '骑行人员',
  cyclist: '骑行人员',
  vehicle: '机动车',
  knife: '疑似管制刀具',
  backpack: '双肩包',
  suitcase: '行李箱',
  handbag: '手提包',
  umbrella: '雨伞',
  bottle: '瓶子',
};

function toChineseLabel(raw?: string, fallback = '目标'): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (LABEL_ZH_MAP[lower]) return LABEL_ZH_MAP[lower];
  // Replace leading English token if mixed
  for (const [en, zh] of Object.entries(LABEL_ZH_MAP)) {
    if (lower === en || lower.startsWith(`${en} `)) {
      return trimmed.replace(new RegExp(`^${en}`, 'i'), zh);
    }
  }
  return trimmed;
}

const DEFAULT_TRAFFIC_ZONE: Array<[number, number]> = [
  [0.06, 0.34],
  [0.94, 0.34],
  [0.96, 0.94],
  [0.04, 0.94],
];

const DEFAULT_TRAFFIC_WALK: Array<[number, number]> = [
  [0.08, 0.42],
  [0.92, 0.42],
  [0.92, 0.9],
  [0.08, 0.9],
];

const FUSION_CANDIDATES = ['01', '02', '03', '05', '06', '08'] as const;

function clamp01(v: number): number {
  return Math.max(0.002, Math.min(0.998, v));
}

function normalizeBoxCoords(raw: number[], capW: number, capH: number): [number, number, number, number] {
  let [x1, y1, x2, y2] = raw.map(Number);
  if (x2 > 1.5 || y2 > 1.5) {
    x1 /= Math.max(1, capW);
    x2 /= Math.max(1, capW);
    y1 /= Math.max(1, capH);
    y2 /= Math.max(1, capH);
  }
  return [clamp01(x1), clamp01(y1), clamp01(x2), clamp01(y2)];
}

type NmsSemanticGroup = 'weapon' | 'parcel' | 'vehicle' | 'conflict' | 'health' | 'person';

function classifyNmsGroup(b: RealBox): NmsSemanticGroup {
  if (b.serviceId === 'health') return 'health';
  if (b.serviceId === '06' || b.label.includes('刀') || b.label.includes('锐器')) return 'weapon';
  if (b.serviceId === '04') return 'conflict';
  if (
    b.label.includes('行李') ||
    b.label.includes('包裹') ||
    b.label.includes('大件') ||
    b.label.includes('双肩包') ||
    b.label.includes('手提包')
  ) {
    return 'parcel';
  }
  if (
    b.serviceId === '02' &&
    (b.label.includes('车') || b.label.includes('机动') || b.label.includes('骑行'))
  ) {
    return 'vehicle';
  }
  return 'person';
}

function getBoxRiskPriority(b: RealBox): number {
  // High-risk alerts strictly outrank ordinary pedestrian detections during cross-model NMS
  if (b.serviceId === '06' || b.label.includes('刀')) return 60;
  if (b.serviceId === '03' && b.label.includes('跌倒')) return 55;
  if (b.serviceId === '04' && b.label.includes('冲突')) return 52;
  if (b.serviceId === '08' && (b.color === '#E36F76' || b.label.includes('遮面') || b.label.includes('超大'))) {
    return 50;
  }
  if (b.priority === 'alert' || b.label.includes('聚集') || b.label.includes('滞留')) return 42;
  if (b.serviceId === '02' && (b.color === '#E36F76' || b.color === '#D68910')) return 38;
  if (!b.dashed) return 20;
  return 10;
}

function computeBoxIoU(a: RealBox, b: RealBox): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(1e-6, (a.x2 - a.x1) * (a.y2 - a.y1));
  const areaB = Math.max(1e-6, (b.x2 - b.x1) * (b.y2 - b.y1));
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * True Cross-Model Same-Category NMS (IoU > 0.48) for Multi-Model Concurrent Fusion:
 * - Preserves high-risk alert boxes first (knife > fall > conflict > mask/large-parcel > gathering/speeding)
 * - Merges duplicate person/vehicle boxes detected simultaneously by #01/#02/#03/#05/#08 into a single clean box
 * - Retains highest confidence score & attaches fused multi-model provenance tag
 * - Filters tiny far-horizon specks so dense street scenes converge cleanly to 10-24 crisp boxes
 */
function fuseBoxesWithCrossModelNms(allBoxes: RealBox[], iouThreshold = 0.48): RealBox[] {
  if (allBoxes.length === 0) return [];

  const areaOf = (b: RealBox) => Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);

  // Filter out tiny distant background horizon noise for ordinary non-alert boxes in fusion view
  const candidates = allBoxes.filter((b) => {
    const rank = getBoxRiskPriority(b);
    if (rank >= 35) return true;
    const w = b.x2 - b.x1;
    const h = b.y2 - b.y1;
    return h >= 0.056 && w * h >= 0.0013 && !b.dashed;
  });

  const pool = candidates.length >= 8 ? candidates : allBoxes;

  const sorted = [...pool].sort((a, b) => {
    const pr = getBoxRiskPriority(b) - getBoxRiskPriority(a);
    if (pr !== 0) return pr;
    const sr = (b.score ?? 0.75) - (a.score ?? 0.75);
    if (Math.abs(sr) > 0.03) return sr;
    return areaOf(b) - areaOf(a);
  });

  interface KeptEntry {
    box: RealBox;
    group: NmsSemanticGroup;
    riskRank: number;
    sources: Set<string>;
    bestScore: number | undefined;
  }

  const kept: KeptEntry[] = [];

  for (const cand of sorted) {
    const grp = classifyNmsGroup(cand);
    let mergedInto: KeptEntry | null = null;

    for (const existing of kept) {
      if (existing.group !== grp) continue;
      const iou = computeBoxIoU(existing.box, cand);
      if (iou > iouThreshold) {
        mergedInto = existing;
        break;
      }
    }

    if (mergedInto) {
      mergedInto.sources.add(cand.serviceId);
      if (typeof cand.score === 'number') {
        mergedInto.bestScore =
          typeof mergedInto.bestScore === 'number'
            ? Math.max(mergedInto.bestScore, cand.score)
            : cand.score;
      }
    } else {
      kept.push({
        box: cand,
        group: grp,
        riskRank: getBoxRiskPriority(cand),
        sources: new Set([cand.serviceId]),
        bestScore: cand.score,
      });
    }
  }

  // Keep 100% of high-risk alert boxes; cap ordinary background pedestrian clutter at 22 total boxes
  const MAX_FUSION_DISPLAY_BOXES = 22;
  const highRisk = kept.filter((k) => k.riskRank >= 35);
  const ordinary = kept
    .filter((k) => k.riskRank < 35)
    .sort((a, b) => {
      const scDiff = b.sources.size - a.sources.size;
      if (scDiff !== 0) return scDiff;
      return areaOf(b.box) - areaOf(a.box);
    });
  const finalEntries = [
    ...highRisk,
    ...ordinary.slice(0, Math.max(0, MAX_FUSION_DISPLAY_BOXES - highRisk.length)),
  ];

  return finalEntries.map((entry, idx) => {
    const srcCount = entry.sources.size;
    let nextLabel = entry.box.label;
    if (srcCount >= 2) {
      if (entry.riskRank < 35 && entry.group === 'person') {
        nextLabel = `行人 · ${srcCount}模融合`;
      } else if (!nextLabel.includes('模')) {
        nextLabel = `${nextLabel} · ${srcCount}模共证`;
      }
    }
    return {
      ...entry.box,
      id: `nms-${entry.box.serviceId}-${idx}`,
      score: entry.bestScore,
      label: nextLabel,
      priority: entry.riskRank >= 35 ? 'alert' : entry.box.priority,
    };
  });
}

/**
 * Draw real thermal density heatmap onto transparent canvas overlaid on the video.
 * Uses real model `topdown` / `heat` matrix when returned, otherwise real detected box centers.
 */
function renderThermalHeatmap(
  canvas: HTMLCanvasElement | null,
  grid: number[][] | null | undefined,
  boxes: RealBox[],
) {
  if (!canvas) return;
  const w = 320;
  const h = 180;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);

  const points: Array<{ x: number; y: number; weight: number; radius: number }> = [];

  if (Array.isArray(grid) && grid.length > 0 && Array.isArray(grid[0])) {
    const rows = grid.length;
    const cols = grid[0].length;
    let maxVal = 0.01;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        maxVal = Math.max(maxVal, Number(grid[r][c] || 0));
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const val = Number(grid[r][c] || 0);
        if (val <= 0.05) continue;
        points.push({
          x: ((c + 0.5) / cols) * w,
          y: ((r + 0.5) / rows) * h,
          weight: Math.min(1, val / maxVal),
          radius: Math.max(22, (w / cols) * 1.15),
        });
      }
    }
  } else if (boxes.length > 0) {
    for (const b of boxes) {
      points.push({
        x: ((b.x1 + b.x2) * 0.5) * w,
        y: (b.y1 + (b.y2 - b.y1) * 0.65) * h,
        weight: 0.75,
        radius: Math.max(24, (b.x2 - b.x1) * w * 0.9),
      });
    }
  }

  if (points.length === 0) return;

  for (const pt of points) {
    const grad = ctx.createRadialGradient(pt.x, pt.y, 2, pt.x, pt.y, pt.radius);
    if (pt.weight > 0.65) {
      grad.addColorStop(0, `rgba(239, 68, 68, ${0.34 * pt.weight})`);
      grad.addColorStop(0.5, `rgba(249, 115, 22, ${0.20 * pt.weight})`);
      grad.addColorStop(1, 'rgba(250, 204, 21, 0)');
    } else if (pt.weight > 0.32) {
      grad.addColorStop(0, `rgba(245, 158, 11, ${0.28 * pt.weight})`);
      grad.addColorStop(0.55, `rgba(34, 197, 94, ${0.15 * pt.weight})`);
      grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
    } else {
      grad.addColorStop(0, `rgba(56, 189, 248, ${0.24 * pt.weight})`);
      grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, pt.radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function CameraDetailPage({
  cameraId,
  initialDemoKey,
  onBack,
  onNavigate,
  onGlobalRefresh,
  onToast,
}: CameraDetailPageProps) {
  const { isModelLoaded, thresholds, updateThreshold, pushLiveReviewAlert } = useModelControl();
  const {
    stream: globalWebcamStream,
    status: globalWebcamStatus,
    manuallyStopped: webcamManuallyStopped,
    ensureStarted: ensureGlobalWebcam,
    stopWebcam: stopGlobalWebcam,
  } = useLocalWebcam();

  const [detail, setDetail] = React.useState<CameraDetailResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [showOverlay, setShowOverlay] = React.useState(true);
  const [showHeatmap, setShowHeatmap] = React.useState(true);
  const [fusionMode, setFusionMode] = React.useState(false);
  const [autoInfer, setAutoInfer] = React.useState(true);
  const [aiConfigOpen, setAiConfigOpen] = React.useState(false);
  const [videoReady, setVideoReady] = React.useState(false);
  const [videoError, setVideoError] = React.useState(false);
  const [videoDims, setVideoDims] = React.useState<{ w: number; h: number }>({ w: 16, h: 9 });
  const [webcamActive, setWebcamActive] = React.useState(false);
  const [inferring, setInferring] = React.useState(false);
  const [savingSvcId, setSavingSvcId] = React.useState<string | null>(null);
  const [activeDemoKey, setActiveDemoKey] = React.useState<string>(() => {
    if (initialDemoKey && CAMERA_DEMOS.some((d) => d.key === initialDemoKey)) return initialDemoKey;
    return 'crowd';
  });
  const [liveMap, setLiveMap] = React.useState<Record<string, LiveInferenceState>>({});
  const [metricSeries, setMetricSeries] = React.useState<Record<string, number[]>>({});
  const [liveLogs, setLiveLogs] = React.useState<LiveEventLog[]>([]);
  const [feedScope, setFeedScope] = React.useState<'live' | 'all'>('live');
  const [frameCount, setFrameCount] = React.useState(0);
  const [testPhoto, setTestPhoto] = React.useState<{
    url: string;
    name: string;
    file: File;
    w: number;
    h: number;
  } | null>(null);

  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const testImgRef = React.useRef<HTMLImageElement | null>(null);
  const testPhotoFileRef = React.useRef<File | null>(null);
  const uploadInputRef = React.useRef<HTMLInputElement | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const heatmapRef = React.useRef<HTMLCanvasElement | null>(null);
  const feedScrollRef = React.useRef<HTMLDivElement | null>(null);
  const lastPushedAlertRef = React.useRef<Record<string, number>>({});
  const streamRef = React.useRef<MediaStream | null>(null);
  const inflightRef = React.useRef(false);
  const clipRing16Ref = React.useRef<string[]>([]);
  const seqTimeMsRef = React.useRef<number>(Date.now());
  const lastVidSecRef = React.useRef<number>(-1);
  const batchIdRef = React.useRef<string>(`vms-${Date.now()}`);

  const activeDemo = React.useMemo(
    () => CAMERA_DEMOS.find((d) => d.key === activeDemoKey) ?? CAMERA_DEMOS[0],
    [activeDemoKey],
  );

  const loadDetail = React.useCallback(async () => {
    try {
      const res = await api.cameraDetail(cameraId);
      setDetail(res);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '加载摄像头详情失败');
    } finally {
      setLoading(false);
    }
  }, [cameraId, onToast]);

  React.useEffect(() => {
    setLoading(true);
    setVideoReady(false);
    setVideoError(false);
    loadDetail();
  }, [loadDetail]);

  React.useEffect(() => {
    if (initialDemoKey && CAMERA_DEMOS.some((d) => d.key === initialDemoKey)) {
      setActiveDemoKey(initialDemoKey);
    }
  }, [initialDemoKey]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLSelectElement)) {
        onBack();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBack]);

  // Auto-attach or auto-start local webcam whenever entering a browser_webrtc / usb_uvc camera detail page
  React.useEffect(() => {
    const proto = detail?.camera.protocol;
    if (proto !== 'browser_webrtc' && proto !== 'usb_uvc') return;

    if (globalWebcamStream && globalWebcamStatus === 'active') {
      streamRef.current = globalWebcamStream;
      const el = videoRef.current;
      if (el) {
        if (el.srcObject !== globalWebcamStream) {
          el.srcObject = globalWebcamStream;
        }
        el.play().catch(() => {});
      }
      setWebcamActive(true);
      setVideoReady(true);
      return;
    }

    if (!webcamManuallyStopped && globalWebcamStatus !== 'starting' && globalWebcamStatus !== 'error') {
      void ensureGlobalWebcam(cameraId, { userInitiated: false });
    } else if (globalWebcamStatus === 'idle') {
      setWebcamActive(false);
    }
  }, [
    detail?.camera.protocol,
    cameraId,
    globalWebcamStream,
    globalWebcamStatus,
    webcamManuallyStopped,
    ensureGlobalWebcam,
  ]);

  // Do NOT stop the shared global webcam stream on unmount so multi-live tiles remain live
  React.useEffect(() => {
    return () => {
      if (videoRef.current && videoRef.current.srcObject) {
        videoRef.current.srcObject = null;
      }
      streamRef.current = null;
    };
  }, []);

  /**
   * Call a single real model endpoint for a given frame & evaluate against live thresholds.
   */
  const invokeOneRealModel = React.useCallback(
    async (
      serviceId: string,
      blob: Blob,
      b64: string,
      capW: number,
      capH: number,
      vidTime: number,
    ): Promise<LiveInferenceState> => {
      const t0 = performance.now();
      const nowTs = Date.now();

      // Enforce Model Load/Unload linkage!
      if (serviceId !== 'health' && !isModelLoaded(serviceId)) {
        return {
          serviceId,
          ok: false,
          ms: 0,
          ts: nowTs,
          error: `「${getCapabilityTheme(serviceId).name}」模型已卸载，请先在左下角「算力与模型」中加载`,
          exceededThreshold: false,
          alertText: '',
          summaryText: '已卸载',
          boxes: [],
          raw: {},
        };
      }

      const targetProbeId = serviceId === 'health' ? '01' : serviceId;
      const upstreamNode = detail?.services.find((s) => s.service.serviceId === targetProbeId);
      if (upstreamNode && !upstreamNode.online) {
        return {
          serviceId,
          ok: false,
          ms: 0,
          ts: nowTs,
          error: '本地离线推理子进程未启动（离线待机）',
          exceededThreshold: false,
          alertText: '',
          summaryText: '离线待机',
          boxes: [],
          raw: {},
        };
      }

      try {
        // Dedicated Optical Camera Health Inspection (for 雨滴异常 & 半遮挡异常!)
        if (serviceId === 'health') {
          const fd = new FormData();
          fd.append('frame', blob, 'frame.jpg');
          const res = await fetch('/m/01/api/detect-frame', {
            method: 'POST',
            headers: { 'X-Desk': '1' },
            body: fd,
          });
          if (!res.ok) throw new Error(`镜头体检返回 HTTP ${res.status}`);
          const raw = await res.json();
          const ch = (raw.camera_health ?? raw.health ?? {}) as Record<string, unknown>;
          const m = (ch.metrics ?? {}) as Record<string, unknown>;
          const healthy = ch.healthy !== false && ch.status === 'normal';
          const rawLabel = String(ch.label ?? (healthy ? '画面正常' : '镜头画质异常'));
          const rawAction = String(ch.action ?? '').trim();
          const rainBlobs = Number(m.raindrop_blobs ?? 0);
          const occPct = Number(m.occlusion_pct ?? 0);
          const sharp = Number(m.sharpness_lap ?? 0);
          const ms = Math.round(Number(ch.ms ?? performance.now() - t0));
          const isAbnormal = !healthy || rainBlobs >= 3 || occPct >= 25;
          const label = !healthy
            ? rawLabel
            : rainBlobs >= 3
              ? '雨滴水渍'
              : occPct >= 25
                ? '镜头半遮挡'
                : rawLabel;
          const action = rawAction || (rainBlobs >= 3 ? '建议擦拭镜头或开启雨刷/加热' : occPct >= 25 ? '建议现场排查镜头遮挡物' : '镜头运行正常');
          const diagBox: RealBox[] = isAbnormal
            ? [
                {
                  id: 'health-frame',
                  serviceId: 'health',
                  x1: 0.03,
                  y1: 0.04,
                  x2: 0.97,
                  y2: 0.96,
                  label: `光学体检异常 · ${label}`,
                  color: '#E5A124',
                  dashed: true,
                },
              ]
            : [];
          return {
            serviceId: 'health',
            ok: true,
            ms,
            ts: nowTs,
            exceededThreshold: isAbnormal,
            alertText: isAbnormal ? `镜头异常：${label}（${action}）` : '',
            summaryText: isAbnormal
              ? `${label} · 清晰度 ${sharp.toFixed(0)} · 雨滴 ${rainBlobs} · 遮挡 ${occPct.toFixed(0)}%`
              : `光学清晰正常 · 清晰度 ${sharp.toFixed(0)}`,
            boxes: diagBox,
            raw: { ...ch, label, action, metrics: m },
          };
        }

        if (serviceId === '01') {
          const fd = new FormData();
          const staticPhotoFile = testPhotoFileRef.current;
          const endpoint = staticPhotoFile ? '/m/01/api/analyze-photo' : '/m/01/api/detect-frame';
          if (staticPhotoFile) {
            fd.append('file', staticPhotoFile, staticPhotoFile.name || 'photo.jpg');
          } else {
            fd.append('frame', blob, 'frame.jpg');
          }
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'X-Desk': '1' },
            body: fd,
          });
          if (!res.ok) throw new Error(`大客流模型返回 HTTP ${res.status}`);
          const raw = await res.json();
          const ms = Math.round(Number(raw.ms ?? performance.now() - t0));
          const rawBoxes = Array.isArray(raw.boxes) ? raw.boxes : [];
          const boxes: RealBox[] = rawBoxes.map((item: { box?: number[]; inside?: boolean; score?: number }, idx: number) => {
            const [x1, y1, x2, y2] = normalizeBoxCoords(item.box || [0, 0, 0, 0], capW, capH);
            return {
              id: `01-${idx}`,
              serviceId: '01',
              x1,
              y1,
              x2,
              y2,
              label: item.inside ? '区域行人' : '外围行人',
              score: typeof item.score === 'number' ? item.score : item.inside ? 0.86 : 0.64,
              color: item.inside ? '#00A7E0' : '#94A3B8',
              dashed: !item.inside,
              priority: 'normal',
            };
          });
          const count = Number(raw.count ?? boxes.length);
          const exceeded = count >= thresholds.crowdWarnCount;
          const exifTag = raw.exifStripped ? ' · 已静默剥离 EXIF 定位' : '';
          return {
            serviceId: '01',
            ok: true,
            ms,
            ts: nowTs,
            exceededThreshold: exceeded,
            alertText: exceeded ? `大客流超阈值：实测 ${count} 人（阈值 ${thresholds.crowdWarnCount} 人）` : '',
            summaryText: staticPhotoFile
              ? `单图双模融合实测 ${count} 人（${String(raw.tierName ?? '蓝级正常')}${exifTag}）`
              : `实测 ${count} 人（总 ${Number(raw.total ?? count)} 人 · 进 ${Number(raw.flowIn ?? 0)} / 出 ${Number(raw.flowOut ?? 0)}）`,
            boxes,
            roiPoly: Array.isArray(raw.roi) ? (raw.roi as Array<[number, number]>) : undefined,
            gateY: typeof raw.gateY === 'number' ? raw.gateY : null,
            heatGrid: Array.isArray(raw.topdown) ? (raw.topdown as number[][]) : null,
            raw,
          };
        }

        if (serviceId === '02') {
          const dSec =
            lastVidSecRef.current >= 0 && vidTime > lastVidSecRef.current && vidTime - lastVidSecRef.current <= 2.5
              ? vidTime - lastVidSecRef.current
              : 0.28;
          lastVidSecRef.current = vidTime;
          seqTimeMsRef.current += Math.max(80, Math.round(dSec * 1000));

          const res = await fetch('/m/02/api/analyze', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mode: '02',
              cameraId: 'C1',
              batch: batchIdRef.current,
              tier: 'fast',
              zone: DEFAULT_TRAFFIC_ZONE,
              walk: DEFAULT_TRAFFIC_WALK,
              limits: [5, 10, 15],
              threshold: 0.28,
              electric: true,
              videoFrame: true,
              noPreview: true,
              roadWidthM: 8.0,
              bikeSpeedLimit: thresholds.bikeSpeedLimit,
              motorSpeedLimit: thresholds.motorSpeedLimit,
              capturedAt: new Date(seqTimeMsRef.current).toISOString().replace('Z', '+00:00'),
              data: b64,
            }),
          });
          if (!res.ok) throw new Error(`车流测速模型返回 HTTP ${res.status}`);
          const raw = await res.json();
          const ms = Math.round(Number(raw.ms ?? performance.now() - t0));
          const objs = Array.isArray(raw.objects) ? raw.objects : [];
          const boxes: RealBox[] = objs.map(
            (
              o: {
                box?: number[];
                label?: string;
                kind?: string;
                group?: string;
                score?: number;
                speed_kmh?: number;
              },
              idx: number,
            ) => {
              const [x1, y1, x2, y2] = normalizeBoxCoords(o.box || [0, 0, 0, 0], capW, capH);
              const zh = toChineseLabel(o.label || o.kind || o.group, o.group === 'bike' ? '非机动车' : o.group === 'motor' ? '机动车' : '行人');
              const sp = typeof o.speed_kmh === 'number' && o.speed_kmh > 0.5 ? ` ${o.speed_kmh.toFixed(1)}km/h` : '';
              return {
                id: `02-${idx}`,
                serviceId: '02',
                x1,
                y1,
                x2,
                y2,
                label: `${zh}${sp}`,
                score: typeof o.score === 'number' ? o.score : undefined,
                color: o.group === 'motor' ? '#E36F76' : o.group === 'bike' ? '#D68910' : '#00B493',
              };
            },
          );
          const maxSp = Number(raw.max_speed_kmh ?? 0);
          const evs = Array.isArray(raw.events) ? (raw.events as string[]) : [];
          const overLimit = maxSp >= thresholds.bikeSpeedLimit;
          const exceeded = evs.length > 0 || overLimit || Number(raw.occupied ?? 0) > 0;
          return {
            serviceId: '02',
            ok: true,
            ms,
            ts: nowTs,
            exceededThreshold: exceeded,
            alertText: exceeded
              ? evs[0] || (overLimit ? `超速预警：实测 ${maxSp.toFixed(1)} km/h（限速 ${thresholds.bikeSpeedLimit}）` : '禁行区车辆占道')
              : '',
            summaryText: `机动车 ${Number(raw.motor ?? 0)} · 非机动 ${Number(raw.bike ?? 0)} · 行人 ${Number(raw.walk ?? 0)} · 最高 ${maxSp.toFixed(1)} km/h`,
            boxes,
            roiPoly: DEFAULT_TRAFFIC_ZONE,
            raw,
          };
        }

        if (serviceId === '03') {
          const res = await fetch('/m/03/api/detect-frame', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jpeg: b64 }),
          });
          if (!res.ok) throw new Error(`跌倒守护模型返回 HTTP ${res.status}`);
          const raw = await res.json();
          const ms = Math.round(Number(raw.ms ?? performance.now() - t0));
          const obs = (raw.obs && typeof raw.obs === 'object' ? raw.obs : null) as {
            box_xyxy?: number[];
            joints?: Array<[number, number, number]>;
            score?: number;
          } | null;
          const torso = Number(raw.torsoHoriz ?? 0);
          const isLying = Boolean(raw.isLying || raw.fall_detected || raw.alert) || torso >= thresholds.fallConf;
          const boxes: RealBox[] =
            obs?.box_xyxy && obs.box_xyxy.length === 4
              ? [
                  {
                    id: '03-person',
                    serviceId: '03',
                    ...(() => {
                      const [x1, y1, x2, y2] = normalizeBoxCoords(obs.box_xyxy, capW, capH);
                      return { x1, y1, x2, y2 };
                    })(),
                    label: isLying ? '疑似跌倒姿态' : '正常站立姿态',
                    score: obs.score,
                    color: isLying ? '#E36F76' : '#39B26F',
                  },
                ]
              : [];
          const skeleton: RealSkeleton | null =
            obs?.joints && Array.isArray(obs.joints) && Array.isArray(raw.edges)
              ? {
                  joints: obs.joints,
                  edges: raw.edges as Array<[number, number]>,
                  color: isLying ? '#E36F76' : '#00D4AA',
                }
              : null;
          return {
            serviceId: '03',
            ok: true,
            ms,
            ts: nowTs,
            exceededThreshold: isLying,
            alertText: isLying ? `跌倒预警：躯干水平度 ${(torso * 100).toFixed(1)}%` : '',
            summaryText: isLying
              ? `检出疑似人员跌倒 · 水平度 ${(torso * 100).toFixed(1)}%`
              : `12关节姿态正常 · 水平度 ${(torso * 100).toFixed(1)}%`,
            boxes,
            skeleton,
            raw,
          };
        }

        if (serviceId === '04') {
          const frames = clipRing16Ref.current.length >= 4 ? clipRing16Ref.current : Array.from({ length: 4 }, () => b64);
          const res = await fetch('/m/04/api/detect-frame', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ frames }),
          });
          if (!res.ok) throw new Error(`激烈冲突模型返回 HTTP ${res.status}`);
          const raw = await res.json();
          const ms = Math.round(Number(raw.ms ?? performance.now() - t0));
          const score = Number(raw.score ?? 0);
          const exceeded = Boolean(raw.prompt) || score >= thresholds.conflictScore;
          const rawBoxes = Array.isArray(raw.boxes) ? raw.boxes : [];
          const boxes: RealBox[] = rawBoxes.map((b: number[] | { box?: number[]; score?: number }, idx: number) => {
            const arr = Array.isArray(b) ? b : b.box || [0, 0, 0, 0];
            const [x1, y1, x2, y2] = normalizeBoxCoords(arr, capW, capH);
            return {
              id: `04-${idx}`,
              serviceId: '04',
              x1,
              y1,
              x2,
              y2,
              label: exceeded ? '激烈冲突动作区' : '活跃互动区',
              score: Array.isArray(b) ? score : (b.score ?? score),
              color: exceeded ? '#E36F76' : '#D68910',
            };
          });
          return {
            serviceId: '04',
            ok: true,
            ms,
            ts: nowTs,
            exceededThreshold: exceeded,
            alertText: exceeded ? `激烈冲突预警：S3D 概率 ${(score * 100).toFixed(1)}%（阈值 ${Math.round(thresholds.conflictScore * 100)}%）` : '',
            summaryText: `S3D 冲突概率 ${(score * 100).toFixed(1)}% · 活跃区域 ${boxes.length} 处`,
            boxes,
            heatGrid: Array.isArray(raw.heat) ? (raw.heat as number[][]) : null,
            raw,
          };
        }

        if (serviceId === '05') {
          const fd = new FormData();
          fd.append('frame', blob, 'frame.jpg');
          fd.append('minPeople', String(thresholds.gatherMinPeople));
          fd.append('minDwellSec', String(thresholds.gatherMinDwellSec));
          if (Number.isFinite(vidTime)) fd.append('videoTime', vidTime.toFixed(2));
          const res = await fetch('/m/05/api/detect-frame', {
            method: 'POST',
            headers: { 'X-Desk': '1' },
            body: fd,
          });
          if (!res.ok) throw new Error(`异常聚集模型返回 HTTP ${res.status}`);
          const raw = await res.json();
          const ms = Math.round(Number(raw.ms ?? performance.now() - t0));
          const rawBoxes = Array.isArray(raw.boxes) ? raw.boxes : [];
          const boxes: RealBox[] = rawBoxes.map(
            (b: { box?: number[]; state?: string; stillSec?: number; wl?: boolean; score?: number }, idx: number) => {
              const [x1, y1, x2, y2] = normalizeBoxCoords(b.box || [0, 0, 0, 0], capW, capH);
              const color =
                b.state === 'gather' ? '#E36F76' : b.state === 'observe' ? '#D68910' : b.wl ? '#94A3B8' : '#9B85EA';
              const lbl =
                b.state === 'gather'
                  ? `聚集 ${Number(b.stillSec ?? 0).toFixed(0)}秒`
                  : b.state === 'observe'
                    ? `滞留 ${Number(b.stillSec ?? 0).toFixed(0)}秒`
                    : '通行行人';
              return {
                id: `05-${idx}`,
                serviceId: '05',
                x1,
                y1,
                x2,
                y2,
                label: lbl,
                score: typeof b.score === 'number' ? b.score : 0.85,
                color,
                priority: b.state === 'gather' || b.state === 'observe' ? 'alert' : 'normal',
              };
            },
          );
          const clusters: RealCluster[] = Array.isArray(raw.clusters)
            ? (raw.clusters as Array<{ cx?: number; cy?: number; radius?: number; count?: number; dwellSec?: number; confirmed?: boolean }>)
                .filter((c) => typeof c.cx === 'number' && typeof c.cy === 'number')
                .map((c) => ({
                  cx: Number(c.cx),
                  cy: Number(c.cy),
                  r: Math.max(0.05, Number(c.radius ?? 0.08)),
                  count: Number(c.count ?? 0),
                  dwellSec: Number(c.dwellSec ?? 0),
                  confirmed: Boolean(c.confirmed),
                }))
            : [];
          const eff = Number(raw.effective ?? boxes.length);
          const exceeded = Boolean(raw.alert) || Number(raw.confirmedClusters ?? 0) > 0;
          return {
            serviceId: '05',
            ok: true,
            ms,
            ts: nowTs,
            exceededThreshold: exceeded,
            alertText: exceeded ? `异常聚集预警：${eff}人（驻留 ${Number(raw.maxDwellSec ?? 0).toFixed(1)}s）` : '',
            summaryText: `有效 ${eff} 人 · 驻留 ${Number(raw.stayingPeople ?? 0)} / 通过 ${Number(raw.passingPeople ?? 0)} · 聚簇 ${Number(raw.confirmedClusters ?? 0)}`,
            boxes,
            clusters,
            heatGrid: Array.isArray(raw.topdown) ? (raw.topdown as number[][]) : null,
            raw,
          };
        }

        if (serviceId === '06') {
          const fd = new FormData();
          fd.append('file', blob, 'frame.jpg');
          fd.append('threshold', String(thresholds.knifeConf));
          const res = await fetch('/m/06/api/detect-upload', { method: 'POST', body: fd });
          if (!res.ok) throw new Error(`管制刀具服务未就绪 (HTTP ${res.status})`);
          const raw = await res.json();
          const ms = Math.round(Number(raw.elapsed_ms ?? raw.ms ?? performance.now() - t0));
          const dets = Array.isArray(raw.detections) ? raw.detections : [];
          let zoomCropB64: string | null = null;
          const boxes: RealBox[] = dets
            .filter((d: { score?: number }) => Number(d.score ?? 0) >= thresholds.knifeConf)
            .map(
              (
                d: { box?: number[]; label_zh?: string; kind?: string; score?: number; zoom_crop_jpeg?: string },
                idx: number,
              ) => {
                if (idx === 0 && d.zoom_crop_jpeg) zoomCropB64 = d.zoom_crop_jpeg;
                const [x1, y1, x2, y2] = normalizeBoxCoords(d.box || [0, 0, 0, 0], capW, capH);
                return {
                  id: `06-${idx}`,
                  serviceId: '06',
                  x1,
                  y1,
                  x2,
                  y2,
                  label: d.label_zh || toChineseLabel(d.kind, '疑似管制刀具'),
                  score: d.score,
                  color: '#E36F76',
                };
              },
            );
          const exceeded = boxes.length > 0;
          return {
            serviceId: '06',
            ok: true,
            ms,
            ts: nowTs,
            exceededThreshold: exceeded,
            alertText: exceeded ? `管制刀具预警：检出 ${boxes.length} 处（最高 ${Math.round(Number(raw.max_score ?? 0) * 100)}%）` : '',
            summaryText: exceeded
              ? `检出疑似管制刀具 ${boxes.length} 处 · 最高置信 ${Math.round(Number(raw.max_score ?? 0) * 100)}%`
              : `未检出管制刀具 · D-FINE-Nano ${ms}ms`,
            boxes,
            zoomCropB64,
            raw,
          };
        }

        // #08 遮面大件（按公安合规红线默认关闭，由值班人员在核准时段手动开启）
        if (!thresholds.maskEnabled) {
          return {
            serviceId: '08',
            ok: true,
            ms: 0,
            ts: nowTs,
            exceededThreshold: false,
            alertText: '',
            summaryText: `默认静默关闭 · 预设时段 ${thresholds.maskStart}–${thresholds.maskEnd}（需值班员手动开启）`,
            boxes: [],
            raw: { quiet: true, enabled: false, start: thresholds.maskStart, end: thresholds.maskEnd },
          };
        }

        const nowHm = new Date().toTimeString().slice(0, 5);
        const res = await fetch('/m/08/api/detect-frame', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jpeg: b64,
            enabled: thresholds.maskEnabled,
            start: thresholds.maskStart,
            end: thresholds.maskEnd,
            checkTime: nowHm,
          }),
        });
        if (!res.ok) throw new Error(`遮面与大件模型返回 HTTP ${res.status}`);
        const raw = await res.json();
        const ms = Math.round(Number(raw.ms ?? performance.now() - t0));
        const rawBoxes = Array.isArray(raw.boxes) ? raw.boxes : [];
        const boxes: RealBox[] = rawBoxes
          .filter((b: { score?: number }) => typeof b.score !== 'number' || b.score >= thresholds.maskParcelConf * 0.7)
          .map((b: { box?: number[]; label?: string; score?: number; kind?: string }, idx: number) => {
            const [x1, y1, x2, y2] = normalizeBoxCoords(b.box || [0, 0, 0, 0], capW, capH);
            const isDanger = b.kind === 'mask' || b.kind === 'large_parcel' || (b.label || '').includes('遮面') || (b.label || '').includes('超大');
            return {
              id: `08-${idx}`,
              serviceId: '08',
              x1,
              y1,
              x2,
              y2,
              label: toChineseLabel(b.label, '目标'),
              score: b.score,
              color: isDanger ? '#E36F76' : '#DE7E4F',
            };
          });
        const evs = Array.isArray(raw.events) ? (raw.events as string[]) : [];
        const isQuiet = Boolean(raw.quiet);
        const exceeded = !isQuiet && (Boolean(raw.prompt) || evs.length > 0);
        return {
          serviceId: '08',
          ok: true,
          ms,
          ts: nowTs,
          exceededThreshold: exceeded,
          alertText: exceeded ? `遮面/大件提示：${evs[0] || '命中布控规则'}` : '',
          summaryText: isQuiet
            ? `当前时间 ${nowHm} 不在生效时段 ${thresholds.maskStart}–${thresholds.maskEnd} 内（静默待机）`
            : evs.length > 0
              ? evs.join(' / ')
              : `布控生效中 (${thresholds.maskStart}–${thresholds.maskEnd}) · 检出 ${boxes.length} 项人物/包裹目标`,
          boxes,
          raw,
        };
      } catch (err) {
        return {
          serviceId,
          ok: false,
          ms: Math.round(performance.now() - t0),
          ts: nowTs,
          error: err instanceof Error ? err.message : '推理失败',
          exceededThreshold: false,
          alertText: '',
          summaryText: '服务异常',
          boxes: [],
          raw: {},
        };
      }
    },
    [isModelLoaded, thresholds],
  );

  // Main live inference tick: supports live video, webcam AND uploaded static test photo!
  const runInferenceTick = React.useCallback(
    async (manual = false, explicitImg?: HTMLImageElement | null) => {
      if (inflightRef.current) return;
      const staticImg = explicitImg ?? testImgRef.current;
      const vid = videoRef.current;
      const useStatic = Boolean(staticImg && staticImg.naturalWidth > 0 && staticImg.naturalHeight > 0);
      if (!useStatic && (!vid || vid.readyState < 2 || vid.videoWidth <= 0 || vid.videoHeight <= 0)) {
        if (manual) onToast('warn', '画面尚未就绪，请稍候或点击顶栏「上传测试图」');
        return;
      }
      inflightRef.current = true;
      setInferring(true);
      try {
        const vw = useStatic && staticImg ? staticImg.naturalWidth : vid!.videoWidth;
        const vh = useStatic && staticImg ? staticImg.naturalHeight : vid!.videoHeight;
        // Keep full 640px resolution for crowd/gathering detectors so small edge pedestrians stay crisp!
        const maxW = activeDemo.serviceId === '02' && !useStatic ? 512 : 640;
        const scale = vw > maxW ? maxW / vw : 1;
        const capW = Math.max(160, Math.round(vw * scale));
        const capH = Math.max(90, Math.round(vh * scale));

        const canvas = canvasRef.current ?? document.createElement('canvas');
        if (canvas.width !== capW || canvas.height !== capH) {
          canvas.width = capW;
          canvas.height = capH;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(useStatic && staticImg ? staticImg : vid!, 0, 0, capW, capH);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
        const b64 = dataUrl.split(',')[1] || '';
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.84),
        );
        if (!blob) return;

        if (useStatic && clipRing16Ref.current.length < 16) {
          clipRing16Ref.current = Array.from({ length: 16 }, () => b64);
        } else {
          clipRing16Ref.current = [...clipRing16Ref.current.slice(-15), b64];
        }

        // Determine which real models run on this frame
        let targetIds: string[];
        if (fusionMode) {
          const enabledIds = new Set(
            (detail?.services ?? []).filter((s) => s.enabled).map((s) => s.service.serviceId),
          );
          targetIds = FUSION_CANDIDATES.filter(
            (id) =>
              isModelLoaded(id) &&
              (id !== '08' || thresholds.maskEnabled) &&
              (enabledIds.size === 0 || enabledIds.has(id)),
          );
          if (targetIds.length === 0) {
            targetIds = FUSION_CANDIDATES.filter((id) => isModelLoaded(id) && id !== '08').slice(0, 3);
          }
        } else {
          targetIds = [activeDemo.serviceId];
        }

        const results = await Promise.all(
          targetIds.map((sid) => invokeOneRealModel(sid, blob, b64, capW, capH, useStatic ? 0 : vid?.currentTime || 0)),
        );

        setLiveMap((prev) => {
          const next = { ...prev };
          for (const r of results) next[r.serviceId] = r;
          return next;
        });
        setFrameCount((c) => c + 1);

        // Update real metric history per model
        setMetricSeries((prev) => {
          const next = { ...prev };
          for (const r of results) {
            if (!r.ok) continue;
            let v: number | null = null;
            if (r.serviceId === '01') v = Number(r.raw.count ?? r.boxes.length);
            else if (r.serviceId === '02') v = Number(r.raw.max_speed_kmh ?? r.boxes.length);
            else if (r.serviceId === '03') v = +(Number(r.raw.torsoHoriz ?? 0) * 100).toFixed(1);
            else if (r.serviceId === '04') v = +(Number(r.raw.score ?? 0) * 100).toFixed(1);
            else if (r.serviceId === '05') v = Number(r.raw.effective ?? r.boxes.length);
            else if (r.serviceId === '06') v = Math.round(Number(r.raw.max_score ?? 0) * 100);
            else if (r.serviceId === '08') v = r.boxes.length;
            else if (r.serviceId === 'health') v = Number((r.raw.metrics as Record<string, unknown> | undefined)?.sharpness_lap ?? 0);
            if (v !== null) next[r.serviceId] = [...(next[r.serviceId] ?? []).slice(-19), v];
          }
          return next;
        });

        // Prepend newest live results directly to TOP of feed (instant latest update, NO slow auto-scroll!)
        const newEntries: LiveEventLog[] = results
          .filter((r) => r.ok && (r.exceededThreshold || !fusionMode))
          .map((r) => ({
            id: `${r.serviceId}-${r.ts}-${Math.random().toString(36).slice(2, 5)}`,
            ts: r.ts,
            serviceId: r.serviceId,
            algoName: r.serviceId === 'health' ? '镜头体检' : getCapabilityTheme(r.serviceId).name,
            summary: r.exceededThreshold ? r.alertText : r.summaryText,
            detail: r.exceededThreshold ? r.summaryText : `实测耗时 ${r.ms}ms · 检出 ${r.boxes.length} 框`,
            boxCount: r.boxes.length,
            ms: r.ms,
            isAlert: r.exceededThreshold,
          }));

        if (newEntries.length > 0) {
          setLiveLogs((prev) => [...newEntries, ...prev].slice(0, 36));
        }

        // Sync every real over-threshold alert (with real ±5 frames & real boxes!) straight into /review queue
        const nowPush = Date.now();
        for (const r of results) {
          if (!r.ok || !r.exceededThreshold) continue;
          const prevPush = lastPushedAlertRef.current[r.serviceId] ?? 0;
          if (nowPush - prevPush < 6500) continue;
          lastPushedAlertRef.current[r.serviceId] = nowPush;
          const catMap: Record<string, string> = {
            '01': 'crowd',
            '02': 'traffic',
            '03': 'safety',
            '04': 'security',
            '05': 'crowd',
            '06': 'security',
            '08': 'security',
            health: 'security',
          };
          const frames11 = clipRing16Ref.current
            .slice(-11)
            .map((b) => `data:image/jpeg;base64,${b}`);
          pushLiveReviewAlert({
            eventId: `CAM-${r.serviceId}-${String(nowPush).slice(-5)}`,
            cameraId: detail?.camera.id ?? cameraId,
            cameraName: detail?.camera.name ?? '黎黄陂路全景演示机',
            zone: detail?.camera.zone ?? '演示专区',
            serviceId: r.serviceId === 'health' ? '06' : r.serviceId,
            category: catMap[r.serviceId] ?? 'security',
            kindLabel: r.serviceId === 'health' ? '镜头光学异常预警' : `${getCapabilityTheme(r.serviceId).name} · 超阈值警报`,
            summary: `${r.alertText}（${r.summaryText}）`,
            confidence: Math.min(0.99, Math.max(0.72, Number(r.raw.max_score ?? r.raw.score ?? 0.86))),
            priorityScore: r.serviceId === '06' || r.serviceId === '03' || r.serviceId === '04' ? 94 : 84,
            state: 'pending',
            capturedAtMs: nowPush,
            hasEvidence: true,
            boxes: [],
            frames: frames11.length > 0 ? frames11 : [dataUrl],
            videoUrl: useStatic ? undefined : activeDemo.videoUrl,
            videoTimeSec: !useStatic && vid && Number.isFinite(vid.currentTime) ? vid.currentTime : 2.0,
            liveBoxes: r.boxes.slice(0, 12).map((b) => ({
              x1: b.x1,
              y1: b.y1,
              x2: b.x2,
              y2: b.y2,
              label: b.label,
              color: b.color,
              score: b.score,
            })),
          });
        }

        if (manual) {
          const allRawBoxes = results.flatMap((r) => (r.ok ? r.boxes : []));
          const shownCount = fusionMode
            ? fuseBoxesWithCrossModelNms(allRawBoxes, 0.48).length
            : allRawBoxes.length;
          onToast(
            'success',
            fusionMode
              ? `多模型融合实测完成：运行 ${results.length} 个模型，跨模型 NMS 合并后 ${shownCount} 框`
              : `实测完成：运行 ${results.length} 个模型，共检出 ${shownCount} 框`,
          );
        }
      } finally {
        inflightRef.current = false;
        setInferring(false);
      }
    },
    [
      activeDemo.serviceId,
      activeDemo.videoUrl,
      cameraId,
      detail?.camera.id,
      detail?.camera.name,
      detail?.camera.zone,
      detail?.services,
      fusionMode,
      invokeOneRealModel,
      isModelLoaded,
      onToast,
      pushLiveReviewAlert,
      thresholds.maskEnabled,
    ],
  );

  // Fast chained loop: paused automatically while a static uploaded test photo is being inspected
  React.useEffect(() => {
    if (!autoInfer || testPhoto !== null || (!videoReady && !webcamActive)) return;
    let alive = true;
    let timer = 0;
    const step = async () => {
      if (!alive) return;
      await runInferenceTick(false);
      if (alive) {
        const delay = fusionMode ? 650 : activeDemo.serviceId === '02' ? 260 : 400;
        timer = window.setTimeout(step, delay);
      }
    };
    timer = window.setTimeout(step, 220);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [autoInfer, testPhoto, videoReady, webcamActive, fusionMode, activeDemo.serviceId, runInferenceTick]);

  // Compute active display states & render thermal heatmap whenever boxes/grid update
  const activeServiceIds = React.useMemo(() => {
    if (!fusionMode) return [activeDemo.serviceId];
    const enabledIds = new Set(
      (detail?.services ?? []).filter((s) => s.enabled).map((s) => s.service.serviceId),
    );
    const list = FUSION_CANDIDATES.filter(
      (id) =>
        isModelLoaded(id) &&
        (id !== '08' || thresholds.maskEnabled) &&
        (enabledIds.size === 0 || enabledIds.has(id)),
    );
    return list.length > 0 ? list : FUSION_CANDIDATES.filter((id) => isModelLoaded(id) && id !== '08').slice(0, 3);
  }, [fusionMode, activeDemo.serviceId, detail?.services, isModelLoaded, thresholds.maskEnabled]);

  const activeResults = activeServiceIds.map((id) => liveMap[id]).filter(Boolean) as LiveInferenceState[];
  const mergedBoxes = React.useMemo(() => {
    const rawList = activeResults.flatMap((r) => (r.ok ? r.boxes : []));
    if (!fusionMode) return rawList;
    return fuseBoxesWithCrossModelNms(rawList, 0.48);
  }, [activeResults, fusionMode]);
  const activeHeatGrid = React.useMemo(
    () => activeResults.find((r) => r.ok && r.heatGrid)?.heatGrid ?? null,
    [activeResults],
  );
  const activeAlerts = activeResults.filter((r) => r.ok && r.exceededThreshold);

  React.useEffect(() => {
    if (!showHeatmap) {
      const ctx = heatmapRef.current?.getContext('2d');
      if (ctx && heatmapRef.current) ctx.clearRect(0, 0, heatmapRef.current.width, heatmapRef.current.height);
      return;
    }
    renderThermalHeatmap(heatmapRef.current, activeHeatGrid, mergedBoxes);
  }, [showHeatmap, activeHeatGrid, mergedBoxes]);

  const clearTestPhoto = React.useCallback(() => {
    setTestPhoto((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
    testPhotoFileRef.current = null;
    testImgRef.current = null;
  }, []);

  React.useEffect(() => {
    return () => {
      if (testPhoto) URL.revokeObjectURL(testPhoto.url);
    };
  }, [testPhoto]);

  const handleUploadTestPhoto = React.useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (!f) return;
      const objUrl = URL.createObjectURL(f);
      const img = new Image();
      img.onload = () => {
        const w = Math.max(16, img.naturalWidth || 640);
        const h = Math.max(16, img.naturalHeight || 360);
        setTestPhoto((prev) => {
          if (prev) URL.revokeObjectURL(prev.url);
          return { url: objUrl, name: f.name, file: f, w, h };
        });
        testPhotoFileRef.current = f;
        testImgRef.current = img;
        setVideoDims({ w, h });
        clipRing16Ref.current = [];
        window.setTimeout(() => {
          runInferenceTick(true, img);
        }, 20);
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        onToast('error', '无法解析该测试图片，请选择有效 JPG / PNG 文件');
      };
      img.src = objUrl;
    },
    [onToast, runInferenceTick],
  );

  const handleSelectDemoScene = (scene: DemoSceneSpec) => {
    clearTestPhoto();
    setActiveDemoKey(scene.key);
    if (scene.serviceId === 'health') setFusionMode(false);
    setVideoReady(false);
    setVideoError(false);
    if (feedScrollRef.current) feedScrollRef.current.scrollTop = 0;
    clipRing16Ref.current = [];
    lastVidSecRef.current = -1;
    batchIdRef.current = `vms-${Date.now()}`;
    if (scene.clipKeyForBackend && detail?.camera.isVirtualDemo) {
      api.patchCamera(cameraId, { activeClipKey: scene.clipKeyForBackend }).catch(() => {});
    }
    onToast('info', `已切至「${scene.label}」· ${scene.scenario}`);
  };

  const handleToggleWebcam = async () => {
    if (webcamActive) {
      stopGlobalWebcam();
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      setWebcamActive(false);
      onToast('info', '已暂停本机摄像头采集');
      return;
    }
    const ok = await ensureGlobalWebcam(cameraId, { userInitiated: true });
    if (ok) {
      setWebcamActive(true);
      setVideoReady(true);
      onToast('success', '本机摄像头已接入，实时真实模型推理中');
    } else {
      onToast('warn', '无法开启本机摄像头，请检查浏览器权限');
    }
  };

  const handleToggleService = async (serviceId: string, nextEnabled: boolean) => {
    if (nextEnabled && !isModelLoaded(serviceId)) {
      onToast('warn', `「${getCapabilityTheme(serviceId).name}」模型当前已卸载，请先在左下角「算力与模型」加载后再启用`);
      return;
    }
    setSavingSvcId(serviceId);
    try {
      await api.putBindingEdge({ cameraId, serviceId, enabled: nextEnabled });
      await Promise.all([loadDetail(), onGlobalRefresh()]);
      onToast('success', `${nextEnabled ? '已开启' : '已停用'} ${getCapabilityTheme(serviceId).name}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '切换服务失败');
    } finally {
      setSavingSvcId(null);
    }
  };

  const cam = detail?.camera;
  const runtime = detail?.runtime;
  const services = detail?.services ?? [];
  const enabledLoadedCount = services.filter((s) => s.enabled && isModelLoaded(s.service.serviceId)).length;

  const unifiedFeedRows = React.useMemo(() => {
    const liveItems = liveLogs.map((log, idx) => {
      const isHealth = log.serviceId === 'health';
      const th = isHealth
        ? { tint: 'var(--sem-amber-tint)', ink: 'var(--sem-amber-ink)' }
        : getCapabilityTheme(log.serviceId);
      return {
        rowKey: log.id,
        isFreshTop: idx === 0,
        ts: log.ts,
        moduleLabel: log.algoName,
        chipTint: th.tint,
        chipInk: th.ink,
        primaryText: log.summary,
        subText: log.detail as string | null,
        isAlertHighlight: log.isAlert,
        metricText: `${log.ms}ms · ${log.boxCount}框`,
        metricVal: log.ms * 100 + log.boxCount,
        verdictLabel: log.isAlert ? '超阈值' : '正常',
        verdictTint: log.isAlert ? 'var(--sem-red-tint)' : 'var(--sem-green-tint)',
        verdictInk: log.isAlert ? 'var(--sem-red-ink)' : 'var(--sem-green-ink)',
        clickEventId: null as string | null,
      };
    });
    if (feedScope !== 'all' || !detail?.alerts.length) {
      return liveItems;
    }
    const historyItems = detail.alerts.map((a) => {
      const theme = getCapabilityTheme(a.serviceId);
      const st = ALERT_STATE_META[a.state] ?? ALERT_STATE_META.pending;
      return {
        rowKey: a.eventId,
        isFreshTop: false,
        ts: a.capturedAtMs,
        moduleLabel: theme.name,
        chipTint: theme.tint,
        chipInk: theme.ink,
        primaryText: `${a.kindLabel} · ${a.summary}`,
        subText: null as string | null,
        isAlertHighlight: false,
        metricText: `${a.boxes.length}框 · ${Math.round(a.confidence * 100)}%`,
        metricVal: a.boxes.length * 100 + Math.round(a.confidence * 100),
        verdictLabel: st.label,
        verdictTint: st.tint,
        verdictInk: st.ink,
        clickEventId: a.eventId,
      };
    });
    return [...liveItems, ...historyItems];
  }, [liveLogs, feedScope, detail?.alerts]);

  const {
    sort: feedSort,
    toggleSort: toggleFeedSort,
    sortedRows: sortedFeedRows,
  } = useTableSort(unifiedFeedRows, {
    time: (r) => r.ts,
    module: (r) => r.moduleLabel,
    detail: (r) => (r.subText ? `${r.primaryText} ${r.subText}` : r.primaryText),
    metric: (r) => r.metricVal,
    verdict: (r) => r.verdictLabel,
  });

  if (loading && !detail) {
    return (
      <div style={{ flex: 1, display: 'grid', placeItems: 'center', color: 'var(--ink-muted)' }}>
        正在加载单摄像头工作台...
      </div>
    );
  }

  if (!cam || !runtime) {
    return (
      <div style={{ flex: 1, display: 'grid', placeItems: 'center', gap: 10 }}>
        <div style={{ color: 'var(--ink-muted)' }}>未找到摄像头 {cameraId}</div>
        <button type="button" className="v-btn" onClick={onBack}>
          ← 返回摄像头列表
        </button>
      </div>
    );
  }

  const rawVideoSrc = cam.isVirtualDemo ? activeDemo.videoUrl : cam.mainUri;
  const videoModMatch = rawVideoSrc.match(/^\/m\/(\d{2})\//);
  const videoModOnline =
    !videoModMatch ||
    services.length === 0 ||
    services.some((s) => s.service.serviceId === videoModMatch[1] && s.online);
  const videoSrc = cam.isVirtualDemo && !videoModOnline ? '/demos/knife_demo.mp4' : rawVideoSrc;
  const primaryId = activeDemo.serviceId;
  const primaryLive = liveMap[primaryId] ?? null;
  const primaryTheme = primaryId === 'health' ? { solid: '#E5A124', name: '镜头光学体检', icon: 'aperture' as const } : getCapabilityTheme(primaryId);
  const series = metricSeries[primaryId] ?? [];
  const sparkPath =
    series.length >= 2
      ? series
          .map((val, idx) => {
            const minV = Math.min(...series);
            const maxV = Math.max(minV + 1, ...series);
            const x = (idx / (series.length - 1)) * 280;
            const y = 52 - ((val - minV) / (maxV - minV)) * 42;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(' ')
      : '';

  // Render inline adjustable threshold control for the currently active algorithm
  const renderThresholdControl = (sid: string) => {
    if (sid === '01') {
      return (
        <div className="thresh-box">
          <div className="thresh-row tnum">
            <span>警戒人数阈值</span>
            <strong>≥ {thresholds.crowdWarnCount} 人触发预警</strong>
          </div>
          <input
            type="range"
            min={5}
            max={60}
            step={1}
            value={thresholds.crowdWarnCount}
            onChange={(e) => updateThreshold('crowdWarnCount', Number(e.target.value))}
          />
        </div>
      );
    }
    if (sid === '02') {
      return (
        <div className="thresh-box">
          <div className="thresh-row tnum">
            <span>非机动车超速阈值</span>
            <strong>{thresholds.bikeSpeedLimit} km/h</strong>
          </div>
          <input
            type="range"
            min={5}
            max={35}
            step={1}
            value={thresholds.bikeSpeedLimit}
            onChange={(e) => updateThreshold('bikeSpeedLimit', Number(e.target.value))}
          />
          <div className="thresh-row tnum" style={{ marginTop: 4 }}>
            <span>机动车超速阈值</span>
            <strong>{thresholds.motorSpeedLimit} km/h</strong>
          </div>
          <input
            type="range"
            min={10}
            max={50}
            step={1}
            value={thresholds.motorSpeedLimit}
            onChange={(e) => updateThreshold('motorSpeedLimit', Number(e.target.value))}
          />
        </div>
      );
    }
    if (sid === '03') {
      return (
        <div className="thresh-box">
          <div className="thresh-row tnum">
            <span>跌倒水平度阈值</span>
            <strong>{Math.round(thresholds.fallConf * 100)}%</strong>
          </div>
          <input
            type="range"
            min={25}
            max={90}
            step={5}
            value={Math.round(thresholds.fallConf * 100)}
            onChange={(e) => updateThreshold('fallConf', Number(e.target.value) / 100)}
          />
        </div>
      );
    }
    if (sid === '04') {
      return (
        <div className="thresh-box">
          <div className="thresh-row tnum">
            <span>激烈冲突概率阈值</span>
            <strong>{Math.round(thresholds.conflictScore * 100)}%</strong>
          </div>
          <input
            type="range"
            min={25}
            max={90}
            step={5}
            value={Math.round(thresholds.conflictScore * 100)}
            onChange={(e) => updateThreshold('conflictScore', Number(e.target.value) / 100)}
          />
        </div>
      );
    }
    if (sid === '05') {
      return (
        <div className="thresh-box">
          <div className="thresh-row tnum">
            <span>异常聚集人数 / 滞留秒数</span>
            <strong>≥ {thresholds.gatherMinPeople} 人 · {thresholds.gatherMinDwellSec} 秒</strong>
          </div>
          <input
            type="range"
            min={3}
            max={20}
            step={1}
            value={thresholds.gatherMinPeople}
            onChange={(e) => updateThreshold('gatherMinPeople', Number(e.target.value))}
          />
          <input
            type="range"
            min={2}
            max={25}
            step={1}
            value={thresholds.gatherMinDwellSec}
            onChange={(e) => updateThreshold('gatherMinDwellSec', Number(e.target.value))}
          />
        </div>
      );
    }
    if (sid === '06') {
      return (
        <div className="thresh-box">
          <div className="thresh-row tnum">
            <span>管制刀具置信阈值</span>
            <strong>≥ {Math.round(thresholds.knifeConf * 100)}%</strong>
          </div>
          <input
            type="range"
            min={20}
            max={90}
            step={5}
            value={Math.round(thresholds.knifeConf * 100)}
            onChange={(e) => updateThreshold('knifeConf', Number(e.target.value) / 100)}
          />
        </div>
      );
    }
    if (sid === '08') {
      return (
        <div className="thresh-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div
            style={{
              padding: '7px 9px',
              borderRadius: 7,
              background: thresholds.maskEnabled ? 'var(--sem-green-tint)' : 'var(--sem-amber-tint)',
              color: thresholds.maskEnabled ? 'var(--sem-green-ink)' : 'var(--sem-amber-ink)',
              fontSize: 11.5,
              lineHeight: 1.45,
            }}
          >
            {thresholds.maskEnabled
              ? `已由值班席手动开启布控（生效时段 ${thresholds.maskStart}–${thresholds.maskEnd}，常规衣着/口罩/汉服不提示）`
              : '合规默认关闭：按公安规范，特殊装束与遮面提示默认静默关闭，请核准时段后手动开启'}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-primary)' }}>
              布控状态：{thresholds.maskEnabled ? '已手动开启' : '已关闭（默认）'}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              {!thresholds.maskEnabled && (
                <button
                  type="button"
                  className="v-btn v-btn-xs"
                  onClick={() => {
                    updateThreshold('maskStart', '00:00');
                    updateThreshold('maskEnd', '23:59');
                    updateThreshold('maskEnabled', true);
                    api.putBindingEdge({ cameraId, serviceId: '08', enabled: true }).catch(() => {});
                    onToast('info', '已授权全时段开启遮面与超大件布控提示');
                  }}
                >
                  当前时段授权开启
                </button>
              )}
              <button
                type="button"
                className={thresholds.maskEnabled ? 'v-btn v-btn-xs' : 'v-btn-seal v-btn-xs'}
                onClick={() => {
                  const next = !thresholds.maskEnabled;
                  updateThreshold('maskEnabled', next);
                  api.putBindingEdge({ cameraId, serviceId: '08', enabled: next }).catch(() => {});
                  onToast('info', next ? `已开启遮面与大件布控（时段 ${thresholds.maskStart}–${thresholds.maskEnd}）` : '已恢复遮面与大件默认静默关闭');
                }}
              >
                {thresholds.maskEnabled ? '关闭布控' : '手动开启'}
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11.5, color: 'var(--ink-secondary)' }}>生效起止时段</span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <input
                type="time"
                className="v-input tnum"
                aria-label="布控起始时间"
                style={{ height: 26, fontSize: 11.5, padding: '0 6px', width: 102 }}
                value={thresholds.maskStart}
                onChange={(e) => updateThreshold('maskStart', e.target.value || '22:00')}
              />
              <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>至</span>
              <input
                type="time"
                className="v-input tnum"
                aria-label="布控结束时间"
                style={{ height: 26, fontSize: 11.5, padding: '0 6px', width: 102 }}
                value={thresholds.maskEnd}
                onChange={(e) => updateThreshold('maskEnd', e.target.value || '06:00')}
              />
            </div>
          </div>

          <div className="thresh-row tnum">
            <span>遮面/超大件置信阈值</span>
            <strong>≥ {Math.round(thresholds.maskParcelConf * 100)}%</strong>
          </div>
          <input
            type="range"
            min={20}
            max={90}
            step={5}
            value={Math.round(thresholds.maskParcelConf * 100)}
            onChange={(e) => updateThreshold('maskParcelConf', Number(e.target.value) / 100)}
          />
        </div>
      );
    }
    return null;
  };

  // Render clean, non-redundant right-hand data content
  const renderRightDataBody = () => {
    if (fusionMode) {
      return (
        <div className="fusion-board">
          <div className="fusion-banner">
            <span>同时并发运行 {activeServiceIds.length} 个已加载模型读取同一画面</span>
            <strong className="tnum" style={{ color: activeAlerts.length > 0 ? 'var(--sem-red-ink)' : 'var(--sem-green-ink)' }}>
              {activeAlerts.length > 0 ? `${activeAlerts.length} 项超阈值警报` : '全部低于阈值'}
            </strong>
          </div>

          <div className="fusion-cards">
            {activeServiceIds.map((sid) => {
              const th = getCapabilityTheme(sid);
              const res = liveMap[sid];
              const alert = Boolean(res?.ok && res.exceededThreshold);
              return (
                <div key={sid} className={`fusion-item ${alert ? 'is-alert' : ''}`}>
                  <div className="fusion-item-head">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12 }}>
                      <i className="demo-pill-dot" style={{ background: th.solid }} />
                      {th.name.replace(/^#\d{2}\s*/, '')}
                    </span>
                    <span
                      className="status-pill tnum"
                      style={{
                        background: !res?.ok ? 'var(--bg-subtle)' : alert ? 'var(--sem-red-tint)' : 'var(--sem-green-tint)',
                        color: !res?.ok ? 'var(--ink-muted)' : alert ? 'var(--sem-red-ink)' : 'var(--sem-green-ink)',
                      }}
                    >
                      {!res ? '推理中' : !res.ok ? '离线' : alert ? '超阈值警报' : `正常 · ${res.ms}ms`}
                    </span>
                  </div>
                  <div className="fusion-item-desc">
                    {res ? (res.ok ? (alert ? res.alertText : res.summaryText) : res.error) : '等待首帧返回...'}
                  </div>
                </div>
              );
            })}
          </div>
          {renderThresholdControl(primaryId)}
        </div>
      );
    }

    if (!primaryLive) {
      return <div className="rdata-empty">正在调用本地真实模型推理当前实景帧...</div>;
    }
    if (!primaryLive.ok) {
      return (
        <div className="rdata-offline">
          <strong>{primaryTheme.name} 当前不可用</strong>
          <span>{primaryLive.error}</span>
        </div>
      );
    }

    const raw = primaryLive.raw;

    // Dedicated Optical Health Inspection Board (for 雨滴异常 & 半遮挡异常!)
    if (primaryId === 'health') {
      const m = (raw.metrics ?? {}) as Record<string, unknown>;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="rdata-grid">
            <div className="rdata-kpi">
              <span>光学体检结论</span>
              <strong style={{ color: primaryLive.exceededThreshold ? 'var(--sem-amber-ink)' : 'var(--sem-green-ink)' }}>
                {String(raw.label ?? '画面正常')}
              </strong>
              <em>{String(raw.action ?? '镜头运行正常')}</em>
            </div>
            <div className="rdata-kpi">
              <span>清晰度 (Laplacian)</span>
              <strong className="tnum">{Number(m.sharpness_lap ?? 0).toFixed(1)}</strong>
              <em>数值越低代表镜头越模糊</em>
            </div>
            <div className="rdata-kpi">
              <span>雨滴水渍斑点</span>
              <strong className="tnum">{Number(m.raindrop_blobs ?? 0)} 个</strong>
              <em>纯 OpenCV 实时斑点检测</em>
            </div>
            <div className="rdata-kpi">
              <span>画面遮挡率 / 亮度</span>
              <strong className="tnum">{Number(m.occlusion_pct ?? 0).toFixed(1)}%</strong>
              <em>平均亮度 {Number(m.brightness ?? 0).toFixed(0)} · {primaryLive.ms}ms</em>
            </div>
          </div>
        </div>
      );
    }

    if (primaryId === '01') {
      return (
        <>
          <div className="rdata-grid">
            <div className="rdata-kpi">
              <span>警戒区实测人数</span>
              <strong className="tnum" style={{ color: primaryLive.exceededThreshold ? 'var(--sem-red-ink)' : 'var(--ink-primary)' }}>
                {Number(raw.count ?? 0)} 人
              </strong>
              <em>画面总计 {Number(raw.total ?? 0)} 人</em>
            </div>
            <div className="rdata-kpi">
              <span>告警判定 / 趋势</span>
              <strong>{primaryLive.exceededThreshold ? '超阈值预警' : String(raw.tierName ?? '正常')}</strong>
              <em>10秒趋势：{String(raw.trend ?? '平稳')}</em>
            </div>
            <div className="rdata-kpi">
              <span>断面进出流量</span>
              <strong className="tnum">+{Number(raw.flowIn ?? 0)} / -{Number(raw.flowOut ?? 0)}</strong>
              <em>净增 {Number(raw.flowNet ?? 0)} 人</em>
            </div>
            <div className="rdata-kpi">
              <span>ONNX 推理耗时</span>
              <strong className="tnum">{primaryLive.ms} ms</strong>
              <em>热力图已绑定 6×10 密度矩阵</em>
            </div>
          </div>
          {renderThresholdControl('01')}
        </>
      );
    }

    if (primaryId === '02') {
      const objs = Array.isArray(raw.objects)
        ? (raw.objects as Array<{ label?: string; kind?: string; group?: string; speed_kmh?: number; score?: number; inside?: boolean }>)
        : [];
      return (
        <>
          <div className="rdata-grid">
            <div className="rdata-kpi">
              <span>机动车 / 非机动</span>
              <strong className="tnum">{Number(raw.motor ?? 0)} / {Number(raw.bike ?? 0)}</strong>
              <em>行人 {Number(raw.walk ?? 0)} · 禁区占道 {Number(raw.occupied ?? 0)}</em>
            </div>
            <div className="rdata-kpi">
              <span>实测最高 / 平均车速</span>
              <strong className="tnum">{Number(raw.max_speed_kmh ?? 0).toFixed(1)} km/h</strong>
              <em>均速 {Number(raw.avg_speed_kmh ?? 0).toFixed(1)} km/h</em>
            </div>
            <div className="rdata-kpi">
              <span>超速 / 越界研判</span>
              <strong style={{ color: primaryLive.exceededThreshold ? 'var(--sem-red-ink)' : 'var(--sem-green-ink)' }}>
                {primaryLive.exceededThreshold ? '触发交通预警' : '通行正常'}
              </strong>
              <em>260ms 高频抽帧追踪</em>
            </div>
            <div className="rdata-kpi">
              <span>单帧实测耗时</span>
              <strong className="tnum">{primaryLive.ms} ms</strong>
              <em>检出 {objs.length} 个中文标定目标</em>
            </div>
          </div>
          {renderThresholdControl('02')}
          {objs.length > 0 && (
            <div className="rdata-list">
              <div className="rdata-list-head">实测画面目标速度明细</div>
              {objs.slice(0, 5).map((o, i) => (
                <div key={i} className="rdata-list-row tnum">
                  <span>{toChineseLabel(o.label || o.kind || o.group, '目标')}</span>
                  <span>{o.inside ? '禁行区内' : '外围通道'}</span>
                  <strong>
                    {typeof o.speed_kmh === 'number' && o.speed_kmh > 0.5
                      ? `${o.speed_kmh.toFixed(1)} km/h`
                      : `${Math.round((o.score ?? 0) * 100)}%`}
                  </strong>
                </div>
              ))}
            </div>
          )}
        </>
      );
    }

    if (primaryId === '06') {
      return (
        <>
          <div className="rdata-grid">
            <div className="rdata-kpi">
              <span>刀具检出状态</span>
              <strong style={{ color: primaryLive.exceededThreshold ? 'var(--sem-red-ink)' : 'var(--sem-green-ink)' }}>
                {primaryLive.exceededThreshold ? `检出 ${primaryLive.boxes.length} 处危险物` : '当前帧安全'}
              </strong>
              <em>Apple MPS 双段核验</em>
            </div>
            <div className="rdata-kpi">
              <span>最高置信 / 耗时</span>
              <strong className="tnum">{Math.round(Number(raw.max_score ?? 0) * 100)}%</strong>
              <em>耗时 {primaryLive.ms} ms</em>
            </div>
          </div>
          {primaryLive.zoomCropB64 && (
            <div className="rdata-zoom-box">
              <div className="rdata-list-head">刀具局部特写放大核验图</div>
              <img
                src={`data:image/jpeg;base64,${primaryLive.zoomCropB64}`}
                alt="疑似管制刀具局部放大"
                style={{ width: '100%', maxHeight: 118, objectFit: 'contain', background: '#0B101B', display: 'block' }}
              />
            </div>
          )}
          {renderThresholdControl('06')}
        </>
      );
    }

    return (
      <>
        <div className="rdata-grid">
          <div className="rdata-kpi">
            <span>实测状态</span>
            <strong style={{ color: primaryLive.exceededThreshold ? 'var(--sem-red-ink)' : 'var(--sem-green-ink)' }}>
              {primaryLive.exceededThreshold ? '超阈值预警' : '正常运行'}
            </strong>
            <em>{primaryLive.summaryText}</em>
          </div>
          <div className="rdata-kpi">
            <span>框选与耗时</span>
            <strong className="tnum">{primaryLive.boxes.length} 框 · {primaryLive.ms} ms</strong>
            <em>100% 本地真实模型输出</em>
          </div>
        </div>
        {renderThresholdControl(primaryId)}
      </>
    );
  };

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8, overflow: 'hidden' }}>
      {/* Top Action Bar */}
      <div
        className="v-panel"
        style={{
          padding: '7px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <button type="button" className="v-btn v-btn-xs" onClick={onBack}>
            ← 返回列表
          </button>
          <KubaiIcon name={cam.isVirtualDemo ? 'video' : 'cctv'} size={17} color="#00B0C2" trigger="none" />
          <span style={{ fontWeight: 600, fontSize: 13.5, color: 'var(--ink-primary)' }}>{cam.name}</span>
          <span
            className="status-pill tnum"
            style={{
              background: activeAlerts.length > 0 ? 'var(--sem-red-tint)' : 'var(--sem-green-tint)',
              color: activeAlerts.length > 0 ? 'var(--sem-red-ink)' : 'var(--sem-green-ink)',
            }}
          >
            <i className="dot" />
            {fusionMode
              ? `融合 ${activeServiceIds.length} 模型 · ${mergedBoxes.length} 框`
              : primaryLive?.ok
                ? `${primaryTheme.name} ${primaryLive.ms}ms · ${mergedBoxes.length} 框`
                : PROTOCOL_LABELS[cam.protocol] ?? '就绪'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div className="v-segmented">
            <button
              type="button"
              className={`v-seg-btn ${!fusionMode ? 'is-active' : ''}`}
              onClick={() => setFusionMode(false)}
            >
              单模型精测
            </button>
            <button
              type="button"
              className={`v-seg-btn ${fusionMode ? 'is-active' : ''}`}
              onClick={() => setFusionMode(true)}
              title="所有已开启且已加载的模型同时读取当前同一帧画面并输出超阈值警报"
            >
              多模型融合并发
            </button>
          </div>

          <button
            type="button"
            className={`v-btn v-btn-xs ${showHeatmap ? 'is-selected-chip' : ''}`}
            onClick={() => setShowHeatmap((v) => !v)}
          >
            热力图：{showHeatmap ? '开' : '关'}
          </button>
          <button type="button" className="v-btn v-btn-xs" onClick={() => setShowOverlay((v) => !v)}>
            {showOverlay ? '隐藏画框' : '显示画框'}
          </button>
          <button type="button" className="v-btn v-btn-xs" onClick={() => setAutoInfer((v) => !v)}>
            实时推理：{autoInfer ? '开' : '关'}
          </button>

          <input
            ref={uploadInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            style={{ display: 'none' }}
            onChange={handleUploadTestPhoto}
          />
          <button
            type="button"
            className={`v-btn v-btn-xs ${testPhoto ? 'is-selected-chip' : ''}`}
            disabled={inferring}
            onClick={() => uploadInputRef.current?.click()}
            title="上传本地 JPG/PNG 测试图片，直接通过当前算法真实推理并叠加检测框与指标"
          >
            <KubaiIcon name="camera" size={13} color="#499DEE" trigger="none" />
            上传测试图
          </button>
          {testPhoto && (
            <button
              type="button"
              className="v-btn v-btn-xs"
              onClick={clearTestPhoto}
              title="退出单图测试，恢复实时视频流推理"
            >
              返回视频流
            </button>
          )}
          <button
            type="button"
            className="v-btn v-btn-xs"
            onClick={() => {
              const targetSvc = activeDemo.serviceId === 'health' ? '06' : activeDemo.serviceId;
              const svcItem = services.find((s) => s.service.serviceId === targetSvc);
              if (svcItem?.online) {
                window.open(
                  getStandaloneWorkbenchUrl(targetSvc, svcItem.service.port),
                  '_blank',
                  'noopener,noreferrer',
                );
              } else {
                onToast('info', '专项子进程离线待机中，已打开主控算法参数配置页');
                onNavigate(`/capabilities?service=${targetSvc}`);
              }
            }}
            title="打开当前算法原生专项精调台（含手绘禁行区、持续倒地计时、白名单防区、四级阈值等完整工具）"
          >
            专项完整台 ↗
          </button>

          {(cam.protocol === 'browser_webrtc' || cam.protocol === 'usb_uvc') ? (
            <button type="button" className="v-btn-seal v-btn-xs" onClick={handleToggleWebcam}>
              {webcamActive ? '关闭本机摄像头' : '开启本机摄像头'}
            </button>
          ) : (
            <button
              type="button"
              className="v-btn v-btn-xs"
              onClick={async () => {
                const nextEnabled = cam.enabled === false;
                try {
                  await api.patchCamera(cam.id, { enabled: nextEnabled });
                  if (nextEnabled) await api.startCamera(cam.id).catch(() => {});
                  else await api.stopCamera(cam.id).catch(() => {});
                  await Promise.all([loadDetail(), onGlobalRefresh()]);
                  onToast('info', nextEnabled ? `已开启点位：${cam.name}` : `已关闭点位：${cam.name}`);
                } catch (err) {
                  onToast('error', err instanceof Error ? err.message : '状态切换失败');
                }
              }}
            >
              {cam.enabled === false ? '开启摄像头' : '关闭摄像头'}
            </button>
          )}
          {cam.id !== 'CAM-DEMO-01' && (
            <button
              type="button"
              className="v-btn-ghost v-btn-xs"
              style={{ color: 'var(--sem-red-ink)' }}
              onClick={async () => {
                if (!window.confirm(`确认删除摄像头「${cam.name} (${cam.id})」？`)) return;
                try {
                  await api.stopCamera(cam.id).catch(() => {});
                  await api.deleteCamera(cam.id);
                  await onGlobalRefresh();
                  onToast('info', `已删除摄像头：${cam.name}`);
                  onBack();
                } catch (err) {
                  onToast('error', err instanceof Error ? err.message : '删除失败');
                }
              }}
            >
              删除点位
            </button>
          )}
          <button
            type="button"
            className="v-btn-seal v-btn-xs"
            disabled={inferring}
            onClick={() => runInferenceTick(true)}
          >
            {inferring ? '推理中...' : '单帧实测'}
          </button>
        </div>
      </div>

      {/* Cleaned Real Demo Scene Switcher (01..06, 08 + 2 Optical Health Demos; no 07/09 clutter) */}
      {cam.isVirtualDemo && (
        <div className="demo-scene-strip" role="tablist" aria-label="实景与镜头体检演示切换">
          <span className="demo-scene-prefix">实景切换：</span>
          {CAMERA_DEMOS.map((sc) => {
            const loaded = sc.serviceId === 'health' || isModelLoaded(sc.serviceId);
            const dotColor =
              sc.serviceId === 'health'
                ? '#E5A124'
                : loaded
                  ? getCapabilityTheme(sc.serviceId).solid
                  : '#CBD5E1';
            const active = sc.key === activeDemoKey;
            return (
              <button
                key={sc.key}
                type="button"
                role="tab"
                aria-selected={active}
                className={`demo-scene-pill ${active ? 'is-active' : ''} ${!loaded ? 'is-unloaded' : ''}`}
                style={{ '--pill-accent': dotColor } as React.CSSProperties}
                onClick={() => handleSelectDemoScene(sc)}
              >
                <i className="demo-pill-dot" style={{ background: dotColor }} />
                {sc.label}
                {!loaded && <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>(已卸载)</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* FIXED 2-Column Split Workbench */}
      <div className="detail-layout">
        {/* LEFT COLUMN: Pixel-Accurate Video + Heatmap + Real Boxes + Latest-on-Top Anomaly Stream */}
        <div className="detail-left">
          <div className="detail-stage-wrap is-compact-video">
            <canvas ref={canvasRef} style={{ display: 'none' }} />

            <div className="detail-media-fit" style={{ aspectRatio: `${testPhoto ? testPhoto.w : videoDims.w} / ${testPhoto ? testPhoto.h : videoDims.h}` }}>
              {testPhoto ? (
                <img
                  src={testPhoto.url}
                  alt={testPhoto.name}
                  style={{ width: '100%', height: '100%', objectFit: 'fill', display: 'block' }}
                />
              ) : cam.isVirtualDemo && !videoError ? (
                <video
                  ref={videoRef}
                  key={videoSrc}
                  src={videoSrc}
                  autoPlay
                  muted
                  loop
                  playsInline
                  controls={false}
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    if (v.videoWidth > 0 && v.videoHeight > 0) {
                      setVideoDims({ w: v.videoWidth, h: v.videoHeight });
                    }
                  }}
                  onLoadedData={() => setVideoReady(true)}
                  onError={() => setVideoError(true)}
                  style={{ width: '100%', height: '100%', objectFit: 'fill', display: 'block' }}
                />
              ) : cam.protocol === 'browser_webrtc' || cam.protocol === 'usb_uvc' ? (
                <video
                  ref={videoRef}
                  autoPlay
                  muted
                  playsInline
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    if (v.videoWidth > 0 && v.videoHeight > 0) {
                      setVideoDims({ w: v.videoWidth, h: v.videoHeight });
                    }
                  }}
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'fill',
                    display: webcamActive ? 'block' : 'none',
                  }}
                />
              ) : runtime.hasFrame ? (
                <img
                  src={`/api/cameras/${encodeURIComponent(cam.id)}/stream.mjpg`}
                  alt={cam.name}
                  style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
                />
              ) : null}

              {/* Real Thermal Density Heatmap Layer */}
              <canvas
                ref={heatmapRef}
                className="heatmap-canvas"
                style={{ opacity: showHeatmap ? 0.62 : 0 }}
              />

              {/* 100% Real Model Bounding Boxes + Skeleton + ROI Overlay */}
              {showOverlay && (
                <svg className="video-bbox-overlay" viewBox="0 0 1000 1000" preserveAspectRatio="none">
                  {activeResults.map((res) => (
                    <React.Fragment key={res.serviceId}>
                      {res.roiPoly && res.roiPoly.length >= 3 && (
                        <polygon
                          points={res.roiPoly
                            .map(([px, py]) => `${(px * 1000).toFixed(1)},${(py * 1000).toFixed(1)}`)
                            .join(' ')}
                          fill="rgba(0, 167, 224, 0.05)"
                          stroke="#00A7E0"
                          strokeWidth="2"
                          strokeDasharray="10 6"
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                      {typeof res.gateY === 'number' && (
                        <line
                          x1="40"
                          y1={res.gateY * 1000}
                          x2="960"
                          y2={res.gateY * 1000}
                          stroke="#38BDF8"
                          strokeWidth="2"
                          strokeDasharray="8 6"
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                      {res.clusters?.map((c, idx) => (
                        <ellipse
                          key={`cl-${res.serviceId}-${idx}`}
                          cx={c.cx * 1000}
                          cy={c.cy * 1000}
                          rx={c.r * 1000}
                          ry={c.r * 1000 * (videoDims.w / Math.max(1, videoDims.h))}
                          fill={c.confirmed ? 'rgba(227,111,118,0.14)' : 'rgba(214,137,16,0.12)'}
                          stroke={c.confirmed ? '#E36F76' : '#D68910'}
                          strokeWidth="2.2"
                          strokeDasharray="6 4"
                          vectorEffect="non-scaling-stroke"
                        />
                      ))}
                      {res.skeleton && (
                        <g>
                          {res.skeleton.edges.map(([a, b], i) => {
                            const ja = res.skeleton?.joints[a];
                            const jb = res.skeleton?.joints[b];
                            if (!ja || !jb || ja[2] < 0.15 || jb[2] < 0.15) return null;
                            return (
                              <line
                                key={`sk-e-${i}`}
                                x1={ja[0] * 1000}
                                y1={ja[1] * 1000}
                                x2={jb[0] * 1000}
                                y2={jb[1] * 1000}
                                stroke={res.skeleton?.color || '#00D4AA'}
                                strokeWidth="2.4"
                                vectorEffect="non-scaling-stroke"
                              />
                            );
                          })}
                          {res.skeleton.joints.map((j, i) =>
                            j[2] >= 0.15 ? (
                              <circle
                                key={`sk-j-${i}`}
                                cx={j[0] * 1000}
                                cy={j[1] * 1000}
                                r="5"
                                fill="#FFFFFF"
                                stroke={res.skeleton?.color || '#00D4AA'}
                                strokeWidth="2"
                                vectorEffect="non-scaling-stroke"
                              />
                            ) : null,
                          )}
                        </g>
                      )}
                    </React.Fragment>
                  ))}

                  {mergedBoxes.map((b) => (
                    <rect
                      key={b.id}
                      x={b.x1 * 1000}
                      y={b.y1 * 1000}
                      width={Math.max(14, (b.x2 - b.x1) * 1000)}
                      height={Math.max(18, (b.y2 - b.y1) * 1000)}
                      fill={b.color}
                      fillOpacity={b.priority === 'normal' ? '0.03' : '0.06'}
                      stroke={b.color}
                      strokeWidth={b.priority === 'normal' ? '1.5' : '2'}
                      strokeDasharray={b.dashed ? '6 4' : undefined}
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                </svg>
              )}

              {/* Crisp Chinese HTML Labels: prioritize alert/key targets so dense crowds stay super readable */}
              {showOverlay && (
                <div className="video-bbox-labels" aria-hidden="true">
                  {mergedBoxes
                    .filter((b) => mergedBoxes.length <= 12 || b.priority !== 'normal')
                    .slice(0, 24)
                    .map((b) => (
                      <span
                        key={`lbl-${b.id}`}
                        className="video-bbox-tag tnum"
                        style={{
                          left: `${(b.x1 * 100).toFixed(2)}%`,
                          top: `${Math.max(1.5, b.y1 * 100 - 4.2).toFixed(2)}%`,
                          background: b.color,
                        }}
                      >
                        {b.label}
                        {typeof b.score === 'number' ? ` ${Math.round(b.score * 100)}%` : ''}
                      </span>
                    ))}
                </div>
              )}
            </div>

            {/* Minimal Top HUD + Instant Threshold Alert Banner */}
            {showOverlay && (
              <div className="live-hud-top">
                <span className="hud-badge">
                  <span className="status-dot" style={{ background: activeAlerts.length > 0 ? '#E36F76' : '#39B26F' }} />
                  {fusionMode ? `多模型融合 · ${activeServiceIds.length} 路并行` : `${activeDemo.label} · 真实模型直推`} · 第 {frameCount} 帧
                </span>
                {activeAlerts.length > 0 ? (
                  <span className="hud-badge is-hud-alert">
                    警报：{activeAlerts[0].alertText}
                  </span>
                ) : (
                  <span className="hud-badge tnum">
                    实测 {mergedBoxes.length} 框 {showHeatmap ? '· 热力图开' : ''}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Instant Latest-on-Top Anomaly & Model Output Stream */}
          <section className="v-panel detail-data-panel">
            <div className="detail-data-tabs">
              <span className="detail-feed-title">
                <i className="dot-live" />
                实时异常与模型检出（最新置顶 · 超阈值自动同步至人工复核台）
              </span>
              <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
                <div className="v-segmented" style={{ height: 24 }}>
                  <button
                    type="button"
                    className={`v-seg-btn ${feedScope === 'live' ? 'is-active' : ''}`}
                    style={{ height: 18, fontSize: 11, padding: '0 7px' }}
                    onClick={() => {
                      setFeedScope('live');
                      if (feedScrollRef.current) feedScrollRef.current.scrollTop = 0;
                    }}
                  >
                    本场景实时 ({liveLogs.length})
                  </button>
                  <button
                    type="button"
                    className={`v-seg-btn ${feedScope === 'all' ? 'is-active' : ''}`}
                    style={{ height: 18, fontSize: 11, padding: '0 7px' }}
                    onClick={() => {
                      setFeedScope('all');
                      if (feedScrollRef.current) feedScrollRef.current.scrollTop = 0;
                    }}
                  >
                    含历史台账 ({liveLogs.length + detail.alerts.length})
                  </button>
                </div>
              </div>
            </div>

            <div className="detail-scroll-feed" ref={feedScrollRef}>
              <table className="v-table">
                <thead>
                  <tr>
                    <SortableTh sortKey="time" sort={feedSort} onToggle={toggleFeedSort} style={{ width: 78 }}>
                      时间
                    </SortableTh>
                    <SortableTh sortKey="module" sort={feedSort} onToggle={toggleFeedSort} style={{ width: 92 }}>
                      模块
                    </SortableTh>
                    <SortableTh sortKey="detail" sort={feedSort} onToggle={toggleFeedSort}>
                      实时检出与超阈值警报详情
                    </SortableTh>
                    <SortableTh sortKey="metric" sort={feedSort} onToggle={toggleFeedSort} style={{ width: 98 }}>
                      耗时 / 框数
                    </SortableTh>
                    <SortableTh sortKey="verdict" sort={feedSort} onToggle={toggleFeedSort} style={{ width: 78 }}>
                      判定
                    </SortableTh>
                  </tr>
                </thead>
                <tbody>
                  {sortedFeedRows.map((row) => (
                    <tr
                      key={row.rowKey}
                      className={
                        row.clickEventId
                          ? 'is-clickable'
                          : feedSort.dir === 'none' && row.isFreshTop
                            ? 'is-fresh-row'
                            : undefined
                      }
                      onClick={
                        row.clickEventId
                          ? () => onNavigate(`/review?event=${encodeURIComponent(row.clickEventId!)}`)
                          : undefined
                      }
                    >
                      <td className="tnum" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        {formatClockTime(row.ts)}
                      </td>
                      <td>
                        <span className="cap-chip" style={{ background: row.chipTint, color: row.chipInk }}>
                          {row.moduleLabel}
                        </span>
                      </td>
                      <td>
                        <div
                          style={{
                            fontWeight: row.isAlertHighlight ? 600 : 500,
                            color: row.isAlertHighlight ? 'var(--sem-red-ink)' : 'var(--ink-primary)',
                          }}
                        >
                          {row.primaryText}
                        </div>
                        {row.subText && (
                          <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{row.subText}</div>
                        )}
                      </td>
                      <td className="tnum" style={{ fontSize: 11.5, color: 'var(--ink-secondary)' }}>
                        {row.metricText}
                      </td>
                      <td>
                        <span
                          className="status-pill"
                          style={{
                            background: row.verdictTint,
                            color: row.verdictInk,
                          }}
                        >
                          {row.verdictLabel}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* FIXED RIGHT COLUMN: Collapsible AI Switches (linked with Load/Unload!) + Clean Live Data Board (ZERO duplicate 9-chip selector!) */}
        <div className="detail-right">
          <section className={`v-panel ai-accordion-panel ${aiConfigOpen ? 'is-open' : 'is-collapsed'}`}>
            <div className="v-panel-head" style={{ cursor: 'pointer' }} onClick={() => setAiConfigOpen((v) => !v)}>
              <h2 className="v-panel-title">
                <KubaiIcon name="layers" size={14} color="#9B85EA" trigger="none" />
                本路开启的 AI 算法 ({enabledLoadedCount}/{services.length})
              </h2>
              <button
                type="button"
                className="v-btn v-btn-xs"
                onClick={(e) => {
                  e.stopPropagation();
                  setAiConfigOpen((v) => !v);
                }}
              >
                {aiConfigOpen ? '收起开关 ▴' : '展开开关 ▾'}
              </button>
            </div>

            {aiConfigOpen && (
              <div className="ai-accordion-body">
                {services.map((item) => {
                  const { service, enabled, online, pingMs } = item;
                  const loaded = isModelLoaded(service.serviceId);
                  const theme = getCapabilityTheme(service.serviceId);
                  const effectiveOn = loaded && enabled;
                  return (
                    <div
                      key={service.serviceId}
                      className="svc-row-item"
                      style={{ opacity: loaded ? (enabled ? 1 : 0.72) : 0.48 }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <KubaiIcon name={theme.icon} size={14} color={loaded ? theme.solid : '#94A3B8'} trigger="none" />
                          <span style={{ fontWeight: 600, fontSize: 12, color: 'var(--ink-primary)' }}>
                            {service.name.replace(/^#\d{2}\s*/, '')}
                          </span>
                          <span
                            className="status-pill tnum"
                            style={{
                              background: !loaded
                                ? 'var(--bg-subtle)'
                                : online
                                  ? 'var(--sem-green-tint)'
                                  : 'var(--bg-subtle)',
                              color: !loaded
                                ? 'var(--ink-muted)'
                                : online
                                  ? 'var(--sem-green-ink)'
                                  : 'var(--ink-muted)',
                            }}
                          >
                            {!loaded ? '已卸载' : online ? `${pingMs}ms` : '离线'}
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={effectiveOn}
                          className="v-switch"
                          data-checked={effectiveOn ? 'true' : 'false'}
                          disabled={!loaded || savingSvcId === service.serviceId}
                          title={loaded ? '开启或关闭该路检测' : '模型已卸载，请先在左下角「算力与模型」加载'}
                          onClick={() => handleToggleService(service.serviceId, !enabled)}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Clean Live Data & Threshold Panel (NO redundant 9-chip picker!) */}
          <section className="v-panel rdata-panel">
            <div className="v-panel-head">
              <h2 className="v-panel-title">
                <KubaiIcon name={fusionMode ? 'layers' : primaryTheme.icon} size={15} color={fusionMode ? '#9B85EA' : primaryTheme.solid} trigger="none" />
                {fusionMode ? '多模型融合监测与阈值预警' : `实时数据与阈值 · ${primaryTheme.name}`}
              </h2>
              <button type="button" className="v-btn v-btn-xs" onClick={() => onNavigate('/capabilities')}>
                全部阈值 →
              </button>
            </div>

            <div className="rdata-body">
              {renderRightDataBody()}

              {!fusionMode && (
                <div className="rdata-chart-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--ink-muted)', marginBottom: 4 }}>
                    <span>
                      {primaryId === '02'
                        ? '实测车速变化曲线 (km/h)'
                        : primaryId === '01' || primaryId === '05'
                          ? '实测人数变化曲线'
                          : primaryId === 'health'
                            ? '光学清晰度曲线 (Laplacian)'
                            : '真实模型输出实时曲线'}
                    </span>
                    <span className="tnum">已采样 {series.length} 帧</span>
                  </div>
                  {sparkPath ? (
                    <svg viewBox="0 0 280 58" width="100%" height="58" style={{ display: 'block' }}>
                      <line x1="0" y1="54" x2="280" y2="54" stroke="var(--border-subtle)" strokeWidth="1" />
                      <polyline
                        fill="none"
                        stroke={primaryTheme.solid}
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={sparkPath}
                      />
                    </svg>
                  ) : (
                    <div style={{ height: 58, display: 'grid', placeItems: 'center', fontSize: 11.5, color: 'var(--ink-muted)' }}>
                      累积 2 帧真实输出后绘制实时曲线...
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
