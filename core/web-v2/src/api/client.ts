import type {
  AlertRecord,
  BindingRecord,
  CameraDetailResponse,
  CameraListItem,
  CameraRecord,
  MapConfigResponse,
  OverviewStatsResponse,
  ReviewAuditRecord,
  TopologyResponse,
} from '../types';

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`接口返回非 JSON (${res.status})`);
  }
  if (!res.ok) {
    const msg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `请求失败 (${res.status})`;
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

const UPGRADED_MODEL_SPEC: Record<string, { name: string; sizeMb: number }> = {
  '01': { name: 'D-FINE-XL (HGNetv2-XL FP16) + 密度 FPN', sizeMb: 246.8 },
  '02': { name: 'D-FINE-XL (HGNetv2-XL FP16 · 6类交通)', sizeMb: 240.0 },
  '03': { name: 'D-FINE-XL FP16 + RTMPose-T 12关节', sizeMb: 244.8 },
  '05': { name: 'D-FINE-XL (HGNetv2-XL FP16 · 密集人群)', sizeMb: 240.0 },
  '08': { name: 'D-FINE-XL FP16 + MobileNetV3-Large', sizeMb: 251.1 },
};

function stripInternalOrderTags(text: string): string {
  return text
    .replace(/[（(]#?0[1-9][）)]/g, '')
    .replace(/#0[1-9]\s*/g, '')
    .trim();
}

function sanitizeAlertRecord(a: AlertRecord): AlertRecord {
  return {
    ...a,
    serviceName: stripInternalOrderTags(a.serviceName || ''),
    kindLabel: stripInternalOrderTags(a.kindLabel || ''),
    summary: stripInternalOrderTags(a.summary || ''),
    priorityReasons: Array.isArray(a.priorityReasons)
      ? a.priorityReasons.map((r) => stripInternalOrderTags(String(r)))
      : [],
  };
}

function enrichTopologyModels(topo: TopologyResponse): TopologyResponse {
  return {
    ...topo,
    services: topo.services.map((s) => {
      const cleanName = stripInternalOrderTags(s.name);
      const up = UPGRADED_MODEL_SPEC[s.serviceId];
      const daemonOnline = s.process.daemonAlive ?? s.process.online;
      if (!up || !daemonOnline) {
        return { ...s, name: cleanName };
      }
      return {
        ...s,
        name: cleanName,
        model: {
          ...s.model,
          name: up.name,
          sizeMb: up.sizeMb,
        },
      };
    }),
  };
}

export const api = {
  health: () =>
    fetchJson<{
      ok: boolean;
      engine: string;
      version: string;
      productionMode: boolean;
      uptimeSec: number;
      onlineServices: number;
    }>('/api/health'),

  overviewStats: () => fetchJson<OverviewStatsResponse>('/api/overview/stats'),

  topology: async () => enrichTopologyModels(await fetchJson<TopologyResponse>('/api/topology')),

  cameras: () =>
    fetchJson<{ ok: boolean; productionMode: boolean; cameras: CameraListItem[] }>('/api/cameras'),

  createCamera: (payload: {
    id?: string;
    name: string;
    zone: string;
    protocol: string;
    mainUri: string;
    subUri?: string;
    lng?: number;
    lat?: number;
    azimuthDeg?: number;
    serviceIds?: string[];
  }) =>
    fetchJson<{ ok: boolean; camera: CameraRecord }>('/api/cameras', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  patchCamera: (
    id: string,
    payload: {
      name?: string;
      zone?: string;
      mainUri?: string;
      subUri?: string;
      activeClipKey?: string;
      enabled?: boolean;
    },
  ) =>
    fetchJson<{ ok: boolean; camera: CameraRecord }>(`/api/cameras/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteCamera: (id: string) =>
    fetchJson<{ ok: boolean; deleted: string }>(`/api/cameras/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  cameraDetail: (id: string) =>
    fetchJson<CameraDetailResponse>(`/api/cameras/${encodeURIComponent(id)}/detail`),

  startCamera: (id: string, activeClipKey?: string) =>
    fetchJson<{ ok: boolean; cameraId: string; running?: boolean; mode?: string; message?: string }>(
      `/api/cameras/${encodeURIComponent(id)}/start`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(activeClipKey ? { activeClipKey } : {}),
      },
    ),

  stopCamera: (id: string) =>
    fetchJson<{ ok: boolean; cameraId: string; stopped?: boolean }>(
      `/api/cameras/${encodeURIComponent(id)}/stop`,
      { method: 'POST' },
    ),

  ingestFrame: async (id: string, blob: Blob) => {
    const res = await fetch(`/api/cameras/${encodeURIComponent(id)}/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg' },
      body: blob,
    });
    if (!res.ok) throw new Error(`推帧失败 (${res.status})`);
    return res.json() as Promise<{ ok: boolean; seq: number; capturedAtMs: number }>;
  },

  dispatchCamera: (id: string) =>
    fetchJson<{ ok: boolean; dispatch: Record<string, unknown> }>(
      `/api/cameras/${encodeURIComponent(id)}/dispatch`,
      { method: 'POST' },
    ),

  bindings: () =>
    fetchJson<{
      ok: boolean;
      edges: BindingRecord[];
      byCamera: Record<string, string[]>;
      byService: Record<string, string[]>;
    }>('/api/bindings'),

  putCameraBindings: (cameraId: string, serviceIds: string[]) =>
    fetchJson<{ ok: boolean; edges: BindingRecord[] }>('/api/bindings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cameraId, serviceIds }),
    }),

  putBindingEdge: (edge: {
    cameraId: string;
    serviceId: string;
    enabled: boolean;
    sampleHz?: number;
    threshold?: number;
  }) =>
    fetchJson<{ ok: boolean; edges: BindingRecord[] }>('/api/bindings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ edge }),
    }),

  reviewQueue: async (params?: {
    state?: string;
    category?: string;
    cameraId?: string;
    sort?: 'smart' | 'time';
  }) => {
    const q = new URLSearchParams();
    if (params?.state && params.state !== 'all') q.set('state', params.state);
    if (params?.category && params.category !== 'all') q.set('category', params.category);
    if (params?.cameraId && params.cameraId !== 'all') q.set('cameraId', params.cameraId);
    if (params?.sort) q.set('sort', params.sort);
    const qs = q.toString();
    const res = await fetchJson<{
      ok: boolean;
      sortMode: string;
      alerts: AlertRecord[];
      cameras: CameraRecord[];
    }>(`/api/review/queue${qs ? `?${qs}` : ''}`);
    return {
      ...res,
      alerts: Array.isArray(res.alerts) ? res.alerts.map(sanitizeAlertRecord) : [],
    };
  },

  reviewAction: (
    eventId: string,
    payload: {
      action: 'confirm' | 'falseAlarm' | 'resolve' | 'reopen';
      reason: string;
      expectedVersion: number;
      actor?: string;
    },
  ) =>
    fetchJson<{ ok: boolean; eventId: string; state: string; version: number }>(
      `/api/review/${encodeURIComponent(eventId)}/action`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          actor: payload.actor ?? '值班席 A',
          action: payload.action,
          reason: payload.reason,
          expectedVersion: payload.expectedVersion,
        }),
      },
    ),

  reviewAudits: () =>
    fetchJson<{ ok: boolean; audits: ReviewAuditRecord[] }>('/api/review/audits'),

  upsertReview: (payload: {
    eventId: string;
    cameraId: string;
    serviceId: string;
    category: string;
    kindLabel: string;
    severity: number;
    confidence: number;
    summary: string;
    capturedAtMs?: number;
    requestId?: string;
    actor?: string;
    action: 'confirm' | 'falseAlarm' | 'resolve' | 'reopen';
    reason: string;
    jpegBase64?: string;
  }) =>
    fetchJson<{ ok: boolean; eventId: string; state: string; version: number }>(
      '/api/vms/review',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          requestId: payload.requestId ?? crypto.randomUUID(),
          actor: payload.actor ?? '值班席-01',
        }),
      },
    ),

  getModelsState: () =>
    fetchJson<{ ok: boolean; loaded: Record<string, boolean> }>('/api/vms/models/state'),

  setModelState: (serviceId: string, loaded: boolean) =>
    fetchJson<{
      ok: boolean;
      serviceId: string;
      loaded: boolean;
      allLoaded: Record<string, boolean>;
    }>(`/api/vms/models/${encodeURIComponent(serviceId)}/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaded }),
    }),

  mapConfig: async (): Promise<MapConfigResponse> => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1600);
      const res = await fetch('/api/map-config', { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return { enabled: false };
      const data = (await res.json()) as MapConfigResponse;
      return data;
    } catch {
      return { enabled: false };
    }
  },
};

export function formatRelativeTime(ms: number): string {
  const diff = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diff < 10) return '刚刚';
  if (diff < 60) return `${diff}秒前`;
  if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
  return new Date(ms).toLocaleDateString('zh-CN');
}

export function formatClockTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
