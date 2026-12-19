import * as React from 'react';
import { KubaiIcon } from '../components/KubaiIcon';
import { computeResourceSummary, ResourceContextCard } from '../components/ResourceContextCard';
import { SortableTh, useTableSort } from '../components/TableSort';
import { useModelControl } from '../state/modelControl';
import {
  getCapabilityTheme,
  type OverviewStatsResponse,
  type TopologyResponse,
} from '../types';

export interface OverviewPageProps {
  stats: OverviewStatsResponse | null;
  topology: TopologyResponse | null;
  loading: boolean;
  onNavigate: (path: string) => void;
  onToast?: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}

function MiniSparkline({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);
  const w = 54;
  const h = 18;
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - 2 - ((v - min) / span) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" style={{ flexShrink: 0 }}>
      <polyline fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" points={pts} />
    </svg>
  );
}

function DualTrendChart({
  data,
}: {
  data: OverviewStatsResponse['trend60m'];
}) {
  const [hoverIdx, setHoverIdx] = React.useState<number | null>(null);
  if (!data.length) {
    return (
      <div style={{ height: 180, display: 'grid', placeItems: 'center', color: 'var(--ink-muted)' }}>
        暂无时序采样数据
      </div>
    );
  }

  const W = 620;
  const H = 186;
  const padL = 38;
  const padR = 38;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxCrowd = Math.max(180, ...data.map((d) => d.crowd)) * 1.12;
  const maxVeh = Math.max(50, ...data.map((d) => d.vehicles)) * 1.2;

  const xOf = (i: number) => padL + (i / Math.max(1, data.length - 1)) * plotW;
  const yCrowd = (v: number) => padT + plotH - (v / maxCrowd) * plotH;
  const yVeh = (v: number) => padT + plotH - (v / maxVeh) * plotH;

  const crowdPts = data.map((d, i) => [xOf(i), yCrowd(d.crowd)] as const);
  const vehPts = data.map((d, i) => [xOf(i), yVeh(d.vehicles)] as const);

  const toLine = (pts: ReadonlyArray<readonly [number, number]>) =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');

  const crowdLine = toLine(crowdPts);
  const crowdArea = `${crowdLine} L ${crowdPts[crowdPts.length - 1][0].toFixed(1)} ${(padT + plotH).toFixed(1)} L ${crowdPts[0][0].toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
  const vehLine = toLine(vehPts);

  const active = hoverIdx !== null ? data[hoverIdx] : null;
  const activeTime = (ts: number) => {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  return (
    <div style={{ position: 'relative' }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height="186"
        style={{ display: 'block', overflow: 'visible' }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="crowd-fill-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#00A7E0" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#00A7E0" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Horizontal gridlines */}
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padT + plotH * (1 - t);
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="var(--border-subtle)" strokeWidth="1" />
              <text x={padL - 6} y={y + 3.5} textAnchor="end" fontSize="11" fill="var(--ink-muted)" className="tnum">
                {Math.round(maxCrowd * t)}
              </text>
              <text x={W - padR + 6} y={y + 3.5} textAnchor="start" fontSize="11" fill="var(--ink-muted)" className="tnum">
                {Math.round(maxVeh * t)}
              </text>
            </g>
          );
        })}

        {/* Crowd area + line */}
        <path d={crowdArea} fill="url(#crowd-fill-grad)" />
        <path d={crowdLine} fill="none" stroke="#00A7E0" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />

        {/* Vehicle line */}
        <path d={vehLine} fill="none" stroke="#00B493" strokeWidth="1.8" strokeDasharray="4 3" strokeLinecap="round" strokeLinejoin="round" />

        {/* X labels */}
        {data.map((d, i) =>
          i % 2 === 0 || i === data.length - 1 ? (
            <text
              key={d.ts}
              x={xOf(i)}
              y={H - 6}
              textAnchor="middle"
              fontSize="11"
              fill="#9CA3AF"
              className="tnum"
            >
              {activeTime(d.ts)}
            </text>
          ) : null,
        )}

        {/* Crosshair */}
        {hoverIdx !== null && (
          <g>
            <line
              x1={xOf(hoverIdx)}
              y1={padT}
              x2={xOf(hoverIdx)}
              y2={padT + plotH}
              stroke="#9CA3AF"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <circle cx={crowdPts[hoverIdx][0]} cy={crowdPts[hoverIdx][1]} r="4" fill="var(--bg-panel)" stroke="#00A7E0" strokeWidth="2" />
            <circle cx={vehPts[hoverIdx][0]} cy={vehPts[hoverIdx][1]} r="3.5" fill="var(--bg-panel)" stroke="#00B493" strokeWidth="2" />
          </g>
        )}

        {/* Hover capture columns */}
        {data.map((d, i) => {
          const bw = plotW / Math.max(1, data.length - 1);
          return (
            <rect
              key={`hit-${d.ts}`}
              x={Math.max(padL, xOf(i) - bw / 2)}
              y={padT}
              width={bw}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(i)}
              style={{ cursor: 'crosshair' }}
            />
          );
        })}
      </svg>

      {active && hoverIdx !== null && (
        <div
          style={{
            position: 'absolute',
            top: 4,
            right: 42,
            padding: '5px 9px',
            borderRadius: 6,
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-hairline)',
            boxShadow: 'var(--shadow-xs)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            fontSize: 11,
            pointerEvents: 'none',
          }}
        >
          <span className="tnum" style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>
            {activeTime(active.ts)}
          </span>
          <span style={{ color: 'var(--sem-blue-ink)' }}>客流 {active.crowd} 人</span>
          <span style={{ color: 'var(--sem-green-ink)' }}>车流 {active.vehicles} 辆</span>
          <span style={{ color: 'var(--ink-muted)' }}>均速 {active.avgSpeedKmh} km/h</span>
        </div>
      )}
    </div>
  );
}

export function OverviewPage({ stats, topology, loading, onNavigate, onToast }: OverviewPageProps) {
  const kpi = stats?.kpi;
  const dist = stats?.serviceDistribution ?? [];
  const totalDist = Math.max(1, dist.reduce((acc, d) => acc + d.count, 0));
  const maxDist = Math.max(1, ...dist.map((d) => d.count));

  const healthyRate = kpi && kpi.totalCameras > 0
    ? ((kpi.healthyCameras / kpi.totalCameras) * 100).toFixed(1)
    : '100.0';

  const crowdSpark = (stats?.trend60m ?? []).map((x) => x.crowd);
  const vehSpark = (stats?.trend60m ?? []).map((x) => x.vehicles);

  // Donut arcs for top capabilities
  const donutSize = 110;
  const r = 40;
  const circum = 2 * Math.PI * r;
  let arcOffset = 0;
  const donutArcs = dist
    .filter((d) => d.count > 0)
    .map((d) => {
      const theme = getCapabilityTheme(d.serviceId);
      const frac = d.count / totalDist;
      const len = Math.max(3, frac * circum - 2);
      const item = { ...d, theme, len, offset: arcOffset };
      arcOffset += frac * circum;
      return item;
    });

  const funnelTotal = Math.max(1, kpi?.totalAlerts ?? 0);
  const reviewedCount = (kpi?.confirmedAlerts ?? 0) + (kpi?.resolvedAlerts ?? 0) + (kpi?.falseAlarmAlerts ?? 0);
  const funnelRows = [
    { label: '实收预警', count: kpi?.totalAlerts ?? 0, pct: 100, color: '#499DEE' },
    { label: '人工已审', count: reviewedCount, pct: (reviewedCount / funnelTotal) * 100, color: '#9B85EA' },
    { label: '确认有效', count: (kpi?.confirmedAlerts ?? 0) + (kpi?.resolvedAlerts ?? 0), pct: (((kpi?.confirmedAlerts ?? 0) + (kpi?.resolvedAlerts ?? 0)) / funnelTotal) * 100, color: '#E36F76' },
    { label: '到场闭环', count: kpi?.resolvedAlerts ?? 0, pct: ((kpi?.resolvedAlerts ?? 0) / funnelTotal) * 100, color: '#39B26F' },
    { label: '误报排除', count: kpi?.falseAlarmAlerts ?? 0, pct: ((kpi?.falseAlarmAlerts ?? 0) / funnelTotal) * 100, color: '#9CA3AF' },
  ];

  const { isModelLoaded } = useModelControl();
  const resourceSummary = React.useMemo(
    () => computeResourceSummary(topology, isModelLoaded),
    [topology, isModelLoaded],
  );
  const onlineServicesCount =
    topology?.services.filter(
      (s) => isModelLoaded(s.serviceId) && (s.process.daemonAlive ?? s.process.online),
    ).length ?? 0;

  const {
    sort: healthSort,
    toggleSort: toggleHealthSort,
    sortedRows: sortedCameraHealth,
  } = useTableSort(stats?.cameraHealth ?? [], {
    camera: (cam) => cam.name,
    zone: (cam) => cam.zone,
    stream: (cam) => (cam.state === 'streaming' ? 1 : 0),
    health: (cam) => Math.round(cam.health.score),
  });

  return (
    <div className="ov-stack">
      {/* Row 1: 5 Compact KPI Cards with Kubai layered animated icons & drill-down */}
      <div className="ov-kpi-grid">
        <button
          type="button"
          className="ov-kpi-card"
          data-kubai-trigger
          onClick={() => onNavigate('/capabilities?service=01')}
        >
          <div className="ov-kpi-top">
            <span className="ov-kpi-label">
              <KubaiIcon name="users-round" size={16} color="#00A7E0" trigger="parent" />
              实时街区客流
            </span>
            <MiniSparkline values={crowdSpark} color="#00A7E0" />
          </div>
          <div className="ov-kpi-num-row">
            <div>
              <span className="ov-kpi-val">{kpi ? kpi.currentCrowdEstimate : '--'}</span>
              <span className="ov-kpi-unit">人/断面</span>
            </div>
          </div>
          <div className="ov-kpi-foot">
            <span>黎黄陂路</span>
            <span style={{ color: 'var(--sem-blue-ink)', fontWeight: 500 }}>分析 →</span>
          </div>
        </button>

        <button
          type="button"
          className="ov-kpi-card"
          data-kubai-trigger
          onClick={() => onNavigate('/cameras')}
        >
          <div className="ov-kpi-top">
            <span className="ov-kpi-label">
              <KubaiIcon name="cctv" size={16} color="#00B0C2" trigger="parent" />
              摄像头在线与健康
            </span>
            <span
              className="status-pill"
              style={{ background: 'var(--sem-green-tint)', color: 'var(--sem-green-ink)' }}
            >
              {healthyRate}%
            </span>
          </div>
          <div className="ov-kpi-num-row">
            <div>
              <span className="ov-kpi-val">
                {kpi ? `${kpi.healthyCameras}/${kpi.totalCameras}` : '--'}
              </span>
              <span className="ov-kpi-unit">路正常</span>
            </div>
          </div>
          <div className="ov-kpi-foot">
            <span>光学正常</span>
            <span style={{ color: 'var(--sem-cyan-ink)', fontWeight: 500 }}>点位 →</span>
          </div>
        </button>

        <button
          type="button"
          className="ov-kpi-card"
          data-kubai-trigger
          onClick={() => onNavigate('/review?state=pending')}
        >
          <div className="ov-kpi-top">
            <span className="ov-kpi-label">
              <KubaiIcon name="siren" size={16} color="#E36F76" trigger="parent" />
              24h 预警与待复核
            </span>
            {kpi && kpi.pendingAlerts > 0 && (
              <span
                className="status-pill"
                style={{ background: 'var(--sem-amber-tint)', color: 'var(--sem-amber-ink)' }}
              >
                待审 {kpi.pendingAlerts}
              </span>
            )}
          </div>
          <div className="ov-kpi-num-row">
            <div>
              <span className="ov-kpi-val">{kpi ? kpi.totalAlerts : '--'}</span>
              <span className="ov-kpi-unit">条实收</span>
            </div>
          </div>
          <div className="ov-kpi-foot">
            <span>待复核 {kpi?.pendingAlerts ?? 0}</span>
            <span style={{ color: 'var(--sem-red-ink)', fontWeight: 500 }}>复核 →</span>
          </div>
        </button>

        <button
          type="button"
          className="ov-kpi-card"
          data-kubai-trigger
          onClick={() => onNavigate('/review')}
        >
          <div className="ov-kpi-top">
            <span className="ov-kpi-label">
              <KubaiIcon name="shield-check" size={16} color="#39B26F" trigger="parent" />
              人工复核闭环率
            </span>
            <MiniSparkline values={vehSpark} color="#39B26F" />
          </div>
          <div className="ov-kpi-num-row">
            <div>
              <span className="ov-kpi-val">{kpi ? `${kpi.resolutionRatePct.toFixed(1)}%` : '--'}</span>
              <span className="ov-kpi-unit">已处置</span>
            </div>
          </div>
          <div className="ov-kpi-foot">
            <span>{reviewedCount}/{kpi?.totalAlerts ?? 0}</span>
            <span style={{ color: 'var(--sem-green-ink)', fontWeight: 500 }}>台账 →</span>
          </div>
        </button>

        <button
          type="button"
          className="ov-kpi-card"
          data-kubai-trigger
          onClick={() => onNavigate('/capabilities')}
        >
          <div className="ov-kpi-top">
            <span className="ov-kpi-label">
              <KubaiIcon name="clock" size={16} color="#9B85EA" trigger="parent" />
              平均复核响应耗时
            </span>
            <span className="v-eyebrow tnum">
              {onlineServicesCount}/{topology?.services.length ?? 9} 服务
            </span>
          </div>
          <div className="ov-kpi-num-row">
            <div>
              <span className="ov-kpi-val">{kpi ? kpi.avgReviewLatencySec.toFixed(1) : '--'}</span>
              <span className="ov-kpi-unit">秒</span>
            </div>
          </div>
          <div className="ov-kpi-foot">
            <span>内存 {resourceSummary.ramPctInt}%</span>
            <span style={{ color: 'var(--sem-indigo-ink)', fontWeight: 500 }}>功能 →</span>
          </div>
        </button>
      </div>

      {/* Row 2: Main Charts (60m Dual-Axis Trend + Claude Context CPU/RAM/9-Model Breakdown) */}
      <div className="ov-charts-grid">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
          <section className="v-panel">
            <div className="v-panel-head">
              <h2 className="v-panel-title">
                <KubaiIcon name="activity" size={15} color="#00A7E0" trigger="parent" />
                客流与车流 60 分钟双轴态势
              </h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11, color: 'var(--ink-muted)' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <i style={{ width: 9, height: 2.5, borderRadius: 2, background: '#00A7E0' }} /> 断面客流 (人)
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <i style={{ width: 9, height: 2.5, borderRadius: 2, background: '#00B493' }} /> 车流计数 (辆)
                </span>
              </div>
            </div>
            <div className="chart-body">
              <DualTrendChart data={stats?.trend60m ?? []} />
            </div>
          </section>

          <section className="v-panel">
            <div className="v-panel-head">
              <h2 className="v-panel-title">
                <KubaiIcon name="layers" size={15} color="#9B85EA" trigger="parent" />
                9 项视觉功能预警分布
              </h2>
              <span className="v-eyebrow tnum">共 {kpi?.totalAlerts ?? 0} 条</span>
            </div>
            <div className="dist-layout">
              <div style={{ position: 'relative', width: donutSize, height: donutSize, margin: '0 auto' }}>
                <svg width={donutSize} height={donutSize} viewBox={`0 0 ${donutSize} ${donutSize}`}>
                  <circle
                    cx={donutSize / 2}
                    cy={donutSize / 2}
                    r={r}
                    fill="none"
                    stroke="var(--bg-subtle)"
                    strokeWidth="12"
                  />
                  {donutArcs.map((arc) => (
                    <circle
                      key={arc.serviceId}
                      cx={donutSize / 2}
                      cy={donutSize / 2}
                      r={r}
                      fill="none"
                      stroke={arc.theme.solid}
                      strokeWidth="12"
                      strokeDasharray={`${arc.len} ${circum}`}
                      strokeDashoffset={-arc.offset}
                      transform={`rotate(-90 ${donutSize / 2} ${donutSize / 2})`}
                    />
                  ))}
                </svg>
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <span className="tnum" style={{ fontSize: 18, fontWeight: 600, color: 'var(--ink-primary)' }}>
                    {kpi?.totalAlerts ?? 0}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>预警总数</span>
                </div>
              </div>

              <div className="dist-bars">
                {dist.map((item) => {
                  const theme = getCapabilityTheme(item.serviceId);
                  const pct = Math.max(item.count > 0 ? 10 : 0, (item.count / maxDist) * 100);
                  return (
                    <div
                      key={item.serviceId}
                      className="dist-row"
                      data-kubai-trigger
                      onClick={() => onNavigate(`/capabilities?service=${item.serviceId}`)}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          fontSize: 11.5,
                          color: 'var(--ink-secondary)',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <KubaiIcon name={theme.icon} size={13} color={theme.solid} trigger="parent" />
                        {theme.name}
                      </span>
                      <div className="dist-track">
                        <div className="dist-fill" style={{ width: `${pct}%`, background: theme.solid }} />
                      </div>
                      <span className="tnum" style={{ textAlign: 'right', fontSize: 11.5, fontWeight: 600, color: 'var(--ink-primary)' }}>
                        {item.count}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        </div>

        {/* Claude Context-style CPU / RAM & 9 AI Model Footprint Panel */}
        <ResourceContextCard topology={topology} onNavigate={onNavigate} onToast={onToast} />
      </div>

      {/* Row 3: Camera Health Matrix + Review Closure Funnel */}
      <div className="ov-bottom-grid">
        <section className="v-panel" style={{ overflow: 'hidden' }}>
          <div className="v-panel-head">
            <h2 className="v-panel-title">
              <KubaiIcon name="aperture" size={15} color="#00B0C2" trigger="parent" />
              街区摄像头镜头健康矩阵
            </h2>
            <button type="button" className="v-btn v-btn-xs" onClick={() => onNavigate('/cameras')}>
              管理全部摄像头 →
            </button>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="v-table">
              <thead>
                <tr>
                  <SortableTh sortKey="camera" sort={healthSort} onToggle={toggleHealthSort}>
                    摄像头点位
                  </SortableTh>
                  <SortableTh sortKey="zone" sort={healthSort} onToggle={toggleHealthSort}>
                    所属区域
                  </SortableTh>
                  <SortableTh sortKey="stream" sort={healthSort} onToggle={toggleHealthSort}>
                    拉流状态
                  </SortableTh>
                  <SortableTh sortKey="health" sort={healthSort} onToggle={toggleHealthSort}>
                    镜头光学健康
                  </SortableTh>
                  <th style={{ textAlign: 'right' }}>详情</th>
                </tr>
              </thead>
              <tbody>
                {sortedCameraHealth.map((cam) => {
                  const healthy = cam.health.status === 'normal';
                  const isLive = cam.state === 'streaming';
                  return (
                    <tr
                      key={cam.id}
                      className="is-clickable"
                      onClick={() => onNavigate(`/cameras/${encodeURIComponent(cam.id)}`)}
                    >
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>{cam.name}</span>
                          {cam.isVirtualDemo && (
                            <span
                              className="status-pill"
                              style={{ background: 'var(--sem-cyan-tint)', color: 'var(--sem-cyan-ink)' }}
                            >
                              演示机
                            </span>
                          )}
                        </div>
                        <div className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{cam.id}</div>
                      </td>
                      <td>{cam.zone}</td>
                      <td>
                        <span
                          className="status-pill"
                          style={{
                            background: isLive ? 'var(--sem-green-tint)' : 'var(--bg-subtle)',
                            color: isLive ? 'var(--sem-green-ink)' : 'var(--ink-muted)',
                          }}
                        >
                          <i className="dot" />
                          {isLive ? '实况中' : '就绪待机'}
                        </span>
                      </td>
                      <td>
                        <span
                          className="status-pill tnum"
                          style={{
                            background: healthy ? 'var(--sem-green-tint)' : 'var(--sem-amber-tint)',
                            color: healthy ? 'var(--sem-green-ink)' : 'var(--sem-amber-ink)',
                          }}
                        >
                          {cam.health.label} · {Math.round(cam.health.score)}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <span style={{ fontSize: 11.5, color: 'var(--ink-secondary)', fontWeight: 500 }}>工作台 →</span>
                      </td>
                    </tr>
                  );
                })}
                {!loading && (stats?.cameraHealth ?? []).length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--ink-muted)' }}>
                      暂无摄像头健康记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="v-panel" style={{ display: 'flex', flexDirection: 'column' }}>
          <div className="v-panel-head">
            <h2 className="v-panel-title">
              <KubaiIcon name="clipboard-check" size={15} color="#39B26F" trigger="parent" />
              复核处置漏斗与算力配额
            </h2>
            <button type="button" className="v-btn v-btn-xs" onClick={() => onNavigate('/review')}>
              处置台账 →
            </button>
          </div>
          <div className="funnel-body" style={{ flex: 1 }}>
            {funnelRows.map((row) => (
              <div key={row.label} className="funnel-row">
                <span style={{ color: 'var(--ink-secondary)', fontWeight: 500 }}>{row.label}</span>
                <div className="funnel-bar-track">
                  <div
                    className="funnel-bar-fill"
                    style={{ width: `${Math.max(row.count > 0 ? 6 : 0, row.pct)}%`, background: row.color }}
                  />
                </div>
                <span className="tnum" style={{ textAlign: 'right', fontSize: 11.5, color: 'var(--ink-primary)', fontWeight: 600 }}>
                  {row.count} <span style={{ color: 'var(--ink-muted)', fontWeight: 400 }}>({row.pct.toFixed(0)}%)</span>
                </span>
              </div>
            ))}

            <div
              style={{
                marginTop: 'auto',
                paddingTop: 10,
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
                <span style={{ color: 'var(--ink-muted)' }}>调度引擎实时推理吞吐配额</span>
                <span className="tnum" style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>
                  {resourceSummary.activeQps} / {resourceSummary.safeQps} QPS ({Math.min(100, Math.round((resourceSummary.activeQps / resourceSummary.safeQps) * 100))}%)
                </span>
              </div>
              <div className="funnel-bar-track" style={{ height: 8 }}>
                <div
                  className="funnel-bar-fill"
                  style={{
                    width: `${Math.min(100, Math.round((resourceSummary.activeQps / resourceSummary.safeQps) * 100))}%`,
                    background:
                      resourceSummary.activeQps / resourceSummary.safeQps > 0.85 ? '#E36F76' : '#00B0C2',
                  }}
                />
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
