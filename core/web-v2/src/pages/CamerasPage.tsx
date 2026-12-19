import * as React from 'react';
import { api } from '../api/client';
import { BindingPopover } from '../components/BindingPopover';
import { KubaiIcon } from '../components/KubaiIcon';
import { SortableTh, useTableSort } from '../components/TableSort';
import { useLocalWebcam } from '../state/localWebcam';
import {
  CAPABILITY_ORDER,
  PROTOCOL_LABELS,
  getCapabilityTheme,
  type CameraListItem,
  type TopologyResponse,
} from '../types';

export type CameraViewMode = 'grouped' | 'table' | 'grid';

export interface CamerasPageProps {
  cameras: CameraListItem[];
  topology: TopologyResponse | null;
  viewMode: CameraViewMode;
  onViewModeChange: (m: CameraViewMode) => void;
  onRefresh: () => Promise<void>;
  onNavigate: (path: string) => void;
  onToast: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}

function LiveTilePreview({
  item,
  onOpen,
  webcamStream,
  webcamStatus,
  webcamFps,
  onRetryWebcam,
  onToggleEnabled,
  onDelete,
}: {
  item: CameraListItem;
  onOpen: () => void;
  webcamStream: MediaStream | null;
  webcamStatus: 'idle' | 'starting' | 'active' | 'error';
  webcamFps: number;
  onRetryWebcam: () => void;
  onToggleEnabled: () => void;
  onDelete?: () => void;
}) {
  const { camera, runtime, boundServices } = item;
  const [videoFailed, setVideoFailed] = React.useState(false);
  const [mjpegFailed, setMjpegFailed] = React.useState(false);
  const localVideoRef = React.useRef<HTMLVideoElement | null>(null);
  const isEnabled = camera.enabled !== false;
  const isBrowserCam = camera.protocol === 'browser_webrtc' || camera.protocol === 'usb_uvc';
  const hasLocalStream = isEnabled && isBrowserCam && Boolean(webcamStream) && webcamStatus === 'active';
  const isLive = isEnabled && (runtime.state === 'streaming' || hasLocalStream);
  const isHealthy = isEnabled && (runtime.health.status === 'normal' || hasLocalStream);

  React.useEffect(() => {
    const el = localVideoRef.current;
    if (!el || !hasLocalStream || !webcamStream) return;
    if (el.srcObject !== webcamStream) {
      el.srcObject = webcamStream;
    }
    el.play().catch(() => {});
  }, [hasLocalStream, webcamStream]);

  return (
    <div className="live-tile" data-kubai-trigger onClick={onOpen} style={!isEnabled ? { opacity: 0.72 } : undefined}>
      {!isEnabled ? (
        <svg viewBox="0 0 640 360" width="100%" height="100%" style={{ display: 'block' }} aria-hidden="true">
          <rect width="640" height="360" fill="#0B0F17" />
          <text x="320" y="174" textAnchor="middle" fill="#94A3B8" fontSize="14" fontWeight="600">
            通道已关闭
          </text>
          <text x="320" y="198" textAnchor="middle" fill="#64748B" fontSize="11">
            {camera.zone} · 点击下方「开启」即可恢复实时监测
          </text>
        </svg>
      ) : hasLocalStream ? (
        <video
          ref={localVideoRef}
          className="live-tile-media"
          autoPlay
          muted
          playsInline
        />
      ) : camera.isVirtualDemo && !videoFailed ? (
        <video
          className="live-tile-media"
          src={camera.mainUri}
          autoPlay
          muted
          loop
          playsInline
          onError={() => setVideoFailed(true)}
        />
      ) : runtime.hasFrame && !mjpegFailed ? (
        <img
          className="live-tile-media"
          src={`/api/cameras/${encodeURIComponent(camera.id)}/stream.mjpg`}
          alt={camera.name}
          onError={() => setMjpegFailed(true)}
        />
      ) : (
        <svg
          viewBox="0 0 640 360"
          width="100%"
          height="100%"
          style={{ display: 'block' }}
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={`bg-${camera.id}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#0D1424" />
              <stop offset="100%" stopColor="#131E33" />
            </linearGradient>
            <pattern id={`g-${camera.id}`} width="32" height="32" patternUnits="userSpaceOnUse">
              <path d="M 32 0 L 0 0 0 32" fill="none" stroke="rgba(148,163,184,0.08)" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="640" height="360" fill={`url(#bg-${camera.id})`} />
          <rect width="640" height="360" fill={`url(#g-${camera.id})`} />
          {/* Perspective street grid cues */}
          <path d="M 110 360 L 280 155 L 360 155 L 530 360" fill="none" stroke="rgba(0,176,194,0.22)" strokeWidth="1.4" />
          <line x1="320" y1="155" x2="320" y2="360" stroke="rgba(0,176,194,0.15)" strokeWidth="1" strokeDasharray="6 6" />
          {/* Corner framing brackets */}
          <path d="M 24 44 L 24 24 L 44 24 M 596 24 L 616 24 L 616 44 M 24 316 L 24 336 L 44 336 M 596 336 L 616 336 L 616 316" fill="none" stroke="rgba(255,255,255,0.2)" strokeWidth="1.5" />
          <text x="320" y="176" textAnchor="middle" fill="#94A3B8" fontSize="13" fontWeight="500">
            {camera.isVirtualDemo
              ? '全景演示流就绪 · 点击进入实况工作台'
              : isBrowserCam
                ? webcamStatus === 'starting'
                  ? '正在自动拉起本机摄像头...'
                  : '本机摄像头未授权或已暂停 · 点击重试'
                : `${PROTOCOL_LABELS[camera.protocol] ?? camera.protocol} · 正在自动连接拉流`}
          </text>
          <text x="320" y="198" textAnchor="middle" fill="#64748B" fontSize="11" className="tnum">
            {camera.zone} · 经度 {camera.lng.toFixed(4)} · 纬度 {camera.lat.toFixed(4)}
          </text>
        </svg>
      )}

      {/* Corner HUD Top */}
      <div className="live-hud-top">
        <span className="hud-badge">
          <span
            className={`status-dot ${!isEnabled ? 'is-offline' : isLive ? '' : camera.isVirtualDemo ? '' : 'is-warn'}`}
            style={{ background: !isEnabled ? '#64748B' : camera.isVirtualDemo ? '#00B0C2' : isLive ? '#39B26F' : '#C68C00' }}
          />
          <span>{camera.name}</span>
          <span className="tnum" style={{ opacity: 0.72 }}>{camera.id}</span>
        </span>
        <span className="hud-badge tnum">
          {!isEnabled
            ? '已关闭'
            : hasLocalStream
              ? `LIVE ${webcamFps} fps`
              : isLive
                ? `${runtime.fps.toFixed(0)} fps`
                : isHealthy
                  ? `光学 ${Math.round(runtime.health.score)}`
                  : runtime.health.label}
        </span>
      </div>

      {/* Corner HUD Bottom */}
      <div className="live-hud-bottom">
        <span className="hud-badge" style={{ gap: 4 }}>
          {boundServices.slice(0, 6).map((s) => {
            const theme = getCapabilityTheme(s.serviceId);
            return (
              <span
                key={s.serviceId}
                title={`${s.name} · ${s.modelName}`}
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: theme.solid,
                }}
              />
            );
          })}
          <span className="tnum" style={{ marginLeft: 2 }}>已启 {boundServices.length} 项</span>
        </span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="hud-badge"
            style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.2)' }}
            onClick={onToggleEnabled}
            title={isEnabled ? '关闭该摄像头通道' : '开启该摄像头通道'}
          >
            {isEnabled ? '关闭' : '开启'}
          </button>
          {onDelete && (
            <button
              type="button"
              className="hud-badge"
              style={{ cursor: 'pointer', border: '1px solid rgba(227,111,118,0.45)', color: '#FCA5A5' }}
              onClick={onDelete}
              title="删除该摄像头点位"
            >
              删除
            </button>
          )}
          {isEnabled && isBrowserCam && !hasLocalStream ? (
            <button
              type="button"
              className="hud-badge"
              style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.22)' }}
              onClick={onRetryWebcam}
            >
              重试
            </button>
          ) : (
            <button
              type="button"
              className="hud-badge"
              style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.18)' }}
              onClick={onOpen}
            >
              工作台 ↗
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function CamerasPage({
  cameras,
  topology,
  viewMode,
  onViewModeChange,
  onRefresh,
  onNavigate,
  onToast,
}: CamerasPageProps) {
  const {
    stream: webcamStream,
    status: webcamStatus,
    fps: webcamFps,
    ensureStarted,
    autoStartNetworkCamera,
  } = useLocalWebcam();
  const [search, setSearch] = React.useState('');
  const [zoneFilter, setZoneFilter] = React.useState('all');
  const [gridCols, setGridCols] = React.useState<2 | 3 | 4>(3);
  const [collapsedZones, setCollapsedZones] = React.useState<Record<string, boolean>>({});
  const [popoverState, setPopoverState] = React.useState<{
    cam: CameraListItem;
    rect: DOMRect;
  } | null>(null);
  const [savingBind, setSavingBind] = React.useState(false);

  // Add camera drawer state
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [form, setForm] = React.useState({
    id: '',
    name: '',
    zone: '黎黄陂路北段',
    protocol: 'rtsp',
    mainUri: 'rtsp://192.168.1.60:554/Streaming/Channels/101',
    lng: '114.3044',
    lat: '30.5899',
    azimuthDeg: '120',
    serviceIds: ['01', '05'] as string[],
  });

  const zones = React.useMemo(() => {
    const set = new Set<string>();
    for (const c of cameras) set.add(c.camera.zone);
    return Array.from(set);
  }, [cameras]);

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return cameras.filter((c) => {
      if (zoneFilter !== 'all' && c.camera.zone !== zoneFilter) return false;
      if (!q) return true;
      return (
        c.camera.id.toLowerCase().includes(q) ||
        c.camera.name.toLowerCase().includes(q) ||
        c.camera.zone.toLowerCase().includes(q) ||
        c.camera.mainUri.toLowerCase().includes(q)
      );
    });
  }, [cameras, search, zoneFilter]);

  const groupedByZone = React.useMemo(() => {
    const groups = new Map<string, CameraListItem[]>();
    for (const item of filtered) {
      const z = item.camera.zone;
      const list = groups.get(z) ?? [];
      list.push(item);
      groups.set(z, list);
    }
    return Array.from(groups.entries());
  }, [filtered]);

  const {
    sort: camSort,
    toggleSort: toggleCamSort,
    sortedRows: sortedTableCameras,
  } = useTableSort(filtered, {
    camera: (item) => item.camera.name,
    zone: (item) => item.camera.zone,
    protocol: (item) =>
      `${PROTOCOL_LABELS[item.camera.protocol] ?? item.camera.protocol} ${item.camera.mainUri}`,
    health: (item) =>
      Math.round(item.runtime.health.score) * 10 + (item.runtime.state === 'streaming' ? 1 : 0),
    services: (item) => item.boundServices.length,
  });

  const handleToggleServiceForCam = async (
    cameraId: string,
    serviceId: string,
    nextEnabled: boolean,
  ) => {
    setSavingBind(true);
    try {
      await api.putBindingEdge({ cameraId, serviceId, enabled: nextEnabled });
      await onRefresh();
      const cap = getCapabilityTheme(serviceId);
      onToast('success', `${cameraId} ${nextEnabled ? '已启用' : '已停用'} ${cap.name}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '绑定更新失败');
    } finally {
      setSavingBind(false);
    }
  };

  const [togglingCamId, setTogglingCamId] = React.useState<string | null>(null);

  const handleToggleCameraEnabled = async (item: CameraListItem) => {
    const cam = item.camera;
    const nextEnabled = cam.enabled === false;
    setTogglingCamId(cam.id);
    try {
      await api.patchCamera(cam.id, { enabled: nextEnabled });
      const isLocalCam = cam.protocol === 'browser_webrtc' || cam.protocol === 'usb_uvc';
      if (!nextEnabled) {
        await api.stopCamera(cam.id).catch(() => {});
        onToast('info', `已关闭摄像头：${cam.name}`);
      } else if (isLocalCam) {
        const ok = await ensureStarted(cam.id, { userInitiated: true });
        onToast(ok ? 'success' : 'warn', ok ? `已开启本机摄像头：${cam.name}` : `已开启点位 ${cam.name}，请允许摄像头权限`);
      } else {
        await autoStartNetworkCamera(cam.id);
        onToast('success', `已开启并拉流：${cam.name}`);
      }
      await onRefresh();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '切换摄像头状态失败');
    } finally {
      setTogglingCamId(null);
    }
  };

  const handleDeleteCamera = async (camId: string, camName: string) => {
    if (!window.confirm(`确认删除摄像头「${camName} (${camId})」？删除后将立即停止该路采集与绑定。`)) {
      return;
    }
    try {
      await api.stopCamera(camId).catch(() => {});
      await api.deleteCamera(camId);
      await onRefresh();
      onToast('info', `已删除摄像头：${camName}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '移除失败');
    }
  };

  const PROTOCOL_DEFAULT_URI: Record<string, string> = {
    rtsp: 'rtsp://192.168.1.60:554/Streaming/Channels/101',
    onvif_rtsp: 'rtsp://192.168.1.60:554/Streaming/Channels/101',
    http_mjpeg: 'http://192.168.1.60/video.mjpg',
    browser_webrtc: 'device:default',
    usb_uvc: '/dev/video0',
  };

  const handleProtocolChange = (nextProtocol: string) => {
    setForm((prev) => {
      const prevDefault = PROTOCOL_DEFAULT_URI[prev.protocol] ?? '';
      const shouldReplaceUri =
        !prev.mainUri.trim() ||
        prev.mainUri.trim() === prevDefault ||
        Object.values(PROTOCOL_DEFAULT_URI).includes(prev.mainUri.trim());
      return {
        ...prev,
        protocol: nextProtocol,
        mainUri: shouldReplaceUri ? (PROTOCOL_DEFAULT_URI[nextProtocol] ?? 'device:default') : prev.mainUri,
      };
    });
  };

  const handleCreateCamera = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      onToast('warn', '请填写摄像头点位名称');
      return;
    }
    setCreating(true);
    try {
      const normalizedUri =
        form.protocol === 'browser_webrtc' &&
        (!form.mainUri.trim() || form.mainUri.trim().startsWith('rtsp://'))
          ? 'device:default'
          : form.mainUri.trim() || PROTOCOL_DEFAULT_URI[form.protocol] || 'device:default';

      const res = await api.createCamera({
        id: form.id.trim() || undefined,
        name: form.name.trim(),
        zone: form.zone.trim() || '自定义防区',
        protocol: form.protocol,
        mainUri: normalizedUri,
        lng: Number(form.lng) || 114.304,
        lat: Number(form.lat) || 30.5895,
        azimuthDeg: Number(form.azimuthDeg) || 90,
        serviceIds: form.serviceIds,
      });

      const isLocalCam = form.protocol === 'browser_webrtc' || form.protocol === 'usb_uvc';
      let localStarted = false;
      if (isLocalCam) {
        localStarted = await ensureStarted(res.camera.id, { userInitiated: true });
      } else {
        await autoStartNetworkCamera(res.camera.id);
      }

      await onRefresh();
      setDrawerOpen(false);
      setForm((prev) => ({ ...prev, id: '', name: '' }));

      if (isLocalCam) {
        if (localStarted) {
          onToast('success', `已接入并自动开启本机摄像头：${res.camera.name} (${res.camera.id})`);
        } else {
          onToast('warn', `点位已接入：${res.camera.name}，请在浏览器授予摄像头权限后自动出画面`);
        }
      } else {
        onToast('success', `已接入并自动启动拉流：${res.camera.name} (${res.camera.id})`);
      }
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '接入摄像头失败');
    } finally {
      setCreating(false);
    }
  };

  const latestPopoverCam = popoverState
    ? cameras.find((c) => c.camera.id === popoverState.cam.camera.id) ?? popoverState.cam
    : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Top filter & 3-view toolbar */}
      <div className="cam-toolbar">
        <div className="cam-toolbar-left">
          <div className="v-segmented" role="tablist" aria-label="摄像头视图模式">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'grouped'}
              className={`v-seg-btn ${viewMode === 'grouped' ? 'is-active' : ''}`}
              onClick={() => onViewModeChange('grouped')}
            >
              <KubaiIcon name="list" size={14} color="#499DEE" trigger="parent" />
              折叠状态
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'table'}
              className={`v-seg-btn ${viewMode === 'table' ? 'is-active' : ''}`}
              onClick={() => onViewModeChange('table')}
            >
              <KubaiIcon name="list-view" size={14} color="#00B0C2" trigger="parent" />
              高密度列表
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'grid'}
              className={`v-seg-btn ${viewMode === 'grid' ? 'is-active' : ''}`}
              onClick={() => onViewModeChange('grid')}
            >
              <KubaiIcon name="grid" size={14} color="#9B85EA" trigger="parent" />
              多路实况
            </button>
          </div>

          <div className="search-box">
            <KubaiIcon name="search" size={13} color="#6B7280" trigger="none" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜编号、点位、区域或流地址..."
            />
          </div>

          <select
            className="v-select"
            value={zoneFilter}
            onChange={(e) => setZoneFilter(e.target.value)}
            aria-label="按区域筛选"
          >
            <option value="all">全部区域 ({cameras.length})</option>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </div>

        <div className="cam-toolbar-right">
          {viewMode === 'grid' && (
            <div className="v-segmented" aria-label="实况排布列数">
              {([2, 3, 4] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`v-seg-btn ${gridCols === n ? 'is-active' : ''}`}
                  onClick={() => setGridCols(n)}
                >
                  {n} 列
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className="v-btn-seal"
            data-kubai-trigger
            onClick={() => setDrawerOpen(true)}
          >
            <KubaiIcon name="circle-plus" size={14} color="#00B0C2" trigger="parent" />
            接入摄像头 →
          </button>
        </div>
      </div>

      {/* View 1: Grouped Collapsible Status View */}
      {viewMode === 'grouped' && (
        <div>
          {groupedByZone.map(([zone, items]) => {
            const isCollapsed = Boolean(collapsedZones[zone]);
            const healthyNum = items.filter((i) => i.runtime.health.status === 'normal').length;
            const isDemoGroup = items.some((i) => i.camera.isVirtualDemo);
            return (
              <div key={zone} className="zone-group">
                <div
                  className={`zone-header ${isCollapsed ? '' : 'is-open'}`}
                  onClick={() =>
                    setCollapsedZones((prev) => ({ ...prev, [zone]: !prev[zone] }))
                  }
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ color: 'var(--ink-muted)', fontSize: 11 }}>
                      {isCollapsed ? '▸' : '▾'}
                    </span>
                    <span style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--ink-primary)' }}>
                      {zone}
                    </span>
                    {isDemoGroup && (
                      <span
                        className="status-pill"
                        style={{ background: 'var(--sem-cyan-tint)', color: 'var(--sem-cyan-ink)' }}
                      >
                        内置全功能演示源
                      </span>
                    )}
                    <span className="v-eyebrow tnum">
                      {items.length} 路 · 镜头正常 {healthyNum}/{items.length}
                    </span>
                  </div>
                  <span className="v-eyebrow">{isCollapsed ? '点击展开' : '点击收起'}</span>
                </div>

                {!isCollapsed &&
                  items.map((item) => {
                    const { camera, runtime, boundServices } = item;
                    const isEnabled = camera.enabled !== false;
                    const isLocalCam = camera.protocol === 'browser_webrtc' || camera.protocol === 'usb_uvc';
                    const localLive = isEnabled && isLocalCam && Boolean(webcamStream) && webcamStatus === 'active';
                    const healthy = isEnabled && (runtime.health.status === 'normal' || localLive);
                    const isStreaming = isEnabled && (runtime.state === 'streaming' || localLive);
                    return (
                      <div
                        key={camera.id}
                        className="zone-row"
                        data-kubai-trigger
                        onClick={() => onNavigate(`/cameras/${encodeURIComponent(camera.id)}`)}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                          <KubaiIcon
                            name={camera.isVirtualDemo ? 'video' : 'cctv'}
                            size={16}
                            color={camera.isVirtualDemo ? '#00B0C2' : '#499DEE'}
                            trigger="parent"
                          />
                          <div style={{ minWidth: 0 }}>
                            <div
                              style={{
                                fontWeight: 600,
                                color: 'var(--ink-primary)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {camera.name}
                            </div>
                            <div className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                              {camera.id}
                            </div>
                          </div>
                        </div>

                        <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                          {PROTOCOL_LABELS[camera.protocol] ?? camera.protocol}
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span
                            className="status-pill tnum"
                            style={{
                              background: !isEnabled
                                ? 'var(--bg-subtle)'
                                : healthy
                                  ? 'var(--sem-green-tint)'
                                  : 'var(--sem-amber-tint)',
                              color: !isEnabled
                                ? 'var(--ink-muted)'
                                : healthy
                                  ? 'var(--sem-green-ink)'
                                  : 'var(--sem-amber-ink)',
                            }}
                          >
                            <i className="dot" />
                            {!isEnabled
                              ? '已关闭'
                              : localLive
                                ? `LIVE ${webcamFps}fps`
                                : isStreaming
                                  ? `${runtime.fps.toFixed(0)}fps`
                                  : `${runtime.health.label} ${Math.round(runtime.health.score)}`}
                          </span>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', overflow: 'hidden' }}>
                          {boundServices.slice(0, 5).map((s) => {
                            const theme = getCapabilityTheme(s.serviceId);
                            return (
                              <span
                                key={s.serviceId}
                                className="cap-chip"
                                title={`${s.modelName} (:${s.port})`}
                                style={{ background: theme.tint, color: theme.ink }}
                              >
                                {s.name}
                              </span>
                            );
                          })}
                          {boundServices.length > 5 && (
                            <span className="v-eyebrow tnum">+{boundServices.length - 5} 项</span>
                          )}
                        </div>

                        <div
                          style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 5 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="v-btn v-btn-xs"
                            disabled={togglingCamId === camera.id}
                            onClick={() => handleToggleCameraEnabled(item)}
                            title={isEnabled ? '关闭该摄像头采集' : '开启该摄像头采集'}
                          >
                            {isEnabled ? '关闭' : '开启'}
                          </button>
                          <button
                            type="button"
                            className="v-btn v-btn-xs"
                            onClick={(e) =>
                              setPopoverState({
                                cam: item,
                                rect: e.currentTarget.getBoundingClientRect(),
                              })
                            }
                          >
                            绑定 ▾
                          </button>
                          <button
                            type="button"
                            className="v-btn-seal v-btn-xs"
                            onClick={() => onNavigate(`/cameras/${encodeURIComponent(camera.id)}`)}
                          >
                            工作台 →
                          </button>
                          {camera.id !== 'CAM-DEMO-01' && (
                            <button
                              type="button"
                              className="v-btn-ghost v-btn-xs"
                              style={{ color: 'var(--sem-red-ink)' }}
                              title="删除该摄像头点位"
                              onClick={() => handleDeleteCamera(camera.id, camera.name)}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            );
          })}
        </div>
      )}

      {/* View 2: High-Density DataTable View */}
      {viewMode === 'table' && (
        <section className="v-panel" style={{ overflow: 'hidden' }}>
          <div style={{ overflowX: 'auto' }}>
            <table className="v-table">
              <thead>
                <tr>
                  <SortableTh sortKey="camera" sort={camSort} onToggle={toggleCamSort} style={{ width: 190 }}>
                    摄像头点位
                  </SortableTh>
                  <SortableTh sortKey="zone" sort={camSort} onToggle={toggleCamSort} style={{ width: 120 }}>
                    所属区域
                  </SortableTh>
                  <SortableTh sortKey="protocol" sort={camSort} onToggle={toggleCamSort} style={{ width: 220 }}>
                    协议与流地址
                  </SortableTh>
                  <SortableTh sortKey="health" sort={camSort} onToggle={toggleCamSort} style={{ width: 124 }}>
                    状态与镜头健康
                  </SortableTh>
                  <SortableTh sortKey="services" sort={camSort} onToggle={toggleCamSort}>
                    已绑定功能与模型端口
                  </SortableTh>
                  <th style={{ width: 170, textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {sortedTableCameras.map((item) => {
                  const { camera, runtime, boundServices } = item;
                  const isEnabled = camera.enabled !== false;
                  const isLocalCam = camera.protocol === 'browser_webrtc' || camera.protocol === 'usb_uvc';
                  const localLive = isEnabled && isLocalCam && Boolean(webcamStream) && webcamStatus === 'active';
                  const healthy = isEnabled && (runtime.health.status === 'normal' || localLive);
                  return (
                    <tr
                      key={camera.id}
                      className="is-clickable"
                      data-kubai-trigger
                      onClick={() => onNavigate(`/cameras/${encodeURIComponent(camera.id)}`)}
                    >
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                          <KubaiIcon
                            name={camera.isVirtualDemo ? 'video' : 'cctv'}
                            size={15}
                            color={camera.isVirtualDemo ? '#00B0C2' : '#499DEE'}
                            trigger="parent"
                          />
                          <div>
                            <div style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>{camera.name}</div>
                            <div className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                              {camera.id}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>{camera.zone}</td>
                      <td>
                        <div style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--ink-secondary)' }}>
                          {PROTOCOL_LABELS[camera.protocol] ?? camera.protocol}
                        </div>
                        <div
                          className="tnum"
                          style={{
                            fontSize: 11,
                            color: 'var(--ink-muted)',
                            maxWidth: 210,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={camera.mainUri}
                        >
                          {camera.mainUri}
                        </div>
                      </td>
                      <td>
                        <span
                          className="status-pill tnum"
                          style={{
                            background: !isEnabled
                              ? 'var(--bg-subtle)'
                              : healthy
                                ? 'var(--sem-green-tint)'
                                : 'var(--sem-amber-tint)',
                            color: !isEnabled
                              ? 'var(--ink-muted)'
                              : healthy
                                ? 'var(--sem-green-ink)'
                                : 'var(--sem-amber-ink)',
                          }}
                        >
                          <i className="dot" />
                          {!isEnabled ? '已关闭' : localLive ? `LIVE ${webcamFps}fps` : `${runtime.health.label} ${Math.round(runtime.health.score)}`}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', padding: '4px 0' }}>
                          {boundServices.map((s) => {
                            const theme = getCapabilityTheme(s.serviceId);
                            return (
                              <span
                                key={s.serviceId}
                                className="cap-chip"
                                title={`${s.modelName} · 端口 :${s.port}`}
                                style={{ background: theme.tint, color: theme.ink }}
                              >
                                {s.name}
                                <span className="tnum" style={{ opacity: 0.72 }}>:{s.port}</span>
                              </span>
                            );
                          })}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <button
                            type="button"
                            className="v-btn v-btn-xs"
                            disabled={togglingCamId === camera.id}
                            onClick={() => handleToggleCameraEnabled(item)}
                          >
                            {isEnabled ? '关闭' : '开启'}
                          </button>
                          <button
                            type="button"
                            className="v-btn v-btn-xs"
                            onClick={(e) =>
                              setPopoverState({
                                cam: item,
                                rect: e.currentTarget.getBoundingClientRect(),
                              })
                            }
                          >
                            编辑绑定 ▾
                          </button>
                          <button
                            type="button"
                            className="v-btn-seal v-btn-xs"
                            onClick={() => onNavigate(`/cameras/${encodeURIComponent(camera.id)}`)}
                          >
                            详情 →
                          </button>
                          {camera.id !== 'CAM-DEMO-01' && (
                            <button
                              type="button"
                              className="v-btn-ghost v-btn-xs"
                              style={{ color: 'var(--sem-red-ink)' }}
                              title="删除该点位"
                              onClick={() => handleDeleteCamera(camera.id, camera.name)}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* View 3: Multi-Live Video Grid View (2 / 3 / 4 columns) */}
      {viewMode === 'grid' && (
        <div className={`live-grid cols-${gridCols}`}>
          {filtered.map((item) => (
            <LiveTilePreview
              key={item.camera.id}
              item={item}
              webcamStream={webcamStream}
              webcamStatus={webcamStatus}
              webcamFps={webcamFps}
              onToggleEnabled={() => void handleToggleCameraEnabled(item)}
              onDelete={
                item.camera.id !== 'CAM-DEMO-01'
                  ? () => void handleDeleteCamera(item.camera.id, item.camera.name)
                  : undefined
              }
              onRetryWebcam={() => {
                void ensureStarted(item.camera.id, { userInitiated: true }).then((ok) => {
                  if (ok) onToast('success', `已开启本机摄像头：${item.camera.name}`);
                  else onToast('warn', '未能打开本机摄像头，请检查浏览器权限');
                });
              }}
              onOpen={() => onNavigate(`/cameras/${encodeURIComponent(item.camera.id)}`)}
            />
          ))}
        </div>
      )}

      {/* Inline Binding Popover */}
      {popoverState && latestPopoverCam && (
        <BindingPopover
          title={`绑定模型至 ${latestPopoverCam.camera.name}`}
          subtitle={`${latestPopoverCam.camera.id} · 实时热生效`}
          anchorRect={popoverState.rect}
          onClose={() => setPopoverState(null)}
          saving={savingBind}
          items={(topology?.services ?? []).map((svc) => ({
            id: svc.serviceId,
            label: svc.name,
            meta: `${svc.model.name} · :${svc.process.port}`,
            checked: latestPopoverCam.boundServices.some((b) => b.serviceId === svc.serviceId),
            icon: svc.serviceId,
            online: svc.process.online,
          }))}
          onToggle={(serviceId, nextChecked) =>
            handleToggleServiceForCam(latestPopoverCam.camera.id, serviceId, nextChecked)
          }
        />
      )}

      {/* Inline Add Camera Slide-Over Drawer */}
      {drawerOpen && (
        <div
          className="drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <form className="drawer-sheet" onSubmit={handleCreateCamera}>
            <div className="v-panel-head">
              <h2 className="v-panel-title">
                <KubaiIcon name="cctv" size={16} color="#00B0C2" trigger="none" />
                接入新摄像头点位
              </h2>
              <button
                type="button"
                className="v-btn-ghost v-btn-xs"
                onClick={() => setDrawerOpen(false)}
              >
                关闭
              </button>
            </div>

            <div
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="v-eyebrow">点位名称（必填）</span>
                <input
                  className="v-input"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="例如：江汉路步行街东口"
                  required
                />
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span className="v-eyebrow">点位编号（留空自动生成）</span>
                  <input
                    className="v-input"
                    value={form.id}
                    onChange={(e) => setForm({ ...form, id: e.target.value })}
                    placeholder="如 C07"
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span className="v-eyebrow">所属区域</span>
                  <input
                    className="v-input"
                    value={form.zone}
                    onChange={(e) => setForm({ ...form, zone: e.target.value })}
                    placeholder="黎黄陂路北段"
                  />
                </label>
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="v-eyebrow">接入协议</span>
                <select
                  className="v-select"
                  value={form.protocol}
                  onChange={(e) => handleProtocolChange(e.target.value)}
                >
                  <option value="rtsp">RTSP 主码流</option>
                  <option value="onvif_rtsp">ONVIF / RTSP</option>
                  <option value="http_mjpeg">HTTP MJPEG</option>
                  <option value="browser_webrtc">本机浏览器 WebRTC 摄像头</option>
                  <option value="usb_uvc">USB 采集卡</option>
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="v-eyebrow">主码流地址 / 设备标识</span>
                <input
                  className="v-input"
                  value={form.mainUri}
                  onChange={(e) => setForm({ ...form, mainUri: e.target.value })}
                  placeholder="rtsp://192.168.1.60:554/Streaming/Channels/101"
                />
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span className="v-eyebrow">经度 (GCJ-02)</span>
                  <input
                    className="v-input tnum"
                    value={form.lng}
                    onChange={(e) => setForm({ ...form, lng: e.target.value })}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span className="v-eyebrow">纬度 (GCJ-02)</span>
                  <input
                    className="v-input tnum"
                    value={form.lat}
                    onChange={(e) => setForm({ ...form, lat: e.target.value })}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span className="v-eyebrow">镜头朝向 (°)</span>
                  <input
                    className="v-input tnum"
                    value={form.azimuthDeg}
                    onChange={(e) => setForm({ ...form, azimuthDeg: e.target.value })}
                  />
                </label>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                <span className="v-eyebrow">初始绑定视觉功能（可随时调整）</span>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  {CAPABILITY_ORDER.map((sid) => {
                    const theme = getCapabilityTheme(sid);
                    const checked = form.serviceIds.includes(sid);
                    return (
                      <button
                        key={sid}
                        type="button"
                        className="v-btn v-btn-xs"
                        style={{
                          justifyContent: 'flex-start',
                          background: checked ? theme.tint : 'var(--bg-panel)',
                          borderColor: checked ? theme.solid : 'var(--border-control)',
                          color: checked ? theme.ink : 'var(--ink-secondary)',
                        }}
                        onClick={() =>
                          setForm((prev) => ({
                            ...prev,
                            serviceIds: checked
                              ? prev.serviceIds.filter((x) => x !== sid)
                              : [...prev.serviceIds, sid],
                          }))
                        }
                      >
                        <KubaiIcon name={theme.icon} size={13} color={theme.solid} trigger="none" />
                        <span>{theme.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div
              style={{
                padding: '10px 14px',
                borderTop: '1px solid var(--border-hairline)',
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 8,
              }}
            >
              <button
                type="button"
                className="v-btn"
                onClick={() => setDrawerOpen(false)}
              >
                取消
              </button>
              <button type="submit" className="v-btn-seal" disabled={creating}>
                {creating ? '接入中...' : '确认接入点位 →'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
