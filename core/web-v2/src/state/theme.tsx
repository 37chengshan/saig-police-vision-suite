import * as React from 'react';

export type ResolvedTheme = 'light' | 'dark';
export type StoredScheme = 'light' | 'dark' | null;

const STORAGE_KEY = 'color-scheme';
const LEGACY_KEY = 'pv_theme';

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function readStoredScheme(): StoredScheme {
  try {
    const q = new URLSearchParams(window.location.search).get('theme');
    if (q === 'light' || q === 'dark') return q;
    const raw = window.localStorage.getItem(STORAGE_KEY) || window.localStorage.getItem(LEGACY_KEY);
    return raw === 'light' || raw === 'dark' ? raw : null;
  } catch {
    return null;
  }
}

function applySchemeToDom(stored: StoredScheme, system: ResolvedTheme) {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) {
    meta.content = stored ?? 'light dark';
  }
  const resolved: ResolvedTheme = stored ?? system;
  document.documentElement.dataset.theme = resolved;
}

export interface ThemeContextValue {
  stored: StoredScheme;
  system: ResolvedTheme;
  resolvedTheme: ResolvedTheme;
  toggleTheme: () => void;
  setTheme: (next: StoredScheme) => void;
}

const ThemeContext = React.createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [system, setSystem] = React.useState<ResolvedTheme>(() => getSystemTheme());
  const [stored, setStored] = React.useState<StoredScheme>(() => readStoredScheme());

  const resolvedTheme: ResolvedTheme = stored ?? system;

  React.useEffect(() => {
    applySchemeToDom(stored, system);
  }, [stored, system]);

  // Listen for OS color-scheme changes without ever deleting a pinned user override
  React.useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => {
      setSystem(e.matches ? 'dark' : 'light');
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Sync overrides across browser tabs via storage event
  React.useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY && e.key !== LEGACY_KEY) return;
      const v = e.newValue;
      setStored(v === 'light' || v === 'dark' ? v : null);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setTheme = React.useCallback((next: StoredScheme) => {
    setStored(next);
    try {
      if (next === null) {
        window.localStorage.removeItem(STORAGE_KEY);
        window.localStorage.removeItem(LEGACY_KEY);
      } else {
        window.localStorage.setItem(STORAGE_KEY, next);
        window.localStorage.setItem(LEGACY_KEY, next);
      }
    } catch {
      // ignore restricted storage; theme still applies in memory & DOM
    }
  }, []);

  // Two-state toggle over tri-state model per modern-web-guidance dark-mode-toggle:
  // Target = opposite of currently rendered scheme. If target matches OS, remove stored override so site follows OS again.
  const toggleTheme = React.useCallback(() => {
    const currentSys = getSystemTheme();
    const currentRendered: ResolvedTheme = stored ?? currentSys;
    const target: ResolvedTheme = currentRendered === 'dark' ? 'light' : 'dark';
    const nextStored: StoredScheme = target === currentSys ? null : target;
    setTheme(nextStored);
  }, [stored, setTheme]);

  const value = React.useMemo<ThemeContextValue>(
    () => ({ stored, system, resolvedTheme, toggleTheme, setTheme }),
    [stored, system, resolvedTheme, toggleTheme, setTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = React.useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside ThemeProvider');
  }
  return ctx;
}
