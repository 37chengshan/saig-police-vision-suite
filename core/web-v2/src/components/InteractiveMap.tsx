import * as React from 'react';
import { api } from '../api/client';
import { useTheme } from '../state/theme';
import { KubaiIcon } from './KubaiIcon';
import { getCapabilityTheme, type AlertRecord, type CameraRecord } from '../types';

declare global {
  interface Window {
    _AMapSecurityConfig?: { serviceHost?: string; securityJsCode?: string };
    AMap?: any;
  }
}

export interface InteractiveMapProps {
  cameras: CameraRecord[];
  alerts: AlertRecord[];
  selectedCameraId: string | null;
  selectedAlertId: string | null;
  onSelectCamera: (cameraId: string | null) => void;
}

// Jiang'an District bounding box around Lihuangpi Rd & Bagong House
const GEO_BOUNDS = {
  minLng: 114.3016,
  maxLng: 114.3072,
  minLat: 30.5872,
  maxLat: 30.5920,
};

const VIEW_W = 800;
const VIEW_H = 440;

function project(lng: number, lat: number): [number, number] {
  const nx = (lng - GEO_BOUNDS.minLng) / (GEO_BOUNDS.maxLng - GEO_BOUNDS.minLng);
  const ny = 1 - (lat - GEO_BOUNDS.minLat) / (GEO_BOUNDS.maxLat - GEO_BOUNDS.minLat);
  return [80 + nx * (VIEW_W - 160), 44 + ny * (VIEW_H - 88)];
}

function fovSectorPath(cx: number, cy: number, azimuthDeg: number, fovDeg: number, radius: number): string {
  // azimuth 0 = North (-90 deg in SVG), clockwise
  const a1 = ((azimuthDeg - fovDeg / 2 - 90) * Math.PI) / 180;
  const a2 = ((azimuthDeg + fovDeg / 2 - 90) * Math.PI) / 180;
  const x1 = cx + radius * Math.cos(a1);
  const y1 = cy + radius * Math.sin(a1);
  const x2 = cx + radius * Math.cos(a2);
  const y2 = cy + radius * Math.sin(a2);
  const largeArc = fovDeg > 180 ? 1 : 0;
  return `M ${cx.toFixed(1)} ${cy.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${radius} ${radius} 0 ${largeArc} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z`;
}

// Road polylines in GCJ-02 coordinates for offline interactive GIS rendering
const ROADS: Array<{ name: string; width: number; pts: Array<[number, number]>; labelIdx: number }> = [
  {
    name: '黎黄陂路历史街区',
    width: 7,
    pts: [
      [114.3025, 30.5912],
      [114.3033, 30.5904],
      [114.3041, 30.5897],
      [114.3050, 30.5890],
      [114.3059, 30.5883],
    ],
    labelIdx: 2,
  },
  {
    name: '沿江大道',
    width: 9,
    pts: [
      [114.3036, 30.5873],
      [114.3050, 30.5879],
      [114.3062, 30.5885],
      [114.3071, 30.5894],
    ],
    labelIdx: 1,
  },
  {
    name: '鄱阳街',
    width: 6,
    pts: [
      [114.3018, 30.5884],
      [114.3029, 30.5891],
      [114.3043, 30.5898],
      [114.3056, 30.5907],
    ],
    labelIdx: 1,
  },
  {
    name: '兰陵路',
    width: 6,
    pts: [
      [114.3038, 30.5918],
      [114.3046, 30.5910],
      [114.3054, 30.5901],
      [114.3063, 30.5891],
    ],
    labelIdx: 1,
  },
  {
    name: '胜利街',
    width: 5.5,
    pts: [
      [114.3022, 30.5898],
      [114.3034, 30.5906],
      [114.3048, 30.5915],
    ],
    labelIdx: 1,
  },
];

const BLOCKS: Array<Array<[number, number]>> = [
  [
    [114.3027, 30.5902],
    [114.3036, 30.5902],
    [114.3036, 30.5896],
    [114.3027, 30.5896],
  ],
  [
    [114.3042, 30.5904],
    [114.3050, 30.5904],
    [114.3050, 30.5898],
    [114.3042, 30.5898],
  ],
  [
    [114.3046, 30.5893],
    [114.3054, 30.5893],
    [114.3054, 30.5887],
    [114.3046, 30.5887],
  ],
  [
    [114.3022, 30.5892],
    [114.3031, 30.5892],
    [114.3031, 30.5885],
    [114.3022, 30.5885],
  ],
  [
    [114.3036, 30.5888],
    [114.3044, 30.5888],
    [114.3044, 30.5882],
    [114.3036, 30.5882],
  ],
];

export function InteractiveMap({
  cameras,
  alerts,
  selectedCameraId,
  selectedAlertId,
  onSelectCamera,
}: InteractiveMapProps) {
  const { resolvedTheme } = useTheme();
  const [mode, setMode] = React.useState<'checking' | 'amap' | 'vector'>('checking');
  const [showFov, setShowFov] = React.useState(true);
  const [zoom, setZoom] = React.useState(1.08);
  const [pan, setPan] = React.useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = React.useState(false);
  const dragStartRef = React.useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const amapContainerRef = React.useRef<HTMLDivElement | null>(null);
  const amapInstanceRef = React.useRef<any>(null);
  const amapOverlaysRef = React.useRef<any[]>([]);

  // Active alerts grouped by camera
  const pendingByCam = React.useMemo(() => {
    const map = new Map<string, AlertRecord[]>();
    for (const a of alerts) {
      if (a.state === 'pending' || a.state === 'confirmed') {
        const list = map.get(a.cameraId) ?? [];
        list.push(a);
        map.set(a.cameraId, list);
      }
    }
    return map;
  }, [alerts]);

  const focusedCamera = React.useMemo(() => {
    if (selectedAlertId) {
      const a = alerts.find((x) => x.eventId === selectedAlertId);
      if (a) {
        const cam = cameras.find((c) => c.id === a.cameraId);
        if (cam) return cam;
      }
    }
    if (selectedCameraId) {
      return cameras.find((c) => c.id === selectedCameraId) ?? null;
    }
    return null;
  }, [selectedAlertId, selectedCameraId, alerts, cameras]);

  // Step 1: Probe /api/map-config for AMap JS API 2.0; fallback gracefully to interactive vector GIS
  React.useEffect(() => {
    let cancelled = false;
    api.mapConfig().then((cfg) => {
      if (cancelled) return;
      if (!cfg.enabled || !cfg.jsKey) {
        setMode('vector');
        return;
      }
      window._AMapSecurityConfig = { serviceHost: cfg.serviceHost || '/_AMapService' };
      const initAmap = () => {
        if (cancelled || !amapContainerRef.current || !window.AMap) {
          if (!cancelled) setMode('vector');
          return;
        }
        try {
          const map = new window.AMap.Map(amapContainerRef.current, {
            zoom: 16.5,
            center: [114.3042, 30.5895],
            mapStyle:
              document.documentElement.dataset.theme === 'dark'
                ? 'amap://styles/dark'
                : 'amap://styles/whitesmoke',
            dragEnable: true,
            zoomEnable: true,
          });
          amapInstanceRef.current = map;
          setMode('amap');
        } catch {
          setMode('vector');
        }
      };

      if (window.AMap) {
        initAmap();
        return;
      }
      const script = document.createElement('script');
      script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(cfg.jsKey)}`;
      script.async = true;
      const timer = setTimeout(() => {
        if (!cancelled && !window.AMap) setMode('vector');
      }, 2400);
      script.onload = () => {
        clearTimeout(timer);
        initAmap();
      };
      script.onerror = () => {
        clearTimeout(timer);
        if (!cancelled) setMode('vector');
      };
      document.head.appendChild(script);
    });
    return () => {
      cancelled = true;
      if (amapInstanceRef.current) {
        try {
          amapInstanceRef.current.destroy();
        } catch {
          // ignore
        }
        amapInstanceRef.current = null;
      }
    };
  }, []);

  // Sync AMap visual style when theme changes
  React.useEffect(() => {
    if (mode !== 'amap' || !amapInstanceRef.current) return;
    try {
      amapInstanceRef.current.setMapStyle(
        resolvedTheme === 'dark' ? 'amap://styles/dark' : 'amap://styles/whitesmoke',
      );
    } catch {
      // ignore
    }
  }, [mode, resolvedTheme]);

  // Sync markers to AMap when in AMap mode
  React.useEffect(() => {
    if (mode !== 'amap' || !amapInstanceRef.current || !window.AMap) return;
    const map = amapInstanceRef.current;
    if (amapOverlaysRef.current.length) {
      map.remove(amapOverlaysRef.current);
      amapOverlaysRef.current = [];
    }
    const created: any[] = [];
    for (const cam of cameras) {
      const camAlerts = pendingByCam.get(cam.id) ?? [];
      const hasAlert = camAlerts.length > 0;
      const color = hasAlert ? '#E36F76' : cam.isVirtualDemo ? '#00B0C2' : '#39B26F';
      const el = document.createElement('div');
      el.style.cssText = `
        width: 14px; height: 14px; border-radius: 50%;
        background: ${color}; border: 2px solid #fff;
        box-shadow: 0 2px 6px rgba(0,0,0,0.28); cursor: pointer;
      `;
      el.title = `${cam.name} (${cam.zone})`;
      const marker = new window.AMap.Marker({
        position: [cam.lng, cam.lat],
        content: el,
        offset: new window.AMap.Pixel(-7, -7),
      });
      marker.on('click', () => onSelectCamera(selectedCameraId === cam.id ? null : cam.id));
      created.push(marker);
    }
    if (created.length) map.add(created);
    amapOverlaysRef.current = created;
  }, [mode, cameras, pendingByCam, selectedCameraId, onSelectCamera]);

  // Smooth flyTo when focusedCamera changes
  React.useEffect(() => {
    if (!focusedCamera) return;
    if (mode === 'amap' && amapInstanceRef.current) {
      amapInstanceRef.current.setZoomAndCenter(17.5, [focusedCamera.lng, focusedCamera.lat], false, 360);
      return;
    }
    const [px, py] = project(focusedCamera.lng, focusedCamera.lat);
    const targetZoom = Math.max(zoom, 1.12);
    setZoom(targetZoom);
    setPan({
      x: (VIEW_W / 2 - px) * targetZoom * 0.55,
      y: (VIEW_H / 2 - py) * targetZoom * 0.55,
    });
  }, [focusedCamera?.id, selectedAlertId]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.14 : 0.88;
    setZoom((z) => Math.max(0.75, Math.min(3.2, Number((z * factor).toFixed(3)))));
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-map-pin]')) return;
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    setPan({ x: dragStartRef.current.panX + dx, y: dragStartRef.current.panY + dy });
  };

  const handlePointerUp = () => {
    setDragging(false);
    dragStartRef.current = null;
  };

  const handleReset = () => {
    if (mode === 'amap' && amapInstanceRef.current) {
      amapInstanceRef.current.setZoomAndCenter(16.5, [114.3042, 30.5895], false, 300);
    } else {
      setZoom(1.08);
      setPan({ x: 0, y: 0 });
    }
    onSelectCamera(null);
  };

  const handleZoomStep = (delta: number) => {
    if (mode === 'amap' && amapInstanceRef.current) {
      amapInstanceRef.current.setZoom(amapInstanceRef.current.getZoom() + delta);
    } else {
      setZoom((z) => Math.max(0.75, Math.min(3.2, Number((z + delta * 0.25).toFixed(2)))));
    }
  };

  return (
    <div style={{ position: 'relative', flex: 1, minHeight: 0, overflow: 'hidden', background: 'var(--map-bg)' }}>
      {/* AMap mount container (shown only when AMap JS API is active) */}
      <div
        ref={amapContainerRef}
        style={{
          position: 'absolute',
          inset: 0,
          display: mode === 'amap' ? 'block' : 'none',
        }}
      />

      {/* Interactive Vector GIS Fallback (full drag pan + wheel zoom + flyTo + FOV cones + pulses) */}
      {mode !== 'amap' && (
        <div
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{
            position: 'absolute',
            inset: 0,
            cursor: dragging ? 'grabbing' : 'grab',
            userSelect: 'none',
            touchAction: 'none',
          }}
        >
          <svg
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            width="100%"
            height="100%"
            preserveAspectRatio="xMidYMid slice"
            style={{ display: 'block' }}
          >
            <defs>
              <pattern id="gis-grid" width="36" height="36" patternUnits="userSpaceOnUse">
                <path d="M 36 0 L 0 0 0 36" fill="none" stroke="var(--map-grid)" strokeWidth="0.7" />
              </pattern>
              <linearGradient id="river-grad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="var(--map-river-0)" />
                <stop offset="100%" stopColor="var(--map-river-1)" />
              </linearGradient>
            </defs>

            <rect width={VIEW_W} height={VIEW_H} fill="var(--map-canvas)" />
            <rect width={VIEW_W} height={VIEW_H} fill="url(#gis-grid)" />

            <g
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) translate(${VIEW_W / 2}px, ${VIEW_H / 2}px) scale(${zoom}) translate(${-VIEW_W / 2}px, ${-VIEW_H / 2}px)`,
                transition: dragging ? 'none' : 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              {/* Yangtze Riverbank southeast corner */}
              <path
                d="M 460 440 L 800 220 L 800 440 Z"
                fill="url(#river-grad)"
                opacity="0.85"
              />
              <text x="695" y="382" fontSize="11" fill="var(--map-river-label)" fontWeight="500" letterSpacing="2">
                长江江滩段
              </text>

              {/* Architectural blocks */}
              {BLOCKS.map((poly, idx) => {
                const pts = poly.map(([lng, lat]) => project(lng, lat).join(',')).join(' ');
                return (
                  <polygon
                    key={idx}
                    points={pts}
                    fill="var(--map-block-fill)"
                    stroke="var(--map-block-stroke)"
                    strokeWidth="1"
                  />
                );
              })}

              {/* Historic landmark plaza circle */}
              {(() => {
                const [bx, by] = project(114.3051, 30.5891);
                return (
                  <g>
                    <circle cx={bx} cy={by} r="22" fill="var(--map-plaza-fill)" stroke="var(--map-plaza-stroke)" strokeWidth="1" />
                    <text x={bx} y={by + 34} textAnchor="middle" fontSize="11" fill="var(--ink-muted)" fontWeight="500">
                      巴公房子广场
                    </text>
                  </g>
                );
              })()}

              {/* Street geometry */}
              {ROADS.map((road) => {
                const pts = road.pts.map(([lng, lat]) => project(lng, lat));
                const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
                const lp = pts[road.labelIdx] ?? pts[0];
                return (
                  <g key={road.name}>
                    <path d={d} fill="none" stroke="var(--map-road-stroke)" strokeWidth={road.width + 2.2} strokeLinecap="round" strokeLinejoin="round" />
                    <path d={d} fill="none" stroke="var(--map-road-fill)" strokeWidth={road.width} strokeLinecap="round" strokeLinejoin="round" />
                    <text
                      x={lp[0]}
                      y={lp[1] - 7}
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight="500"
                      fill="var(--ink-muted)"
                    >
                      {road.name}
                    </text>
                  </g>
                );
              })}

              {/* Camera FOV sectors */}
              {showFov &&
                cameras.map((cam) => {
                  const [cx, cy] = project(cam.lng, cam.lat);
                  const camAlerts = pendingByCam.get(cam.id) ?? [];
                  const isAlerting = camAlerts.length > 0;
                  const isSelected = selectedCameraId === cam.id || focusedCamera?.id === cam.id;
                  const fill = isAlerting
                    ? 'rgba(227, 111, 118, 0.22)'
                    : isSelected
                      ? 'rgba(0, 176, 194, 0.20)'
                      : 'rgba(73, 157, 238, 0.11)';
                  const stroke = isAlerting
                    ? 'rgba(227, 111, 118, 0.45)'
                    : isSelected
                      ? 'rgba(0, 176, 194, 0.5)'
                      : 'rgba(73, 157, 238, 0.25)';
                  return (
                    <path
                      key={`fov-${cam.id}`}
                      d={fovSectorPath(cx, cy, cam.azimuthDeg, cam.fovDeg || 65, 58)}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth="1"
                    />
                  );
                })}

              {/* Camera pins & double-ring pulsing alerts */}
              {cameras.map((cam) => {
                const [cx, cy] = project(cam.lng, cam.lat);
                const camAlerts = pendingByCam.get(cam.id) ?? [];
                const topAlert = camAlerts[0];
                const isAlerting = Boolean(topAlert);
                const isSelected = selectedCameraId === cam.id || focusedCamera?.id === cam.id;
                const accent = isAlerting
                  ? getCapabilityTheme(topAlert.serviceId).solid
                  : cam.isVirtualDemo
                    ? '#00B0C2'
                    : '#39B26F';

                return (
                  <g
                    key={cam.id}
                    data-map-pin="true"
                    style={{ cursor: 'pointer' }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectCamera(selectedCameraId === cam.id ? null : cam.id);
                    }}
                  >
                    {isAlerting && (
                      <>
                        <circle
                          cx={cx}
                          cy={cy}
                          r="12"
                          fill="none"
                          stroke="#E36F76"
                          strokeWidth="1.8"
                          className="map-pulse-circle"
                        />
                        <circle
                          cx={cx}
                          cy={cy}
                          r="12"
                          fill="none"
                          stroke="#E36F76"
                          strokeWidth="1.5"
                          className="map-pulse-circle-delay"
                        />
                      </>
                    )}

                    <circle
                      cx={cx}
                      cy={cy}
                      r={isSelected ? 9 : 7}
                      fill="var(--map-pin-core)"
                      stroke={isSelected ? 'var(--map-pin-selected-ring)' : accent}
                      strokeWidth={isSelected ? 2.2 : 1.6}
                    />
                    <circle cx={cx} cy={cy} r="4" fill={accent} />

                    {/* Compact pin label */}
                    <g transform={`translate(${cx + 11}, ${cy - 10.5})`}>
                      <rect
                        x="0"
                        y="0"
                        width={Math.max(82, cam.name.length * 11 + (isAlerting ? 28 : 16))}
                        height="21"
                        rx="5"
                        fill={isSelected ? 'var(--map-label-selected-bg)' : 'var(--map-label-bg)'}
                        stroke={isAlerting ? 'rgba(227,111,118,0.55)' : 'var(--border-control)'}
                        strokeWidth="1"
                      />
                      <text
                        x="7"
                        y="14.5"
                        fontSize="11"
                        fontWeight="600"
                        fill={isSelected ? 'var(--map-label-selected-ink)' : 'var(--ink-primary)'}
                      >
                        {cam.name}
                      </text>
                      {isAlerting && (
                        <text
                          x={Math.max(82, cam.name.length * 11 + 28) - 8}
                          y="14.5"
                          textAnchor="end"
                          fontSize="11"
                          fontWeight="600"
                          fill={isSelected ? '#FCA5A5' : 'var(--sem-red-ink)'}
                        >
                          {camAlerts.length}
                        </text>
                      )}
                    </g>
                  </g>
                );
              })}
            </g>
          </svg>
        </div>
      )}

      {/* Floating top-left GIS status & filter indicator */}
      <div
        style={{
          position: 'absolute',
          top: 8,
          left: 8,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          pointerEvents: 'none',
        }}
      >
        <span
          style={{
            height: 24,
            padding: '0 8px',
            borderRadius: 6,
            background: 'var(--bg-overlay-glass)',
            border: '1px solid var(--border-hairline)',
            fontSize: 11,
            fontWeight: 500,
            color: 'var(--ink-secondary)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            pointerEvents: 'auto',
          }}
        >
          <KubaiIcon name="map-pin" size={13} color="#499DEE" trigger="none" />
          {mode === 'amap' ? '高德实时矢量地图' : '江岸街区交互矢量地图（离线高可用）'}
        </span>
        {selectedCameraId && (
          <button
            type="button"
            className="v-btn v-btn-xs"
            style={{ pointerEvents: 'auto' }}
            onClick={() => onSelectCamera(null)}
          >
            已筛点位：{cameras.find((c) => c.id === selectedCameraId)?.name ?? selectedCameraId} ×
          </button>
        )}
      </div>

      {/* Bottom-right zoom, FOV toggle, reset controls */}
      <div
        style={{
          position: 'absolute',
          bottom: 8,
          right: 8,
          display: 'flex',
          alignItems: 'center',
          gap: 4,
        }}
      >
        <button
          type="button"
          className="v-btn v-btn-xs"
          onClick={() => setShowFov((v) => !v)}
        >
          {showFov ? '隐藏扇区' : '显示扇区'}
        </button>
        <button type="button" className="v-btn v-btn-xs" onClick={handleReset}>
          复位全街区
        </button>
        <button
          type="button"
          className="v-btn v-btn-xs"
          style={{ width: 26, padding: 0 }}
          onClick={() => handleZoomStep(1)}
          aria-label="放大地图"
        >
          +
        </button>
        <button
          type="button"
          className="v-btn v-btn-xs"
          style={{ width: 26, padding: 0 }}
          onClick={() => handleZoomStep(-1)}
          aria-label="缩小地图"
        >
          −
        </button>
      </div>

      {/* Bottom-left compact legend */}
      <div
        style={{
          position: 'absolute',
          bottom: 8,
          left: 8,
          height: 24,
          padding: '0 8px',
          borderRadius: 6,
          background: 'var(--bg-overlay-glass)',
          border: '1px solid var(--border-hairline)',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 10,
          fontSize: 11,
          color: 'var(--ink-muted)',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <i style={{ width: 7, height: 7, borderRadius: '50%', background: '#E36F76' }} /> 报警脉冲
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <i style={{ width: 7, height: 7, borderRadius: '50%', background: '#39B26F' }} /> 正常巡航
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <i style={{ width: 7, height: 7, borderRadius: '50%', background: '#00B0C2' }} /> 全景演示
        </span>
      </div>
    </div>
  );
}
