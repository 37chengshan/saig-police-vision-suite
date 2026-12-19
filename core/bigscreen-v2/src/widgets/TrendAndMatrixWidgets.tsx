import React, { useMemo, useRef, useState } from 'react';
import type { BigScreenSnapshotData } from '../api';
import { useWidgetResize } from '../useWidgetResize';

interface TrendProps {
  snapshot: BigScreenSnapshotData;
  propsConfig: Record<string, unknown>;
}

function formatHm(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function smoothPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const cx = (p0.x + p1.x) / 2;
    d += ` C ${cx.toFixed(1)} ${p0.y.toFixed(1)}, ${cx.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

export const FlowTrendAreaWidget: React.FC<TrendProps> = ({ snapshot, propsConfig }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const { width, height, density } = useWidgetResize(wrapRef);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const dualAxis = propsConfig.dualAxis !== false;
  const data = snapshot.trend60m;

  const padL = density === 'compact' ? 12 : 38;
  const padR = density === 'compact' ? 12 : dualAxis ? 34 : 16;
  const padT = density === 'compact' ? 10 : 38;
  const padB = density === 'compact' ? 10 : 24;
  const chartW = Math.max(80, width - padL - padR);
  const chartH = Math.max(48, height - padT - padB);

  const maxCrowd = Math.max(100, ...data.map((d) => d.crowd)) * 1.12;
  const maxVeh = Math.max(20, ...data.map((d) => d.vehicles)) * 1.18;

  const crowdPts = useMemo(
    () =>
      data.map((d, i) => ({
        x: padL + (i / Math.max(1, data.length - 1)) * chartW,
        y: padT + chartH - (d.crowd / maxCrowd) * chartH,
      })),
    [data, padL, padT, chartW, chartH, maxCrowd]
  );

  const vehPts = useMemo(
    () =>
      data.map((d, i) => ({
        x: padL + (i / Math.max(1, data.length - 1)) * chartW,
        y: padT + chartH - (d.vehicles / maxVeh) * chartH,
      })),
    [data, padL, padT, chartW, chartH, maxVeh]
  );

  const crowdLine = smoothPath(crowdPts);
  const vehLine = smoothPath(vehPts);
  const crowdArea = crowdPts.length
    ? `${crowdLine} L ${crowdPts[crowdPts.length - 1].x.toFixed(1)} ${(padT + chartH).toFixed(1)} L ${crowdPts[0].x.toFixed(1)} ${(padT + chartH).toFixed(1)} Z`
    : '';
  const vehArea = vehPts.length
    ? `${vehLine} L ${vehPts[vehPts.length - 1].x.toFixed(1)} ${(padT + chartH).toFixed(1)} L ${vehPts[0].x.toFixed(1)} ${(padT + chartH).toFixed(1)} Z`
    : '';

  const tickStep = width < 360 ? 4 : width < 520 ? 3 : 2;
  const hovered = hoverIdx !== null ? data[hoverIdx] : null;
  const lastCrowd = crowdPts[crowdPts.length - 1];
  const lastVeh = vehPts[vehPts.length - 1];
  const peakCrowd = Math.max(...data.map((d) => d.crowd));

  return (
    <div ref={wrapRef} className="bs-chart-root">
      {density !== 'compact' && (
        <div className="bs-chart-legend-bar">
          <span className="bs-legend-item">
            <i className="bs-dot" style={{ background: 'var(--oklch-blue)' }} />
            客流 (人次/5分)
          </span>
          {dualAxis && (
            <span className="bs-legend-item">
              <i className="bs-dot" style={{ background: 'var(--oklch-green)' }} />
              车流 (辆/5分)
            </span>
          )}
          <span className="bs-chart-readout bs-num">
            <i className="bs-dot-sm bs-live-dot" style={{ background: 'var(--oklch-green)' }} />
            {hovered
              ? `${formatHm(hovered.ts)} · 客流 ${hovered.crowd} · 车流 ${hovered.vehicles} · ${hovered.avgSpeedKmh}km/h`
              : `实时在线 · 当前 ${data[data.length - 1]?.crowd ?? 0} / 峰值 ${peakCrowd}`}
          </span>
        </div>
      )}

      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const mx = e.clientX - rect.left;
          const rel = Math.max(0, Math.min(1, (mx - padL) / Math.max(1, chartW)));
          setHoverIdx(Math.round(rel * (data.length - 1)));
        }}
      >
        <defs>
          <linearGradient id="bsCrowdGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--oklch-blue)" stopOpacity="0.16" />
            <stop offset="100%" stopColor="var(--oklch-blue)" stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id="bsVehGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--oklch-green)" stopOpacity="0.13" />
            <stop offset="100%" stopColor="var(--oklch-green)" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Horizontal dashed guides (Hue / VERIQ style) */}
        {[0, 0.33, 0.66, 1].map((t) => {
          const y = padT + chartH * t;
          const val = Math.round(maxCrowd * (1 - t));
          return (
            <g key={t}>
              <line
                x1={padL}
                y1={y}
                x2={padL + chartW}
                y2={y}
                stroke="var(--bs-border)"
                strokeDasharray={t === 1 ? undefined : '3 3'}
              />
              {density !== 'compact' && (
                <text
                  x={padL - 7}
                  y={y + 3.5}
                  textAnchor="end"
                  fill="var(--bs-text-muted)"
                  fontSize={11}
                  className="bs-num"
                >
                  {val}
                </text>
              )}
              {density !== 'compact' && dualAxis && (
                <text
                  x={padL + chartW + 7}
                  y={y + 3.5}
                  textAnchor="start"
                  fill="var(--bs-text-muted)"
                  fontSize={11}
                  className="bs-num"
                >
                  {Math.round(maxVeh * (1 - t))}
                </text>
              )}
            </g>
          );
        })}

        {/* Soft gradient area & smooth lines */}
        <path d={crowdArea} fill="url(#bsCrowdGrad)" />
        <path d={crowdLine} fill="none" stroke="var(--oklch-blue)" strokeWidth={2.2} strokeLinecap="round" />

        {dualAxis && (
          <>
            <path d={vehArea} fill="url(#bsVehGrad)" />
            <path d={vehLine} fill="none" stroke="var(--oklch-green)" strokeWidth={1.9} strokeLinecap="round" />
          </>
        )}

        {/* Crisp pulsing live endpoint beacon */}
        {lastCrowd && (
          <g>
            <circle
              cx={lastCrowd.x}
              cy={lastCrowd.y}
              r={8}
              fill="var(--oklch-blue)"
              fillOpacity={0.2}
              className="bs-live-dot"
            />
            <circle
              cx={lastCrowd.x}
              cy={lastCrowd.y}
              r={4.2}
              fill="var(--oklch-blue)"
              stroke="var(--bs-card-bg)"
              strokeWidth={1.8}
            />
          </g>
        )}
        {dualAxis && lastVeh && (
          <circle
            cx={lastVeh.x}
            cy={lastVeh.y}
            r={3.5}
            fill="var(--oklch-green)"
            stroke="var(--bs-card-bg)"
            strokeWidth={1.8}
          />
        )}

        {/* Hover crosshair */}
        {hoverIdx !== null && crowdPts[hoverIdx] && (
          <g>
            <line
              x1={crowdPts[hoverIdx].x}
              y1={padT}
              x2={crowdPts[hoverIdx].x}
              y2={padT + chartH}
              stroke="var(--bs-text-muted)"
              strokeOpacity={0.45}
              strokeDasharray="3 2"
            />
            <circle
              cx={crowdPts[hoverIdx].x}
              cy={crowdPts[hoverIdx].y}
              r={4.2}
              fill="var(--oklch-blue)"
              stroke="var(--bs-card-bg)"
              strokeWidth={1.8}
            />
            {dualAxis && vehPts[hoverIdx] && (
              <circle
                cx={vehPts[hoverIdx].x}
                cy={vehPts[hoverIdx].y}
                r={4}
                fill="var(--oklch-green)"
                stroke="var(--bs-card-bg)"
                strokeWidth={1.8}
              />
            )}
          </g>
        )}

        {/* X axis ticks */}
        {density !== 'compact' &&
          data.map((d, i) => {
            if (i % tickStep !== 0 && i !== data.length - 1) return null;
            return (
              <text
                key={d.ts}
                x={crowdPts[i].x}
                y={padT + chartH + 16}
                textAnchor="middle"
                fill="var(--bs-text-muted)"
                fontSize={11}
                className="bs-num"
              >
                {formatHm(d.ts)}
              </text>
            );
          })}
      </svg>
    </div>
  );
};

interface CategoryProps {
  snapshot: BigScreenSnapshotData;
  propsConfig: Record<string, unknown>;
  onUpdateProps?: (patch: Record<string, unknown>) => void;
}

const OKLCH_BY_HUE: Record<number, string> = {
  250: 'var(--oklch-blue)',
  205: 'var(--oklch-cyan)',
  75: 'var(--oklch-amber)',
  18: 'var(--oklch-crimson)',
  292: 'var(--oklch-violet)',
  55: 'var(--oklch-orange)',
  160: 'var(--oklch-green)',
};

export const AlertCategoryChartWidget: React.FC<CategoryProps> = ({
  snapshot,
  propsConfig,
  onUpdateProps,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const { width, height } = useWidgetResize(wrapRef);

  const preferredVariant = String(propsConfig.variant ?? 'donut');
  const autoBar = width / Math.max(1, height) > 3.2 && height < 130;
  const variant = autoBar ? 'bar' : preferredVariant;

  const items = useMemo(
    () => [...snapshot.serviceDistribution].sort((a, b) => b.count - a.count),
    [snapshot.serviceDistribution]
  );
  const total = Math.max(1, items.reduce((s, it) => s + it.count, 0));

  // Montra-style thick rounded segmented donut
  const ringD = Math.max(82, Math.min(144, Math.min(height - 14, width * 0.34)));
  const strokeW = Math.max(11, Math.min(15, ringD * 0.11));
  const r = ringD / 2 - strokeW / 2 - 2;
  const circ = 2 * Math.PI * r;
  const gapPx = strokeW + 3;

  let accum = 0;
  const segments = items.slice(0, 6).map((it) => {
    const frac = it.count / total;
    const rawLen = frac * circ;
    const visibleLen = Math.max(3, rawLen - gapPx);
    const offset = -(accum + gapPx * 0.5);
    accum += rawLen;
    return {
      ...it,
      pct: Math.round(frac * 100),
      visibleLen,
      offset,
      color: OKLCH_BY_HUE[it.colorHue] ?? `oklch(0.65 0.15 ${it.colorHue})`,
    };
  });

  return (
    <div ref={wrapRef} className="bs-cat-root">
      {onUpdateProps && (
        <div className="bs-cat-switch" onMouseDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            className={`bs-mini-tab ${preferredVariant === 'donut' ? 'is-active' : ''}`}
            onClick={() => onUpdateProps({ variant: 'donut' })}
          >
            环形
          </button>
          <button
            type="button"
            className={`bs-mini-tab ${preferredVariant === 'bar' ? 'is-active' : ''}`}
            onClick={() => onUpdateProps({ variant: 'bar' })}
          >
            条形
          </button>
        </div>
      )}

      {variant === 'donut' ? (
        <div className="bs-cat-donut-layout">
          <div className="bs-cat-ring-box" style={{ width: ringD, height: ringD }}>
            <svg width={ringD} height={ringD} viewBox={`0 0 ${ringD} ${ringD}`}>
              <circle
                cx={ringD / 2}
                cy={ringD / 2}
                r={r}
                fill="none"
                stroke="var(--bs-border)"
                strokeOpacity={0.6}
                strokeWidth={strokeW}
              />
              {segments.map((seg) => (
                <circle
                  key={seg.serviceId}
                  cx={ringD / 2}
                  cy={ringD / 2}
                  r={r}
                  fill="none"
                  stroke={seg.color}
                  strokeWidth={strokeW}
                  strokeLinecap="round"
                  strokeDasharray={`${seg.visibleLen.toFixed(1)} ${circ.toFixed(1)}`}
                  strokeDashoffset={seg.offset.toFixed(1)}
                  transform={`rotate(-90 ${ringD / 2} ${ringD / 2})`}
                />
              ))}
            </svg>
            <div className="bs-cat-ring-center">
              <span className="bs-cat-total bs-num">{total}</span>
              <span className="bs-cat-sub">今日提示</span>
            </div>
          </div>

          <div className="bs-cat-legend-grid">
            {segments.map((seg) => (
              <div key={seg.serviceId} className="bs-cat-legend-row">
                <i className="bs-swatch-sq" style={{ background: seg.color }} />
                <span className="bs-cat-name">{seg.name}</span>
                <span className="bs-cat-count bs-num">{seg.count}</span>
                <span className="bs-cat-pct bs-num">{seg.pct}%</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="bs-cat-bars-layout">
          {segments.map((seg) => (
            <div key={seg.serviceId} className="bs-cat-bar-row">
              <span className="bs-cat-bar-label">{seg.name}</span>
              <div className="bs-cat-bar-track">
                <div
                  className="bs-cat-bar-fill"
                  style={{
                    width: `${Math.max(6, (seg.count / Math.max(1, segments[0].count)) * 100)}%`,
                    background: seg.color,
                  }}
                />
              </div>
              <span className="bs-cat-bar-val bs-num">
                {seg.count} · {seg.pct}%
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

interface MatrixProps {
  snapshot: BigScreenSnapshotData;
  linkedCameraId?: string | null;
  onLinkCamera?: (cameraId: string | null) => void;
}

export const CameraHealthMatrixWidget: React.FC<MatrixProps> = ({
  snapshot,
  linkedCameraId,
  onLinkCamera,
}) => {
  const nodes = snapshot.mapNodes;
  const normalCount = nodes.filter((n) => n.healthStatus === 'normal').length;
  const warnCount = nodes.filter((n) => n.healthStatus !== 'normal' && n.healthStatus !== 'offline').length;
  const offlineCount = nodes.filter((n) => n.healthStatus === 'offline').length;

  const pillClass = (s: string) => {
    if (s === 'normal') return 'is-green';
    if (s === 'offline') return 'is-crimson';
    return 'is-amber';
  };

  const toneFor = (s: string) => {
    if (s === 'normal') return 'var(--oklch-green)';
    if (s === 'offline') return 'var(--oklch-crimson)';
    return 'var(--oklch-amber)';
  };

  return (
    <div className="bs-matrix-root">
      <div className="bs-matrix-summary bs-num">
        <span className="bs-status-pill is-green">
          <i className="bs-dot-sm" style={{ background: 'var(--oklch-green)' }} />
          清晰正常 {normalCount}
        </span>
        <span className="bs-status-pill is-amber">
          <i className="bs-dot-sm" style={{ background: 'var(--oklch-amber)' }} />
          雨滴/遮挡/失焦 {warnCount}
        </span>
        <span className="bs-status-pill is-crimson">
          <i className="bs-dot-sm" style={{ background: 'var(--oklch-crimson)' }} />
          检修离线 {offlineCount}
        </span>
      </div>
      <div className="bs-matrix-grid">
        {nodes.map((node) => (
          <div
            key={node.id}
            className={`bs-matrix-cell ${linkedCameraId === node.id ? 'is-linked' : ''}`}
            style={{ cursor: onLinkCamera ? 'pointer' : undefined }}
            title={`${node.name} · ${node.healthLabel}（点击联动地图与告警流）`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => onLinkCamera?.(linkedCameraId === node.id ? null : node.id)}
          >
            <i className="bs-dot" style={{ background: toneFor(node.healthStatus) }} />
            <span className="bs-matrix-id bs-num">{node.id}</span>
            <span className="bs-matrix-name">{node.name}</span>
            <span className={`bs-matrix-pill bs-num ${pillClass(node.healthStatus)}`}>
              {node.healthStatus === 'normal' ? `${node.fps}fps` : node.healthLabel.slice(0, 4)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

interface CrowdingProps {
  snapshot: BigScreenSnapshotData;
  propsConfig: Record<string, unknown>;
  linkedCameraId?: string | null;
  onLinkCamera?: (cameraId: string | null) => void;
}

export const ZoneCrowdingBarsWidget: React.FC<CrowdingProps> = ({
  snapshot,
  propsConfig,
  linkedCameraId,
  onLinkCamera,
}) => {
  const warnThreshold = Number(propsConfig.warnThresholdPct ?? 75);
  const zones = snapshot.zoneCrowding;
  const totalTicks = 24;

  const barTone = (pct: number) => {
    if (pct >= 85) return 'var(--oklch-crimson)';
    if (pct >= 60) return 'var(--oklch-amber)';
    return 'var(--oklch-green)';
  };

  const pillCls = (pct: number) => {
    if (pct >= 85) return 'is-crimson';
    if (pct >= 60) return 'is-amber';
    return 'is-green';
  };

  return (
    <div className="bs-zone-root">
      {zones.map((z) => {
        const tone = barTone(z.pct);
        const litTicks = Math.round((Math.min(100, z.pct) / 100) * totalTicks);
        return (
          <div
            key={z.zoneId}
            className={`bs-zone-row ${linkedCameraId === z.cameraId ? 'is-linked' : ''}`}
            style={{ cursor: onLinkCamera ? 'pointer' : undefined }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => onLinkCamera?.(linkedCameraId === z.cameraId ? null : z.cameraId)}
          >
            <div className="bs-zone-head">
              <span className="bs-zone-name">{z.name}</span>
              <span className="bs-zone-meta bs-num">
                <span className={`bs-zone-pct-pill ${pillCls(z.pct)}`}>{z.pct}%</span>
                <span>{z.currentCount}/{z.capacity}人</span>
                <span>·</span>
                <span>滞留{z.dwellSec}s</span>
              </span>
            </div>
            {/* Hue-style crisp vertical tick progress strip + SLA warning marker */}
            <div className="bs-zone-tick-track">
              {Array.from({ length: totalTicks }, (_, i) => (
                <span
                  key={i}
                  className="bs-zone-tick"
                  style={{
                    background: i < litTicks ? tone : 'var(--bs-border)',
                    opacity: i < litTicks ? 0.92 : 0.45,
                  }}
                />
              ))}
              <div
                className="bs-zone-threshold"
                style={{ left: `${warnThreshold}%` }}
                title={`预警阈值 ${warnThreshold}%`}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};
