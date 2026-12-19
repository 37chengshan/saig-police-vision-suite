import * as React from 'react';
import { api } from '../api/client';
import { CAPABILITY_ORDER, getCapabilityTheme, type AlertRecord, type ReviewAuditRecord } from '../types';

export interface ModelThresholds {
  crowdWarnCount: number;     // #01 警戒人数阈值
  bikeSpeedLimit: number;     // #02 非机动车限速 km/h
  motorSpeedLimit: number;    // #02 机动车限速 km/h
  fallConf: number;           // #03 跌倒判定置信度 0..1
  conflictScore: number;      // #04 冲突概率阈值 0..1
  gatherMinPeople: number;    // #05 聚集最少人数
  gatherMinDwellSec: number;  // #05 聚集滞留秒数
  knifeConf: number;          // #06 管制刀具置信度 0..1
  reidMinScore: number;       // #07 跨镜最小相似度 0..1
  maskParcelConf: number;     // #08 遮面/大件置信度 0..1
  maskEnabled: boolean;       // #08 布控提示开关（按公安合规红线默认关闭，由值班员在核准时段手动开启）
  maskStart: string;          // #08 生效开始时间 HH:MM
  maskEnd: string;            // #08 生效结束时间 HH:MM
  clipMinPct: number;         // #09 语图快搜最低匹配度 %
}

export const DEFAULT_THRESHOLDS: ModelThresholds = {
  crowdWarnCount: 20,
  bikeSpeedLimit: 15,
  motorSpeedLimit: 20,
  fallConf: 0.55,
  conflictScore: 0.55,
  gatherMinPeople: 5,
  gatherMinDwellSec: 5,
  knifeConf: 0.45,
  reidMinScore: 0.38,
  maskParcelConf: 0.45,
  maskEnabled: false,
  maskStart: '22:00',
  maskEnd: '06:00',
  clipMinPct: 35,
};

export interface LiveReviewBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label: string;
  color: string;
  score?: number;
}

export interface LiveReviewAlert extends AlertRecord {
  isLiveDemo: true;
  /** Up to 11 sequential real JPEG data URLs (-5..+5 frames) captured from the camera */
  frames?: string[];
  /** Real demo video source for scrubbing ±5 before/after frames directly in /review */
  videoUrl?: string;
  /** Trigger timestamp in seconds within videoUrl */
  videoTimeSec?: number;
  liveBoxes?: LiveReviewBox[];
  reviewedBy?: string;
  reviewedAtMs?: number;
  reviewReason?: string;
}

const DEFAULT_LOADED: Record<string, boolean> = Object.fromEntries(
  CAPABILITY_ORDER.map((id) => [id, true]),
);

const STORAGE_KEY = 'saig-vms-model-control-v1';
const LIVE_REVIEW_STORAGE_KEY = 'saig-vms-live-reviews-v2';

interface PersistedControl {
  loaded: Record<string, boolean>;
  thresholds: ModelThresholds;
}

interface PersistedLiveReviews {
  alerts: LiveReviewAlert[];
  audits: ReviewAuditRecord[];
}

function readStored(): PersistedControl {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { loaded: { ...DEFAULT_LOADED }, thresholds: { ...DEFAULT_THRESHOLDS } };
    const parsed = JSON.parse(raw) as Partial<PersistedControl>;
    return {
      loaded: { ...DEFAULT_LOADED, ...(parsed.loaded ?? {}) },
      // 合规红线：#08 每次进入/刷新页面默认处于关闭状态，须由值班员核准时段后手动开启
      thresholds: { ...DEFAULT_THRESHOLDS, ...(parsed.thresholds ?? {}), maskEnabled: false },
    };
  } catch {
    return { loaded: { ...DEFAULT_LOADED }, thresholds: { ...DEFAULT_THRESHOLDS } };
  }
}

function readStoredLiveReviews(): PersistedLiveReviews {
  try {
    const raw = window.localStorage.getItem(LIVE_REVIEW_STORAGE_KEY);
    if (!raw) return { alerts: [], audits: [] };
    const parsed = JSON.parse(raw) as Partial<PersistedLiveReviews>;
    return {
      alerts: Array.isArray(parsed.alerts) ? parsed.alerts : [],
      audits: Array.isArray(parsed.audits) ? parsed.audits : [],
    };
  } catch {
    return { alerts: [], audits: [] };
  }
}

export type LiveReviewAlertInput = Omit<
  LiveReviewAlert,
  'isLiveDemo' | 'version' | 'lng' | 'lat' | 'serviceName' | 'severity' | 'metrics' | 'lastBurstCount'
> &
  Partial<Pick<AlertRecord, 'lng' | 'lat' | 'serviceName' | 'severity' | 'metrics' | 'lastBurstCount'>>;

export interface ModelControlContextValue {
  loadedModels: Record<string, boolean>;
  thresholds: ModelThresholds;
  isModelLoaded: (serviceId: string) => boolean;
  setModelLoaded: (serviceId: string, loaded: boolean) => void;
  updateThreshold: <K extends keyof ModelThresholds>(key: K, value: ModelThresholds[K]) => void;
  resetThresholds: () => void;
  /** Live real-model alerts captured from CameraDetailPage or cyclic real-video review feed */
  liveReviewAlerts: LiveReviewAlert[];
  liveAudits: ReviewAuditRecord[];
  pushLiveReviewAlert: (alert: LiveReviewAlertInput) => void;
  actOnLiveReviewAlert: (
    eventId: string,
    action: 'confirm' | 'falseAlarm' | 'resolve' | 'reopen',
    reason: string,
  ) => ReviewAuditRecord | null;
}

const ModelControlContext = React.createContext<ModelControlContextValue | null>(null);

export function ModelControlProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<PersistedControl>(() => readStored());
  const initialReviewsRef = React.useRef<PersistedLiveReviews | null>(null);
  if (!initialReviewsRef.current) {
    initialReviewsRef.current = readStoredLiveReviews();
  }
  const [liveReviewAlerts, setLiveReviewAlerts] = React.useState<LiveReviewAlert[]>(
    () => initialReviewsRef.current?.alerts ?? [],
  );
  const [liveAudits, setLiveAudits] = React.useState<ReviewAuditRecord[]>(
    () => initialReviewsRef.current?.audits ?? [],
  );

  React.useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota
    }
  }, [state]);

  // Persist live/demo alerts & review audit records across page reloads (omit bulky base64 frame arrays to keep storage compact)
  React.useEffect(() => {
    try {
      const compactAlerts = liveReviewAlerts.slice(0, 24).map(({ frames: _frames, ...rest }) => rest);
      window.localStorage.setItem(
        LIVE_REVIEW_STORAGE_KEY,
        JSON.stringify({
          alerts: compactAlerts,
          audits: liveAudits.slice(0, 60),
        }),
      );
    } catch {
      // ignore storage quota
    }
  }, [liveReviewAlerts, liveAudits]);

  // Sync persisted model loaded states to Rust VMS backend on mount so /api/topology & /api/vms/models/state remain 100% aligned
  const didSyncBackendRef = React.useRef(false);
  React.useEffect(() => {
    if (didSyncBackendRef.current) return;
    didSyncBackendRef.current = true;
    for (const sid of CAPABILITY_ORDER) {
      const loaded = state.loaded[sid] !== false;
      if (!loaded) {
        api.setModelState(sid, false).catch(() => {});
      }
    }
  }, [state.loaded]);

  const isModelLoaded = React.useCallback(
    (serviceId: string) => state.loaded[serviceId] !== false,
    [state.loaded],
  );

  const setModelLoaded = React.useCallback((serviceId: string, loaded: boolean) => {
    setState((prev) => ({
      ...prev,
      loaded: { ...prev.loaded, [serviceId]: loaded },
    }));
    api.setModelState(serviceId, loaded).catch(() => {});
  }, []);

  const updateThreshold = React.useCallback(
    <K extends keyof ModelThresholds>(key: K, value: ModelThresholds[K]) => {
      setState((prev) => ({
        ...prev,
        thresholds: { ...prev.thresholds, [key]: value },
      }));
    },
    [],
  );

  const resetThresholds = React.useCallback(() => {
    setState((prev) => ({
      ...prev,
      thresholds: { ...DEFAULT_THRESHOLDS },
    }));
  }, []);

  const pushLiveReviewAlert = React.useCallback((alert: LiveReviewAlertInput) => {
    setLiveReviewAlerts((prev) => {
      // Never overwrite an already-reviewed alert with the same eventId on reload or re-seed!
      const existing = prev.find((x) => x.eventId === alert.eventId);
      if (existing && existing.state !== 'pending') {
        return prev;
      }
      const next: LiveReviewAlert = {
        lng: 114.3042,
        lat: 30.5896,
        serviceName: getCapabilityTheme(alert.serviceId).name,
        severity: Math.round(alert.priorityScore),
        metrics: {},
        lastBurstCount: 1,
        ...alert,
        isLiveDemo: true,
        version: existing ? existing.version : 1,
      };
      return [next, ...prev.filter((x) => x.eventId !== alert.eventId)].slice(0, 24);
    });
  }, []);

  const actOnLiveReviewAlert = React.useCallback(
    (
      eventId: string,
      action: 'confirm' | 'falseAlarm' | 'resolve' | 'reopen',
      reason: string,
    ): ReviewAuditRecord | null => {
      const nextStateMap = {
        confirm: 'confirmed',
        falseAlarm: 'falseAlarm',
        resolve: 'resolved',
        reopen: 'pending',
      } as const;
      const nextState = nextStateMap[action];
      const nowMs = Date.now();
      const reqId = `live-aud-${nowMs}-${Math.random().toString(36).slice(2, 6)}`;
      let beforeState = 'pending';
      let nextVersion = 2;

      setLiveReviewAlerts((prev) =>
        prev.map((a) => {
          if (a.eventId !== eventId) return a;
          beforeState = a.state;
          nextVersion = a.version + 1;
          return {
            ...a,
            state: nextState,
            version: nextVersion,
            reviewedBy: '值班席-01',
            reviewedAtMs: nowMs,
            reviewReason: reason,
          };
        }),
      );

      const auditRec: ReviewAuditRecord = {
        requestId: reqId,
        eventId,
        actor: '值班席-01',
        action,
        beforeState,
        afterState: nextState,
        reason,
        version: nextVersion,
        reviewedAtMs: nowMs,
      };

      setLiveAudits((prev) => [auditRec, ...prev.filter((x) => x.requestId !== reqId).slice(0, 59)]);
      return auditRec;
    },
    [],
  );

  const value = React.useMemo<ModelControlContextValue>(
    () => ({
      loadedModels: state.loaded,
      thresholds: state.thresholds,
      isModelLoaded,
      setModelLoaded,
      updateThreshold,
      resetThresholds,
      liveReviewAlerts,
      liveAudits,
      pushLiveReviewAlert,
      actOnLiveReviewAlert,
    }),
    [
      state.loaded,
      state.thresholds,
      isModelLoaded,
      setModelLoaded,
      updateThreshold,
      resetThresholds,
      liveReviewAlerts,
      liveAudits,
      pushLiveReviewAlert,
      actOnLiveReviewAlert,
    ],
  );

  return <ModelControlContext.Provider value={value}>{children}</ModelControlContext.Provider>;
}

export function useModelControl(): ModelControlContextValue {
  const ctx = React.useContext(ModelControlContext);
  if (!ctx) {
    throw new Error('useModelControl must be used inside ModelControlProvider');
  }
  return ctx;
}

export function getThresholdSummary(serviceId: string, t: ModelThresholds): string {
  switch (serviceId) {
    case '01':
      return `警戒 ≥ ${t.crowdWarnCount} 人`;
    case '02':
      return `限速 ${t.bikeSpeedLimit}/${t.motorSpeedLimit} km/h`;
    case '03':
      return `跌倒 ≥ ${Math.round(t.fallConf * 100)}%`;
    case '04':
      return `冲突 ≥ ${Math.round(t.conflictScore * 100)}%`;
    case '05':
      return `≥${t.gatherMinPeople}人 · ${t.gatherMinDwellSec}s`;
    case '06':
      return `刀具 ≥ ${Math.round(t.knifeConf * 100)}%`;
    case '07':
      return `相似 ≥ ${Math.round(t.reidMinScore * 100)}%`;
    case '08':
      return `判定 ≥ ${Math.round(t.maskParcelConf * 100)}%`;
    case '09':
      return `匹配 ≥ ${t.clipMinPct}%`;
    default:
      return '--';
  }
}
