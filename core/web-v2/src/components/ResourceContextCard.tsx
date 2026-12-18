import * as React from 'react';
import { useModelControl } from '../state/modelControl';
import { getCapabilityTheme, type TopologyResponse } from '../types';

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

/**
 * Compute & 9-Model Resource Breakdown Card (Claude Context style, ZERO-CLS):
 * - Floating absolute hover badge (NEVER pushes rows down / zero vertical bounce!)
 * - Real interactive Load / Unload toggle per model, immediately updating RAM/CPU & camera capabilities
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
  const [pulseTick, setPulseTick] = React.useState(0);

  React.useEffect(() => {
    const id = window.setInterval(() => setPulseTick((t) => t + 1), 2400);
    return () => window.clearInterval(id);
  }, []);

  const services = topology?.services ?? [];
  const wave = Math.sin(pulseTick * 0.65);
  const wave2 = Math.cos(pulseTick * 0.45);

  const TOTAL_RAM_MB = 16384;
  const RUNTIME_BASE_MB = 1480;

  const modelRows: BreakdownRow[] = React.useMemo(() => {
    const sorted = [...services].sort((a, b) => {
      const aL = isModelLoaded(a.serviceId) ? 1 : 0;
      const bL = isModelLoaded(b.serviceId) ? 1 : 0;
      if (aL !== bL) return bL - aL;
      return b.model.sizeMb - a.model.sizeMb;
    });
    return sorted.map((s) => {
      const theme = getCapabilityTheme(s.serviceId);
      const loaded = isModelLoaded(s.serviceId);
      const activeOnline = loaded && s.process.online;
      const estRamMb = !loaded
        ? 0
        : activeOnline
          ? Math.round((s.model.sizeMb * 2.55 + 110 + (s.serviceId === '09' ? 420 : 0)) * 10) / 10
          : Math.round(s.model.sizeMb * 10) / 10;
      const pct = +((estRamMb / TOTAL_RAM_MB) * 100).toFixed(1);
      return {
        id: `m-${s.serviceId}`,
        label: `#${s.serviceId} ${s.name}`,
        sub: loaded
          ? `${s.model.name} · 权重 ${s.model.sizeMb.toFixed(1)} MB · :${s.process.port}`
          : `已卸载（释放显存/内存，摄像头暂不可调用）`,
        color: loaded ? theme.solid : '#CBD5E1',
        amountLabel: !loaded
          ? '已卸载'
          : estRamMb >= 1024
            ? `${(estRamMb / 1024).toFixed(2)} GB`
            : `${Math.round(estRamMb)} MB`,
        pct,
        serviceId: s.serviceId,
        loaded,
        processOnline: s.process.online,
      };
    });
  }, [services, isModelLoaded]);

  const totalModelRamMb = React.useMemo(
    () =>
      services.reduce((acc, s) => {
        if (!isModelLoaded(s.serviceId)) return acc;
        return (
          acc +
          (s.process.online
            ? s.model.sizeMb * 2.55 + 110 + (s.serviceId === '09' ? 420 : 0)
            : s.model.sizeMb)
        );
      }, 0),
    [services, isModelLoaded],
  );

  const totalWeightMb = React.useMemo(
    () => services.reduce((acc, s) => (isModelLoaded(s.serviceId) ? acc + s.model.sizeMb : acc), 0),
    [services, isModelLoaded],
  );

  const loadedCount = services.filter((s) => isModelLoaded(s.serviceId)).length;
  const liveBufferMb = Math.round(RUNTIME_BASE_MB + wave * 34);
  const usedRamMb = Math.min(TOTAL_RAM_MB - 512, Math.round(totalModelRamMb + liveBufferMb));
  const freeRamMb = Math.max(0, TOTAL_RAM_MB - usedRamMb);
  const usedRamPct = +((usedRamMb / TOTAL_RAM_MB) * 100).toFixed(1);
  const freeRamPct = +(100 - usedRamPct).toFixed(1);

  const cpuRows: BreakdownRow[] = React.useMemo(() => {
    const activeQps = topology?.budget.activeEstimatedQps ?? 16;
    const loadScale = services.length > 0 ? loadedCount / services.length : 1;
    const baseCpu = Math.min(82, Math.max(8, Math.round(activeQps * 1.35 * loadScale + wave * 3.0)));
    const activeSvcs = services.filter((s) => isModelLoaded(s.serviceId) && s.process.online);
    const totalLatency = Math.max(1, activeSvcs.reduce((a, s) => a + Math.max(12, s.process.avgLatencyMs), 0));

    return services
      .map((s, idx) => {
        const theme = getCapabilityTheme(s.serviceId);
        const loaded = isModelLoaded(s.serviceId);
        const active = loaded && s.process.online;
        const share = active ? Math.max(12, s.process.avgLatencyMs) / totalLatency : 0;
        const pct = active
          ? Math.max(1.0, +(baseCpu * 0.78 * share + Math.sin(pulseTick + idx) * 0.35).toFixed(1))
          : 0;
        return {
          id: `c-${s.serviceId}`,
          label: `#${s.serviceId} ${s.name}`,
          sub: loaded
            ? `${s.model.device} · 延迟 ${s.process.pingMs}ms · 绑定 ${s.boundCameras.length} 路`
            : '已卸载（0% CPU 占用）',
          color: loaded ? theme.solid : '#CBD5E1',
          amountLabel: !loaded ? '已卸载' : s.process.online ? `${s.process.pingMs} ms` : '离线',
          pct,
          serviceId: s.serviceId,
          loaded,
          processOnline: s.process.online,
        };
      })
      .sort((a, b) => Number(b.loaded) - Number(a.loaded) || b.pct - a.pct);
  }, [services, topology, pulseTick, wave, isModelLoaded, loadedCount]);

  const cpuVmsPct = +(4.0 + Math.abs(wave2) * 0.9).toFixed(1);
  const cpuUsedPct = Math.min(
    96,
    +(cpuRows.reduce((a, r) => a + r.pct, 0) + cpuVmsPct).toFixed(1),
  );
  const cpuIdlePct = Math.max(0, +(100 - cpuUsedPct).toFixed(1));

  const activeRows = tab === 'memory' ? modelRows : cpuRows;
  const visibleRows = compact ? activeRows.slice(0, 9) : activeRows;
  const hoveredRow = activeRows.find((r) => r.id === hoveredId) ?? null;

  const headlinePct = tab === 'memory' ? usedRamPct : cpuUsedPct;
  const headlineRight =
    tab === 'memory'
      ? `${(usedRamMb / 1024).toFixed(2)} GB / ${(TOTAL_RAM_MB / 1024).toFixed(0)} GB`
      : `${cpuUsedPct.toFixed(1)}% / 100% (10 Cores)`;

  const handleToggleLoad = (sid: string, nextLoaded: boolean) => {
    setModelLoaded(sid, nextLoaded);
    const name = getCapabilityTheme(sid).name;
    onToast?.(
      nextLoaded ? 'success' : 'info',
      nextLoaded ? `已加载模型 #${sid} ${name}，摄像头可立即调用` : `已卸载模型 #${sid} ${name}，已释放内存并停用调用`,
    );
  };

  return (
    <section className={`ctx-card ${compact ? 'is-compact' : ''}`} aria-label="机器内存与模型算力占用">
      <div className="ctx-head">
        <div className="ctx-title-row">
          <span className="ctx-title">资源与模型管理 ({loadedCount}/{services.length || 9})</span>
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
                width: `${tab === 'memory' ? (liveBufferMb / TOTAL_RAM_MB) * 100 : cpuVmsPct}%`,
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
                title={row.loaded ? '点击卸载模型释放内存（摄像头将同步停用）' : '点击重新加载模型'}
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
            {tab === 'memory' ? `${(liveBufferMb / 1024).toFixed(2)} GB` : `${topology?.budget.activeEstimatedQps ?? 0} QPS`}
          </span>
          <span className="ctx-row-pct tnum">
            {tab === 'memory' ? `${((liveBufferMb / TOTAL_RAM_MB) * 100).toFixed(1)}%` : `${cpuVmsPct.toFixed(1)}%`}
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
            {tab === 'memory' ? '512 MB' : `${topology?.budget.globalSafeQps ?? 28} QPS`}
          </span>
          <span className="ctx-row-pct tnum">
            {tab === 'memory' ? '3.1%' : `${Math.max(0, 100 - (topology?.budget.utilizationPct ?? 0))}%`}
          </span>
        </div>
        <div className="ctx-row is-muted-row">
          <i className="ctx-sq" style={{ background: '#E5E7EB' }} />
          <span className="ctx-row-label">
            {tab === 'memory' ? '可用空闲内存 (Free space)' : '空闲算力余量 (Idle CPU)'}
          </span>
          <span className="ctx-row-val tnum">
            {tab === 'memory' ? `${(freeRamMb / 1024).toFixed(2)} GB` : `${cpuIdlePct.toFixed(1)}%`}
          </span>
          <span className="ctx-row-pct tnum">
            {tab === 'memory' ? `${freeRamPct.toFixed(1)}%` : `${cpuIdlePct.toFixed(1)}%`}
          </span>
        </div>
      </div>

      <div className="ctx-accordion">
        <button
          type="button"
          className="ctx-acc-row"
          onClick={() => setExpandedSection((s) => (s === 'models' ? null : 'models'))}
        >
          <span>{expandedSection === 'models' ? '▾' : '▸'} 已加载模型权重合计 ({loadedCount}/{services.length || 9})</span>
          <span className="tnum">{totalWeightMb.toFixed(1)} MB</span>
        </button>
        {expandedSection === 'models' && (
          <div className="ctx-acc-body tnum">
            卸载模型后内存立即释放，且摄像头工作台将同步锁定该算法不可启用，随时点击「加载」即可秒级恢复。
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Compact Bottom-Left Sidebar Compute & Model Loader Widget
 * Click to expand the full Claude-Context style ResourceContextCard popover right from the bottom-left corner.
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
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const services = topology?.services ?? [];
  const loadedCount = services.filter((s) => isModelLoaded(s.serviceId)).length;
  const totalModelRamMb = services.reduce((acc, s) => {
    if (!isModelLoaded(s.serviceId)) return acc;
    return acc + (s.process.online ? s.model.sizeMb * 2.55 + 110 + (s.serviceId === '09' ? 420 : 0) : s.model.sizeMb);
  }, 0);
  const ramPct = Math.min(96, Math.round(((totalModelRamMb + 1480) / 16384) * 100));
  const loadScale = services.length > 0 ? loadedCount / services.length : 1;
  const cpuPct = Math.min(94, Math.max(8, Math.round((topology?.budget.activeEstimatedQps ?? 16) * 1.35 * loadScale + 4)));

  return (
    <div className="sb-compute-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`sb-compute-card ${open ? 'is-open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="查看算力占用与随时加载/卸载 AI 模型"
      >
        {collapsed ? (
          <span className="sb-compute-mini-dot tnum">{ramPct}%</span>
        ) : (
          <>
            <div className="sb-compute-top tnum">
              <span className="sb-compute-title">算力与模型</span>
              <span className="sb-compute-badge">{loadedCount}/{services.length || 9} 已载</span>
            </div>
            <div className="sb-compute-bar" aria-hidden="true">
              {services
                .filter((s) => isModelLoaded(s.serviceId))
                .slice(0, 6)
                .map((s) => (
                  <i
                    key={s.serviceId}
                    style={{
                      width: `${Math.max(4, Math.round(((s.model.sizeMb * 2.5 + 100) / 16384) * 100))}%`,
                      background: getCapabilityTheme(s.serviceId).solid,
                    }}
                  />
                ))}
              <i style={{ width: '9%', background: '#94A3B8' }} />
            </div>
            <div className="sb-compute-nums tnum">
              <span>内存 {ramPct}%</span>
              <span>CPU {cpuPct}%</span>
              <span className="sb-compute-action">管理 ▴</span>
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
