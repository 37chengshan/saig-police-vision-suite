import * as React from 'react';
import { KubaiIcon } from '../components/KubaiIcon';
import { useModelControl } from '../state/modelControl';
import type { CameraListItem, TopologyResponse } from '../types';

interface SampleItem {
  id: string;
  file: string;
  label: string;
  tag: string;
}

interface TrackMatch {
  id?: string;
  key?: string;
  score: number;
  camera: string;
  stamp?: string;
  note?: string;
}

interface TrackHistoryItem {
  id: string;
  ts: number;
  label: string;
  source: 'demo' | 'upload';
  rawPreview: string;
  headlessPreview: string;
  headlessApplied: boolean;
  ms: number;
  matches: TrackMatch[];
}

export interface CrossCameraTrackPageProps {
  cameras: CameraListItem[];
  topology?: TopologyResponse | null;
  onNavigate: (path: string) => void;
  onToast: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}

const HISTORY_KEY = 'saig-vms-track-history-v1';

// Real Wuhan Jiang'an Lihuangpi Rd zoom-16 tile grid (bundled public/map-tiles/16/{x}/{y}.png)
const TILE_Z = 16;
const TILE_X_LIST = [53575, 53576, 53577];
const TILE_Y_LIST = [26913, 26914];
const MAP_W = TILE_X_LIST.length * 256; // 768
const MAP_H = TILE_Y_LIST.length * 256; // 512

function lngLatToMosaicPx(lng: number, lat: number): [number, number] {
  const n = Math.pow(2, TILE_Z);
  const tileX = ((lng + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const tileY = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const px = (tileX - TILE_X_LIST[0]) * 256;
  const py = (tileY - TILE_Y_LIST[0]) * 256;
  return [Math.max(40, Math.min(MAP_W - 40, px)), Math.max(32, Math.min(MAP_H - 32, py))];
}

const CAMERA_GEO: Record<string, { lng: number; lat: number; name: string }> = {
  C01: { lng: 114.3029, lat: 30.5912, name: 'C01 北入口广场' },
  C1: { lng: 114.3029, lat: 30.5912, name: 'C01 北入口广场' },
  C02: { lng: 114.3041, lat: 30.5898, name: 'C02 中心商业步行街' },
  C2: { lng: 114.3041, lat: 30.5898, name: 'C02 中心商业步行街' },
  C03: { lng: 114.3054, lat: 30.5889, name: 'C03 巴公房子广场' },
  C3: { lng: 114.3054, lat: 30.5889, name: 'C03 巴公房子广场' },
  C04: { lng: 114.3065, lat: 30.5877, name: 'C04 南出口沿江通道' },
  C4: { lng: 114.3065, lat: 30.5877, name: 'C04 南出口沿江通道' },
  C05: { lng: 114.3022, lat: 30.5885, name: 'C05 鄱阳街西口' },
  C06: { lng: 114.3046, lat: 30.5910, name: 'C06 兰陵路夜市入口' },
};

type TracePhase = 'idle' | 'scanning' | 'extracting' | 'replaying' | 'done';

function loadHistory(): TrackHistoryItem[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.slice(0, 12).map((item: TrackHistoryItem) => ({
      ...item,
      label: String(item.label || '').replace(/#0?(\d+)/g, '样本$1').trim(),
    }));
  } catch {
    return [];
  }
}

export function CrossCameraTrackPage({ cameras, topology, onToast }: CrossCameraTrackPageProps) {
  const { isModelLoaded, thresholds, updateThreshold } = useModelControl();
  const reidLoaded = isModelLoaded('07');
  const svc07FromTopo = React.useMemo(
    () => topology?.services.find((s) => s.serviceId === '07') ?? null,
    [topology],
  );

  const [samples, setSamples] = React.useState<SampleItem[]>([]);
  const [selectedSampleIdx, setSelectedSampleIdx] = React.useState(0);
  const [phase, setPhase] = React.useState<TracePhase>('idle');
  // Store ALL recalled candidates from backend (with low recall floor 0.15) so slider filters live!
  const [allMatches, setAllMatches] = React.useState<TrackMatch[]>([]);
  const [visibleSteps, setVisibleSteps] = React.useState(0);
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [ms, setMs] = React.useState<number | null>(null);
  const [headlessApplied, setHeadlessApplied] = React.useState(false);
  const [rawTargetPreview, setRawTargetPreview] = React.useState<string | null>(null);
  const [headlessPreview, setHeadlessPreview] = React.useState<string | null>(null);
  const [activeLabel, setActiveLabel] = React.useState<string>('');
  const [autoIngestUpload, setAutoIngestUpload] = React.useState(true);
  const [history, setHistory] = React.useState<TrackHistoryItem[]>(() => loadHistory());

  React.useEffect(() => {
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 12)));
    } catch {
      // ignore storage quota
    }
  }, [history]);

  // Fetch sample list ONLY when #07 sub-service is online (avoids 502 on offline standby!)
  React.useEffect(() => {
    if (topology === null) return;
    if (svc07FromTopo && !svc07FromTopo.process.online) return;
    fetch('/m/07/api/samples')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && Array.isArray(d.samples) && d.samples.length > 0) {
          const cleaned = d.samples.map((item: SampleItem) => ({
            ...item,
            label: String(item.label || '').replace(/#0?(\d+)/g, '样本$1').trim(),
          }));
          const sorted = [...cleaned].sort((a: SampleItem, b: SampleItem) =>
            String(b.id).includes('clothing') ? 1 : String(a.id).includes('clothing') ? -1 : 0,
          );
          setSamples(sorted);
        }
      })
      .catch(() => {});
  }, [topology, svc07FromTopo]);

  const fileToThumbDataUrl = (blob: Blob): Promise<string> =>
    new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    });

  const runVisualTrackFlow = React.useCallback(
    async (
      fileBlob: Blob,
      filename: string,
      label: string,
      source: 'demo' | 'upload',
      rawPreviewSrc: string,
    ) => {
      if (!reidLoaded) {
        onToast('warn', '跨镜轨迹模型已卸载，请先在左下角「算力与模型」加载');
        return;
      }
      setActiveLabel(label);
      setRawTargetPreview(rawPreviewSrc);
      setHeadlessPreview(null);
      setAllMatches([]);
      setVisibleSteps(0);
      setIsPlaying(false);
      setPhase('scanning');

      await new Promise((r) => window.setTimeout(r, 400));
      setPhase('extracting');

      try {
        // For uploaded external photos, optionally ingest headless feature into C01 so cross-cam trajectory immediately anchors!
        if (source === 'upload' && autoIngestUpload) {
          const ingFd = new FormData();
          ingFd.append('file', fileBlob, filename);
          ingFd.append('camera', 'C1');
          ingFd.append('stamp', new Date().toISOString().slice(0, 19));
          await fetch('/m/07/api/ingest', {
            method: 'POST',
            headers: { 'X-Desk': '1' },
            body: ingFd,
          }).catch(() => {});
        }

        const fd = new FormData();
        fd.append('file', fileBlob, filename);
        fd.append('autoHeadless', 'yes');
        // #07 backend accepts minimum in [0.35, 1.0]; recall at 0.35 so live slider filters client-side!
        fd.append('minimum', '0.35');
        const res = await fetch('/m/07/search', {
          method: 'POST',
          headers: { 'X-Desk': '1' },
          body: fd,
        });
        if (!res.ok) throw new Error(`跨镜模型返回 HTTP ${res.status}`);
        const data = await res.json();
        const list: TrackMatch[] = Array.isArray(data.hits)
          ? data.hits
          : Array.isArray(data.results)
            ? data.results
            : [];
        const elapsedMs = typeof data.ms === 'number' ? Math.round(data.ms) : 0;
        const stripped = Boolean(data.headlessApplied);
        const hPreview = data.queryPreview
          ? `data:image/jpeg;base64,${data.queryPreview}`
          : rawPreviewSrc;

        setMs(elapsedMs);
        setHeadlessApplied(stripped);
        setHeadlessPreview(hPreview);
        setAllMatches(list);

        // Save to persistent search history below
        const persistedRaw = source === 'upload' ? (await fileToThumbDataUrl(fileBlob)) || rawPreviewSrc : rawPreviewSrc;
        const histEntry: TrackHistoryItem = {
          id: `trk-${Date.now()}`,
          ts: Date.now(),
          label,
          source,
          rawPreview: persistedRaw,
          headlessPreview: hPreview,
          headlessApplied: stripped,
          ms: elapsedMs,
          matches: list.slice(0, 10),
        };
        setHistory((prev) => [histEntry, ...prev].slice(0, 12));

        // Count how many pass current slider threshold
        const passing = list.filter((m) => (m.score > 1 ? m.score / 100 : m.score) >= thresholds.reidMinScore);
        if (passing.length > 0) {
          setPhase('replaying');
          setVisibleSteps(1);
          setIsPlaying(true);
        } else {
          setPhase('done');
          if (list.length > 0) {
            const topPct = Math.round((list[0].score > 1 ? list[0].score : list[0].score * 100));
            onToast(
              'info',
              `已提取特征，库内最高相似 ${topPct}%（当前阈值 ${Math.round(thresholds.reidMinScore * 100)}%），可点右侧按钮一键放宽查看`,
            );
          }
        }
      } catch (err) {
        setPhase('idle');
        onToast('warn', err instanceof Error ? err.message : '跨镜轨迹检索失败');
      }
    },
    [reidLoaded, autoIngestUpload, thresholds.reidMinScore, onToast],
  );

  const handleStartDemo = async (idxOverride?: number) => {
    if (samples.length === 0) {
      onToast('warn', '演示样本尚未加载完成');
      return;
    }
    const idx = idxOverride !== undefined ? idxOverride : selectedSampleIdx;
    const sample = samples[idx % samples.length];
    const url = `/m/07/sample/${encodeURIComponent(sample.file)}`;
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error('拉取演示目标失败');
      const blob = await resp.blob();
      await runVisualTrackFlow(blob, sample.file, `街景演示 · ${sample.label}`, 'demo', url);
    } catch (err) {
      onToast('warn', err instanceof Error ? err.message : '演示启动失败');
    }
  };

  const handleUploadQuery = async (file: File) => {
    const preview = URL.createObjectURL(file);
    await runVisualTrackFlow(file, file.name, `上传图 · ${file.name}`, 'upload', preview);
  };

  const handleRestoreHistory = (item: TrackHistoryItem) => {
    setActiveLabel(item.label);
    setRawTargetPreview(item.rawPreview);
    setHeadlessPreview(item.headlessPreview);
    setHeadlessApplied(item.headlessApplied);
    setMs(item.ms);
    setAllMatches(item.matches);
    setVisibleSteps(1);
    setPhase('replaying');
    setIsPlaying(true);
  };

  // Client-side live filtering against slider (so dragging threshold updates map & timeline INSTANTLY!)
  const filteredMatches = React.useMemo(
    () =>
      allMatches.filter((m) => {
        const norm = m.score > 1 ? m.score / 100 : m.score;
        return norm >= thresholds.reidMinScore;
      }),
    [allMatches, thresholds.reidMinScore],
  );

  const topAvailablePct = React.useMemo(() => {
    if (allMatches.length === 0) return 0;
    const s = allMatches[0].score;
    return Math.round(s > 1 ? s : s * 100);
  }, [allMatches]);

  const orderedNodes = React.useMemo(() => {
    const fallbackOrder = ['C01', 'C02', 'C03', 'C04', 'C05', 'C06'];
    return filteredMatches.slice(0, 6).map((m, idx) => {
      const keyNorm = String(m.camera || '').toUpperCase();
      const geo = CAMERA_GEO[keyNorm] ?? CAMERA_GEO[fallbackOrder[idx % fallbackOrder.length]];
      const dupOffset = idx * 0.00028;
      const [x, y] = lngLatToMosaicPx(
        geo.lng + (idx % 2 === 0 ? dupOffset : -dupOffset * 0.7),
        geo.lat - dupOffset * 0.45,
      );
      const matchedCam = cameras.find(
        (c) => c.camera.id.toUpperCase() === keyNorm || c.camera.id.replace('0', '').toUpperCase() === keyNorm,
      );
      return {
        ...m,
        imgKey: m.id || m.key || `hit-${idx}`,
        step: idx + 1,
        x,
        y,
        camLabel: matchedCam ? `${matchedCam.camera.id} ${matchedCam.camera.name}` : geo.name,
      };
    });
  }, [filteredMatches, cameras]);

  // Adjust visibleSteps smoothly when slider changes
  React.useEffect(() => {
    if (orderedNodes.length === 0) {
      setVisibleSteps(0);
      setIsPlaying(false);
    } else if (visibleSteps === 0 && (phase === 'done' || phase === 'replaying')) {
      setVisibleSteps(orderedNodes.length);
    } else if (visibleSteps > orderedNodes.length) {
      setVisibleSteps(orderedNodes.length);
    }
  }, [orderedNodes.length, visibleSteps, phase]);

  React.useEffect(() => {
    if (!isPlaying || orderedNodes.length === 0) return;
    if (visibleSteps >= orderedNodes.length) {
      setIsPlaying(false);
      setPhase('done');
      return;
    }
    const timer = window.setTimeout(() => {
      setVisibleSteps((n) => Math.min(orderedNodes.length, n + 1));
    }, 820);
    return () => window.clearTimeout(timer);
  }, [isPlaying, visibleSteps, orderedNodes.length]);

  // Auto-seed initial street demo silently on cold open so trajectory & single-line playback controls are immediately ready
  const autoSeededRef = React.useRef(false);
  React.useEffect(() => {
    if (autoSeededRef.current || !reidLoaded || samples.length === 0 || phase !== 'idle') return;
    autoSeededRef.current = true;
    if (history.length > 0) {
      const first = {
        ...history[0],
        label: String(history[0].label || '').replace(/#0?(\d+)/g, '样本$1'),
      };
      setActiveLabel(first.label);
      setRawTargetPreview(first.rawPreview);
      setHeadlessPreview(first.headlessPreview);
      setHeadlessApplied(first.headlessApplied);
      setMs(first.ms);
      setAllMatches(first.matches);
      setVisibleSteps(Math.max(1, Math.min(first.matches.length, 6)));
      setPhase('done');
      setIsPlaying(false);
      return;
    }
    const sample = samples[0];
    const url = `/m/07/sample/${encodeURIComponent(sample.file)}`;
    fetch(url)
      .then((resp) => (resp.ok ? resp.blob() : null))
      .then((blob) => {
        if (blob) {
          void runVisualTrackFlow(blob, sample.file, `街景演示 · ${sample.label}`, 'demo', url);
        }
      })
      .catch(() => {});
  }, [reidLoaded, samples, phase, history, runVisualTrackFlow]);

  // Keyboard Left/Right steps trajectory nodes smoothly
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        orderedNodes.length === 0 ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIsPlaying(false);
        setVisibleSteps((n) => Math.max(1, n - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setIsPlaying(false);
        setVisibleSteps((n) => Math.min(orderedNodes.length, n + 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [orderedNodes.length]);

  const revealedNodes = orderedNodes.slice(0, visibleSteps);
  const revealedPolyline = revealedNodes.map((n) => `${n.x.toFixed(1)},${n.y.toFixed(1)}`).join(' ');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
      {/* Top Visual Pipeline Control Strip */}
      <section className="v-panel" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
            <KubaiIcon name="route" size={18} color="#39B26F" trigger="none" />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink-primary)' }}>
                跨镜轨迹可视化追踪 · 无头脸衣着 ReID
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                手动启动演示或上传任意人物/物品照片，自动裁去头脸脱敏并在真实街区地图逐点还原轨迹
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <label className="search-thresh-inline tnum">
              <span>相似度 ≥ {Math.round(thresholds.reidMinScore * 100)}%</span>
              <input
                type="range"
                min={35}
                max={90}
                step={5}
                value={Math.max(35, Math.round(thresholds.reidMinScore * 100))}
                onChange={(e) => updateThreshold('reidMinScore', Number(e.target.value) / 100)}
              />
            </label>

            <button
              type="button"
              className="v-btn-seal v-btn-xs"
              disabled={!reidLoaded || samples.length === 0}
              onClick={() => handleStartDemo(selectedSampleIdx)}
            >
              ▶ 启动街景演示
            </button>

            <button
              type="button"
              className="v-btn v-btn-xs"
              disabled={!reidLoaded || samples.length === 0}
              onClick={() => {
                const nextIdx = (selectedSampleIdx + 1) % Math.max(1, samples.length);
                setSelectedSampleIdx(nextIdx);
                handleStartDemo(nextIdx);
              }}
            >
              换一组目标
            </button>

            <label className="v-btn v-btn-xs" style={{ cursor: 'pointer' }}>
              上传任意目标图追踪
              <input
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleUploadQuery(f);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>

        {/* Live 3-Stage Recognition Pipeline Indicator */}
        <div className="track-pipeline-steps">
          <div className={`track-step-pill ${phase === 'scanning' ? 'is-running' : phase !== 'idle' ? 'is-done' : ''}`}>
            <span>1</span> 目标扫描框选
          </div>
          <span className="track-step-arrow">→</span>
          <div className={`track-step-pill ${phase === 'extracting' ? 'is-running' : phase === 'replaying' || phase === 'done' ? 'is-done' : ''}`}>
            <span>2</span> 无头脸脱敏 ({headlessApplied ? '已裁头脸' : 'ShuffleNetV2'})
          </div>
          <span className="track-step-arrow">→</span>
          <div className={`track-step-pill ${phase === 'replaying' ? 'is-running' : phase === 'done' ? 'is-done' : ''}`}>
            <span>3</span> 真实地图逐点还原 ({visibleSteps}/{orderedNodes.length})
          </div>

          <label style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--ink-muted)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoIngestUpload}
              onChange={(e) => setAutoIngestUpload(e.target.checked)}
            />
            上传新图同步入库比对
          </label>

          {ms !== null && (
            <span className="status-pill tnum" style={{ background: 'var(--sem-green-tint)', color: 'var(--sem-green-ink)' }}>
              实测 {ms} ms
            </span>
          )}
        </div>
      </section>

      {/* Main Split (responsive, zero right-edge clipping!) */}
      <div className="track-main-grid">
        <section className="v-panel" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
          <div
            className="track-playback-bar"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'nowrap',
              minWidth: 0,
            }}
          >
            <span
              title={`武汉江岸区黎黄陂路 · 真实街区跨镜轨迹${activeLabel ? `（${activeLabel}）` : ''}`}
              style={{
                fontWeight: 600,
                fontSize: 13,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              黎黄陂路跨镜轨迹{activeLabel ? ` · ${activeLabel}` : ''}
            </span>
            <div
              role="group"
              aria-label="跨镜轨迹播放控制"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                flexShrink: 0,
                flexWrap: 'nowrap',
                whiteSpace: 'nowrap',
              }}
            >
              <button
                type="button"
                className="v-btn v-btn-xs"
                style={{ whiteSpace: 'nowrap' }}
                disabled={orderedNodes.length === 0}
                onClick={() => {
                  setVisibleSteps(1);
                  setPhase('replaying');
                  setIsPlaying(true);
                }}
              >
                ↺ 重播
              </button>
              <button
                type="button"
                className="v-btn v-btn-xs"
                aria-label="上一点位"
                title="上一点位 (←)"
                style={{ padding: '0 7px', whiteSpace: 'nowrap' }}
                disabled={orderedNodes.length === 0 || visibleSteps <= 1}
                onClick={() => {
                  setIsPlaying(false);
                  setVisibleSteps((n) => Math.max(1, n - 1));
                }}
              >
                ‹
              </button>
              <button
                type="button"
                className="v-btn v-btn-xs"
                style={{ whiteSpace: 'nowrap' }}
                disabled={orderedNodes.length === 0}
                onClick={() => {
                  if (visibleSteps >= orderedNodes.length) {
                    setVisibleSteps(1);
                    setPhase('replaying');
                    setIsPlaying(true);
                  } else {
                    setIsPlaying((p) => !p);
                  }
                }}
              >
                {isPlaying ? '暂停' : '播放'}
              </button>
              <button
                type="button"
                className="v-btn v-btn-xs"
                aria-label="下一点位"
                title="下一点位 (→)"
                style={{ whiteSpace: 'nowrap' }}
                disabled={visibleSteps >= orderedNodes.length}
                onClick={() => {
                  setIsPlaying(false);
                  setVisibleSteps((n) => Math.min(orderedNodes.length, n + 1));
                }}
              >
                下一点 ›
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '124px minmax(0, 1fr)', gap: 10, alignItems: 'stretch', minWidth: 0 }}>
            <div className="track-extract-col">
              <div className="track-scan-box">
                {rawTargetPreview ? (
                  <img src={rawTargetPreview} alt="识别原图" />
                ) : (
                  <div className="track-scan-empty">点上方启动或上传</div>
                )}
                <div className={`track-scan-rect ${phase === 'scanning' ? 'is-scanning' : ''}`} />
                <span className="track-scan-badge">① 目标锁定</span>
              </div>

              <div className="track-extract-arrow">↓ 脱敏特征提取</div>

              <div className="track-scan-box is-headless">
                {headlessPreview ? (
                  <img src={headlessPreview} alt="无头脸脱敏特征" />
                ) : (
                  <div className="track-scan-empty">{phase === 'extracting' ? '裁切中...' : '待提取'}</div>
                )}
                <span className="track-scan-badge is-green">② 无头脸 ReID</span>
              </div>
            </div>

            <div className="track-map-stage">
              <div className="track-tile-mosaic" aria-hidden="true">
                {TILE_Y_LIST.map((ty) => (
                  <div key={ty} className="track-tile-row">
                    {TILE_X_LIST.map((tx) => (
                      <img
                        key={`${tx}-${ty}`}
                        src={`/map-tiles/${TILE_Z}/${tx}/${ty}.png`}
                        alt=""
                        draggable={false}
                      />
                    ))}
                  </div>
                ))}
              </div>

              <svg className="track-map-svg" viewBox={`0 0 ${MAP_W} ${MAP_H}`} preserveAspectRatio="xMidYMid slice">
                {revealedNodes.length > 1 && (
                  <polyline
                    points={revealedPolyline}
                    fill="none"
                    stroke="#16A34A"
                    strokeWidth="4"
                    strokeDasharray="10 6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}

                {revealedNodes.map((n, idx) => {
                  const isLatest = idx === revealedNodes.length - 1;
                  const lblW = Math.max(106, n.camLabel.length * 10 + 20);
                  return (
                    <g key={n.imgKey} transform={`translate(${n.x}, ${n.y})`}>
                      {isLatest && (
                        <circle
                          r="24"
                          fill="rgba(22, 163, 74, 0.22)"
                          stroke="#16A34A"
                          strokeWidth="1.5"
                          className="map-pulse-circle"
                        />
                      )}
                      <circle r="13" fill={isLatest ? '#15803D' : '#16A34A'} stroke="#FFFFFF" strokeWidth="3" />
                      <text y="4.5" textAnchor="middle" fill="#FFFFFF" fontSize="12" fontWeight="700">
                        {n.step}
                      </text>
                      <g transform={`translate(${n.x > MAP_W - 190 ? -lblW - 14 : 16}, -13)`}>
                        <rect
                          x="0"
                          y="-10"
                          width={lblW}
                          height="24"
                          rx="6"
                          fill="var(--bg-overlay-glass)"
                          stroke={isLatest ? '#16A34A' : 'var(--border-control)'}
                          strokeWidth={isLatest ? '1.6' : '1'}
                        />
                        <text x="9" y="6" fill="#0F172A" fontSize="12" fontWeight="600">
                          {n.camLabel}
                        </text>
                      </g>
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>
        </section>

        {/* Right Timeline (zero 回看 button, smart fallback when threshold is too strict!) */}
        <section className="v-panel" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontWeight: 600, fontSize: 13 }}>逐点识别命中时间轴</span>
            <span className="tnum v-eyebrow">
              已还原 {revealedNodes.length} / {orderedNodes.length} 站
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 352, overflowY: 'auto' }}>
            {revealedNodes.map((n, idx) => {
              const pct = Math.min(99, Math.round(n.score > 1 ? n.score : n.score * 100));
              const isLatest = idx === revealedNodes.length - 1;
              return (
                <div key={n.imgKey} className={`track-node-card ${isLatest ? 'is-latest' : ''}`}>
                  <span className="track-node-step tnum">{n.step}</span>
                  <img
                    src={`/m/07/image/${encodeURIComponent(n.imgKey)}`}
                    alt={n.camLabel}
                    style={{ width: 52, height: 44, objectFit: 'cover', borderRadius: 6, flexShrink: 0 }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--ink-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {n.camLabel}
                    </div>
                    <div className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 2 }}>
                      {(n.stamp || '实时采集').replace('T', ' ')}
                    </div>
                  </div>
                  <span
                    className="status-pill tnum"
                    style={{ background: 'var(--sem-green-tint)', color: 'var(--sem-green-ink)' }}
                  >
                    {pct}%
                  </span>
                </div>
              );
            })}

            {!reidLoaded && (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--ink-muted)', fontSize: 12 }}>
                跨镜轨迹模型当前已卸载，请在左下角「算力与模型」重新加载。
              </div>
            )}

            {reidLoaded && phase === 'idle' && (
              <div style={{ padding: 20, textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                  已就绪，点击上方「▶ 启动街景演示」或上传一张照片开始跨镜轨迹识别。
                </div>
                <button
                  type="button"
                  className="v-btn-seal v-btn-xs"
                  disabled={samples.length === 0}
                  onClick={() => handleStartDemo(selectedSampleIdx)}
                >
                  ▶ 立即启动街景追踪演示
                </button>
              </div>
            )}

            {reidLoaded && phase !== 'idle' && revealedNodes.length === 0 && (
              <div style={{ padding: 20, textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                {phase === 'scanning' || phase === 'extracting' ? (
                  <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>正在扫描目标并提取无头脸 ReID 特征...</span>
                ) : allMatches.length > 0 ? (
                  <>
                    <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                      当前阈值 ≥ {Math.round(thresholds.reidMinScore * 100)}% 下无命中（库内最高实测相似 <strong>{topAvailablePct}%</strong>）。
                    </div>
                    <button
                      type="button"
                      className="v-btn-seal v-btn-xs"
                      onClick={() => {
                        const target = Math.max(0.35, Math.floor((topAvailablePct - 5) / 5) * 0.05);
                        updateThreshold('reidMinScore', target);
                        setVisibleSteps(1);
                        setPhase('replaying');
                        setIsPlaying(true);
                      }}
                    >
                      一键降至 {Math.max(35, Math.floor((topAvailablePct - 5) / 5) * 5)}% 展示 Top 相似候选
                    </button>
                  </>
                ) : (
                  <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>暂未检索到跨镜候选，可勾选「上传新图同步入库比对」后再试。</span>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Persistent Cross-Camera Search History Panel Below */}
      <section className="v-panel" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--ink-primary)' }}>
            跨镜检索历史记录（{history.length} 条 · 点击可一键重放轨迹）
          </span>
          {history.length > 0 && (
            <button
              type="button"
              className="v-btn v-btn-xs"
              onClick={() => setHistory([])}
            >
              清空历史
            </button>
          )}
        </div>

        {history.length > 0 ? (
          <div className="track-history-grid">
            {history.map((item) => {
              const topPct =
                item.matches.length > 0
                  ? Math.round(item.matches[0].score > 1 ? item.matches[0].score : item.matches[0].score * 100)
                  : 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  className="track-history-card"
                  onClick={() => handleRestoreHistory(item)}
                >
                  <img src={item.headlessPreview || item.rawPreview} alt={item.label} />
                  <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                    <div style={{ fontWeight: 600, fontSize: 12, color: 'var(--ink-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.label}
                    </div>
                    <div className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 2 }}>
                      {new Date(item.ts).toLocaleTimeString('zh-CN', { hour12: false })} · 命中 {item.matches.length} 站 · 最高 {topPct}%
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div style={{ padding: '14px 8px', textAlign: 'center', fontSize: 12, color: 'var(--ink-muted)' }}>
            暂无历史检索记录，每次演示或上传追踪都会自动保存在此方便随时复现。
          </div>
        )}
      </section>
    </div>
  );
}
