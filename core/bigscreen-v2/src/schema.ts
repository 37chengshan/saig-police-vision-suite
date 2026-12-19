import type { KubaiLayeredName } from './icons/kubaiData';

export type SnapMode = 'grid' | 'free';
export type BigScreenTheme = 'obsidian-dark' | 'slate-light';
export type CanvasViewMode = 'edit' | 'view' | 'kiosk';
export type StatusCorner = 'bottom-right' | 'top-left';
export type DemoScenario = 'auto' | 'urgent' | 'pending' | 'normal';

export interface MapCustomPin {
  id: string;
  name: string;
  zone: string;
  lng: number;
  lat: number;
  azimuthDeg: number;
  fovDeg: number;
  status: 'normal' | 'pending' | 'urgent' | 'offline';
  alertLabel?: string;
  locked?: boolean;
  isCustom?: boolean;
}

export type PublicWidgetType =
  | 'amap-alert-pulse'
  | 'alert-ticker-stream'
  | 'kpi-stat-card'
  | 'flow-trend-area'
  | 'alert-category-chart'
  | 'camera-health-matrix'
  | 'duty-clock-placard'
  | 'zone-crowding-bars'
  | 'response-sla-card'
  | 'canvas-group-banner';

export const ALLOWED_WIDGET_TYPES = new Set<PublicWidgetType>([
  'amap-alert-pulse',
  'alert-ticker-stream',
  'kpi-stat-card',
  'flow-trend-area',
  'alert-category-chart',
  'camera-health-matrix',
  'duty-clock-placard',
  'zone-crowding-bars',
  'response-sla-card',
  'canvas-group-banner',
]);

export interface GridPlacement {
  x: number;
  y: number;
  w: number;
  h: number;
  minW: number;
  minH: number;
}

export interface FreePlacement {
  pxX: number;
  pxY: number;
  pxW: number;
  pxH: number;
  minPxW: number;
  minPxH: number;
  zIndex: number;
  locked?: boolean;
}

export interface BigScreenWidgetItem {
  id: string;
  type: PublicWidgetType;
  title: string;
  transparentCard?: boolean;
  fontScale?: number; // per-widget font multiplier (0.85 .. 1.5)
  props: Record<string, unknown>;
  grid: GridPlacement;
  free: FreePlacement;
}

export interface StageConfig {
  baseWidth: 1920;
  baseHeight: 1080;
  cols: 24;
  rows: 36;
  gap: 12;
  padding: 16;
}

export interface BigScreenLayoutSchema {
  schemaVersion: 1;
  layoutId: string;
  name: string;
  isPreset: boolean;
  theme: BigScreenTheme;
  snapMode: SnapMode;
  showAlignmentGuides: boolean;
  fontScale: number; // global canvas typography multiplier (0.85 .. 1.5, default 1.0)
  statusCorner: StatusCorner;
  stage: StageConfig;
  items: BigScreenWidgetItem[];
  updatedAt: string;
}

export const STAGE_DEFAULT: StageConfig = {
  baseWidth: 1920,
  baseHeight: 1080,
  cols: 24,
  rows: 36,
  gap: 12,
  padding: 16,
};

// Exact react-grid-layout unit geometry inside 1920x1080 logical canvas
export const RGL_COL_WIDTH =
  (STAGE_DEFAULT.baseWidth - STAGE_DEFAULT.padding * 2 - STAGE_DEFAULT.gap * (STAGE_DEFAULT.cols - 1)) /
  STAGE_DEFAULT.cols; // 67.1666667

export const RGL_ROW_HEIGHT =
  (STAGE_DEFAULT.baseHeight - STAGE_DEFAULT.padding * 2 - STAGE_DEFAULT.gap * (STAGE_DEFAULT.rows - 1)) /
  STAGE_DEFAULT.rows; // 17.4444444

/**
 * Exact projection from 24-col grid coordinates to 1920x1080 logical pixel coordinates.
 * Matches react-grid-layout's calcGridItemPosition so switching grid -> free produces 0px jump.
 */
export function gridToFree(
  grid: GridPlacement,
  prev?: Partial<FreePlacement>,
  stage: StageConfig = STAGE_DEFAULT
): FreePlacement {
  const colW = (stage.baseWidth - stage.padding * 2 - stage.gap * (stage.cols - 1)) / stage.cols;
  const rowH = (stage.baseHeight - stage.padding * 2 - stage.gap * (stage.rows - 1)) / stage.rows;
  const pxX = Math.round((colW + stage.gap) * grid.x + stage.padding);
  const pxY = Math.round((rowH + stage.gap) * grid.y + stage.padding);
  const pxW = Math.round(colW * grid.w + Math.max(0, grid.w - 1) * stage.gap);
  const pxH = Math.round(rowH * grid.h + Math.max(0, grid.h - 1) * stage.gap);
  const minPxW = prev?.minPxW ?? Math.max(160, Math.round(colW * grid.minW + Math.max(0, grid.minW - 1) * stage.gap));
  const minPxH = prev?.minPxH ?? Math.max(64, Math.round(rowH * grid.minH + Math.max(0, grid.minH - 1) * stage.gap));
  return {
    pxX,
    pxY,
    pxW: Math.max(minPxW, pxW),
    pxH: Math.max(minPxH, pxH),
    minPxW,
    minPxH,
    zIndex: prev?.zIndex ?? 10,
    locked: prev?.locked ?? false,
  };
}

/**
 * Reverse projection from 1920x1080 freeform pixels to 24-col magnetic grid cells.
 */
export function freeToGrid(
  free: FreePlacement,
  prev: GridPlacement,
  stage: StageConfig = STAGE_DEFAULT
): GridPlacement {
  const colW = (stage.baseWidth - stage.padding * 2 - stage.gap * (stage.cols - 1)) / stage.cols;
  const rowH = (stage.baseHeight - stage.padding * 2 - stage.gap * (stage.rows - 1)) / stage.rows;
  const stepX = colW + stage.gap;
  const stepY = rowH + stage.gap;

  const w = Math.max(prev.minW, Math.min(stage.cols, Math.round((free.pxW + stage.gap) / stepX)));
  const h = Math.max(prev.minH, Math.min(stage.rows, Math.round((free.pxH + stage.gap) / stepY)));
  const x = Math.max(0, Math.min(stage.cols - w, Math.round((free.pxX - stage.padding) / stepX)));
  const y = Math.max(0, Math.round((free.pxY - stage.padding) / stepY));

  return {
    x,
    y,
    w,
    h,
    minW: prev.minW,
    minH: prev.minH,
  };
}

/**
 * Compact grid items vertically without overlap when switching free -> grid.
 */
export function resolveGridOverlaps(items: BigScreenWidgetItem[]): BigScreenWidgetItem[] {
  const sorted = [...items].sort((a, b) => a.grid.y - b.grid.y || a.grid.x - b.grid.x);
  const placed: BigScreenWidgetItem[] = [];

  const collides = (a: GridPlacement, b: GridPlacement) =>
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  for (const item of sorted) {
    const g = { ...item.grid };
    let moved = true;
    let guard = 0;
    while (moved && guard < 120) {
      moved = false;
      guard++;
      for (const p of placed) {
        if (collides(g, p.grid)) {
          g.y = p.grid.y + p.grid.h;
          moved = true;
          break;
        }
      }
    }
    placed.push({ ...item, grid: g });
  }
  const mapById = new Map(placed.map((p) => [p.id, p]));
  return items.map((it) => mapById.get(it.id) ?? it);
}

export interface WidgetCatalogEntry {
  type: PublicWidgetType;
  name: string;
  shortDesc: string;
  group: '空间态势' | '核心指标' | '实时告警' | '趋势分析' | '设备与勤务';
  icon: KubaiLayeredName;
  accentHue: number;
  defaultTitle: string;
  defaultGrid: { w: number; h: number; minW: number; minH: number };
  defaultMinPx: { minPxW: number; minPxH: number };
  defaultProps: Record<string, string | number | boolean>;
  allowMultiple: boolean;
}

export const WIDGET_CATALOG: WidgetCatalogEntry[] = [
  {
    type: 'amap-alert-pulse',
    name: '实时报警脉冲地图',
    shortDesc: '离线街区底图 · 3层扩散脉冲圈',
    group: '空间态势',
    icon: 'map-pinned',
    accentHue: 250,
    defaultTitle: '街区实时报警空间脉冲图（无画面隔离）',
    defaultGrid: { w: 14, h: 22, minW: 8, minH: 10 },
    defaultMinPx: { minPxW: 360, minPxH: 240 },
    defaultProps: { showFovCone: true, pulseDurationSec: 18 },
    allowMultiple: true,
  },
  {
    type: 'kpi-stat-card',
    name: '关键指标数字卡',
    shortDesc: '翻滚数字 + 趋势线 · 可多开绑定',
    group: '核心指标',
    icon: 'activity',
    accentHue: 250,
    defaultTitle: '今日街区总客流',
    defaultGrid: { w: 4, h: 4, minW: 3, minH: 4 },
    defaultMinPx: { minPxW: 180, minPxH: 96 },
    defaultProps: { metric: 'today_crowd', unit: '人次', hue: 250 },
    allowMultiple: true,
  },
  {
    type: 'duty-clock-placard',
    name: '值班时钟与隔离标牌',
    shortDesc: '精准北京时间 · 勤务等级心跳',
    group: '设备与勤务',
    icon: 'clock',
    accentHue: 205,
    defaultTitle: '江岸区分局 · 平安街区公共安全态势屏',
    defaultGrid: { w: 8, h: 4, minW: 6, minH: 3 },
    defaultMinPx: { minPxW: 260, minPxH: 72 },
    defaultProps: { dutyLevel: '常态一级巡防', showIsolationBadge: true },
    allowMultiple: true,
  },
  {
    type: 'alert-ticker-stream',
    name: '实时报警分级滚动流',
    shortDesc: '分级色条 + 脱敏短语 · 零复核按钮',
    group: '实时告警',
    icon: 'bell-ring',
    accentHue: 18,
    defaultTitle: '实时预警脱敏播报流',
    defaultGrid: { w: 10, h: 13, minW: 6, minH: 8 },
    defaultMinPx: { minPxW: 280, minPxH: 180 },
    defaultProps: { maxRows: 30, autoScroll: true },
    allowMultiple: true,
  },
  {
    type: 'flow-trend-area',
    name: '客流与车流60分趋势',
    shortDesc: '双轴面积折线 · 自适应刻度',
    group: '趋势分析',
    icon: 'chart-area',
    accentHue: 160,
    defaultTitle: '近 60 分钟客流与车流频次趋势',
    defaultGrid: { w: 10, h: 11, minW: 6, minH: 7 },
    defaultMinPx: { minPxW: 300, minPxH: 170 },
    defaultProps: { windowMinutes: 60, dualAxis: true },
    allowMultiple: true,
  },
  {
    type: 'alert-category-chart',
    name: '告警类型分布图',
    shortDesc: '环形 / 横向排行一键切换',
    group: '趋势分析',
    icon: 'chart-donut',
    accentHue: 292,
    defaultTitle: '今日风险类型占比',
    defaultGrid: { w: 10, h: 8, minW: 6, minH: 6 },
    defaultMinPx: { minPxW: 260, minPxH: 150 },
    defaultProps: { variant: 'donut' },
    allowMultiple: true,
  },
  {
    type: 'zone-crowding-bars',
    name: '重点路口承载率排行',
    shortDesc: '饱和度子弹图 · 阈值预警线',
    group: '空间态势',
    icon: 'chart-bar',
    accentHue: 75,
    defaultTitle: '重点出入口实时承载饱和度',
    defaultGrid: { w: 8, h: 10, minW: 6, minH: 7 },
    defaultMinPx: { minPxW: 240, minPxH: 160 },
    defaultProps: { warnThresholdPct: 75 },
    allowMultiple: true,
  },
  {
    type: 'camera-health-matrix',
    name: '全街区镜头健康矩阵',
    shortDesc: '清晰/雨滴/遮挡/离线巡检胶囊',
    group: '设备与勤务',
    icon: 'camera',
    accentHue: 160,
    defaultTitle: '全街区镜头在线与光学健康巡检矩阵',
    defaultGrid: { w: 14, h: 8, minW: 8, minH: 5 },
    defaultMinPx: { minPxW: 300, minPxH: 110 },
    defaultProps: { compactCapsule: true },
    allowMultiple: true,
  },
  {
    type: 'response-sla-card',
    name: '预警签收 SLA 效率环',
    shortDesc: '平均核查耗时 · 人工闭环进度环',
    group: '核心指标',
    icon: 'shield-check',
    accentHue: 160,
    defaultTitle: '预警签收 SLA 与人工复核效率',
    defaultGrid: { w: 6, h: 8, minW: 4, minH: 4 },
    defaultMinPx: { minPxW: 200, minPxH: 88 },
    defaultProps: { targetSec: 30 },
    allowMultiple: true,
  },
  {
    type: 'canvas-group-banner',
    name: '专题标题 / 分组背板',
    shortDesc: '双击编辑文字 · 可作自由底层背板',
    group: '设备与勤务',
    icon: 'layers',
    accentHue: 292,
    defaultTitle: '江岸区黎黄陂路重点街区安保态势专题',
    defaultGrid: { w: 12, h: 3, minW: 5, minH: 2 },
    defaultMinPx: { minPxW: 220, minPxH: 48 },
    defaultProps: { subtitle: '物理无图隔离 · 本地离线研判', align: 'left' },
    allowMultiple: true,
  },
];

function makeStandardItem(
  id: string,
  type: PublicWidgetType,
  title: string,
  grid: GridPlacement,
  props: Record<string, string | number | boolean>,
  zIndex = 10,
  minPxW?: number,
  minPxH?: number
): BigScreenWidgetItem {
  return {
    id,
    type,
    title,
    props,
    grid,
    free: gridToFree(grid, { zIndex, minPxW, minPxH }),
  };
}

export const PRESET_STANDARD_COMMAND: BigScreenLayoutSchema = {
  schemaVersion: 1,
  layoutId: 'tpl-standard-command',
  name: '常规指挥总览',
  isPreset: true,
  theme: 'slate-light',
  snapMode: 'grid',
  showAlignmentGuides: true,
  fontScale: 1.0,
  statusCorner: 'bottom-right',
  stage: STAGE_DEFAULT,
  updatedAt: '2026-12-18T12:00:00Z',
  items: [
    makeStandardItem(
      'w-title-bar',
      'duty-clock-placard',
      '江岸区分局 · 平安街区公共安全态势屏',
      { x: 0, y: 0, w: 8, h: 4, minW: 6, minH: 3 },
      { dutyLevel: '常态一级巡防', showIsolationBadge: true },
      10,
      260,
      72
    ),
    makeStandardItem(
      'w-kpi-crowd',
      'kpi-stat-card',
      '今日街区总客流',
      { x: 8, y: 0, w: 4, h: 4, minW: 3, minH: 4 },
      { metric: 'today_crowd', unit: '人次', hue: 250 },
      10,
      180,
      96
    ),
    makeStandardItem(
      'w-kpi-cams',
      'kpi-stat-card',
      '在线健康镜头',
      { x: 12, y: 0, w: 4, h: 4, minW: 3, minH: 4 },
      { metric: 'online_cameras', unit: '路', hue: 160 },
      10,
      180,
      96
    ),
    makeStandardItem(
      'w-kpi-pending',
      'kpi-stat-card',
      '待人工核查提示',
      { x: 16, y: 0, w: 4, h: 4, minW: 3, minH: 4 },
      { metric: 'pending_reviews', unit: '条', hue: 75 },
      10,
      180,
      96
    ),
    makeStandardItem(
      'w-kpi-rate',
      'kpi-stat-card',
      '人工复核闭环率',
      { x: 20, y: 0, w: 4, h: 4, minW: 3, minH: 4 },
      { metric: 'resolution_rate', unit: '%', hue: 160 },
      10,
      180,
      96
    ),
    makeStandardItem(
      'w-map-pulse',
      'amap-alert-pulse',
      '街区实时报警空间脉冲图（物理无画面隔离）',
      { x: 0, y: 4, w: 14, h: 24, minW: 8, minH: 10 },
      { showFovCone: true, pulseDurationSec: 18 },
      5,
      360,
      240
    ),
    makeStandardItem(
      'w-alert-ticker',
      'alert-ticker-stream',
      '实时预警脱敏播报流',
      { x: 14, y: 4, w: 10, h: 13, minW: 6, minH: 8 },
      { maxRows: 30, autoScroll: true },
      10,
      280,
      180
    ),
    makeStandardItem(
      'w-flow-trend',
      'flow-trend-area',
      '近 60 分钟客流与车流频次趋势',
      { x: 14, y: 17, w: 10, h: 11, minW: 6, minH: 7 },
      { windowMinutes: 60, dualAxis: true },
      10,
      300,
      170
    ),
    makeStandardItem(
      'w-cam-health',
      'camera-health-matrix',
      '全街区镜头在线与光学健康巡检矩阵',
      { x: 0, y: 28, w: 14, h: 8, minW: 8, minH: 5 },
      { compactCapsule: true },
      10,
      300,
      110
    ),
    makeStandardItem(
      'w-cat-ring',
      'alert-category-chart',
      '今日风险类型占比',
      { x: 14, y: 28, w: 10, h: 8, minW: 6, minH: 6 },
      { variant: 'donut' },
      10,
      260,
      150
    ),
  ],
};

export const PRESET_CROWD_EMERGENCY: BigScreenLayoutSchema = {
  schemaVersion: 1,
  layoutId: 'tpl-crowd-emergency',
  name: '大客流应急专题',
  isPreset: true,
  theme: 'slate-light',
  snapMode: 'free',
  showAlignmentGuides: true,
  fontScale: 1.0,
  statusCorner: 'bottom-right',
  stage: STAGE_DEFAULT,
  updatedAt: '2026-12-18T12:00:00Z',
  items: [
    {
      id: 'w-emg-fullmap',
      type: 'amap-alert-pulse',
      title: '江岸重点街区全幅客流与报警脉冲底图',
      props: { showFovCone: true, heatmapOverlay: true, pulseFilter: 'crowd_priority', hideHeader: true },
      grid: { x: 0, y: 4, w: 15, h: 32, minW: 8, minH: 12 },
      free: { pxX: 16, pxY: 16, pxW: 1888, pxH: 1048, minPxW: 400, minPxH: 300, zIndex: 1, locked: true },
    },
    {
      id: 'w-emg-banner',
      type: 'duty-clock-placard',
      title: '黎黄陂路节假日大客流应急响应专屏',
      transparentCard: true,
      props: { dutyLevel: '二级大客流响应', showIsolationBadge: true },
      grid: { x: 0, y: 0, w: 10, h: 4, minW: 6, minH: 3 },
      free: { pxX: 36, pxY: 32, pxW: 640, pxH: 108, minPxW: 260, minPxH: 72, zIndex: 20 },
    },
    {
      id: 'w-emg-kpi-peak',
      type: 'kpi-stat-card',
      title: '实时在场估算峰值',
      transparentCard: true,
      props: { metric: 'today_crowd', unit: '人次', hue: 75 },
      grid: { x: 10, y: 0, w: 5, h: 4, minW: 3, minH: 4 },
      free: { pxX: 692, pxY: 32, pxW: 344, pxH: 112, minPxW: 180, minPxH: 88, zIndex: 20 },
    },
    {
      id: 'w-emg-sla',
      type: 'response-sla-card',
      title: '现场警力签收 SLA',
      transparentCard: true,
      props: { targetSec: 30 },
      grid: { x: 15, y: 0, w: 9, h: 4, minW: 4, minH: 4 },
      free: { pxX: 1052, pxY: 32, pxW: 312, pxH: 112, minPxW: 200, minPxH: 88, zIndex: 20 },
    },
    {
      id: 'w-emg-zones',
      type: 'zone-crowding-bars',
      title: '重点出入口实时承载饱和度',
      transparentCard: true,
      props: { warnThresholdPct: 75 },
      grid: { x: 15, y: 4, w: 9, h: 10, minW: 6, minH: 7 },
      free: { pxX: 36, pxY: 736, pxW: 468, pxH: 308, minPxW: 240, minPxH: 160, zIndex: 25 },
    },
    {
      id: 'w-emg-flow',
      type: 'flow-trend-area',
      title: '客流净增量与双向通行曲线',
      transparentCard: true,
      props: { windowMinutes: 30, dualAxis: false },
      grid: { x: 15, y: 14, w: 9, h: 11, minW: 6, minH: 7 },
      free: { pxX: 1380, pxY: 32, pxW: 504, pxH: 320, minPxW: 300, minPxH: 170, zIndex: 25 },
    },
    {
      id: 'w-emg-alerts',
      type: 'alert-ticker-stream',
      title: '拥挤聚集 / 跌倒 / 冲突高优脱敏提示流',
      transparentCard: true,
      props: { priorityOnly: true, autoScroll: true },
      grid: { x: 15, y: 25, w: 9, h: 11, minW: 6, minH: 8 },
      free: { pxX: 1380, pxY: 368, pxW: 504, pxH: 676, minPxW: 280, minPxH: 180, zIndex: 25 },
    },
  ],
};

export const PRESET_TEMPLATES: BigScreenLayoutSchema[] = [
  PRESET_STANDARD_COMMAND,
  PRESET_CROWD_EMERGENCY,
];

export function cloneLayout(layout: BigScreenLayoutSchema): BigScreenLayoutSchema {
  return JSON.parse(JSON.stringify(layout)) as BigScreenLayoutSchema;
}

export function validateAndHealLayout(raw: unknown): BigScreenLayoutSchema {
  try {
    if (!raw || typeof raw !== 'object') return cloneLayout(PRESET_STANDARD_COMMAND);
    const obj = raw as Partial<BigScreenLayoutSchema>;
    if (!Array.isArray(obj.items) || obj.items.length === 0) {
      return cloneLayout(PRESET_STANDARD_COMMAND);
    }

    const validItems: BigScreenWidgetItem[] = [];
    for (const item of obj.items) {
      if (!item || typeof item !== 'object') continue;
      if (!ALLOWED_WIDGET_TYPES.has(item.type as PublicWidgetType)) continue;
      const catalog = WIDGET_CATALOG.find((c) => c.type === item.type);
      const minW = item.grid?.minW ?? catalog?.defaultGrid.minW ?? 3;
      const minH = item.grid?.minH ?? catalog?.defaultGrid.minH ?? 3;
      const w = Math.max(minW, Math.min(24, Math.round(item.grid?.w ?? catalog?.defaultGrid.w ?? 6)));
      const h = Math.max(minH, Math.min(36, Math.round(item.grid?.h ?? catalog?.defaultGrid.h ?? 6)));
      const x = Math.max(0, Math.min(24 - w, Math.round(item.grid?.x ?? 0)));
      const y = Math.max(0, Math.round(item.grid?.y ?? 0));
      const grid: GridPlacement = { x, y, w, h, minW, minH };

      const minPxW = item.free?.minPxW ?? catalog?.defaultMinPx.minPxW ?? 180;
      const minPxH = item.free?.minPxH ?? catalog?.defaultMinPx.minPxH ?? 84;
      const fallbackFree = gridToFree(grid, { minPxW, minPxH, zIndex: 10 });
      const pxW = Math.max(minPxW, Math.min(1920, Math.round(item.free?.pxW ?? fallbackFree.pxW)));
      const pxH = Math.max(minPxH, Math.min(1080, Math.round(item.free?.pxH ?? fallbackFree.pxH)));
      const pxX = Math.max(0, Math.min(1920 - Math.min(pxW, 120), Math.round(item.free?.pxX ?? fallbackFree.pxX)));
      const pxY = Math.max(0, Math.min(1080 - Math.min(pxH, 60), Math.round(item.free?.pxY ?? fallbackFree.pxY)));

      validItems.push({
        id: typeof item.id === 'string' && item.id ? item.id : `w-${Date.now()}-${validItems.length}`,
        type: item.type,
        title: typeof item.title === 'string' && item.title ? item.title : (catalog?.defaultTitle ?? '数据组件'),
        transparentCard: Boolean(item.transparentCard),
        fontScale:
          typeof item.fontScale === 'number' && item.fontScale >= 0.8 && item.fontScale <= 1.6
            ? item.fontScale
            : 1,
        props: item.props && typeof item.props === 'object' ? { ...item.props } : { ...(catalog?.defaultProps ?? {}) },
        grid,
        free: {
          pxX,
          pxY,
          pxW,
          pxH,
          minPxW,
          minPxH,
          zIndex: typeof item.free?.zIndex === 'number' ? item.free.zIndex : 10,
          locked: Boolean(item.free?.locked),
        },
      });
    }

    if (validItems.length === 0) return cloneLayout(PRESET_STANDARD_COMMAND);

    const theme: BigScreenTheme =
      obj.theme === 'obsidian-dark' ? 'obsidian-dark' : 'slate-light';
    const snapMode: SnapMode = obj.snapMode === 'free' ? 'free' : 'grid';

    return {
      schemaVersion: 1,
      layoutId: typeof obj.layoutId === 'string' && obj.layoutId ? obj.layoutId : 'custom-layout',
      name: typeof obj.name === 'string' && obj.name ? obj.name : '自定义态势布局',
      isPreset: Boolean(obj.isPreset),
      theme,
      snapMode,
      showAlignmentGuides: obj.showAlignmentGuides !== false,
      fontScale:
        typeof obj.fontScale === 'number' && obj.fontScale >= 0.8 && obj.fontScale <= 1.6
          ? obj.isPreset && Math.abs(obj.fontScale - 1.1) < 0.005
            ? 1.0
            : obj.fontScale
          : 1.0,
      statusCorner: obj.statusCorner === 'top-left' ? 'top-left' : 'bottom-right',
      stage: STAGE_DEFAULT,
      items: validItems,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
    };
  } catch {
    return cloneLayout(PRESET_STANDARD_COMMAND);
  }
}
