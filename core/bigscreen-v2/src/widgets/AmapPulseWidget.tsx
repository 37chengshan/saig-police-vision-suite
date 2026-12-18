import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import type { BigScreenSnapshotData, PublicMapNode } from '../api';
import type { BigScreenTheme, MapCustomPin } from '../schema';
import { useWidgetResize } from '../useWidgetResize';
import { KubaiLineIcon } from '../icons/KubaiIcon';

interface Props {
  snapshot: BigScreenSnapshotData;
  theme: BigScreenTheme;
  isEditing: boolean;
  linkedCameraId: string | null;
  propsConfig: Record<string, unknown>;
  onLinkCamera?: (cameraId: string | null) => void;
  onUpdateProps?: (patch: Record<string, unknown>) => void;
}

interface UnifiedPin {
  id: string;
  name: string;
  zone: string;
  lng: number;
  lat: number;
  azimuthDeg: number;
  fovDeg: number;
  status: 'normal' | 'pending' | 'urgent' | 'offline';
  healthLabel: string;
  alertLabel?: string;
  alertCount: number;
  crowdingPct: number;
  locked: boolean;
  isCustom: boolean;
}

type PinOverrideMap = Record<
  string,
  { lng?: number; lat?: number; locked?: boolean; status?: UnifiedPin['status']; zone?: string }
>;

const DEFAULT_CENTER: [number, number] = [30.5896, 114.3042];
const MAP_BOUNDS = L.latLngBounds([30.5810, 114.2910], [30.5985, 114.3180]);

/**
 * Compute geodesic polygon points for a camera's directional FOV sector cone.
 */
function buildFovLatLngs(
  lat: number,
  lng: number,
  azimuthDeg: number,
  fovDeg: number,
  radiusMeters = 75
): L.LatLngExpression[] {
  const pts: L.LatLngExpression[] = [[lat, lng]];
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const metersPerDegLat = 111_320;
  const metersPerDegLng = 111_320 * cosLat;
  const steps = 10;
  const startDeg = azimuthDeg - fovDeg / 2;
  for (let i = 0; i <= steps; i++) {
    const deg = startDeg + (fovDeg * i) / steps;
    const rad = (deg * Math.PI) / 180;
    // 0 deg = North (+lat), 90 deg = East (+lng)
    const dLat = (Math.cos(rad) * radiusMeters) / metersPerDegLat;
    const dLng = (Math.sin(rad) * radiusMeters) / metersPerDegLng;
    pts.push([lat + dLat, lng + dLng]);
  }
  return pts;
}

/**
 * Custom Leaflet Canvas TileLayer that renders bundled real Wuhan Jiang'an street tiles
 * (`./map-tiles/{z}/{x}/{y}.png`) directly onto <canvas> tiles — ZERO <img> elements in DOM,
 * ZERO CSP blocks on :3147, and 100% offline-capable real Chinese street cartography!
 */
class LocalCanvasTileLayer extends L.GridLayer {
  createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const tile = document.createElement('canvas');
    const size = this.getTileSize();
    tile.width = size.x * 2;
    tile.height = size.y * 2;
    tile.style.width = `${size.x}px`;
    tile.style.height = `${size.y}px`;
    const ctx = tile.getContext('2d');

    const url = `./map-tiles/${coords.z}/${coords.x}/${coords.y}.png`;
    fetch(url)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error('missing tile'))))
      .then((blob) => createImageBitmap(blob))
      .then((bmp) => {
        if (ctx) {
          ctx.drawImage(bmp, 0, 0, tile.width, tile.height);
        }
        bmp.close();
        done(undefined, tile);
      })
      .catch(() => {
        if (ctx) {
          ctx.fillStyle = '#F2F4F8';
          ctx.fillRect(0, 0, tile.width, tile.height);
        }
        done(undefined, tile);
      });

    return tile;
  }
}

export const AmapPulseWidget: React.FC<Props> = ({
  snapshot,
  theme,
  isEditing,
  linkedCameraId,
  propsConfig,
  onLinkCamera,
  onUpdateProps,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const mapHostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const overlayLayerRef = useRef<L.LayerGroup | null>(null);
  const { width, height, density } = useWidgetResize(wrapRef);

  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [placeMode, setPlaceMode] = useState(false);

  const showFov = propsConfig.showFovCone !== false;
  const showHeatmap = Boolean(propsConfig.heatmapOverlay);
  const pinsLocked = Boolean(propsConfig.pinsLocked);
  const customPins: MapCustomPin[] = Array.isArray(propsConfig.customPins)
    ? (propsConfig.customPins as MapCustomPin[])
    : [];
  const pinOverrides: PinOverrideMap =
    propsConfig.pinOverrides && typeof propsConfig.pinOverrides === 'object'
      ? (propsConfig.pinOverrides as PinOverrideMap)
      : {};

  // Keep latest callbacks in refs for Leaflet event listeners
  const placeModeRef = useRef(placeMode);
  placeModeRef.current = placeMode;
  const customPinsRef = useRef(customPins);
  customPinsRef.current = customPins;
  const pinOverridesRef = useRef(pinOverrides);
  pinOverridesRef.current = pinOverrides;
  const onUpdatePropsRef = useRef(onUpdateProps);
  onUpdatePropsRef.current = onUpdateProps;
  const onLinkCameraRef = useRef(onLinkCamera);
  onLinkCameraRef.current = onLinkCamera;

  const allPins: UnifiedPin[] = useMemo(() => {
    const base: UnifiedPin[] = snapshot.mapNodes.map((n: PublicMapNode) => {
      const ov = pinOverrides[n.id];
      const derivedStatus: UnifiedPin['status'] =
        n.healthStatus === 'offline'
          ? 'offline'
          : n.activeAlertCount > 0 && n.latestSeverity === 1
            ? 'urgent'
            : n.activeAlertCount > 0 || n.healthStatus !== 'normal'
              ? 'pending'
              : 'normal';
      const status = ov?.status ?? derivedStatus;
      return {
        id: n.id,
        name: n.name,
        zone: ov?.zone ?? n.name,
        lng: ov?.lng ?? n.lng,
        lat: ov?.lat ?? n.lat,
        azimuthDeg: n.azimuthDeg,
        fovDeg: n.fovDeg,
        status,
        healthLabel: n.healthLabel,
        alertLabel: n.latestAlertLabel,
        alertCount: status === 'urgent' || status === 'pending' ? Math.max(1, n.activeAlertCount) : 0,
        crowdingPct: n.crowdingPct,
        locked: Boolean(ov?.locked),
        isCustom: false,
      };
    });

    const added: UnifiedPin[] = customPins.map((cp) => ({
      id: cp.id,
      name: cp.name,
      zone: cp.zone,
      lng: cp.lng,
      lat: cp.lat,
      azimuthDeg: cp.azimuthDeg,
      fovDeg: cp.fovDeg,
      status: cp.status,
      healthLabel:
        cp.status === 'urgent'
          ? '紧急告警'
          : cp.status === 'pending'
            ? '待人工确认'
            : cp.status === 'offline'
              ? '离线点位'
              : '投放正常',
      alertLabel:
        cp.alertLabel ??
        (cp.status === 'urgent' ? '手动标记紧急点' : cp.status === 'pending' ? '手动投放待确认' : undefined),
      alertCount: cp.status === 'urgent' || cp.status === 'pending' ? 1 : 0,
      crowdingPct: 50,
      locked: Boolean(cp.locked),
      isCustom: true,
    }));

    return [...base, ...added];
  }, [snapshot.mapNodes, customPins, pinOverrides]);

  const activeFocusId = selectedPinId ?? linkedCameraId;
  const selectedPin = useMemo(
    () => allPins.find((p) => p.id === selectedPinId) ?? null,
    [allPins, selectedPinId]
  );

  const urgentCount = allPins.filter((p) => p.status === 'urgent').length;
  const pendingCount = allPins.filter((p) => p.status === 'pending').length;
  const normalCount = allPins.filter((p) => p.status === 'normal').length;

  // Initialize Real Leaflet Map once
  useEffect(() => {
    const host = mapHostRef.current;
    if (!host || mapRef.current) return;

    const map = L.map(host, {
      center: DEFAULT_CENTER,
      zoom: 16,
      minZoom: 15,
      maxZoom: 17,
      zoomControl: false,
      attributionControl: false,
      maxBounds: MAP_BOUNDS,
      maxBoundsViscosity: 0.85,
      preferCanvas: true,
    });

    new LocalCanvasTileLayer({ tileSize: 256, updateWhenIdle: false }).addTo(map);
    const overlays = L.layerGroup().addTo(map);

    map.on('click', (ev: L.LeafletMouseEvent) => {
      if (!placeModeRef.current || !onUpdatePropsRef.current) {
        setSelectedPinId(null);
        return;
      }
      const nextIdx = customPinsRef.current.length + 1;
      const newPin: MapCustomPin = {
        id: `PIN-${String(nextIdx).padStart(2, '0')}`,
        name: `手动投放点 ${nextIdx}`,
        zone: `投放点 ${nextIdx}`,
        lng: +ev.latlng.lng.toFixed(5),
        lat: +ev.latlng.lat.toFixed(5),
        azimuthDeg: 140,
        fovDeg: 68,
        status: 'pending',
        alertLabel: '手动投放待确认',
        locked: false,
        isCustom: true,
      };
      onUpdatePropsRef.current({ customPins: [...customPinsRef.current, newPin] });
      setSelectedPinId(newPin.id);
      setPlaceMode(false);
    });

    mapRef.current = map;
    overlayLayerRef.current = overlays;

    return () => {
      map.remove();
      mapRef.current = null;
      overlayLayerRef.current = null;
    };
  }, []);

  // Lock/unlock map dragging & wheel zoom when pinsLocked toggles
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (pinsLocked) {
      map.dragging.disable();
      map.scrollWheelZoom.disable();
      map.doubleClickZoom.disable();
    } else {
      map.dragging.enable();
      map.scrollWheelZoom.enable();
      map.doubleClickZoom.enable();
    }
  }, [pinsLocked]);

  // Keep Leaflet map crisp during 60fps card resize
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.invalidateSize({ animate: false });
  }, [width, height]);

  // Smoothly pan to linked camera when user clicks a camera in Matrix or Alert Ticker
  useEffect(() => {
    if (!linkedCameraId || !mapRef.current || pinsLocked) return;
    const target = allPins.find((p) => p.id === linkedCameraId);
    if (target) {
      mapRef.current.panTo([target.lat, target.lng], { animate: true, duration: 0.35 });
    }
  }, [linkedCameraId, pinsLocked]);

  const updatePinMeta = (
    pin: UnifiedPin,
    patch: { zone?: string; status?: UnifiedPin['status']; locked?: boolean; lng?: number; lat?: number }
  ) => {
    const cb = onUpdatePropsRef.current;
    if (!cb) return;
    if (pin.isCustom) {
      cb({
        customPins: customPinsRef.current.map((cp) =>
          cp.id === pin.id ? { ...cp, ...patch, name: patch.zone ? patch.zone : cp.name } : cp
        ),
      });
    } else {
      cb({
        pinOverrides: {
          ...pinOverridesRef.current,
          [pin.id]: {
            ...(pinOverridesRef.current[pin.id] ?? {}),
            ...patch,
          },
        },
      });
    }
  };

  // Sync real GPS markers, FOV cones, heatmap circles, and 3-layer OKLCH pulse rings onto Leaflet
  useEffect(() => {
    const group = overlayLayerRef.current;
    if (!group) return;
    group.clearLayers();

    const hexTone = (st: UnifiedPin['status']) => {
      if (st === 'urgent') return '#DC3F54';
      if (st === 'pending') return '#D9822B';
      if (st === 'offline') return '#64748B';
      return '#1EA672';
    };

    for (const pin of allPins) {
      const tone = hexTone(pin.status);
      const isUrgent = pin.status === 'urgent';
      const isPending = pin.status === 'pending';
      const isAlert = isUrgent || isPending;
      const isFocused = activeFocusId === pin.id;

      // Optional density heatmap circle
      if (showHeatmap && pin.crowdingPct >= 70) {
        L.circle([pin.lat, pin.lng], {
          radius: Math.max(48, pin.crowdingPct * 0.9),
          color: pin.crowdingPct >= 85 ? '#DC3F54' : '#D9822B',
          weight: 1,
          dashArray: '4 4',
          fillColor: pin.crowdingPct >= 85 ? '#DC3F54' : '#D9822B',
          fillOpacity: 0.14,
          interactive: false,
        }).addTo(group);
      }

      // Camera directional FOV cone polygon
      if (showFov && pin.status !== 'offline') {
        L.polygon(buildFovLatLngs(pin.lat, pin.lng, pin.azimuthDeg, pin.fovDeg, isFocused ? 95 : 72), {
          color: tone,
          weight: isFocused ? 1.5 : 0.9,
          opacity: isAlert || isFocused ? 0.52 : 0.28,
          fillColor: tone,
          fillOpacity: isUrgent ? 0.22 : isPending ? 0.15 : 0.1,
          interactive: false,
        }).addTo(group);
      }

      const statusTag = isUrgent ? '紧急' : isPending ? '待确认' : pin.status === 'offline' ? '离线' : '';
      const labelHtml = statusTag
        ? `<span class="bs-lm-tag is-${pin.status}">${pin.id} ${pin.zone} · ${statusTag}</span>`
        : `<span class="bs-lm-tag is-normal">${pin.id} ${pin.zone}</span>`;

      const pulseHtml = isAlert
        ? `<span class="bs-lm-pulse p1" style="border-color:${tone}"></span>
           <span class="bs-lm-pulse p2" style="border-color:${tone}"></span>
           <span class="bs-lm-pulse p3" style="border-color:${tone}"></span>`
        : '';

      const icon = L.divIcon({
        className: 'bs-leaflet-pin-wrap',
        iconSize: [18, 18],
        iconAnchor: [9, 9],
        html: `
          <div class="bs-lm-pin ${isFocused ? 'is-focused' : ''} is-${pin.status}">
            ${pulseHtml}
            <span class="bs-lm-core" style="background:${tone}"></span>
            ${isAlert || isFocused || pin.isCustom || density !== 'compact' ? labelHtml : ''}
          </div>
        `,
      });

      const canDrag = isEditing && !pinsLocked && !pin.locked && !placeMode;
      const marker = L.marker([pin.lat, pin.lng], {
        icon,
        draggable: canDrag,
        zIndexOffset: isFocused ? 600 : isUrgent ? 400 : isPending ? 200 : 50,
      }).addTo(group);

      marker.on('click', (ev) => {
        L.DomEvent.stopPropagation(ev);
        setSelectedPinId(pin.id);
        onLinkCameraRef.current?.(pin.id);
      });

      if (canDrag) {
        marker.on('dragend', () => {
          const ll = marker.getLatLng();
          updatePinMeta(pin, {
            lng: +ll.lng.toFixed(5),
            lat: +ll.lat.toFixed(5),
          });
        });
      }
    }
  }, [allPins, activeFocusId, showFov, showHeatmap, isEditing, pinsLocked, placeMode, density]);

  const deleteCustomPin = (pinId: string) => {
    if (!onUpdateProps) return;
    onUpdateProps({ customPins: customPins.filter((cp) => cp.id !== pinId) });
    setSelectedPinId(null);
  };

  return (
    <div
      ref={wrapRef}
      className={`bs-map-root ${placeMode ? 'is-placing' : ''} ${
        theme === 'obsidian-dark' ? 'is-dark-tiles' : 'is-light-tiles'
      }`}
    >
      {/* Real Leaflet Street Map Mount */}
      <div
        ref={mapHostRef}
        className="bs-leaflet-host"
        onMouseDown={(e) => {
          // Allow Leaflet pan/drag without triggering outer grid card drag
          e.stopPropagation();
        }}
      />

      {/* Interactive map pin placement, zoom & position lock bar */}
      <div
        className="bs-map-controls"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        {isEditing && onUpdateProps && (
          <>
            <button
              type="button"
              className={`bs-map-ctrl-btn ${placeMode ? 'is-active' : ''}`}
              disabled={pinsLocked}
              onClick={() => setPlaceMode((v) => !v)}
              title="开启后点击真实地图任意位置手动投放新点位"
            >
              <KubaiLineIcon name="plus" size={13} />
              <span>{placeMode ? '点击地图落点…' : '投放点位'}</span>
            </button>
            <button
              type="button"
              className={`bs-map-ctrl-btn ${pinsLocked ? 'is-active' : ''}`}
              onClick={() => {
                const nextLock = !pinsLocked;
                if (nextLock) setPlaceMode(false);
                onUpdateProps({ pinsLocked: nextLock });
              }}
              title={pinsLocked ? '已锁定地图视角与全部点位，点击解锁' : '锁定地图视角与全部点位防误拖'}
            >
              <KubaiLineIcon name={pinsLocked ? 'lock' : 'lock-open'} size={13} />
              <span>{pinsLocked ? '位置已锁定' : '锁定位置'}</span>
            </button>
          </>
        )}
        <button
          type="button"
          className="bs-map-ctrl-btn"
          disabled={pinsLocked}
          onClick={() => mapRef.current?.zoomIn()}
          title="放大地图"
        >
          +
        </button>
        <button
          type="button"
          className="bs-map-ctrl-btn"
          disabled={pinsLocked}
          onClick={() => mapRef.current?.zoomOut()}
          title="缩小地图"
        >
          -
        </button>
        <button
          type="button"
          className="bs-map-ctrl-btn"
          onClick={() => {
            mapRef.current?.setView(DEFAULT_CENTER, 16, { animate: true });
            onLinkCamera?.(null);
            setSelectedPinId(null);
          }}
          title="复位至武汉江岸黎黄陂路中心"
        >
          复位
        </button>
      </div>

      {/* Clicked pin inline inspector / editor popover */}
      {selectedPin && (
        <div
          className="bs-map-pin-popover"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bs-pin-pop-head">
            <span className="bs-pin-pop-id bs-num">{selectedPin.id}</span>
            <input
              className="bs-pin-pop-input"
              value={selectedPin.zone}
              disabled={!isEditing || !onUpdateProps}
              onChange={(e) => updatePinMeta(selectedPin, { zone: e.target.value })}
              aria-label="点位名称"
            />
            <button
              type="button"
              className="bs-icon-btn bs-icon-ghost"
              onClick={() => {
                setSelectedPinId(null);
                onLinkCamera?.(null);
              }}
              aria-label="关闭点位气泡"
            >
              <KubaiLineIcon name="x" size={13} />
            </button>
          </div>

          <div className="bs-pin-pop-coords bs-num">
            {selectedPin.lng.toFixed(4)}°E, {selectedPin.lat.toFixed(4)}°N · 承载 {selectedPin.crowdingPct}%
          </div>
          {selectedPin.alertLabel && (
            <div className="bs-pin-pop-alert">当前预警：{selectedPin.alertLabel}（纯文字无图）</div>
          )}

          {isEditing && onUpdateProps && (
            <>
              <div className="bs-pin-pop-statuses">
                {(
                  [
                    ['normal', '正常'],
                    ['pending', '待确认'],
                    ['urgent', '紧急异常'],
                    ['offline', '离线'],
                  ] as const
                ).map(([st, label]) => (
                  <button
                    key={st}
                    type="button"
                    className={`bs-opt-chip ${selectedPin.status === st ? 'is-active' : ''}`}
                    onClick={() => updatePinMeta(selectedPin, { status: st })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="bs-pin-pop-actions">
                <button
                  type="button"
                  className={`bs-opt-chip ${selectedPin.locked ? 'is-active' : ''}`}
                  onClick={() => updatePinMeta(selectedPin, { locked: !selectedPin.locked })}
                >
                  <KubaiLineIcon name={selectedPin.locked ? 'lock' : 'lock-open'} size={12} />
                  <span>{selectedPin.locked ? '点位已锁定' : '锁定此点位'}</span>
                </button>
                {selectedPin.isCustom && (
                  <button
                    type="button"
                    className="bs-opt-chip is-danger"
                    onClick={() => deleteCustomPin(selectedPin.id)}
                  >
                    <KubaiLineIcon name="trash" size={12} />
                    <span>移除投放点</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Quiet bottom-left real map legend */}
      {density !== 'compact' && (
        <div className="bs-map-legend">
          <span className="bs-legend-item">
            <i className="bs-dot" style={{ background: 'var(--oklch-crimson)' }} />
            紧急 ({urgentCount})
          </span>
          <span className="bs-legend-item">
            <i className="bs-dot" style={{ background: 'var(--oklch-amber)' }} />
            待确认 ({pendingCount})
          </span>
          <span className="bs-legend-item">
            <i className="bs-dot" style={{ background: 'var(--oklch-green)' }} />
            正常 ({normalCount})
          </span>
          <span className="bs-legend-divider" />
          <span className="bs-legend-note">武汉江岸 · 真实街区实景地图</span>
        </div>
      )}
    </div>
  );
};
