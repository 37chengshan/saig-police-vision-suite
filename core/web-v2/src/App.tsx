import * as React from 'react';
import { api } from './api/client';
import { CommandPalette } from './components/CommandPalette';
import { KubaiIcon } from './components/KubaiIcon';
import { ResourceContextCard, SidebarComputeWidget } from './components/ResourceContextCard';
import { ToastStack, type ToastMessage } from './components/Toast';
import { CameraDetailPage } from './pages/CameraDetailPage';
import { CamerasPage, type CameraViewMode } from './pages/CamerasPage';
import { CapabilitiesPage } from './pages/CapabilitiesPage';
import { CrossCameraTrackPage } from './pages/CrossCameraTrackPage';
import { OverviewPage } from './pages/OverviewPage';
import { ResourcesPage } from './pages/ResourcesPage';
import { ReviewPage } from './pages/ReviewPage';
import { VisualSearchPage } from './pages/VisualSearchPage';
import { ModelControlProvider, useModelControl } from './state/modelControl';
import {
  CAPABILITY_ORDER,
  getCapabilityTheme,
  type AlertRecord,
  type CameraListItem,
  type KubaiIconKey,
  type OverviewStatsResponse,
  type TopologyResponse,
} from './types';

interface RouteState {
  page:
    | 'overview'
    | 'cameras'
    | 'camera-detail'
    | 'capabilities'
    | 'review'
    | 'search'
    | 'track'
    | 'resources';
  cameraId?: string;
  query: URLSearchParams;
}

function parseLocation(): RouteState {
  const rawPath = window.location.pathname || '/overview';
  const pathname = rawPath.replace(/\/+$/, '') || '/overview';
  const query = new URLSearchParams(window.location.search);

  if (pathname.startsWith('/cameras/')) {
    const rawId = pathname.slice('/cameras/'.length).split('/')[0];
    if (rawId) {
      return { page: 'camera-detail', cameraId: decodeURIComponent(rawId), query };
    }
  }
  if (pathname === '/cameras') return { page: 'cameras', query };
  if (pathname.startsWith('/capabilities')) return { page: 'capabilities', query };
  if (pathname.startsWith('/review')) return { page: 'review', query };
  if (pathname.startsWith('/search')) return { page: 'search', query };
  if (pathname.startsWith('/track')) return { page: 'track', query };
  if (pathname.startsWith('/resources')) return { page: 'resources', query };
  return { page: 'overview', query };
}

export function App() {
  return (
    <ModelControlProvider>
      <AppInner />
    </ModelControlProvider>
  );
}

function AppInner() {
  const { isModelLoaded } = useModelControl();
  const [route, setRoute] = React.useState<RouteState>(() => parseLocation());
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
  const [capMenuOpen, setCapMenuOpen] = React.useState(false);
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const [ctxPopoverOpen, setCtxPopoverOpen] = React.useState(false);
  const [camViewMode, setCamViewMode] = React.useState<CameraViewMode>('grouped');
  const ctxAnchorRef = React.useRef<HTMLDivElement | null>(null);

  const [stats, setStats] = React.useState<OverviewStatsResponse | null>(null);
  const [topology, setTopology] = React.useState<TopologyResponse | null>(null);
  const [cameras, setCameras] = React.useState<CameraListItem[]>([]);
  const [alerts, setAlerts] = React.useState<AlertRecord[]>([]);
  const [, setEngineOnline] = React.useState(true);
  const [loading, setLoading] = React.useState(true);
  const [toasts, setToasts] = React.useState<ToastMessage[]>([]);

  const addToast = React.useCallback((tone: ToastMessage['tone'], text: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, tone, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const navigate = React.useCallback((target: string) => {
    const url = new URL(target, window.location.origin);
    window.history.pushState({}, '', `${url.pathname}${url.search}`);
    setRoute(parseLocation());
  }, []);

  React.useEffect(() => {
    const onPop = () => setRoute(parseLocation());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  React.useEffect(() => {
    if (!ctxPopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (ctxAnchorRef.current && !ctxAnchorRef.current.contains(e.target as Node)) {
        setCtxPopoverOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [ctxPopoverOpen]);

  // Global keyboard shortcuts: `[` toggles sidebar collapse, Cmd/Ctrl+K opens quick search
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }
      if (
        e.key === '[' &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLSelectElement)
      ) {
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const refreshAll = React.useCallback(async () => {
    try {
      const [sRes, tRes, cRes, qRes] = await Promise.all([
        api.overviewStats(),
        api.topology(),
        api.cameras(),
        api.reviewQueue({ sort: 'smart' }),
      ]);
      setStats(sRes);
      setTopology(tRes);
      setCameras(cRes.cameras);
      setAlerts(qRes.alerts);
      setEngineOnline(true);
    } catch {
      setEngineOnline(false);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    refreshAll();
    const timer = window.setInterval(refreshAll, 15000);
    return () => window.clearInterval(timer);
  }, [refreshAll]);

  // Live SSE event stream subscription
  React.useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/vms/events');
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'alert_created') {
            addToast('warn', `新预警：${msg.kindLabel} (${msg.cameraId})`);
            refreshAll();
          } else if (msg.type === 'alert_reviewed') {
            refreshAll();
          }
        } catch {
          // ignore keepalive
        }
      };
    } catch {
      // SSE unavailable
    }
    return () => es?.close();
  }, [addToast, refreshAll]);

  const openPublicScreen = React.useCallback(() => {
    const publicPort = String(3000 + 147);
    const host = window.location.hostname || '127.0.0.1';
    const url = `${window.location.protocol}//${host}:${publicPort}/?from=vms`;
    window.open(url, '_blank', 'noopener,noreferrer');
    addToast('info', '已在新标签页打开独立无图公共投屏大屏');
  }, [addToast]);

  const pendingCount = stats?.kpi.pendingAlerts ?? alerts.filter((a) => a.state === 'pending').length;
  const totalCams = stats?.kpi.totalCameras ?? cameras.length;
  const healthyCams = stats?.kpi.healthyCameras ?? totalCams;
  const highlightedServiceId = route.query.get('service');

  const activeCameraName =
    route.page === 'camera-detail' && route.cameraId
      ? cameras.find((c) => c.camera.id === route.cameraId)?.camera.name ?? route.cameraId
      : null;

  const navItems: Array<{
    key: string;
    label: string;
    path: string;
    icon: KubaiIconKey;
    accent: string;
    badge?: string;
    badgeTone?: 'neutral' | 'alert' | 'critical';
    hasSubmenu?: boolean;
    external?: boolean;
  }> = [
    {
      key: 'overview',
      label: '平台总览',
      path: '/overview',
      icon: 'layout-dashboard',
      accent: '#499DEE',
    },
    {
      key: 'cameras',
      label: '摄像头',
      path: '/cameras',
      icon: 'cctv',
      accent: '#00B0C2',
      badge: `${healthyCams}/${totalCams}`,
      badgeTone: 'neutral',
    },
    {
      key: 'capabilities',
      label: '功能',
      path: '/capabilities',
      icon: 'layers',
      accent: '#9B85EA',
      hasSubmenu: true,
    },
    {
      key: 'review',
      label: '预警复核台',
      path: '/review',
      icon: 'shield-check',
      accent: '#C68C00',
      badge: pendingCount > 0 ? String(pendingCount) : undefined,
      badgeTone: pendingCount >= 3 ? 'critical' : 'alert',
    },
  ];

  const toolNavItems: typeof navItems = [
    {
      key: 'search',
      label: '语图快搜',
      path: '/search',
      icon: 'search',
      accent: '#7293F1',
      badge: 'CLIP',
      badgeTone: 'neutral',
    },
    {
      key: 'track',
      label: '跨镜轨迹',
      path: '/track',
      icon: 'route',
      accent: '#39B26F',
      badge: 'ReID',
      badgeTone: 'neutral',
    },
    {
      key: 'resources',
      label: '算力与演练',
      path: '/resources',
      icon: 'activity',
      accent: '#00B0C2',
      badge: `${topology?.budget.utilizationPct ?? 0}%`,
      badgeTone: 'neutral',
    },
    {
      key: 'screen',
      label: '公共投屏',
      path: '/screen',
      icon: 'tv',
      accent: '#9B85EA',
      external: true,
    },
  ];

  // Compact host RAM & CPU summary for topbar pill (synced with loaded/unloaded models!)
  const totalRamEstMb = React.useMemo(() => {
    const svcs = topology?.services ?? [];
    const modelsMb = svcs.reduce(
      (acc, s) =>
        !isModelLoaded(s.serviceId)
          ? acc
          : acc +
            (s.process.online
              ? s.model.sizeMb * 2.55 + 110 + (s.serviceId === '09' ? 420 : 0)
              : s.model.sizeMb),
      0,
    );
    return Math.round(modelsMb + 1480);
  }, [topology, isModelLoaded]);
  const loadedCount = (topology?.services ?? []).filter((s) => isModelLoaded(s.serviceId)).length;
  const loadScale = (topology?.services.length ?? 9) > 0 ? loadedCount / (topology?.services.length ?? 9) : 1;
  const topbarRamPct = Math.min(95, Math.round((totalRamEstMb / 16384) * 100));
  const topbarCpuPct = Math.min(
    92,
    Math.max(8, Math.round((topology?.budget.activeEstimatedQps ?? 16) * 1.35 * loadScale + 4)),
  );

  const isLockedViewport = route.page === 'review' || route.page === 'camera-detail';

  return (
    <div className="app-shell">
      {/* Left Sidebar (sidebar-polish 5-knob single-spine geometry: 236px <-> 52px) */}
      <aside
        className="sidebar-root"
        data-collapsed={sidebarCollapsed ? 'true' : 'false'}
        aria-label="主导航栏"
      >
        <div className="sidebar-header">
          <div className="brand-row">
            <div className="brand-mark">
              <KubaiIcon name="shield-check" size={18} color="#499DEE" trigger="none" />
            </div>
            <span className="brand-title">江岸视觉安防中枢</span>
          </div>
          <button
            type="button"
            className="collapse-btn"
            aria-expanded={!sidebarCollapsed}
            aria-label={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
            title="折叠 / 展开侧边栏（快捷键 [）"
            onClick={() => setSidebarCollapsed((v) => !v)}
          >
            <KubaiIcon
              name={sidebarCollapsed ? 'chevrons-right' : 'chevrons-left'}
              size={15}
              color="#6B7280"
              trigger="parent"
            />
          </button>
        </div>

        <nav className="nav-scroll">
          <div className="nav-group">
            <div className="nav-section-heading">核心控制台</div>

            {navItems.map((item) => {
              const isActive =
                item.key === route.page ||
                (item.key === 'cameras' && route.page === 'camera-detail');
              return (
                <React.Fragment key={item.key}>
                  <button
                    type="button"
                    data-kubai-trigger
                    className={`nav-row ${isActive ? 'is-active' : ''} ${item.badge || item.hasSubmenu ? 'has-badge' : ''}`}
                    style={{ '--item-accent': item.accent } as React.CSSProperties}
                    title={sidebarCollapsed ? item.label : undefined}
                    onClick={() => {
                      if (item.external) {
                        openPublicScreen();
                      } else {
                        navigate(item.path);
                      }
                    }}
                  >
                    <span className="nav-icon-slot">
                      <KubaiIcon name={item.icon} size={18} color={item.accent} trigger="parent" />
                      {item.key === 'review' && pendingCount > 0 && (
                        <span className="nav-collapsed-dot" aria-hidden="true" />
                      )}
                    </span>
                    <span className="nav-label">{item.label}</span>
                    {item.badge && (
                      <span
                        className={`nav-badge ${
                          item.badgeTone === 'critical'
                            ? 'is-critical'
                            : item.badgeTone === 'alert'
                              ? 'is-alert'
                              : ''
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                    {item.hasSubmenu && (
                      <span
                        className={`nav-sub-chevron ${capMenuOpen ? 'is-open' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setCapMenuOpen((v) => !v);
                        }}
                        title="展开/收起 9 项视觉功能"
                      >
                        ▸
                      </span>
                    )}
                  </button>

                  {item.hasSubmenu && capMenuOpen && (
                    <div className="nav-sublist">
                      {CAPABILITY_ORDER.map((sid) => {
                        const theme = getCapabilityTheme(sid);
                        const subActive =
                          route.page === 'capabilities' && highlightedServiceId === sid;
                        return (
                          <button
                            key={sid}
                            type="button"
                            data-kubai-trigger
                            className={`nav-row nav-subrow ${subActive ? 'is-active' : ''}`}
                            style={{ '--item-accent': theme.solid } as React.CSSProperties}
                            onClick={() => navigate(`/capabilities?service=${sid}`)}
                          >
                            <span className="nav-icon-slot">
                              <KubaiIcon name={theme.icon} size={14} color={theme.solid} trigger="parent" />
                            </span>
                            <span className="nav-label">{theme.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>

          <div className="nav-group">
            <div className="nav-section-heading">实战应用与算力</div>
            {toolNavItems.map((item) => {
              const isActive = item.key === route.page;
              return (
                <button
                  key={item.key}
                  type="button"
                  data-kubai-trigger
                  className={`nav-row ${isActive ? 'is-active' : ''} ${item.badge ? 'has-badge' : ''}`}
                  style={{ '--item-accent': item.accent } as React.CSSProperties}
                  title={sidebarCollapsed ? item.label : undefined}
                  onClick={() => {
                    if (item.external) {
                      openPublicScreen();
                    } else {
                      navigate(item.path);
                    }
                  }}
                >
                  <span className="nav-icon-slot">
                    <KubaiIcon name={item.icon} size={18} color={item.accent} trigger="parent" />
                  </span>
                  <span className="nav-label">{item.label}</span>
                  {item.badge && <span className="nav-badge">{item.badge}</span>}
                </button>
              );
            })}
          </div>
        </nav>

        <div className="sidebar-footer is-compute-footer">
          <SidebarComputeWidget
            topology={topology}
            collapsed={sidebarCollapsed}
            onNavigate={navigate}
            onToast={addToast}
          />
        </div>
      </aside>

      {/* Main Column with Shared-Midline Topbar (52px) */}
      <div className="main-column">
        <header className="topbar">
          <div className="topbar-left">
            {route.page === 'camera-detail' ? (
              <>
                <button type="button" className="crumb-parent" onClick={() => navigate('/cameras')}>
                  摄像头
                </button>
                <span className="crumb-sep">/</span>
                <h1 className="page-title">{activeCameraName}</h1>
                <span className="page-meta-chip tnum">{route.cameraId}</span>
              </>
            ) : (
              <>
                <h1 className="page-title">
                  {route.page === 'overview' && '平台总览'}
                  {route.page === 'cameras' && '摄像头'}
                  {route.page === 'capabilities' && '功能'}
                  {route.page === 'review' && '预警复核台'}
                  {route.page === 'search' && '语图快搜'}
                  {route.page === 'track' && '跨镜轨迹'}
                  {route.page === 'resources' && '算力与模型监控'}
                </h1>
                <span className="page-meta-chip tnum">
                  {route.page === 'overview' && `在线健康 ${healthyCams}/${totalCams} · 待复核 ${pendingCount}`}
                  {route.page === 'cameras' && `共 ${cameras.length} 路点位 · 多视图纳管`}
                  {route.page === 'capabilities' && `9 项视觉算法 · ${topology?.budget.utilizationPct ?? 0}% 算力`}
                  {route.page === 'review' && `高德交互地图 · 四象限单屏复核`}
                  {route.page === 'search' && `Chinese-CLIP 离线语义与以图快搜`}
                  {route.page === 'track' && `无头脸衣着跨镜头 ReID 轨迹还原`}
                  {route.page === 'resources' && `CPU / 内存 / 9 大模型实时占用分布`}
                </span>
              </>
            )}
          </div>

          <div className="topbar-right">
            {/* Clickable Claude-Context style CPU & RAM live indicator */}
            <div className="popover-anchor" ref={ctxAnchorRef}>
              <button
                type="button"
                className="v-btn topbar-ctx-btn tnum"
                onClick={() => setCtxPopoverOpen((v) => !v)}
                title="查看机器 CPU、内存与 9 项视觉模型详细占用"
              >
                <span className="topbar-mini-bar" aria-hidden="true">
                  <i style={{ width: `${Math.min(40, topbarRamPct * 0.45)}%`, background: '#499DEE' }} />
                  <i style={{ width: `${Math.min(24, topbarCpuPct * 0.35)}%`, background: '#E57A50' }} />
                  <i style={{ width: '16%', background: '#39B26F' }} />
                </span>
                <span>内存 {topbarRamPct}%</span>
                <span style={{ color: 'var(--border-control)' }}>|</span>
                <span>CPU {topbarCpuPct}%</span>
              </button>
              {ctxPopoverOpen && (
                <div className="topbar-ctx-popover">
                  <ResourceContextCard
                    topology={topology}
                    onNavigate={(p) => {
                      setCtxPopoverOpen(false);
                      navigate(p);
                    }}
                    onToast={addToast}
                  />
                </div>
              )}
            </div>

            <button
              type="button"
              className="v-btn"
              onClick={() => setCmdOpen(true)}
              style={{ gap: 8 }}
            >
              <KubaiIcon name="search" size={14} color="#6B7280" trigger="none" />
              <span style={{ color: 'var(--ink-muted)' }}>全局检索</span>
              <span className="kbd-hint">⌘K</span>
            </button>

            <button
              type="button"
              className="v-btn"
              data-kubai-trigger
              onClick={async () => {
                await refreshAll();
                addToast('info', '已同步最新点位与预警状态');
              }}
            >
              <KubaiIcon name="rotate-cw" size={14} color="#499DEE" trigger="parent" />
              刷新
            </button>
          </div>
        </header>

        <main className={`main-stage ${isLockedViewport ? 'is-locked' : ''}`}>
          {route.page === 'overview' && (
            <OverviewPage
              stats={stats}
              topology={topology}
              loading={loading}
              onNavigate={navigate}
              onToast={addToast}
            />
          )}

          {route.page === 'cameras' && (
            <CamerasPage
              cameras={cameras}
              topology={topology}
              viewMode={camViewMode}
              onViewModeChange={setCamViewMode}
              onRefresh={refreshAll}
              onNavigate={navigate}
              onToast={addToast}
            />
          )}

          {route.page === 'camera-detail' && route.cameraId && (
            <CameraDetailPage
              cameraId={route.cameraId}
              initialDemoKey={route.query.get('demo')}
              onBack={() => navigate('/cameras')}
              onNavigate={navigate}
              onGlobalRefresh={refreshAll}
              onToast={addToast}
            />
          )}

          {route.page === 'capabilities' && (
            <CapabilitiesPage
              topology={topology}
              cameras={cameras}
              highlightedServiceId={highlightedServiceId}
              onRefresh={refreshAll}
              onNavigate={navigate}
              onToast={addToast}
            />
          )}

          {route.page === 'review' && (
            <ReviewPage
              initialEventId={route.query.get('event')}
              initialCameraId={route.query.get('camera')}
              initialState={route.query.get('state')}
              onNavigate={navigate}
              onGlobalRefresh={refreshAll}
              onToast={addToast}
            />
          )}

          {route.page === 'search' && (
            <VisualSearchPage onNavigate={navigate} onToast={addToast} />
          )}

          {route.page === 'track' && (
            <CrossCameraTrackPage cameras={cameras} onNavigate={navigate} onToast={addToast} />
          )}

          {route.page === 'resources' && (
            <ResourcesPage topology={topology} onNavigate={navigate} onToast={addToast} />
          )}
        </main>
      </div>

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        cameras={cameras}
        alerts={alerts}
        onNavigate={navigate}
        onOpenPublicScreen={openPublicScreen}
      />

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
