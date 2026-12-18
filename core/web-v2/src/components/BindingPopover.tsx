import * as React from 'react';
import { KubaiIcon } from './KubaiIcon';
import { getCapabilityTheme, type TopologyServiceNode } from '../types';

export interface BindingPopoverProps {
  title: string;
  subtitle?: string;
  anchorRect: DOMRect | null;
  onClose: () => void;
  items: Array<{
    id: string;
    label: string;
    meta: string;
    checked: boolean;
    icon?: TopologyServiceNode['serviceId'];
    online?: boolean;
  }>;
  saving?: boolean;
  onToggle: (id: string, nextChecked: boolean) => void;
}

export function BindingPopover({
  title,
  subtitle,
  anchorRect,
  onClose,
  items,
  saving,
  onToggle,
}: BindingPopoverProps) {
  const ref = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  if (!anchorRect) return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = 316;
  const estHeight = Math.min(360, 68 + items.length * 36);
  const left = Math.max(12, Math.min(vw - width - 12, anchorRect.right - width));
  const top =
    anchorRect.bottom + estHeight + 12 > vh
      ? Math.max(12, anchorRect.top - estHeight - 6)
      : anchorRect.bottom + 6;

  return (
    <div ref={ref} className="popover-card" style={{ left, top, width }}>
      <div
        style={{
          padding: '9px 12px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-primary)' }}>{title}</div>
          {subtitle && (
            <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 1 }}>{subtitle}</div>
          )}
        </div>
        <button type="button" className="v-btn-ghost v-btn-xs" onClick={onClose}>
          完成
        </button>
      </div>

      <div style={{ overflowY: 'auto', padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 2 }}>
        {items.map((item) => {
          const theme = item.icon ? getCapabilityTheme(item.icon) : null;
          return (
            <div
              key={item.id}
              data-kubai-trigger
              onClick={() => !saving && onToggle(item.id, !item.checked)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                borderRadius: 6,
                cursor: saving ? 'wait' : 'pointer',
                background: item.checked ? 'var(--bg-active)' : 'transparent',
              }}
            >
              {theme ? (
                <KubaiIcon name={theme.icon} size={16} color={theme.solid} trigger="parent" />
              ) : (
                <KubaiIcon name="cctv" size={16} color="#00B0C2" trigger="parent" />
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: item.checked ? 600 : 500,
                    color: 'var(--ink-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.label}
                  </span>
                  {item.online !== undefined && (
                    <span
                      className={`status-dot ${item.online ? '' : 'is-warn'}`}
                      title={item.online ? '服务在线' : '服务待机'}
                    />
                  )}
                </div>
                <div
                  style={{
                    fontSize: 10.5,
                    color: 'var(--ink-muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {item.meta}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={item.checked}
                className="v-switch"
                data-checked={item.checked ? 'true' : 'false'}
                disabled={saving}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggle(item.id, !item.checked);
                }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
