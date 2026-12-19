export interface DemoClip {
  key: string;
  label: string;
  url: string;
  scenario: string;
}

export interface CameraRecord {
  id: string;
  name: string;
  zone: string;
  protocol: string;
  mainUri: string;
  subUri: string;
  isVirtualDemo: boolean;
  playlist: DemoClip[];
  activeClipKey: string;
  lng: number;
  lat: number;
  azimuthDeg: number;
  fovDeg: number;
  enabled: boolean;
  healthCheckHz: number;
  createdAt: number;
  updatedAt: number;
}

export interface LensHealthSnapshot {
  status: 'normal' | 'raindrops' | 'blur' | 'occlusion' | 'frozen' | string;
  label: string;
  score: number;
  action: string;
  checkedAtMs: number;
}

export interface CameraRuntimeInfo {
  state: string;
  tier: number;
  fps: number;
  frameSeq: number;
  retryCount: number;
  lastError: string;
  hasFrame: boolean;
  health: LensHealthSnapshot;
}

export interface BoundServiceBrief {
  serviceId: string;
  name: string;
  modelName: string;
  port: number;
  online: boolean;
  colorHue: number;
  iconName: string;
}

export interface CameraListItem {
  camera: CameraRecord;
  runtime: CameraRuntimeInfo;
  boundServices: BoundServiceBrief[];
}

export interface AiServiceRecord {
  serviceId: string;
  name: string;
  category: string;
  port: number;
  healthPath: string;
  inferPath: string;
  adapterCodec: string;
  modelName: string;
  modelFiles: string[];
  modelSizeMb: number;
  computeDevice: string;
  avgLatencyMs: number;
  baseSeverity: number;
  defaultEnabled: boolean;
  colorHue: number;
  iconName: string;
}

export interface TopologyServiceNode {
  serviceId: string;
  name: string;
  category: string;
  colorHue: number;
  iconName: string;
  loaded?: boolean;
  model: {
    name: string;
    files: string[];
    sizeMb: number;
    device: string;
  };
  process: {
    host: string;
    port: number;
    online: boolean;
    daemonAlive?: boolean;
    suspended?: boolean;
    pingMs: number;
    avgLatencyMs: number;
    adapterCodec: string;
  };
  boundCameras: string[];
}

export interface BindingRecord {
  cameraId: string;
  serviceId: string;
  enabled: boolean;
  sampleHz: number;
  threshold: number;
  scheduleStart: string;
  scheduleEnd: string;
  extraParams: Record<string, unknown>;
  autoPushReview: boolean;
  updatedAt: number;
}

export interface TopologyResponse {
  ok: boolean;
  productionMode: boolean;
  budget: {
    globalSafeQps: number;
    activeEstimatedQps: number;
    utilizationPct: number;
  };
  camerasCount: number;
  services: TopologyServiceNode[];
  bindings: BindingRecord[];
}

export interface OverviewStatsResponse {
  ok: boolean;
  kpi: {
    totalCameras: number;
    healthyCameras: number;
    totalAlerts: number;
    pendingAlerts: number;
    confirmedAlerts: number;
    resolvedAlerts: number;
    falseAlarmAlerts: number;
    resolutionRatePct: number;
    currentCrowdEstimate: number;
    avgReviewLatencySec: number;
  };
  byCategory: Record<string, number>;
  serviceDistribution: Array<{
    serviceId: string;
    name: string;
    count: number;
    colorHue: number;
    iconName: string;
  }>;
  cameraHealth: Array<{
    id: string;
    name: string;
    zone: string;
    isVirtualDemo: boolean;
    state: string;
    health: LensHealthSnapshot;
  }>;
  trend60m: Array<{
    ts: number;
    crowd: number;
    vehicles: number;
    avgSpeedKmh: number;
  }>;
}

export interface AlertBox {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  label?: string;
  score?: number;
}

export interface AlertRecord {
  eventId: string;
  cameraId: string;
  cameraName: string;
  zone: string;
  lng: number;
  lat: number;
  serviceId: string;
  serviceName: string;
  category: string;
  kindLabel: string;
  severity: number;
  confidence: number;
  priorityScore: number;
  priorityReasons?: string[];
  summary: string;
  boxes: AlertBox[];
  metrics: Record<string, unknown>;
  state: 'pending' | 'confirmed' | 'falseAlarm' | 'resolved' | string;
  version: number;
  capturedAtMs: number;
  lastBurstCount: number;
  hasEvidence: boolean;
}

export interface ReviewAuditRecord {
  requestId: string;
  eventId: string;
  actor: string;
  action: string;
  reason: string;
  beforeState: string;
  afterState: string;
  version: number;
  reviewedAtMs: number;
}

export interface ServiceRuntimeResult {
  serviceId: string;
  ok: boolean;
  latencyMs: number;
  skippedFrames: number;
  summary: string;
  metrics: Record<string, unknown>;
  updatedAtMs: number;
}

export interface CameraDetailServiceItem {
  service: AiServiceRecord;
  bound: boolean;
  enabled: boolean;
  sampleHz: number;
  threshold: number;
  online: boolean;
  pingMs: number;
  lastResult: ServiceRuntimeResult | null;
}

export interface CameraDetailResponse {
  ok: boolean;
  camera: CameraRecord;
  runtime: CameraRuntimeInfo;
  services: CameraDetailServiceItem[];
  alerts: AlertRecord[];
}

export interface MapConfigResponse {
  enabled: boolean;
  jsKey?: string;
  serviceHost?: string;
}

export type KubaiIconKey =
  | 'layout-dashboard'
  | 'cctv'
  | 'layers'
  | 'shield-check'
  | 'tv'
  | 'users-round'
  | 'gauge'
  | 'heart-pulse'
  | 'flame'
  | 'radar'
  | 'siren'
  | 'route'
  | 'package'
  | 'search'
  | 'circle-check'
  | 'circle-alert'
  | 'circle-plus'
  | 'sliders'
  | 'aperture'
  | 'rotate-cw'
  | 'list'
  | 'list-view'
  | 'grid'
  | 'map'
  | 'map-pin'
  | 'download'
  | 'filter'
  | 'eye'
  | 'clock'
  | 'play'
  | 'pause'
  | 'video'
  | 'camera'
  | 'expand'
  | 'chevron-down'
  | 'chevron-right'
  | 'chevrons-left'
  | 'chevrons-right'
  | 'arrow-left'
  | 'arrow-right'
  | 'bell-ring'
  | 'activity'
  | 'clipboard-check'
  | 'sun'
  | 'moon';

export interface CapabilityTheme {
  serviceId: string;
  slug: string;
  name: string;
  categoryLabel: string;
  icon: KubaiIconKey;
  hue: number;
  solid: string;
  ink: string;
  tint: string;
  description: string;
}

/**
 * OKLCH 等亮同彩度全站语义色表（L=0.68 C=0.145 实色 / L=0.50 C=0.135 深字 / L=0.965 C=0.024 浅底）
 * 全站 5 处严格锁定同一映射：侧栏图标 · 总览分布图 · 摄像头绑定微标 · 复核台总控胶囊 · 功能总表
 */
export const CAPABILITY_THEMES: Record<string, CapabilityTheme> = {
  '01': {
    serviceId: '01',
    slug: 'crowd-flow',
    name: '大客流',
    categoryLabel: '客流态势',
    icon: 'users-round',
    hue: 230,
    solid: '#00A7E0',
    ink: 'var(--cap-01-ink)',
    tint: 'var(--cap-01-tint)',
    description: '重点路段断面客流密度、净流入曲线与拥挤分级预警',
  },
  '02': {
    serviceId: '02',
    slug: 'traffic-speed',
    name: '车流测速',
    categoryLabel: '交通秩序',
    icon: 'gauge',
    hue: 175,
    solid: '#00B493',
    ink: 'var(--cap-02-ink)',
    tint: 'var(--cap-02-tint)',
    description: '机动车与非机动车流量分类、轨迹测速与禁行闯入预警',
  },
  '03': {
    serviceId: '03',
    slug: 'fall-guard',
    name: '跌倒守护',
    categoryLabel: '救助守护',
    icon: 'heart-pulse',
    hue: 28,
    solid: '#E47164',
    ink: 'var(--cap-03-ink)',
    tint: 'var(--cap-03-tint)',
    description: '12 关节姿态失衡监测与人员倒地未起辅助救助提醒',
  },
  '04': {
    serviceId: '04',
    slug: 'conflict-detect',
    name: '激烈冲突',
    categoryLabel: '治安防控',
    icon: 'flame',
    hue: 55,
    solid: '#DB7D32',
    ink: 'var(--cap-04-ink)',
    tint: 'var(--cap-04-tint)',
    description: '3D 时空动作流肢体推搡与剧烈肢体冲突实时预警',
  },
  '05': {
    serviceId: '05',
    slug: 'gathering-watch',
    name: '异常聚集',
    categoryLabel: '客流态势',
    icon: 'radar',
    hue: 318,
    solid: '#BD79D2',
    ink: 'var(--cap-05-ink)',
    tint: 'var(--cap-05-tint)',
    description: '多人紧邻空间聚簇识别与超阈值时长滞留研判',
  },
  '06': {
    serviceId: '06',
    slug: 'knife-detect',
    name: '管制刀具',
    categoryLabel: '治安防控',
    icon: 'siren',
    hue: 18,
    solid: '#E36F76',
    ink: 'var(--cap-06-ink)',
    tint: 'var(--cap-06-tint)',
    description: '持刀与危险长条锐器双段核验检出与高优先级推送',
  },
  '07': {
    serviceId: '07',
    slug: 'cross-trace',
    name: '跨镜轨迹',
    categoryLabel: '跨域检索',
    icon: 'route',
    hue: 155,
    solid: '#39B26F',
    ink: 'var(--cap-07-ink)',
    tint: 'var(--cap-07-tint)',
    description: '零人脸衣着步态特征跨多路点位时空接力轨迹还原',
  },
  '08': {
    serviceId: '08',
    slug: 'mask-parcel',
    name: '遮面与大件',
    categoryLabel: '治安防控',
    icon: 'package',
    hue: 40,
    solid: '#E2754F',
    ink: 'var(--cap-08-ink)',
    tint: 'var(--cap-08-tint)',
    description: '重点区域异常全遮面与超大箱包尺寸标尺辅助识别',
  },
  '09': {
    serviceId: '09',
    slug: 'semantic-search',
    name: '语图快搜',
    categoryLabel: '跨域检索',
    icon: 'search',
    hue: 350,
    solid: '#D96FA5',
    ink: 'var(--cap-09-ink)',
    tint: 'var(--cap-09-tint)',
    description: '自然语言中文描述秒级检索历史抓拍离线向量归档',
  },
};

export const CAPABILITY_ORDER = ['01', '02', '03', '04', '05', '06', '07', '08', '09'] as const;

export function getCapabilityTheme(serviceId: string): CapabilityTheme {
  return (
    CAPABILITY_THEMES[serviceId] ?? {
      serviceId,
      slug: serviceId,
      name: '视觉分析',
      categoryLabel: '视觉分析',
      icon: 'activity',
      hue: 250,
      solid: '#499DEE',
      ink: 'var(--sem-blue-ink)',
      tint: 'var(--sem-blue-tint)',
      description: '视觉分析服务',
    }
  );
}

export function getPriorityTier(score: number): 'P0' | 'P1' | 'P2' | 'P3' {
  if (score >= 92) return 'P0';
  if (score >= 82) return 'P1';
  if (score >= 68) return 'P2';
  return 'P3';
}

export const ALERT_STATE_META: Record<
  string,
  { label: string; solid: string; ink: string; tint: string }
> = {
  pending: { label: '待复核', solid: '#C68C00', ink: 'var(--sem-amber-ink)', tint: 'var(--sem-amber-tint)' },
  confirmed: { label: '已确认', solid: '#E36F76', ink: 'var(--sem-red-ink)', tint: 'var(--sem-red-tint)' },
  resolved: { label: '已闭环', solid: '#39B26F', ink: 'var(--sem-green-ink)', tint: 'var(--sem-green-tint)' },
  falseAlarm: { label: '已排误', solid: '#6B7280', ink: 'var(--ink-secondary)', tint: 'var(--bg-subtle)' },
};

export const PROTOCOL_LABELS: Record<string, string> = {
  virtual_playlist: '全景演示流',
  browser_webrtc: '本机 WebRTC',
  rtsp: 'RTSP 主码流',
  onvif_rtsp: 'ONVIF / RTSP',
  http_mjpeg: 'HTTP MJPEG',
  usb_uvc: 'USB 采集卡',
};

export const STANDALONE_WORKBENCH_PORTS: Record<string, number> = {
  '01': 3171,
  '02': 3048,
  '03': 4303,
  '04': 4304,
  '05': 3175,
  '06': 3046,
  '07': 3177,
  '08': 4308,
  '09': 3146,
};

export function getStandaloneWorkbenchUrl(serviceId: string, port?: number): string {
  const resolvedPort = port && port > 0 ? port : STANDALONE_WORKBENCH_PORTS[serviceId];
  if (resolvedPort) {
    const host = window.location.hostname || '127.0.0.1';
    return `${window.location.protocol}//${host}:${resolvedPort}/`;
  }
  return `/m/${encodeURIComponent(serviceId)}`;
}
