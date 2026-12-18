import React, { useMemo, useState } from 'react';
import type { BigScreenSnapshotData } from './api';
import type { DemoScenario, StatusCorner } from './schema';
import { KubaiLineIcon } from './icons/KubaiIcon';

interface Props {
  snapshot: BigScreenSnapshotData;
  corner: StatusCorner;
  scenario: DemoScenario;
  isEditing: boolean;
  onChangeCorner: (corner: StatusCorner) => void;
  onChangeScenario: (scenario: DemoScenario) => void;
}

export const GlobalStatusIndicator: React.FC<Props> = ({
  snapshot,
  corner,
  scenario,
  isEditing,
  onChangeCorner,
  onChangeScenario,
}) => {
  const [expanded, setExpanded] = useState(false);

  const summary = useMemo(() => {
    const urgentAlerts = snapshot.alerts.filter(
      (a) => a.severity === 1 && a.stateLabel.includes('待')
    );
    const pendingAlerts = snapshot.alerts.filter((a) => a.stateLabel.includes('待'));
    const offlineCams = snapshot.mapNodes.filter((n) => n.healthStatus === 'offline');
    const warnCams = snapshot.mapNodes.filter(
      (n) => n.healthStatus !== 'normal' && n.healthStatus !== 'offline'
    );

    const problemTotal = urgentAlerts.length + offlineCams.length;
    const attentionTotal = pendingAlerts.length + warnCams.length;

    const level: 'urgent' | 'pending' | 'ok' =
      problemTotal > 0 ? 'urgent' : attentionTotal > 0 ? 'pending' : 'ok';

    return {
      level,
      urgentAlerts,
      pendingAlerts,
      offlineCams,
      warnCams,
      totalCameras: snapshot.mapNodes.length,
      onlineCameras: snapshot.mapNodes.length - offlineCams.length,
    };
  }, [snapshot]);

  const headline =
    summary.level === 'urgent'
      ? `紧急异常 · ${summary.urgentAlerts.length} 项紧急`
      : summary.level === 'pending'
        ? `待确认提醒 · ${summary.pendingAlerts.length} 项待核查`
        : '系统一切正常';

  const subline =
    summary.level === 'urgent'
      ? `待确认 ${summary.pendingAlerts.length} 项 · 离线 ${summary.offlineCams.length} 路 · 镜头异常 ${summary.warnCams.length} 路`
      : summary.level === 'pending'
        ? `镜头体检异常 ${summary.warnCams.length} 路 · 其余点位运行正常`
        : `${summary.onlineCameras}/${summary.totalCameras} 路在线 · 0 紧急 · 0 待确认`;

  return (
    <div
      className={`bs-status-hud corner-${corner} level-${summary.level}`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {expanded && (
        <div className="bs-status-hud-panel">
          <div className="bs-status-panel-head">
            <span className="bs-status-panel-title">大屏实时健康与状态明细</span>
            <div className="bs-status-panel-tools">
              <button
                type="button"
                className="bs-opt-chip"
                onClick={() => onChangeCorner(corner === 'bottom-right' ? 'top-left' : 'bottom-right')}
                title="切换状态指示器停靠角落"
              >
                {corner === 'bottom-right' ? '移至左上角' : '移至右下角'}
              </button>
              <button
                type="button"
                className="bs-icon-btn bs-icon-ghost"
                onClick={() => setExpanded(false)}
                aria-label="收起状态明细"
              >
                <KubaiLineIcon name="x" size={13} />
              </button>
            </div>
          </div>

          {/* Live counts grid */}
          <div className="bs-status-count-grid bs-num">
            <div className="bs-status-count-box is-crimson">
              <strong>{summary.urgentAlerts.length}</strong>
              <span>紧急告警</span>
            </div>
            <div className="bs-status-count-box is-amber">
              <strong>{summary.pendingAlerts.length}</strong>
              <span>待人工确认</span>
            </div>
            <div className="bs-status-count-box is-amber">
              <strong>{summary.warnCams.length}</strong>
              <span>镜头异常</span>
            </div>
            <div className="bs-status-count-box is-crimson">
              <strong>{summary.offlineCams.length}</strong>
              <span>离线点位</span>
            </div>
          </div>

          {/* Itemized list of urgent/pending/offline issues */}
          <div className="bs-status-issue-list">
            {summary.level === 'ok' ? (
              <div className="bs-status-ok-banner">
                <i className="bs-dot" style={{ background: 'var(--oklch-green)' }} />
                <span>全街区 12 路监控与预警通道均处于正常状态，无待处理事项。</span>
              </div>
            ) : (
              <>
                {summary.pendingAlerts.slice(0, 4).map((a) => (
                  <div key={a.eventId} className="bs-status-issue-row">
                    <span
                      className={`bs-status-pill ${a.severity === 1 ? 'is-crimson' : 'is-amber'}`}
                    >
                      {a.severity === 1 ? '紧急' : '待确认'}
                    </span>
                    <span className="bs-status-issue-name">{a.zone}</span>
                    <span className="bs-status-issue-desc">{a.kindLabel}</span>
                  </div>
                ))}
                {summary.offlineCams.map((c) => (
                  <div key={c.id} className="bs-status-issue-row">
                    <span className="bs-status-pill is-crimson">离线</span>
                    <span className="bs-status-issue-name">{c.zone}</span>
                    <span className="bs-status-issue-desc">{c.healthLabel}</span>
                  </div>
                ))}
              </>
            )}
          </div>

          {/* Demo state verification bar (always available in edit mode for live rehearsal) */}
          {isEditing && (
            <div className="bs-status-demo-bar">
              <span className="bs-status-demo-label">状态预览：</span>
              {(
                [
                  ['auto', '2分循环'],
                  ['urgent', '紧急'],
                  ['pending', '待确认'],
                  ['normal', '一切正常'],
                ] as const
              ).map(([sc, label]) => (
                <button
                  key={sc}
                  type="button"
                  className={`bs-opt-chip ${scenario === sc ? 'is-active' : ''}`}
                  onClick={() => onChangeScenario(sc)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        className={`bs-status-hud-trigger level-${summary.level}`}
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        title="点击查看有问题、待确认与正常运行状态明细"
      >
        <span className={`bs-status-beacon level-${summary.level}`}>
          <i className="bs-status-beacon-core" />
          {summary.level === 'urgent' && <i className="bs-status-beacon-ring" />}
        </span>
        <span className="bs-status-hud-copy">
          <strong className="bs-status-hud-headline bs-num">{headline}</strong>
          <span className="bs-status-hud-sub bs-num">{subline}</span>
        </span>
        <span className="bs-status-hud-chev">{expanded ? '收起' : '明细'}</span>
      </button>
    </div>
  );
};
