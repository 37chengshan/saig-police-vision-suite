import React, { useRef } from 'react';
import type { BigScreenSnapshotData } from '../api';
import { useWidgetResize } from '../useWidgetResize';

interface Props {
  snapshot: BigScreenSnapshotData;
  propsConfig: Record<string, unknown>;
  linkedCameraId?: string | null;
  onLinkCamera?: (cameraId: string | null) => void;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

export const AlertTickerWidget: React.FC<Props> = ({
  snapshot,
  propsConfig,
  linkedCameraId,
  onLinkCamera,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const { width, density } = useWidgetResize(wrapRef);

  const priorityOnly = Boolean(propsConfig.priorityOnly);
  const baseItems = priorityOnly
    ? snapshot.alerts.filter((a) => a.severity <= 2 || a.stateLabel.includes('待'))
    : snapshot.alerts;
  const items = linkedCameraId
    ? baseItems.filter((a) => a.cameraId === linkedCameraId)
    : baseItems;

  const urgentCount = items.filter((a) => a.severity === 1 && a.stateLabel.includes('待')).length;
  const pendingCount = items.filter((a) => a.stateLabel.includes('待')).length;
  const narrow = width < 350 || density === 'compact';

  const severityTone = (sev: number, isPending: boolean) => {
    if (sev === 1 && isPending) return 'var(--oklch-crimson)';
    if (isPending || sev === 2) return 'var(--oklch-amber)';
    return 'var(--oklch-green)';
  };

  return (
    <div ref={wrapRef} className="bs-ticker-root">
      {/* Prominent status summary strip for urgent & pending counts */}
      <div className="bs-ticker-summary bs-num">
        {urgentCount > 0 ? (
          <span className="bs-status-pill is-crimson is-strong">
            <i className="bs-dot-sm bs-live-dot" style={{ background: 'var(--oklch-crimson)' }} />
            紧急有问题 {urgentCount}
          </span>
        ) : (
          <span className="bs-status-pill is-green">
            <i className="bs-dot-sm" style={{ background: 'var(--oklch-green)' }} />
            无紧急异常
          </span>
        )}
        <span className={`bs-status-pill ${pendingCount > 0 ? 'is-amber' : 'is-muted'}`}>
          <i
            className="bs-dot-sm"
            style={{ background: pendingCount > 0 ? 'var(--oklch-amber)' : 'var(--bs-text-muted)' }}
          />
          待确认 {pendingCount}
        </span>
        {linkedCameraId && onLinkCamera && (
          <button
            type="button"
            className="bs-opt-chip is-active"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => onLinkCamera(null)}
          >
            联动:{linkedCameraId} ✕
          </button>
        )}
        <span className="bs-ticker-live-tag">
          <i className="bs-dot-sm bs-live-dot" style={{ background: 'var(--oklch-green)' }} />
          实时滚动
        </span>
      </div>

      <div className="bs-ticker-list">
        {items.map((alert) => {
          const isPending = alert.stateLabel.includes('待');
          const isUrgentPending = alert.severity === 1 && isPending;
          const badgeCls = isUrgentPending
            ? 'is-crimson is-strong'
            : isPending
              ? 'is-amber'
              : alert.stateLabel.includes('签收') || alert.stateLabel.includes('处置')
                ? 'is-green'
                : 'is-muted';
          const badgeText = isUrgentPending ? '紧急待确认' : isPending ? '待确认' : alert.stateLabel;
          const dotColor = isUrgentPending
            ? 'var(--oklch-crimson)'
            : isPending
              ? 'var(--oklch-amber)'
              : alert.stateLabel.includes('签收')
                ? 'var(--oklch-green)'
                : 'var(--bs-text-muted)';

          return (
            <div
              key={alert.eventId}
              className={`bs-ticker-row ${isUrgentPending ? 'is-urgent' : isPending ? 'is-pending' : ''} ${
                linkedCameraId === alert.cameraId ? 'is-linked' : ''
              }`}
              style={{ cursor: onLinkCamera ? 'pointer' : undefined }}
              onClick={() => onLinkCamera?.(linkedCameraId === alert.cameraId ? null : alert.cameraId)}
            >
              <span
                className="bs-ticker-bar"
                style={{ background: severityTone(alert.severity, isPending) }}
              />
              <span className="bs-ticker-time bs-num">{formatTime(alert.capturedAtMs)}</span>
              <span className="bs-ticker-cam" title={alert.cameraName}>
                {alert.zone}
              </span>
              <span className="bs-ticker-kind" title={alert.kindLabel}>
                {alert.kindLabel}
              </span>
              {narrow ? (
                <span
                  className={`bs-ticker-dot ${isUrgentPending ? 'bs-live-dot' : ''}`}
                  style={{ background: dotColor }}
                  title={badgeText}
                />
              ) : (
                <span className={`bs-status-pill ${badgeCls}`}>
                  <i
                    className={`bs-dot-sm ${isUrgentPending ? 'bs-live-dot' : ''}`}
                    style={{ background: dotColor }}
                  />
                  {badgeText}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
