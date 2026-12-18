import * as React from 'react';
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
}

const DEFAULT_LOADED: Record<string, boolean> = Object.fromEntries(
  CAPABILITY_ORDER.map((id) => [id, true]),
);

const STORAGE_KEY = 'saig-vms-model-control-v1';

interface PersistedControl {
  loaded: Record<string, boolean>;
  thresholds: ModelThresholds;
}

function readStored(): PersistedControl {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { loaded: { ...DEFAULT_LOADED }, thresholds: { ...DEFAULT_THRESHOLDS } };
    const parsed = JSON.parse(raw) as Partial<PersistedControl>;
    return {
      loaded: { ...DEFAULT_LOADED, ...(parsed.loaded ?? {}) },
      thresholds: { ...DEFAULT_THRESHOLDS, ...(parsed.thresholds ?? {}) },
    };
  } catch {
    return { loaded: { ...DEFAULT_LOADED }, thresholds: { ...DEFAULT_THRESHOLDS } };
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
  ) => void;
}

const ModelControlContext = React.createContext<ModelControlContextValue | null>(null);

export function ModelControlProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<PersistedControl>(() => readStored());
  const [liveReviewAlerts, setLiveReviewAlerts] = React.useState<LiveReviewAlert[]>([]);
  const [liveAudits, setLiveAudits] = React.useState<ReviewAuditRecord[]>([]);

  React.useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota
    }
  }, [state]);

  const isModelLoaded = React.useCallback(
    (serviceId: string) => state.loaded[serviceId] !== false,
    [state.loaded],
  );

  const setModelLoaded = React.useCallback((serviceId: string, loaded: boolean) => {
    setState((prev) => ({
      ...prev,
      loaded: { ...prev.loaded, [serviceId]: loaded },
    }));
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
      const next: LiveReviewAlert = {
        lng: 114.3042,
        lat: 30.5896,
        serviceName: getCapabilityTheme(alert.serviceId).name,
        severity: Math.round(alert.priorityScore),
        metrics: {},
        lastBurstCount: 1,
        ...alert,
        isLiveDemo: true,
        version: 1,
      };
      return [next, ...prev.filter((x) => x.eventId !== alert.eventId)].slice(0, 24);
    });
  }, []);

  const actOnLiveReviewAlert = React.useCallback(
    (eventId: string, action: 'confirm' | 'falseAlarm' | 'resolve' | 'reopen', reason: string) => {
      const nextStateMap = {
        confirm: 'confirmed',
        falseAlarm: 'falseAlarm',
        resolve: 'resolved',
        reopen: 'pending',
      } as const;
      const nextState = nextStateMap[action];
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
            reviewedAtMs: Date.now(),
            reviewReason: reason,
          };
        }),
      );

      setLiveAudits((prev) => [
        {
          requestId: `live-aud-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          eventId,
          actor: '值班席-01',
          action,
          beforeState,
          afterState: nextState,
          reason,
          version: nextVersion,
          reviewedAtMs: Date.now(),
        },
        ...prev.slice(0, 49),
      ]);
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
