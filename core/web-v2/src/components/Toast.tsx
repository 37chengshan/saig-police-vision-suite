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
    ink: '#00793F',
    tint: '#EBF8EF',
    border: 'rgba(57, 178, 111, 0.28)',
  },
  error: {
    icon: 'circle-alert',
    solid: '#E36F76',
    ink: '#A23C45',
    tint: '#FFEDED',
    border: 'rgba(227, 111, 118, 0.30)',
  },
  warn: {
    icon: 'bell-ring',
    solid: '#C68C00',
    ink: '#8A5700',
    tint: '#FCF2E2',
    border: 'rgba(198, 140, 0, 0.28)',
  },
  info: {
    icon: 'activity',
    solid: '#499DEE',
    ink: '#0F66AC',
    tint: '#EAF4FF',
    border: 'rgba(73, 157, 238, 0.26)',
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
