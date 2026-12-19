import { KubaiIcon } from './KubaiIcon';

export interface ToastOptions {
  stamp?: string;
  sub?: string;
}

export interface ToastMessage {
  id: string;
  tone: 'success' | 'error' | 'info' | 'warn';
  text: string;
  stamp?: string;
  sub?: string;
}

const TONE_META: Record<
  ToastMessage['tone'],
  {
    icon: 'circle-check' | 'circle-alert' | 'bell-ring' | 'activity';
    solid: string;
    ink: string;
    tint: string;
    border: string;
  }
> = {
  success: {
    icon: 'circle-check',
    solid: '#39B26F',
    ink: 'var(--sem-green-ink)',
    tint: 'var(--sem-green-tint)',
    border: 'var(--sem-green-border)',
  },
  error: {
    icon: 'circle-alert',
    solid: '#E36F76',
    ink: 'var(--sem-red-ink)',
    tint: 'var(--sem-red-tint)',
    border: 'var(--sem-red-border)',
  },
  warn: {
    icon: 'bell-ring',
    solid: '#C68C00',
    ink: 'var(--sem-amber-ink)',
    tint: 'var(--sem-amber-tint)',
    border: 'var(--sem-amber-border)',
  },
  info: {
    icon: 'activity',
    solid: '#499DEE',
    ink: 'var(--sem-blue-ink)',
    tint: 'var(--sem-blue-tint)',
    border: 'rgba(73, 157, 238, 0.30)',
  },
};

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((t) => {
        const meta = TONE_META[t.tone];
        return (
          <div
            key={t.id}
            className={`toast-item ${t.stamp ? 'is-seal-toast' : ''}`}
            style={{ '--toast-accent': meta.solid } as React.CSSProperties}
            onClick={() => onDismiss(t.id)}
          >
            <KubaiIcon name={meta.icon} size={16} color={meta.solid} trigger="none" />
            <div className="toast-body">
              <div className="toast-main-line">
                <span className="toast-text">{t.text}</span>
                {t.stamp && (
                  <span
                    className="toast-seal-pill"
                    style={{
                      background: meta.tint,
                      color: meta.ink,
                      borderColor: meta.border,
                    }}
                  >
                    {t.stamp}
                  </span>
                )}
              </div>
              {t.sub && <div className="toast-sub-line tnum">{t.sub}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
