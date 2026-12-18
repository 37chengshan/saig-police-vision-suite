import { KubaiIcon } from './KubaiIcon';

export interface ToastMessage {
  id: string;
  tone: 'success' | 'error' | 'info' | 'warn';
  text: string;
}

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
        const iconName =
          t.tone === 'success'
            ? 'circle-check'
            : t.tone === 'error'
              ? 'circle-alert'
              : t.tone === 'warn'
                ? 'bell-ring'
                : 'activity';
        const color =
          t.tone === 'success'
            ? '#39B26F'
            : t.tone === 'error'
              ? '#E36F76'
              : t.tone === 'warn'
                ? '#C68C00'
                : '#499DEE';
        return (
          <div key={t.id} className="toast-item" onClick={() => onDismiss(t.id)}>
            <KubaiIcon name={iconName} size={16} color={color} trigger="none" />
            <span style={{ flex: 1, lineHeight: 1.35 }}>{t.text}</span>
          </div>
        );
      })}
    </div>
  );
}
