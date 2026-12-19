import * as React from 'react';
import { useModelControl } from '../state/modelControl';
import { getCapabilityTheme, type TopologyResponse, type TopologyServiceNode } from '../types';

export interface ResourceContextCardProps {
  topology: TopologyResponse | null;
  compact?: boolean;
  onNavigate?: (path: string) => void;
  onToast?: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}

interface BreakdownRow {
  id: string;
  label: string;
  sub?: string;
  color: string;
  amountLabel: string;
  pct: number;
  serviceId?: string;
  loaded: boolean;
  processOnline: boolean;
}

const TOTAL_RAM_MB = 16384;
const RUNTIME_BASE_MB = 1480;
const VMS_CORE_CPU_PCT = 4.2;

export interface UnifiedResourceSummary {
  totalServices: number;
  loadedCount: number;
  totalModelRamMb: number;
  totalWeightMb: number;
  usedRamMb: number;
  freeRamMb: number;
  usedRamPct: number;
  freeRamPct: number;
  ramPctInt: number;
  cpuUsedPct: number;
  cpuIdlePct: number;
  cpuPctInt: number;
  activeQps: number;
  safeQps: number;
}

export function estimateServiceRamMb(s: TopologyServiceNode, loaded: boolean): number {
  if (!loaded) return 0;
  const daemonOnline = s.process.daemonAlive ?? s.process.online;
  return daemonOnline
    ? Math.round((s.model.sizeMb * 2.55 + 110 + (s.serviceId === '09' ? 420 : 0)) * 10) / 10
    : Math.round(s.model.sizeMb * 10) / 10;
}

/**
 * Single deterministic source of truth for RAM / CPU / Loaded Model metrics across:
 * 1) Left sidebar "算力与演练" badge & topbar chip
 * 2) Bottom-left SidebarComputeWidget
 * 3) /resources ResourceContextCard & 9-model heartbeat grid
 * Strictly ZERO Math.sin / fake jitter and strictly <= 100%.
 */
export function computeResourceSummary(
  topology: TopologyResponse | null,
  isModelLoaded: (serviceId: string) => boolean,
): UnifiedResourceSummary {
  const services = topology?.services ?? [];
  const totalServices = services.length || 9;
  const loadedServices = services.filter((s) => isModelLoaded(s.serviceId));
  const loadedCount = services.length > 0 ? loadedServices.length : 9;

  const totalModelRamMb = services.reduce(
    (acc, s) => acc + estimateServiceRamMb(s, isModelLoaded(s.serviceId)),
    0,
  );
  const totalWeightMb = services.reduce(
    (acc, s) => (isModelLoaded(s.serviceId) ? acc + s.model.sizeMb : acc),
    0,
  );

  const usedRamMb = Math.min(TOTAL_RAM_MB - 512, Math.round(totalModelRamMb + RUNTIME_BASE_MB));
  const freeRamMb = Math.max(0, TOTAL_RAM_MB - usedRamMb);
  const usedRamPct = Math.min(100, +((usedRamMb / TOTAL_RAM_MB) * 100).toFixed(1));
  const freeRamPct = Math.max(0, +(100 - usedRamPct).toFixed(1));

  // Deterministic active QPS filtered by loaded models
  const bindings = topology?.bindings ?? [];
  const activeQps =
    bindings.length > 0
      ? +(
          bindings.reduce(
            (acc, b) => (b.enabled && isModelLoaded(b.serviceId) ? acc + b.sampleHz : acc),
            0,
          )
        ).toFixed(1)
      : +((topology?.budget.activeEstimatedQps ?? 16) * (loadedCount / totalServices)).toFixed(1);
  const safeQps = Math.max(36, topology?.budget.globalSafeQps ?? 36);

  const activeOnlineSvcs = services.filter(
    (s) => isModelLoaded(s.serviceId) && (s.process.daemonAlive ?? s.process.online),
  );
  const modelCpuSum =
    activeOnlineSvcs.length === 0
      ? 0
      : Math.min(84, +(activeQps * 1.32).toFixed(1));
  const cpuUsedPct = Math.min(96, +(VMS_CORE_CPU_PCT + modelCpuSum).toFixed(1));
  const cpuIdlePct = Math.max(0, +(100 - cpuUsedPct).toFixed(1));

  return {
    totalServices,
    loadedCount,
    totalModelRamMb,
    totalWeightMb,
    usedRamMb,
    freeRamMb,
    usedRamPct,
    freeRamPct,
    ramPctInt: Math.min(100, Math.round(usedRamPct)),
    cpuUsedPct,
    cpuIdlePct,
    cpuPctInt: Math.min(100, Math.round(cpuUsedPct)),
    activeQps,
    safeQps,
  };
}

/**
 * Compute & 9-Model Resource Breakdown Card (Claude Context style, ZERO-CLS):
 * - Floating absolute hover badge (NEVER pushes rows down / zero vertical bounce!)
 * - Real interactive Load / Unload toggle per model, immediately updating backend state, RAM/CPU & heartbeat
 */
export function ResourceContextCard({
  topology,
  compact = false,
  onNavigate,
  onToast,
}: ResourceContextCardProps) {
  const { isModelLoaded, setModelLoaded } = useModelControl();
  const [tab, setTab] = React.useState<'memory' | 'cpu'>('memory');
  const [hoveredId, setHoveredId] = React.useState<string | null>(null);
  const [expandedSection, setExpandedSection] = React.useState<string | null>(null);

  const services = topology?.services ?? [];
  const summary = React.useMemo(
    () => computeResourceSummary(topology, isModelLoaded),
    [topology, isModelLoaded],
  );

  const orderedServices = React.useMemo(
    () =>
      [...services].sort(
        (a, b) => b.model.sizeMb - a.model.sizeMb || a.serviceId.localeCompare(b.serviceId),
      ),
    [services],
  );

  const modelRows: BreakdownRow[] = React.useMemo(() => {
    return orderedServices.map((s) => {
      const theme = getCapabilityTheme(s.serviceId);
      const loaded = isModelLoaded(s.serviceId);
      const daemonOnline = s.process.daemonAlive ?? s.process.online;
      const estRamMb = estimateServiceRamMb(s, loaded);
      const pct = +((estRamMb / TOTAL_RAM_MB) * 100).toFixed(1);
      return {
        id: `svc-${s.serviceId}`,
        label: s.name.replace(/^#\d{2}\s*/, ''),
        sub: loaded
          ? `${s.model.name} · 权重 ${s.model.sizeMb.toFixed(1)} MB`
          : '已挂起释放（显存/内存已回收，可一键恢复加载）',
        color: loaded ? theme.solid : '#94A3B8',
        amountLabel: !loaded
          ? '已卸载'
          : estRamMb >= 1024
            ? `${(estRamMb / 1024).toFixed(2)} GB`
            : `${Math.round(estRamMb)} MB`,
        pct,
        serviceId: s.serviceId,
        loaded,
        processOnline: loaded && daemonOnline,
      };
    });
  }, [orderedServices, isModelLoaded]);

  const cpuRows: BreakdownRow[] = React.useMemo(() => {
    const activeSvcs = services.filter(
      (s) => isModelLoaded(s.serviceId) && (s.process.daemonAlive ?? s.process.online),
    );
    const totalLatency = Math.max(
      1,
      activeSvcs.reduce((a, s) => a + Math.max(12, s.process.avgLatencyMs), 0),
    );
    const modelPoolCpu = Math.max(0, summary.cpuUsedPct - VMS_CORE_CPU_PCT);

    return orderedServices.map((s) => {
      const theme = getCapabilityTheme(s.serviceId);
      const loaded = isModelLoaded(s.serviceId);
      const daemonOnline = s.process.daemonAlive ?? s.process.online;
      const active = loaded && daemonOnline;
      const share = active ? Math.max(12, s.process.avgLatencyMs) / totalLatency : 0;
      const pct = active ? Math.max(0.8, +(modelPoolCpu * share).toFixed(1)) : 0;
      const boundForSvc = loaded ? s.boundCameras.length : 0;
      return {
        id: `svc-${s.serviceId}`,
        label: s.name.replace(/^#\d{2}\s*/, ''),
        sub: loaded
          ? `${s.model.device} · 延迟 ${s.process.pingMs || 2}ms · 绑定 ${boundForSvc} 路`
          : '已挂起释放（0% CPU 占用）',
        color: loaded ? theme.solid : '#94A3B8',
        amountLabel: !loaded ? '已卸载' : daemonOnline ? `${s.process.pingMs || 2} ms` : '离线',
        pct,
        serviceId: s.serviceId,
        loaded,
        processOnline: active,
      };
    });
  }, [orderedServices, services, summary.cpuUsedPct, isModelLoaded]);

  const activeRows = tab === 'memory' ? modelRows : cpuRows;
  const visibleRows = compact ? activeRows.slice(0, 9) : activeRows;
  const hoveredRow = activeRows.find((r) => r.id === hoveredId) ?? null;

  const headlinePct = tab === 'memory' ? summary.usedRamPct : summary.cpuUsedPct;
  const headlineRight =
    tab === 'memory'
      ? `${(summary.usedRamMb / 1024).toFixed(2)} GB / ${(TOTAL_RAM_MB / 1024).toFixed(0)} GB`
      : `${summary.cpuUsedPct.toFixed(1)}% / 100% (10 Cores)`;

  const handleToggleLoad = (sid: string, nextLoaded: boolean) => {
    setModelLoaded(sid, nextLoaded);
    const name = getCapabilityTheme(sid).name;
    onToast?.(
      nextLoaded ? 'success' : 'info',
      nextLoaded
        ? `已恢复加载「${name}」模型，心跳与摄像头调用同步上线`
        : `已卸载「${name}」模型，内存与进程心跳同步挂起释放`,
    );
  };

  return (
    <section className={`ctx-card ${compact ? 'is-compact' : ''}`} aria-label="机器内存与模型算力占用">
      <div className="ctx-head">
        <div className="ctx-title-row">
          <span className="ctx-title">
            资源与模型管理 ({summary.loadedCount}/{summary.totalServices})
          </span>
          <div className="ctx-tab-pills">
            <button
              type="button"
              className={`ctx-tab-btn ${tab === 'memory' ? 'is-active' : ''}`}
              onClick={() => setTab('memory')}
            >
              内存 & 模型
            </button>
            <button
              type="button"
              className={`ctx-tab-btn ${tab === 'cpu' ? 'is-active' : ''}`}
              onClick={() => setTab('cpu')}
            >
              CPU 算力
            </button>
          </div>
        </div>

        <div className="ctx-summary-row tnum">
          <span className="ctx-used-pct">{headlinePct.toFixed(1)}% used</span>
          <span className="ctx-used-ratio">{headlineRight}</span>
        </div>

        {/* Multi-color segmented bar — ZERO-CLS floating tooltip anchored inside relative wrapper */}
        <div className="ctx-seg-wrap">
          <div className="ctx-seg-track" role="img" aria-label={`资源分段占比 ${headlinePct}%`}>
            {activeRows
              .filter((r) => r.pct > 0)
              .map((row) => (
                <span
                  key={row.id}
                  className={`ctx-seg-piece ${hoveredId === row.id ? 'is-hovered' : ''}`}
                  style={{
                    width: `${Math.max(0.8, row.pct)}%`,
                    background: row.color,
                  }}
                  onMouseEnter={() => setHoveredId(row.id)}
                  onMouseLeave={() => setHoveredId(null)}
                />
              ))}
            <span
              className="ctx-seg-piece is-runtime"
              style={{
                width: `${tab === 'memory' ? (RUNTIME_BASE_MB / TOTAL_RAM_MB) * 100 : VMS_CORE_CPU_PCT}%`,
              }}
            />
          </div>

          {/* ZERO-CLS Floating pill (position: absolute; pointer-events: none — NEVER shifts layout!) */}
          {hoveredRow && (
            <div className="ctx-hover-float" role="status">
              <i className="ctx-sq" style={{ background: hoveredRow.color }} />
              <strong>{hoveredRow.label}</strong>
              <span>{hoveredRow.sub}</span>
            </div>
          )}
        </div>
      </div>

      {/* Breakdown list with inline Load/Unload switch */}
      <div className="ctx-list">
        {visibleRows.map((row) => (
          <div
            key={row.id}
            className={`ctx-row ctx-row-manage ${hoveredId === row.id ? 'is-hovered' : ''} ${!row.loaded ? 'is-unloaded' : ''}`}
            onMouseEnter={() => setHoveredId(row.id)}
            onMouseLeave={() => setHoveredId(null)}
          >
            <i className="ctx-sq" style={{ background: row.color }} />
            <span
              className="ctx-row-label"
              onClick={() => {
                if (row.serviceId && onNavigate) onNavigate(`/capabilities?service=${row.serviceId}`);
              }}
            >
              {row.label}
            </span>
            <span className="ctx-row-val tnum">{row.amountLabel}</span>
            <span className="ctx-row-pct tnum">{row.pct.toFixed(1)}%</span>
            {row.serviceId && (
              <button
                type="button"
                className={`ctx-load-btn ${row.loaded ? 'is-loaded' : 'is-off'}`}
                onClick={(e) => {
                  e.stopPropagation();
                  handleToggleLoad(row.serviceId!, !row.loaded);
                }}
                title={row.loaded ? '点击卸载模型释放内存（心跳与摄像头将同步挂起）' : '点击重新加载模型'}
              >
                {row.loaded ? '卸载' : '加载'}
              </button>
            )}
          </div>
        ))}

        <div className="ctx-row ctx-row-manage is-muted-row">
          <i className="ctx-sq" style={{ background: '#94A3B8' }} />
          <span className="ctx-row-label">
            {tab === 'memory' ? 'Rust 中枢 + 零拷贝帧缓存' : 'Rust 调度引擎 + 帧解码'}
          </span>
          <span className="ctx-row-val tnum">
            {tab === 'memory'
              ? `${(RUNTIME_BASE_MB / 1024).toFixed(2)} GB`
              : `${summary.activeQps} QPS`}
          </span>
          <span className="ctx-row-pct tnum">
            {tab === 'memory'
              ? `${((RUNTIME_BASE_MB / TOTAL_RAM_MB) * 100).toFixed(1)}%`
              : `${VMS_CORE_CPU_PCT.toFixed(1)}%`}
          </span>
          <span className="ctx-core-tag">常驻</span>
        </div>
      </div>

      <div className="ctx-divider" />

      <div className="ctx-list is-footer-list">
        <div className="ctx-row is-muted-row">
          <i className="ctx-sq" style={{ background: '#CBD5E1' }} />
          <span className="ctx-row-label">
            {tab === 'memory' ? '推理峰值保护缓冲' : '算力安全冗余水位'}
          </span>
          <span className="ctx-row-val tnum">
            {tab === 'memory' ? '512 MB' : `${summary.safeQps} QPS`}
          </span>
          <span className="ctx-row-pct tnum">
            {tab === 'memory'
              ? '3.1%'
              : `${Math.max(0, +(100 - (summary.activeQps / summary.safeQps) * 100).toFixed(1))}%`}
          </span>
        </div>
        <div className="ctx-row is-muted-row">
          <i className="ctx-sq" style={{ background: '#E5E7EB' }} />
          <span className="ctx-row-label">
            {tab === 'memory' ? '可用空闲内存 (Free space)' : '空闲算力余量 (Idle CPU)'}
          </span>
          <span className="ctx-row-val tnum">
            {tab === 'memory'
              ? `${(summary.freeRamMb / 1024).toFixed(2)} GB`
              : `${summary.cpuIdlePct.toFixed(1)}%`}
          </span>
          <span className="ctx-row-pct tnum">
            {tab === 'memory' ? `${summary.freeRamPct.toFixed(1)}%` : `${summary.cpuIdlePct.toFixed(1)}%`}
          </span>
        </div>
      </div>

      <div className="ctx-accordion">
        <button
          type="button"
          className="ctx-acc-row"
          onClick={() => setExpandedSection((s) => (s === 'models' ? null : 'models'))}
        >
          <span>
            {expandedSection === 'models' ? '▾' : '▸'} 已加载模型权重合计 ({summary.loadedCount}/{summary.totalServices})
          </span>
          <span className="tnum">{summary.totalWeightMb.toFixed(1)} MB</span>
        </button>
        {expandedSection === 'models' && (
          <div className="ctx-acc-body tnum">
            卸载模型后内存与推理心跳同步挂起释放，摄像头工作台同步锁定该算法不可启用；随时点击「加载」即可秒级恢复。
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Compact Bottom-Left Sidebar Compute & Model Loader Widget
 * Shares 100% identical computeResourceSummary calculation with sidebar nav badge & ResourceContextCard.
 */
export function SidebarComputeWidget({
  topology,
  collapsed,
  onNavigate,
  onToast,
}: {
  topology: TopologyResponse | null;
  collapsed: boolean;
  onNavigate: (path: string) => void;
  onToast: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}) {
  const { isModelLoaded } = useModelControl();
  const [open, setOpen] = React.useState(false);
  const wrapRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const services = topology?.services ?? [];
  const summary = React.useMemo(
    () => computeResourceSummary(topology, isModelLoaded),
    [topology, isModelLoaded],
  );

  return (
    <div className="sb-compute-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`sb-compute-card ${open ? 'is-open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="查看算力占用与随时加载/卸载 AI 模型"
      >
        {collapsed ? (
          <span className="sb-compute-mini-dot tnum">{summary.ramPctInt}%</span>
        ) : (
          <>
            <div className="sb-compute-top tnum">
              <span className="sb-compute-title">算力与模型</span>
              <span className="sb-compute-badge">
                {summary.loadedCount}/{summary.totalServices} 已载
              </span>
            </div>
            <div className="sb-compute-bar" aria-hidden="true">
              {services
                .filter((s) => isModelLoaded(s.serviceId))
                .slice(0, 6)
                .map((s) => (
                  <i
                    key={s.serviceId}
                    style={{
                      width: `${Math.max(
                        4,
                        Math.round((estimateServiceRamMb(s, true) / TOTAL_RAM_MB) * 100),
                      )}%`,
                      background: getCapabilityTheme(s.serviceId).solid,
                    }}
                  />
                ))}
              <i style={{ width: '9%', background: '#94A3B8' }} />
            </div>
            <div className="sb-compute-nums tnum">
              <span>内存 {summary.ramPctInt}%</span>
              <span>CPU {summary.cpuPctInt}%</span>
              <span className="sb-compute-action">{open ? '收起 ▾' : '管理 ▴'}</span>
            </div>
          </>
        )}
      </button>

      {open && (
        <div className="sb-compute-popover">
          <ResourceContextCard
            topology={topology}
            onNavigate={(p) => {
              setOpen(false);
              onNavigate(p);
            }}
            onToast={onToast}
          />
          <div className="sb-compute-pop-foot">
            <button
              type="button"
              className="v-btn v-btn-xs"
              onClick={() => {
                setOpen(false);
                onNavigate('/capabilities');
              }}
            >
              调整算法阈值 →
            </button>
            <button
              type="button"
              className="v-btn v-btn-xs"
              onClick={() => {
                setOpen(false);
                onNavigate('/resources');
              }}
            >
              打开演练台 →
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
