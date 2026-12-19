import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type BigScreenLayoutSchema,
  type BigScreenTheme,
  type BigScreenWidgetItem,
  type CanvasViewMode,
  type DemoScenario,
  type FreePlacement,
  type GridPlacement,
  PRESET_STANDARD_COMMAND,
  PRESET_TEMPLATES,
  type PublicWidgetType,
  type SnapMode,
  type StatusCorner,
  WIDGET_CATALOG,
  cloneLayout,
  freeToGrid,
  gridToFree,
  resolveGridOverlaps,
  validateAndHealLayout,
} from './schema';
import { fetchRemoteLayouts, saveRemoteLayout } from './api';

const STORAGE_KEY = 'saig.bigscreen.activeLayout.v3';
const MAX_HISTORY = 50;

export type SyncStatus = 'idle' | 'saving' | 'synced' | 'local-only';

function readInitialUrlParams(): {
  kiosk: boolean;
  viewOnly: boolean;
  themeOverride?: BigScreenTheme;
  snapOverride?: SnapMode;
  templateOverride?: string;
  drawerOpen: boolean;
  selectId?: string;
  fresh?: boolean;
} {
  if (typeof window === 'undefined') {
    return { kiosk: false, viewOnly: false, drawerOpen: false };
  }
  const sp = new URLSearchParams(window.location.search);
  const kiosk = sp.get('kiosk') === '1' || sp.get('mode') === 'kiosk';
  const viewOnly = sp.get('view') === '1';
  const rawTheme = sp.get('theme');
  const themeOverride: BigScreenTheme | undefined =
    rawTheme === 'light' || rawTheme === 'slate-light' || rawTheme === 'daylight'
      ? 'slate-light'
      : rawTheme === 'dark' || rawTheme === 'obsidian-dark' || rawTheme === 'obsidian'
        ? 'obsidian-dark'
        : undefined;
  const rawSnap = sp.get('snap');
  const snapOverride: SnapMode | undefined =
    rawSnap === 'free' || rawSnap === 'off'
      ? 'free'
      : rawSnap === 'grid' || rawSnap === 'on'
        ? 'grid'
        : undefined;
  const templateOverride = sp.get('tpl') ?? undefined;
  const drawerParam = sp.get('drawer');
  const drawerOpen = drawerParam === null ? !kiosk : drawerParam === '1';
  const selectId = sp.get('select') ?? undefined;
  const fresh = sp.get('fresh') === '1';
  return { kiosk, viewOnly, themeOverride, snapOverride, templateOverride, drawerOpen, selectId, fresh };
}

function loadInitialLayout(): BigScreenLayoutSchema {
  const params = readInitialUrlParams();
  let base: BigScreenLayoutSchema;

  if (params.templateOverride) {
    const found = PRESET_TEMPLATES.find((t) => t.layoutId === params.templateOverride);
    base = cloneLayout(found ?? PRESET_STANDARD_COMMAND);
  } else if (!params.fresh) {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        base = validateAndHealLayout(JSON.parse(saved));
      } else {
        base = cloneLayout(PRESET_STANDARD_COMMAND);
      }
    } catch {
      base = cloneLayout(PRESET_STANDARD_COMMAND);
    }
  } else {
    base = cloneLayout(PRESET_STANDARD_COMMAND);
  }

  if (params.themeOverride) {
    base.theme = params.themeOverride;
  }
  if (params.snapOverride) {
    if (params.snapOverride === 'free' && base.snapMode === 'grid') {
      base.items = base.items.map((it) => ({
        ...it,
        free: gridToFree(it.grid, it.free, base.stage),
      }));
    }
    base.snapMode = params.snapOverride;
  }
  return base;
}

export function useBigScreenStore() {
  const urlInit = useRef(readInitialUrlParams());
  const [layout, setLayout] = useState<BigScreenLayoutSchema>(() => loadInitialLayout());
  const [viewMode, setViewMode] = useState<CanvasViewMode>(() =>
    urlInit.current.kiosk ? 'kiosk' : urlInit.current.viewOnly ? 'view' : 'edit'
  );
  const [drawerOpen, setDrawerOpen] = useState<boolean>(() => !urlInit.current.kiosk && urlInit.current.drawerOpen);
  const [selectedId, setSelectedId] = useState<string | null>(() => urlInit.current.selectId ?? null);
  const [scenario, setScenario] = useState<DemoScenario>(() => {
    if (typeof window === 'undefined') return 'auto';
    const sc = new URLSearchParams(window.location.search).get('status');
    return sc === 'normal' || sc === 'pending' || sc === 'urgent' ? sc : 'auto';
  });
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('local-only');
  const [lastSavedText, setLastSavedText] = useState<string>(() =>
    new Date().toLocaleTimeString('zh-CN', { hour12: false })
  );

  // 50-step Undo/Redo ring buffer
  const pastRef = useRef<BigScreenLayoutSchema[]>([]);
  const futureRef = useRef<BigScreenLayoutSchema[]>([]);
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });

  const syncHistoryMeta = useCallback(() => {
    setHistoryMeta({
      canUndo: pastRef.current.length > 0,
      canRedo: futureRef.current.length > 0,
    });
  }, []);

  const persistTimerRef = useRef<number | null>(null);

  const schedulePersist = useCallback((next: BigScreenLayoutSchema) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
    setSyncStatus('saving');
    if (persistTimerRef.current) {
      window.clearTimeout(persistTimerRef.current);
    }
    persistTimerRef.current = window.setTimeout(async () => {
      const ok = await saveRemoteLayout(next);
      setSyncStatus(ok ? 'synced' : 'local-only');
      setLastSavedText(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
    }, 800);
  }, []);

  const commitLayout = useCallback(
    (updater: (prev: BigScreenLayoutSchema) => BigScreenLayoutSchema, pushHistory = true) => {
      setLayout((prev) => {
        const next = updater(prev);
        next.updatedAt = new Date().toISOString();
        if (pushHistory) {
          pastRef.current = [...pastRef.current.slice(-(MAX_HISTORY - 1)), cloneLayout(prev)];
          futureRef.current = [];
          syncHistoryMeta();
        }
        schedulePersist(next);
        return next;
      });
    },
    [schedulePersist, syncHistoryMeta]
  );

  // Try loading remote saved active layout on first mount (only if user didn't pass URL overrides)
  useEffect(() => {
    const p = urlInit.current;
    if (p.fresh || p.templateOverride || p.themeOverride || p.snapOverride) return;
    let active = true;
    fetchRemoteLayouts().then((remote) => {
      if (!active || !remote || remote.length === 0) return;
      const localRaw = localStorage.getItem(STORAGE_KEY);
      if (!localRaw) {
        setLayout(remote[0]);
        setSyncStatus('synced');
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const undo = useCallback(() => {
    if (pastRef.current.length === 0) return;
    setLayout((current) => {
      const previous = pastRef.current[pastRef.current.length - 1];
      pastRef.current = pastRef.current.slice(0, -1);
      futureRef.current = [cloneLayout(current), ...futureRef.current.slice(0, MAX_HISTORY - 1)];
      syncHistoryMeta();
      schedulePersist(previous);
      return previous;
    });
  }, [schedulePersist, syncHistoryMeta]);

  const redo = useCallback(() => {
    if (futureRef.current.length === 0) return;
    setLayout((current) => {
      const next = futureRef.current[0];
      futureRef.current = futureRef.current.slice(1);
      pastRef.current = [...pastRef.current.slice(-(MAX_HISTORY - 1)), cloneLayout(current)];
      syncHistoryMeta();
      schedulePersist(next);
      return next;
    });
  }, [schedulePersist, syncHistoryMeta]);

  const setSnapMode = useCallback(
    (targetMode: SnapMode) => {
      commitLayout((prev) => {
        if (prev.snapMode === targetMode) return prev;
        if (targetMode === 'free') {
          // Zero-jump exact projection: grid -> 1920x1080 logical px
          const projected = prev.items.map((item) => ({
            ...item,
            free: gridToFree(item.grid, item.free, prev.stage),
          }));
          return { ...prev, snapMode: 'free', items: projected };
        } else {
          // Reverse project free -> 24-col grid and resolve overlaps cleanly
          const backToGrid = prev.items.map((item) => ({
            ...item,
            grid: freeToGrid(item.free, item.grid, prev.stage),
          }));
          const compacted = resolveGridOverlaps(backToGrid);
          return { ...prev, snapMode: 'grid', items: compacted };
        }
      });
    },
    [commitLayout]
  );

  const toggleSnapMode = useCallback(() => {
    setSnapMode(layout.snapMode === 'grid' ? 'free' : 'grid');
  }, [layout.snapMode, setSnapMode]);

  const toggleAlignmentGuides = useCallback(() => {
    commitLayout((prev) => ({ ...prev, showAlignmentGuides: !prev.showAlignmentGuides }), false);
  }, [commitLayout]);

  const toggleTheme = useCallback(() => {
    commitLayout(
      (prev) => ({
        ...prev,
        theme: prev.theme === 'obsidian-dark' ? 'slate-light' : 'obsidian-dark',
      }),
      false
    );
  }, [commitLayout]);

  const applyTemplate = useCallback(
    (templateId: string) => {
      const found = PRESET_TEMPLATES.find((t) => t.layoutId === templateId);
      if (!found) return;
      commitLayout((prev) => {
        const next = cloneLayout(found);
        // Preserve user's current theme choice
        next.theme = prev.theme;
        return next;
      });
      setSelectedId(null);
    },
    [commitLayout]
  );

  const resetCanvasView = useCallback(() => {
    commitLayout((prev) => {
      const baseTpl =
        PRESET_TEMPLATES.find((t) => t.layoutId === prev.layoutId) ?? PRESET_STANDARD_COMMAND;
      const next = cloneLayout(baseTpl);
      next.theme = prev.theme;
      next.fontScale = 1.0;
      return next;
    });
    setSelectedId(null);
  }, [commitLayout]);

  const updateGridLayouts = useCallback(
    (updates: Array<{ i: string; x: number; y: number; w: number; h: number }>, pushHistory = true) => {
      const byId = new Map(updates.map((u) => [u.i, u]));
      commitLayout((prev) => {
        const nextItems = prev.items.map((item) => {
          const u = byId.get(item.id);
          if (!u) return item;
          const nextGrid: GridPlacement = {
            ...item.grid,
            x: u.x,
            y: u.y,
            w: u.w,
            h: u.h,
          };
          return {
            ...item,
            grid: nextGrid,
            free: gridToFree(nextGrid, item.free, prev.stage),
          };
        });
        return { ...prev, items: nextItems };
      }, pushHistory);
    },
    [commitLayout]
  );

  const updateFreeItem = useCallback(
    (id: string, patch: Partial<FreePlacement>, pushHistory = true) => {
      commitLayout((prev) => {
        const nextItems = prev.items.map((item) => {
          if (item.id !== id) return item;
          const nextFree: FreePlacement = {
            ...item.free,
            ...patch,
          };
          return {
            ...item,
            free: nextFree,
          };
        });
        return { ...prev, items: nextItems };
      }, pushHistory);
    },
    [commitLayout]
  );

  const updateWidgetProps = useCallback(
    (id: string, propPatch: Record<string, unknown>, titlePatch?: string, fontScalePatch?: number) => {
      commitLayout((prev) => ({
        ...prev,
        items: prev.items.map((item) =>
          item.id === id
            ? {
                ...item,
                title: titlePatch !== undefined ? titlePatch : item.title,
                fontScale: fontScalePatch !== undefined ? fontScalePatch : item.fontScale,
                props: { ...item.props, ...propPatch },
              }
            : item
        ),
      }));
    },
    [commitLayout]
  );

  const setGlobalFontScale = useCallback(
    (nextScale: number) => {
      const clamped = Math.round(Math.max(0.85, Math.min(1.5, nextScale)) * 100) / 100;
      commitLayout((prev) => ({ ...prev, fontScale: clamped }), false);
    },
    [commitLayout]
  );

  const setStatusCorner = useCallback(
    (corner: StatusCorner) => {
      commitLayout((prev) => ({ ...prev, statusCorner: corner }), false);
    },
    [commitLayout]
  );

  const addWidget = useCallback(
    (type: PublicWidgetType, dropPos?: { x?: number; y?: number; pxX?: number; pxY?: number }) => {
      const catalog = WIDGET_CATALOG.find((c) => c.type === type);
      if (!catalog) return;

      const newId = `w-${type.slice(0, 6)}-${Date.now().toString(36).slice(-4)}`;

      commitLayout((prev) => {
        const maxZ = prev.items.reduce((acc, it) => Math.max(acc, it.free.zIndex), 10);
        // Find a neat bottom y or use dropPos
        const maxBottomY = prev.items.reduce((acc, it) => Math.max(acc, it.grid.y + it.grid.h), 0);
        const grid: GridPlacement = {
          x: dropPos?.x !== undefined ? Math.max(0, Math.min(24 - catalog.defaultGrid.w, dropPos.x)) : 0,
          y: dropPos?.y !== undefined ? Math.max(0, dropPos.y) : Math.min(28, maxBottomY),
          w: catalog.defaultGrid.w,
          h: catalog.defaultGrid.h,
          minW: catalog.defaultGrid.minW,
          minH: catalog.defaultGrid.minH,
        };

        const baseFree = gridToFree(grid, {
          minPxW: catalog.defaultMinPx.minPxW,
          minPxH: catalog.defaultMinPx.minPxH,
          zIndex: maxZ + 2,
        });

        const free: FreePlacement =
          prev.snapMode === 'free'
            ? {
                ...baseFree,
                pxX:
                  dropPos?.pxX !== undefined
                    ? Math.max(16, Math.min(1920 - baseFree.pxW - 16, Math.round(dropPos.pxX)))
                    : Math.round((1920 - baseFree.pxW) / 2 + ((prev.items.length * 24) % 120) - 60),
                pxY:
                  dropPos?.pxY !== undefined
                    ? Math.max(16, Math.min(1080 - baseFree.pxH - 16, Math.round(dropPos.pxY)))
                    : Math.round((1080 - baseFree.pxH) / 2 + ((prev.items.length * 20) % 100) - 50),
                zIndex: maxZ + 2,
              }
            : baseFree;

        // If adding a KPI card, cycle metric so multi-KPI works nicely
        const nextProps = { ...catalog.defaultProps };
        if (type === 'kpi-stat-card') {
          const metrics = [
            { metric: 'today_crowd', title: '今日街区总客流', unit: '人次', hue: 250 },
            { metric: 'online_cameras', title: '在线健康镜头', unit: '路', hue: 160 },
            { metric: 'pending_reviews', title: '待人工核查提示', unit: '条', hue: 75 },
            { metric: 'resolution_rate', title: '人工复核闭环率', unit: '%', hue: 160 },
          ];
          const kpiCount = prev.items.filter((i) => i.type === 'kpi-stat-card').length;
          const pick = metrics[kpiCount % metrics.length];
          nextProps.metric = pick.metric;
          nextProps.unit = pick.unit;
          nextProps.hue = pick.hue;
        }

        const newItem: BigScreenWidgetItem = {
          id: newId,
          type,
          title: catalog.defaultTitle,
          transparentCard: prev.snapMode === 'free',
          props: nextProps,
          grid,
          free,
        };

        return { ...prev, items: [...prev.items, newItem] };
      });
      setSelectedId(newId);
    },
    [commitLayout]
  );

  const removeWidget = useCallback(
    (id: string) => {
      commitLayout((prev) => ({
        ...prev,
        items: prev.items.filter((it) => it.id !== id),
      }));
      setSelectedId((cur) => (cur === id ? null : cur));
    },
    [commitLayout]
  );

  const duplicateWidget = useCallback(
    (id: string) => {
      const dupId = `w-dup-${Date.now().toString(36).slice(-4)}`;
      commitLayout((prev) => {
        const src = prev.items.find((it) => it.id === id);
        if (!src) return prev;
        const maxZ = prev.items.reduce((acc, it) => Math.max(acc, it.free.zIndex), 10);
        const clone: BigScreenWidgetItem = {
          ...JSON.parse(JSON.stringify(src)),
          id: dupId,
          title: `${src.title} (副本)`,
          grid: { ...src.grid, y: src.grid.y + src.grid.h },
          free: {
            ...src.free,
            pxX: Math.min(1920 - src.free.pxW - 16, src.free.pxX + 28),
            pxY: Math.min(1080 - src.free.pxH - 16, src.free.pxY + 28),
            zIndex: maxZ + 2,
            locked: false,
          },
        };
        return { ...prev, items: [...prev.items, clone] };
      });
      setSelectedId(dupId);
    },
    [commitLayout]
  );

  const bringToFront = useCallback(
    (id: string) => {
      commitLayout((prev) => {
        const maxZ = prev.items.reduce((acc, it) => Math.max(acc, it.free.zIndex), 10);
        return {
          ...prev,
          items: prev.items.map((it) =>
            it.id === id ? { ...it, free: { ...it.free, zIndex: maxZ + 2 } } : it
          ),
        };
      });
    },
    [commitLayout]
  );

  const sendToBack = useCallback(
    (id: string) => {
      commitLayout((prev) => {
        const minZ = prev.items.reduce((acc, it) => Math.min(acc, it.free.zIndex), 10);
        const nextZ = Math.max(1, minZ - 1);
        return {
          ...prev,
          items: prev.items.map((it) =>
            it.id === id
              ? { ...it, free: { ...it.free, zIndex: nextZ } }
              : { ...it, free: { ...it.free, zIndex: it.free.zIndex <= nextZ ? it.free.zIndex + 2 : it.free.zIndex } }
          ),
        };
      });
    },
    [commitLayout]
  );

  const toggleLock = useCallback(
    (id: string) => {
      commitLayout((prev) => ({
        ...prev,
        items: prev.items.map((it) =>
          it.id === id ? { ...it, free: { ...it.free, locked: !it.free.locked } } : it
        ),
      }));
    },
    [commitLayout]
  );

  const toggleGlassCard = useCallback(
    (id: string) => {
      commitLayout((prev) => ({
        ...prev,
        items: prev.items.map((it) =>
          it.id === id ? { ...it, transparentCard: !it.transparentCard } : it
        ),
      }));
    },
    [commitLayout]
  );

  return {
    layout,
    viewMode,
    setViewMode,
    drawerOpen,
    setDrawerOpen,
    selectedId,
    setSelectedId,
    scenario,
    setScenario,
    syncStatus,
    lastSavedText,
    canUndo: historyMeta.canUndo,
    canRedo: historyMeta.canRedo,
    undo,
    redo,
    setSnapMode,
    toggleSnapMode,
    toggleAlignmentGuides,
    toggleTheme,
    setGlobalFontScale,
    setStatusCorner,
    applyTemplate,
    resetCanvasView,
    updateGridLayouts,
    updateFreeItem,
    updateWidgetProps,
    addWidget,
    removeWidget,
    duplicateWidget,
    bringToFront,
    sendToBack,
    toggleLock,
    toggleGlassCard,
  };
}
