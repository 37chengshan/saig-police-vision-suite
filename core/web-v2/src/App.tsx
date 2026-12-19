import * as React from 'react';
import { api } from './api/client';
import { CommandPalette } from './components/CommandPalette';
import { KubaiIcon } from './components/KubaiIcon';
import { computeResourceSummary, SidebarComputeWidget } from './components/ResourceContextCard';
import { ToastStack, type ToastMessage, type ToastOptions } from './components/Toast';
import { CameraDetailPage } from './pages/CameraDetailPage';
import { CamerasPage, type CameraViewMode } from './pages/CamerasPage';
import { CapabilitiesPage } from './pages/CapabilitiesPage';
import { CrossCameraTrackPage } from './pages/CrossCameraTrackPage';
import { OverviewPage } from './pages/OverviewPage';
import { ResourcesPage } from './pages/ResourcesPage';
import { ReviewPage } from './pages/ReviewPage';
import { VisualSearchPage } from './pages/VisualSearchPage';
import { LocalWebcamProvider, useLocalWebcam } from './state/localWebcam';
import { ModelControlProvider, useModelControl } from './state/modelControl';
import { ThemeProvider, useTheme } from './state/theme';
import {
  CAPABILITY_ORDER,
  getCapabilityTheme,
  getStandaloneWorkbenchUrl,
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
    <ThemeProvider>
      <LocalWebcamProvider>
        <ModelControlProvider>
          <AppInner />
        </ModelControlProvider>
      </LocalWebcamProvider>
    </ThemeProvider>
  );
}

const SB_COLLAPSED_STORAGE_KEY = 'vms-sb-collapsed';

function readInitialSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SB_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function AppInner() {
  const { isModelLoaded } = useModelControl();
  const { resolvedTheme, toggleTheme } = useTheme();
  const { syncCameras } = useLocalWebcam();
  const [route, setRoute] = React.useState<RouteState>(() => parseLocation());
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState<boolean>(() =>
    readInitialSidebarCollapsed(),
  );
  const [mobileDrawerOpen, setMobileDrawerOpen] = React.useState(false);
  const [capMenuOpen, setCapMenuOpen] = React.useState(false);
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const [camViewMode, setCamViewMode] = React.useState<CameraViewMode>('grouped');

  const [stats, setStats] = React.useState<OverviewStatsResponse | null>(null);
  const [topology, setTopology] = React.useState<TopologyResponse | null>(null);
  const [cameras, setCameras] = React.useState<CameraListItem[]>([]);
  const [alerts, setAlerts] = React.useState<AlertRecord[]>([]);
  const [, setEngineOnline] = React.useState(true);
  const [loading, setLoading] = React.useState(true);
  const [toasts, setToasts] = React.useState<ToastMessage[]>([]);

  const addToast = React.useCallback(
    (tone: ToastMessage['tone'], text: string, opts?: ToastOptions) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [
        ...prev.slice(-3),
        { id, tone, text, stamp: opts?.stamp, sub: opts?.sub },
      ]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3600);
    },
    [],
  );

  const navigate = React.useCallback((target: string) => {
    const url = new URL(target, window.location.origin);
    window.history.pushState({}, '', `${url.pathname}${url.search}`);
    setRoute(parseLocation());
    setMobileDrawerOpen(false);
  }, []);

  React.useEffect(() => {
    try {
      window.localStorage.setItem(SB_COLLAPSED_STORAGE_KEY, sidebarCollapsed ? 'true' : 'false');
    } catch {
      // ignore quota or restricted storage
    }
  }, [sidebarCollapsed]);

  React.useEffect(() => {
    const onPop = () => {
      setRoute(parseLocation());
      setMobileDrawerOpen(false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Global keyboard shortcuts: Cmd/Ctrl+B or `[` toggles sidebar collapse, Cmd/Ctrl+K opens quick search
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        if (window.innerWidth <= 960) {
          setMobileDrawerOpen((v) => !v);
        } else {
          setSidebarCollapsed((v) => !v);
        }
        return;
      }
      if (e.key === 'Escape' && mobileDrawerOpen) {
        setMobileDrawerOpen(false);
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
  }, [mobileDrawerOpen]);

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
      syncCameras(cRes.cameras);
      setAlerts(qRes.alerts);
      setEngineOnline(true);
    } catch {
      setEngineOnline(false);
    } finally {
      setLoading(false);
    }
  }, [syncCameras]);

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
          } else if (msg.type === 'alert_reviewed' || msg.type === 'model_state_changed') {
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
    const url = `${window.location.protocol}//${host}:${publicPort}/?from=vms&theme=${resolvedTheme}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    addToast('info', '已在新标签页打开独立无图公共投屏大屏');
  }, [addToast, resolvedTheme]);

  const pendingCount = stats?.kpi.pendingAlerts ?? alerts.filter((a) => a.state === 'pending').length;
  const totalCams = stats?.kpi.totalCameras ?? cameras.length;
  const healthyCams = stats?.kpi.healthyCameras ?? totalCams;
  const highlightedServiceId = route.query.get('service');
  const resourceSummary = React.useMemo(
    () => computeResourceSummary(topology, isModelLoaded),
    [topology, isModelLoaded],
  );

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
      badge: '图文',
      badgeTone: 'neutral',
    },
    {
      key: 'track',
      label: '跨镜轨迹',
      path: '/track',
      icon: 'route',
      accent: '#39B26F',
      badge: '跨镜',
      badgeTone: 'neutral',
    },
    {
      key: 'resources',
      label: '算力与演练',
      path: '/resources',
      icon: 'activity',
      accent: '#00B0C2',
      badge: `${resourceSummary.ramPctInt}%`,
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

  const isLockedViewport = route.page === 'review' || route.page === 'camera-detail';

  return (
    <div className="app-shell">
      {mobileDrawerOpen && (
        <div
          className="sidebar-backdrop"
          aria-hidden="true"
          onClick={() => setMobileDrawerOpen(false)}
        />
      )}

      {/* Left Sidebar (sidebar-polish 5-knob single-spine geometry: 236px <-> 52px) */}
      <aside
        className="sidebar-root"
        data-collapsed={sidebarCollapsed ? 'true' : 'false'}
        data-mobile-open={mobileDrawerOpen ? 'true' : 'false'}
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
            title="折叠 / 展开侧边栏（⌘B）"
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
                        const svcPort = topology?.services.find((s) => s.serviceId === sid)?.process.port;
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
                            <span
                              className="nav-sub-ext"
                              title={`打开「${theme.name}」独立工作台`}
                              onClick={(e) => {
                                e.stopPropagation();
                                window.open(
                                  getStandaloneWorkbenchUrl(sid, svcPort),
                                  '_blank',
                                  'noopener,noreferrer',
                                );
                              }}
                            >
                              ↗
                            </span>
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
            <button
              type="button"
              className="mobile-nav-trigger"
              aria-label={mobileDrawerOpen ? '关闭导航菜单' : '打开导航菜单'}
              aria-expanded={mobileDrawerOpen}
              onClick={() => setMobileDrawerOpen((v) => !v)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <line x1="4" y1="7" x2="20" y2="7" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="17" x2="20" y2="17" />
              </svg>
            </button>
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
                  {route.page === 'overview' && `${healthyCams}/${totalCams} 在线 · 待审 ${pendingCount}`}
                  {route.page === 'cameras' && `${cameras.length} 路点位`}
                  {route.page === 'capabilities' && `${resourceSummary.loadedCount}/${resourceSummary.totalServices} 引擎 · ${resourceSummary.ramPctInt}%`}
                  {route.page === 'review' && `待复核 ${pendingCount}`}
                  {route.page === 'search' && `语义图文索引`}
                  {route.page === 'track' && `跨镜重识别`}
                  {route.page === 'resources' && `${resourceSummary.ramPctInt}% 内存`}
                </span>
              </>
            )}
          </div>

          <div className="topbar-right">
            <button
              type="button"
              className="v-btn"
              onClick={() => setCmdOpen(true)}
              style={{ gap: 8 }}
            >
              <KubaiIcon name="search" size={14} color="var(--ink-muted)" trigger="none" />
              <span style={{ color: 'var(--ink-muted)' }}>全局检索</span>
              <span className="kbd-hint">⌘K</span>
            </button>

            <button
              type="button"
              id="btn-theme-toggle"
              className="v-btn v-theme-toggle"
              data-kubai-trigger
              title={resolvedTheme === 'dark' ? '当前深色主题 · 点击切换浅色' : '当前浅色主题 · 点击切换深色'}
              aria-label={resolvedTheme === 'dark' ? '切换浅色主题' : '切换深色主题'}
              onClick={toggleTheme}
            >
              <KubaiIcon
                name={resolvedTheme === 'dark' ? 'sun' : 'moon'}
                size={15}
                color={resolvedTheme === 'dark' ? '#FBBF24' : '#499DEE'}
                trigger="parent"
              />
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
              productionMode={Boolean(topology?.productionMode)}
              onNavigate={navigate}
              onGlobalRefresh={refreshAll}
              onToast={addToast}
            />
          )}

          {route.page === 'search' && (
            <VisualSearchPage topology={topology} onNavigate={navigate} onToast={addToast} />
          )}

          {route.page === 'track' && (
            <CrossCameraTrackPage
              cameras={cameras}
              topology={topology}
              onNavigate={navigate}
              onToast={addToast}
            />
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
