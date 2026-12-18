import * as React from 'react';
import { KubaiIcon } from './KubaiIcon';
import {
  CAPABILITY_ORDER,
  getCapabilityTheme,
  type AlertRecord,
  type CameraListItem,
} from '../types';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  cameras: CameraListItem[];
  alerts: AlertRecord[];
  onNavigate: (path: string) => void;
  onOpenPublicScreen: () => void;
}

export function CommandPalette({
  open,
  onClose,
  cameras,
  alerts,
  onNavigate,
  onOpenPublicScreen,
}: CommandPaletteProps) {
  const [query, setQuery] = React.useState('');
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (open) {
      setQuery('');
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;

  const q = query.trim().toLowerCase();

  const navMatches = [
    { label: '平台总览', sub: '街区客流、车流与复核态势数据大盘', path: '/overview', icon: 'layout-dashboard' as const, color: '#499DEE' },
    { label: '摄像头管理', sub: '三视图巡检、多路实况与模型绑定', path: '/cameras', icon: 'cctv' as const, color: '#00B0C2' },
    { label: '视觉功能总表', sub: '全部 9 项视觉算法与节点状态', path: '/capabilities', icon: 'layers' as const, color: '#9B85EA' },
    { label: '预警复核台', sub: '高德地图四象限人工复核与台账', path: '/review', icon: 'shield-check' as const, color: '#C68C00' },
  ].filter((x) => !q || x.label.toLowerCase().includes(q) || x.sub.toLowerCase().includes(q));

  const camMatches = cameras
    .filter(
      (c) =>
        !q ||
        c.camera.id.toLowerCase().includes(q) ||
        c.camera.name.toLowerCase().includes(q) ||
        c.camera.zone.toLowerCase().includes(q),
    )
    .slice(0, 5);

  const capMatches = CAPABILITY_ORDER.map((sid) => getCapabilityTheme(sid))
    .filter((c) => !q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q))
    .slice(0, 5);

  const alertMatches = alerts
    .filter(
      (a) =>
        !q ||
        a.eventId.toLowerCase().includes(q) ||
        a.kindLabel.toLowerCase().includes(q) ||
        a.cameraName.toLowerCase().includes(q),
    )
    .slice(0, 4);

  return (
    <div
      className="cmd-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="cmd-dialog" role="dialog" aria-label="全局快速检索">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 12px',
            borderBottom: '1px solid var(--border-hairline)',
          }}
        >
          <KubaiIcon name="search" size={16} color="#D96FA5" trigger="none" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
            }}
            placeholder="检索摄像头点位、视觉功能、预警编号或快捷页面..."
            style={{
              flex: 1,
              border: 0,
              outline: 'none',
              background: 'transparent',
              fontSize: 13,
              color: 'var(--ink-primary)',
            }}
          />
          <span className="kbd-hint">ESC</span>
        </div>

        <div style={{ maxHeight: 360, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {navMatches.length > 0 && (
            <div>
              <div className="v-eyebrow" style={{ padding: '2px 8px 4px' }}>核心页面</div>
              {navMatches.map((item) => (
                <button
                  key={item.path}
                  type="button"
                  className="nav-row"
                  style={{ height: 32 }}
                  onClick={() => {
                    onNavigate(item.path);
                    onClose();
                  }}
                >
                  <KubaiIcon name={item.icon} size={16} color={item.color} trigger="parent" />
                  <span style={{ fontWeight: 500, color: 'var(--ink-primary)' }}>{item.label}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--ink-muted)' }}>{item.sub}</span>
                </button>
              ))}
              {(!q || '公共投屏'.includes(q)) && (
                <button
                  type="button"
                  className="nav-row"
                  style={{ height: 32 }}
                  onClick={() => {
                    onOpenPublicScreen();
                    onClose();
                  }}
                >
                  <KubaiIcon name="tv" size={16} color="#7293F1" trigger="parent" />
                  <span style={{ fontWeight: 500, color: 'var(--ink-primary)' }}>公共投屏</span>
                  <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--ink-muted)' }}>打开独立无图公共指挥大屏 ↗</span>
                </button>
              )}
            </div>
          )}

          {camMatches.length > 0 && (
            <div>
              <div className="v-eyebrow" style={{ padding: '2px 8px 4px' }}>摄像头点位</div>
              {camMatches.map((item) => (
                <button
                  key={item.camera.id}
                  type="button"
                  className="nav-row"
                  style={{ height: 32 }}
                  onClick={() => {
                    onNavigate(`/cameras/${encodeURIComponent(item.camera.id)}`);
                    onClose();
                  }}
                >
                  <KubaiIcon name="cctv" size={16} color="#00B0C2" trigger="parent" />
                  <span style={{ fontWeight: 500, color: 'var(--ink-primary)' }}>{item.camera.name}</span>
                  <span className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{item.camera.id}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--ink-muted)' }}>{item.camera.zone}</span>
                </button>
              ))}
            </div>
          )}

          {capMatches.length > 0 && (
            <div>
              <div className="v-eyebrow" style={{ padding: '2px 8px 4px' }}>视觉功能</div>
              {capMatches.map((cap) => (
                <button
                  key={cap.serviceId}
                  type="button"
                  className="nav-row"
                  style={{ height: 32 }}
                  onClick={() => {
                    onNavigate(`/capabilities?service=${cap.serviceId}`);
                    onClose();
                  }}
                >
                  <KubaiIcon name={cap.icon} size={16} color={cap.solid} trigger="parent" />
                  <span style={{ fontWeight: 500, color: 'var(--ink-primary)' }}>{cap.name}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--ink-muted)' }}>{cap.categoryLabel}</span>
                </button>
              ))}
            </div>
          )}

          {alertMatches.length > 0 && (
            <div>
              <div className="v-eyebrow" style={{ padding: '2px 8px 4px' }}>近期预警</div>
              {alertMatches.map((a) => {
                const theme = getCapabilityTheme(a.serviceId);
                return (
                  <button
                    key={a.eventId}
                    type="button"
                    className="nav-row"
                    style={{ height: 32 }}
                    onClick={() => {
                      onNavigate(`/review?event=${encodeURIComponent(a.eventId)}`);
                      onClose();
                    }}
                  >
                    <KubaiIcon name={theme.icon} size={16} color={theme.solid} trigger="parent" />
                    <span style={{ fontWeight: 500, color: 'var(--ink-primary)' }}>{a.kindLabel}</span>
                    <span className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{a.cameraName}</span>
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: theme.ink }}>{a.eventId}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
