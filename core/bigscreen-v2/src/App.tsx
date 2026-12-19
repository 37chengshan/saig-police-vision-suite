import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type BigScreenSnapshotData,
  type PublicSanitizedAlert,
  applyLiveTelemetryOverlay,
  createBaseSnapshot,
  fetchBigScreenSnapshot,
  normalizeSeverity,
} from './api';
import { type PublicWidgetType } from './schema';
import { useBigScreenStore } from './useBigScreenStore';
import { CanvasToolbar } from './CanvasToolbar';
import { WidgetDrawer } from './WidgetDrawer';
import { DualModeStage } from './DualModeStage';
import { WidgetContent } from './widgets/WidgetRenderer';
import { KubaiLineIcon } from './icons/KubaiIcon';

export const App: React.FC = () => {
  const store = useBigScreenStore();
  const baseSnapshotRef = useRef<BigScreenSnapshotData>(createBaseSnapshot());
  const demoTickRef = useRef(0);
  const [snapshot, setSnapshot] = useState<BigScreenSnapshotData>(() =>
    applyLiveTelemetryOverlay(baseSnapshotRef.current, 0, store.scenario)
  );
  const [linkedCameraId, setLinkedCameraId] = useState<string | null>(null);
  const [draggingType, setDraggingType] = useState<PublicWidgetType | null>(null);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1440,
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));
  const [kioskMouseActive, setKioskMouseActive] = useState(false);
  const kioskTimerRef = useRef<number | null>(null);
  const [searchFocusTick, setSearchFocusTick] = useState(0);
  const [hudNotice, setHudNotice] = useState<string | null>(null);
  const hudTimerRef = useRef<number | null>(null);

  const showHudNotice = useCallback((msg: string) => {
    setHudNotice(msg);
    if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
    hudTimerRef.current = window.setTimeout(() => {
      setHudNotice(null);
    }, 2000);
  }, []);

  useEffect(() => {
    return () => {
      if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = store.layout.theme;
  }, [store.layout.theme]);

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Immediately refresh overlay when user toggles preview scenario
  useEffect(() => {
    setSnapshot(applyLiveTelemetryOverlay(baseSnapshotRef.current, demoTickRef.current, store.scenario));
  }, [store.scenario]);

  // Continuous 2.0s live telemetry pulse ON TOP OF live Rust :3147 7-camera group + SSE
  useEffect(() => {
    let active = true;
    let es: EventSource | null = null;

    const probeRust = async () => {
      const live = await fetchBigScreenSnapshot();
      if (!active || !live) return;
      baseSnapshotRef.current = live;
      setSnapshot(applyLiveTelemetryOverlay(baseSnapshotRef.current, demoTickRef.current, store.scenario));
    };

    probeRust();
    const rustPollId = window.setInterval(probeRust, 8000);

    // Unstoppable 2.0s live tick so flip-clock numbers, 60m curve, and 2-min cycle ALWAYS stay alive!
    const liveTickId = window.setInterval(() => {
      if (!active) return;
      demoTickRef.current += 1;
      setSnapshot(applyLiveTelemetryOverlay(baseSnapshotRef.current, demoTickRef.current, store.scenario));
    }, 2000);

    try {
      es = new EventSource('/api/bigscreen/events');
      es.onmessage = (ev) => {
        if (!active) return;
        try {
          const data = JSON.parse(ev.data);
          if (data && data.eventId && data.cameraName) {
            const sanitized: PublicSanitizedAlert = {
              eventId: String(data.eventId),
              cameraId: String(data.cameraId ?? ''),
              cameraName: String(data.cameraName),
              zone: String(data.zone ?? data.cameraName),
              lng: Number(data.lng ?? 114.3042),
              lat: Number(data.lat ?? 30.5896),
              serviceId: String(data.serviceId ?? 'svc'),
              serviceName: String(data.serviceName ?? '安全研判'),
              category: String(data.category ?? 'general'),
              kindLabel: String(data.kindLabel ?? '实时预警'),
              severity: normalizeSeverity(data.severity),
              stateLabel: String(data.stateLabel ?? '待人工核查'),
              capturedAtMs: Number(data.capturedAtMs ?? Date.now()),
            };
            baseSnapshotRef.current = {
              ...baseSnapshotRef.current,
              sourceMode: 'live-rust',
              alerts: [
                sanitized,
                ...baseSnapshotRef.current.alerts.filter((a) => a.eventId !== sanitized.eventId),
              ].slice(0, 50),
            };
            setSnapshot(applyLiveTelemetryOverlay(baseSnapshotRef.current, demoTickRef.current, store.scenario));
          }
        } catch {
          // Ignore keepalive frames
        }
      };
      es.onerror = () => {
        es?.close();
      };
    } catch {
      // Offline preview
    }

    return () => {
      active = false;
      window.clearInterval(rustPollId);
      window.clearInterval(liveTickId);
      es?.close();
    };
  }, [store.scenario]);

  const enterKiosk = useCallback(() => {
    store.setViewMode('kiosk');
    store.setDrawerOpen(false);
    store.setSelectedId(null);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('kiosk', '1');
      window.history.replaceState({}, '', `${url.pathname}${url.search}`);
    } catch {
      // Ignore
    }
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    } catch {
      // Ignore
    }
  }, [store]);

  const exitKiosk = useCallback(() => {
    store.setViewMode('edit');
    store.setDrawerOpen(true);
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('kiosk') || url.searchParams.get('mode') === 'kiosk') {
        url.searchParams.delete('kiosk');
        if (url.searchParams.get('mode') === 'kiosk') url.searchParams.delete('mode');
        window.history.replaceState({}, '', `${url.pathname}${url.search}`);
      }
    } catch {
      // Ignore
    }
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    } catch {
      // Ignore
    }
  }, [store]);

  const handleResetView = useCallback(() => {
    store.resetCanvasView();
    setLinkedCameraId(null);
    showHudNotice('已复位画布视图 · 100%');
  }, [store, showHudNotice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        store.redo();
        return;
      }

      if (e.key === 'Escape') {
        if (store.viewMode === 'kiosk') {
          e.preventDefault();
          exitKiosk();
        } else {
          store.setSelectedId(null);
          setLinkedCameraId(null);
        }
        return;
      }

      if (e.key === '/' && !mod && !e.altKey && store.viewMode === 'edit') {
        e.preventDefault();
        store.setDrawerOpen(true);
        setSearchFocusTick((t) => t + 1);
        return;
      }

      if (e.key.toLowerCase() === 'r' && !mod && !e.altKey) {
        e.preventDefault();
        handleResetView();
        return;
      }

      if (e.key.toLowerCase() === 'g' && !mod && !e.altKey && store.viewMode === 'edit') {
        e.preventDefault();
        store.toggleSnapMode();
        return;
      }

      if ((e.key.toLowerCase() === 'f' || e.key.toLowerCase() === 'p') && !mod && !e.altKey) {
        e.preventDefault();
        if (store.viewMode === 'kiosk') exitKiosk();
        else enterKiosk();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [store, enterKiosk, exitKiosk, handleResetView]);

  useEffect(() => {
    if (store.viewMode !== 'kiosk') {
      setKioskMouseActive(false);
      return;
    }
    const onActivity = () => {
      setKioskMouseActive(true);
      if (kioskTimerRef.current) window.clearTimeout(kioskTimerRef.current);
      kioskTimerRef.current = window.setTimeout(() => {
        setKioskMouseActive(false);
      }, 3000);
    };
    window.addEventListener('mousemove', onActivity);
    window.addEventListener('pointermove', onActivity);
    return () => {
      window.removeEventListener('mousemove', onActivity);
      window.removeEventListener('pointermove', onActivity);
      if (kioskTimerRef.current) window.clearTimeout(kioskTimerRef.current);
    };
  }, [store.viewMode]);

  const isKiosk = store.viewMode === 'kiosk';
  const isEditing = store.viewMode === 'edit';
  const isMobileFallback = viewport.w <= 640;

  const scale = useMemo(() => {
    const toolbarH = isKiosk ? 0 : 44;
    const drawerW = isEditing && store.drawerOpen ? 248 : 0;
    const padX = isKiosk ? 0 : 14;
    const padY = isKiosk ? 0 : 12;
    const availW = Math.max(320, viewport.w - drawerW - padX * 2);
    const availH = Math.max(240, viewport.h - toolbarH - padY * 2);
    return Math.min(availW / 1920, availH / 1080);
  }, [viewport, isKiosk, isEditing, store.drawerOpen]);

  if (isMobileFallback) {
    const ordered = [...store.layout.items].sort(
      (a, b) => a.grid.y - b.grid.y || a.grid.x - b.grid.x
    );
    return (
      <div className="bs-mobile-shell" data-theme={store.layout.theme}>
        <div className="bs-mobile-header">
          <span className="bs-mobile-title">平安街区无图巡检视图</span>
          <button type="button" className="bs-tool-btn" onClick={store.toggleTheme}>
            <KubaiLineIcon name={store.layout.theme === 'obsidian-dark' ? 'sun' : 'moon'} size={13} />
            <span>{store.layout.theme === 'obsidian-dark' ? '浅色' : '深色'}</span>
          </button>
        </div>
        <div className="bs-mobile-stream">
          {ordered.map((item) => {
            const cardHeight =
              item.type === 'amap-alert-pulse'
                ? 272
                : item.type === 'duty-clock-placard'
                  ? 96
                  : item.type === 'kpi-stat-card' || item.type === 'response-sla-card'
                    ? 106
                    : 216;
            return (
              <div
                key={item.id}
                className="bs-mobile-card"
                style={{
                  height: cardHeight,
                  minHeight: cardHeight,
                }}
              >
                <WidgetContent
                  item={item}
                  snapshot={snapshot}
                  theme={store.layout.theme}
                  isEditing={false}
                />
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`bs-app-shell ${isKiosk ? 'is-kiosk' : ''} ${
        isKiosk && !kioskMouseActive ? 'is-cursor-hidden' : ''
      }`}
      data-theme={store.layout.theme}
    >
      {!isKiosk && (
        <CanvasToolbar
          layoutId={store.layout.layoutId}
          snapMode={store.layout.snapMode}
          showAlignmentGuides={store.layout.showAlignmentGuides}
          theme={store.layout.theme}
          fontScale={store.layout.fontScale ?? 1.0}
          drawerOpen={store.drawerOpen}
          canUndo={store.canUndo}
          canRedo={store.canRedo}
          syncStatus={store.syncStatus}
          lastSavedText={store.lastSavedText}
          sourceMode={snapshot.sourceMode}
          onToggleDrawer={() => store.setDrawerOpen((v) => !v)}
          onSetSnapMode={store.setSnapMode}
          onToggleGuides={store.toggleAlignmentGuides}
          onSetFontScale={store.setGlobalFontScale}
          onUndo={store.undo}
          onRedo={store.redo}
          onApplyTemplate={store.applyTemplate}
          onResetView={handleResetView}
          onToggleTheme={store.toggleTheme}
          onEnterKiosk={enterKiosk}
        />
      )}

      <div className="bs-workspace-body">
        {isEditing && (
          <WidgetDrawer
            open={store.drawerOpen}
            activeWidgetTypes={store.layout.items.map((it) => it.type)}
            searchFocusTick={searchFocusTick}
            onClose={() => store.setDrawerOpen(false)}
            onAddWidget={(type) => store.addWidget(type)}
            onDragStartWidget={setDraggingType}
            onDragEndWidget={() => setDraggingType(null)}
            onResetView={handleResetView}
            onEnterKiosk={enterKiosk}
          />
        )}

        <main className={`bs-stage-viewport ${isKiosk ? 'is-kiosk' : ''}`}>
          <div
            className="bs-stage-scaler-box"
            style={{
              width: Math.round(1920 * scale),
              height: Math.round(1080 * scale),
            }}
          >
            <DualModeStage
              layout={store.layout}
              snapshot={snapshot}
              isEditing={isEditing}
              scale={scale}
              selectedId={store.selectedId}
              linkedCameraId={linkedCameraId}
              scenario={store.scenario}
              draggingWidgetType={draggingType}
              onSelect={store.setSelectedId}
              onLinkCamera={setLinkedCameraId}
              onGridChange={store.updateGridLayouts}
              onFreeChange={store.updateFreeItem}
              onUpdateProps={store.updateWidgetProps}
              onDropAddWidget={(type, pos) => store.addWidget(type, pos)}
              onRemove={store.removeWidget}
              onDuplicate={store.duplicateWidget}
              onBringToFront={store.bringToFront}
              onSendToBack={store.sendToBack}
              onToggleLock={store.toggleLock}
              onToggleGlass={store.toggleGlassCard}
              onChangeStatusCorner={store.setStatusCorner}
              onChangeScenario={store.setScenario}
            />
          </div>
        </main>
      </div>

      {isKiosk && (
        <button
          type="button"
          className={`bs-kiosk-exit-pill ${kioskMouseActive ? 'is-visible' : ''}`}
          aria-hidden={!kioskMouseActive}
          tabIndex={kioskMouseActive ? 0 : -1}
          onClick={exitKiosk}
          title="点击或按 Esc 退出纯净投屏模式"
        >
          <KubaiLineIcon name="x" size={12} />
          <span>退出投屏 (Esc)</span>
        </button>
      )}

      {hudNotice && (
        <div className="bs-hud-toast" role="status" aria-live="polite">
          <KubaiLineIcon name="check" size={13} />
          <span>{hudNotice}</span>
        </div>
      )}
    </div>
  );
};
