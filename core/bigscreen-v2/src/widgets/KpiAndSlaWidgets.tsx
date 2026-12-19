import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { BigScreenSnapshotData } from '../api';
import { useWidgetResize } from '../useWidgetResize';

interface KpiProps {
  snapshot: BigScreenSnapshotData;
  propsConfig: Record<string, unknown>;
}

/**
 * Mechanical split-flap / calendar flip digit tile.
 * Each individual digit flips vertically with a crisp 3D flap animation when its value changes.
 */
const FlipDigit: React.FC<{ char: string }> = ({ char }) => {
  const prevRef = useRef(char);
  const [prevChar, setPrevChar] = useState(char);
  const [flipKey, setFlipKey] = useState(0);

  useEffect(() => {
    if (char !== prevRef.current) {
      setPrevChar(prevRef.current);
      prevRef.current = char;
      setFlipKey((k) => k + 1);
    }
  }, [char]);

  if (!/[0-9]/.test(char)) {
    return <span className="bs-flip-sep">{char}</span>;
  }

  return (
    <span className="bs-flip-tile" aria-hidden="true">
      <span className="bs-flip-base">{char}</span>
      {flipKey > 0 && (
        <>
          <span key={`out-${flipKey}`} className="bs-flip-flap-out">
            {prevChar}
          </span>
          <span key={`in-${flipKey}`} className="bs-flip-flap-in">
            {char}
          </span>
        </>
      )}
      <span className="bs-flip-crease" />
    </span>
  );
};

const FlipNumber: React.FC<{ text: string }> = ({ text }) => {
  const chars = text.split('');
  return (
    <span className="bs-flip-group bs-num" aria-label={text}>
      {chars.map((ch, idx) => (
        <FlipDigit key={`${chars.length - idx}-${idx}`} char={ch} />
      ))}
    </span>
  );
};

export const KpiStatWidget: React.FC<KpiProps> = ({ snapshot, propsConfig }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const { width, height, density } = useWidgetResize(wrapRef);

  const metric = String(propsConfig.metric ?? 'today_crowd');
  const kpi = snapshot.kpi;

  const { formatted, suffix, delta, accentVar, spark, visualKind } = useMemo(() => {
    switch (metric) {
      case 'online_cameras':
        return {
          formatted: String(kpi.healthyCameras),
          suffix: `/ ${kpi.totalCameras} 路`,
          delta: kpi.onlineDeltaPct,
          accentVar: 'var(--oklch-green)',
          spark: [10, 11, 11, 10, 11, 11, 11, 10, 11, 11],
          visualKind: 'ticks' as const,
        };
      case 'pending_reviews':
        return {
          formatted: String(kpi.pendingAlerts),
          suffix: '条',
          delta: kpi.pendingDeltaPct,
          accentVar: kpi.pendingAlerts > 0 ? 'var(--oklch-amber)' : 'var(--oklch-green)',
          spark: [9, 8, 7, 6, 8, 6, 5, 5, 4, kpi.pendingAlerts],
          visualKind: 'segments' as const,
        };
      case 'resolution_rate':
        return {
          formatted: kpi.resolutionRatePct.toFixed(1),
          suffix: '%',
          delta: kpi.rateDeltaPct,
          accentVar: 'var(--oklch-green)',
          spark: [92.1, 93.4, 94.0, 94.8, 95.1, 95.6, 96.0, 96.2, 96.5, kpi.resolutionRatePct],
          visualKind: 'spark' as const,
        };
      case 'today_crowd':
      default:
        return {
          formatted: kpi.todayCrowdTotal.toLocaleString('zh-CN'),
          suffix: String(propsConfig.unit ?? '人次'),
          delta: kpi.crowdDeltaPct,
          accentVar: 'var(--oklch-blue)',
          spark: snapshot.trend60m.map((p) => p.crowd),
          visualKind: 'spark' as const,
        };
    }
  }, [metric, kpi, propsConfig.unit, snapshot.trend60m]);

  const showVisual = width >= 170 && height >= 46;
  const showInlineSpark = width >= 278 && height >= 48;

  const { sparkPath, lastPt } = useMemo(() => {
    if (spark.length < 2) return { sparkPath: '', lastPt: { x: 84, y: 12 } };
    const min = Math.min(...spark);
    const max = Math.max(...spark);
    const span = Math.max(1, max - min);
    const sw = 84;
    const sh = 26;
    const pts = spark.map((v, i) => ({
      x: 2 + (i / (spark.length - 1)) * (sw - 6),
      y: sh - 3 - ((v - min) / span) * (sh - 6),
    }));
    let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const cx = (pts[i].x + pts[i + 1].x) / 2;
      d += ` C ${cx.toFixed(1)} ${pts[i].y.toFixed(1)}, ${cx.toFixed(1)} ${pts[i + 1].y.toFixed(1)}, ${pts[i + 1].x.toFixed(1)} ${pts[i + 1].y.toFixed(1)}`;
    }
    return { sparkPath: d, lastPt: pts[pts.length - 1] };
  }, [spark]);

  const isPositiveGood = metric !== 'pending_reviews';
  const deltaGood = isPositiveGood ? delta >= 0 : delta <= 0;
  const cameraTicks = snapshot.mapNodes;

  return (
    <div ref={wrapRef} className={`bs-kpi-root density-${density}`}>
      <div className="bs-kpi-top-split">
        <div className="bs-kpi-main">
          <div className="bs-kpi-value-row">
            <FlipNumber text={formatted} />
            <span className="bs-kpi-unit">{suffix}</span>
          </div>
          <div className="bs-kpi-meta">
            <span
              className={`bs-kpi-delta-pill bs-num ${deltaGood ? 'is-good' : 'is-warn'}`}
            >
              {delta > 0 ? `+${delta.toFixed(1)}%` : `${delta.toFixed(1)}%`}
            </span>
            <span className="bs-kpi-sub">较昨日同期</span>
          </div>
        </div>

        {showInlineSpark && visualKind === 'spark' && (
          <svg
            className="bs-kpi-inline-spark"
            viewBox="0 0 88 28"
            aria-hidden="true"
          >
            <path
              d={`${sparkPath} L ${lastPt.x.toFixed(1)} 27 L 2 27 Z`}
              fill={accentVar}
              fillOpacity={0.12}
            />
            <path
              d={sparkPath}
              fill="none"
              stroke={accentVar}
              strokeWidth={1.9}
              strokeLinecap="round"
            />
            <circle
              cx={lastPt.x}
              cy={lastPt.y}
              r={2.8}
              fill={accentVar}
              stroke="var(--bs-card-bg)"
              strokeWidth={1.3}
            />
          </svg>
        )}
      </div>

      {showVisual && visualKind === 'ticks' && (
        <div className="bs-kpi-tick-strip" aria-hidden="true">
          {cameraTicks.map((n) => (
            <span
              key={n.id}
              className="bs-kpi-tick"
              style={{
                background:
                  n.healthStatus === 'normal'
                    ? 'var(--oklch-green)'
                    : n.healthStatus === 'offline'
                      ? 'var(--oklch-crimson)'
                      : 'var(--oklch-amber)',
              }}
            />
          ))}
        </div>
      )}

      {showVisual && visualKind === 'segments' && (
        <div className="bs-kpi-seg-bar" aria-hidden="true">
          <span style={{ flex: Math.max(1, kpi.pendingAlerts), background: 'var(--oklch-crimson)' }} />
          <span style={{ flex: 4, background: 'var(--oklch-amber)' }} />
          <span style={{ flex: 3, background: 'var(--oklch-green)' }} />
          <span style={{ flex: 2, background: 'var(--oklch-blue)' }} />
        </div>
      )}
    </div>
  );
};

interface ClockProps {
  snapshot: BigScreenSnapshotData;
  title: string;
  propsConfig: Record<string, unknown>;
}

export const DutyClockWidget: React.FC<ClockProps> = ({ snapshot, title, propsConfig }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const { width } = useWidgetResize(wrapRef);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const timeStr = now.toLocaleTimeString('zh-CN', { hour12: false });
  const dateStr = now.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  });
  const dutyLevel = String(propsConfig.dutyLevel ?? '常态一级巡防');
  const isUrgentLevel = dutyLevel.includes('紧急');
  const isEmergency = dutyLevel.includes('应急') || dutyLevel.includes('二级');

  return (
    <div ref={wrapRef} className="bs-clock-root">
      <div className="bs-clock-left">
        <div className="bs-clock-title">{title}</div>
        <div className="bs-clock-badges">
          <span
            className={`bs-status-pill ${isUrgentLevel ? 'is-crimson' : isEmergency ? 'is-amber' : 'is-blue'}`}
          >
            <i
              className="bs-dot-sm"
              style={{
                background: isUrgentLevel
                  ? 'var(--oklch-crimson)'
                  : isEmergency
                    ? 'var(--oklch-amber)'
                    : 'var(--oklch-blue)',
              }}
            />
            {dutyLevel}
          </span>
          {width >= 400 && (
            <span className="bs-status-pill is-green">
              <i className="bs-dot-sm bs-live-dot" style={{ background: 'var(--oklch-green)' }} />
              {snapshot.sourceMode === 'live-rust' ? '实时在线 · 无图隔离' : '实时动态在线 · 零抓拍'}
            </span>
          )}
        </div>
      </div>
      <div className="bs-clock-right">
        <div className="bs-clock-time bs-num">{timeStr}</div>
        <div className="bs-clock-date bs-num">{dateStr}</div>
      </div>
    </div>
  );
};

interface SlaProps {
  snapshot: BigScreenSnapshotData;
  propsConfig: Record<string, unknown>;
}

export const ResponseSlaWidget: React.FC<SlaProps> = ({ snapshot, propsConfig }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const { width, height } = useWidgetResize(wrapRef);

  const pct = Math.min(100, Math.max(0, snapshot.kpi.resolutionRatePct));
  const avgSec = snapshot.kpi.avgReviewLatencySec;
  const p95Sec = snapshot.kpi.p95ReviewLatencySec;
  const targetSec = Number(propsConfig.targetSec ?? 30);

  const isHorizontal = height < 120 || width / Math.max(1, height) > 2.2;
  const ringSize = isHorizontal
    ? Math.max(46, Math.min(58, height - 10))
    : Math.max(66, Math.min(96, Math.min(width, height) * 0.48));
  const r = ringSize / 2 - 5;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - pct / 100);

  return (
    <div ref={wrapRef} className={`bs-sla-root ${isHorizontal ? 'is-horizontal' : 'is-vertical'}`}>
      <div className="bs-sla-ring-wrap" style={{ width: ringSize, height: ringSize }}>
        <svg width={ringSize} height={ringSize} viewBox={`0 0 ${ringSize} ${ringSize}`}>
          <circle
            cx={ringSize / 2}
            cy={ringSize / 2}
            r={r}
            fill="none"
            stroke="var(--bs-border)"
            strokeWidth={5}
          />
          <circle
            cx={ringSize / 2}
            cy={ringSize / 2}
            r={r}
            fill="none"
            stroke="var(--oklch-green)"
            strokeWidth={5}
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={dashOffset}
            transform={`rotate(-90 ${ringSize / 2} ${ringSize / 2})`}
          />
        </svg>
        <span className="bs-sla-ring-val bs-num">{pct.toFixed(0)}%</span>
      </div>

      <div className="bs-sla-stats">
        <div className="bs-sla-primary">
          <span className="bs-sla-sec bs-num">{avgSec.toFixed(1)}</span>
          <span className="bs-sla-label">s</span>
          <span className="bs-sla-label">平均人工核查</span>
        </div>
        <div className="bs-sla-meta bs-num">
          <span>P95 {p95Sec.toFixed(1)}s</span>
          <span>·</span>
          <span>目标 ≤{targetSec}s</span>
        </div>
      </div>
    </div>
  );
};

interface BannerProps {
  title: string;
  propsConfig: Record<string, unknown>;
  isEditing: boolean;
  onUpdateProps?: (patch: Record<string, unknown>, title?: string) => void;
}

export const CanvasGroupBannerWidget: React.FC<BannerProps> = ({
  title,
  propsConfig,
  isEditing,
  onUpdateProps,
}) => {
  const [editingText, setEditingText] = useState(false);
  const [draft, setDraft] = useState(title);
  const subtitle = String(propsConfig.subtitle ?? '物理无图隔离 · 本地离线研判');

  useEffect(() => {
    setDraft(title);
  }, [title]);

  const commit = () => {
    setEditingText(false);
    const trimmed = draft.trim();
    if (trimmed && trimmed !== title && onUpdateProps) {
      onUpdateProps({}, trimmed);
    }
  };

  return (
    <div
      className="bs-banner-root"
      onDoubleClick={() => {
        if (isEditing) setEditingText(true);
      }}
    >
      <div className="bs-banner-accent" />
      <div className="bs-banner-body">
        {editingText ? (
          <input
            className="bs-banner-input"
            value={draft}
            autoFocus
            onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') {
                setDraft(title);
                setEditingText(false);
              }
            }}
          />
        ) : (
          <div className="bs-banner-title">
            {title}
            {isEditing && <span className="bs-banner-hint">双击改字</span>}
          </div>
        )}
        <div className="bs-banner-sub">{subtitle}</div>
      </div>
    </div>
  );
};
