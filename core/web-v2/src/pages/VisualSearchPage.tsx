import * as React from 'react';
import { KubaiIcon } from '../components/KubaiIcon';
import { useModelControl } from '../state/modelControl';

interface SearchHit {
  id?: string;
  key?: string;
  score: number;
  barPct?: number;
  tier?: string;
  rank?: number;
  camera?: string;
  stamp?: string;
  note?: string;
  label?: string;
}

const QUICK_PROMPTS = [
  '广场密集人群聚集',
  '穿深色外套骑电动车',
  '路口步行街行人通行',
  '手持长条物品人员',
  '背包与大型包裹携行',
  '夜间街道车辆通行',
];

type SearchLayoutMode = 'grid3' | 'grid4' | 'list';

export interface VisualSearchPageProps {
  onNavigate: (path: string) => void;
  onToast: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}

export function VisualSearchPage({ onNavigate, onToast }: VisualSearchPageProps) {
  const { isModelLoaded, thresholds, updateThreshold } = useModelControl();
  const clipLoaded = isModelLoaded('09');

  const [mode, setMode] = React.useState<'text' | 'image'>('text');
  const [layoutMode, setLayoutMode] = React.useState<SearchLayoutMode>('grid3');
  const [queryText, setQueryText] = React.useState('广场密集人群聚集');
  const [topK, setTopK] = React.useState(9);
  const [loading, setLoading] = React.useState(false);
  const [serviceInfo, setServiceInfo] = React.useState<{
    online: boolean;
    count: number;
    modelName: string;
    weightMb: number;
  }>({ online: true, count: 240, modelName: 'Chinese-CLIP ViT-B/16 (FP16)', weightMb: 359.55 });
  const [results, setResults] = React.useState<SearchHit[]>([]);
  const [latencyMs, setLatencyMs] = React.useState<number | null>(null);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
  const [selectedFile, setSelectedFile] = React.useState<File | null>(null);

  React.useEffect(() => {
    fetch('/m/09/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.ok) {
          setServiceInfo({
            online: true,
            count: Number(d.count ?? 240),
            modelName: String(d.model_name ?? 'Chinese-CLIP ViT-B/16'),
            weightMb: Number(d.weight_mb ?? 359.55),
          });
        } else {
          setServiceInfo((prev) => ({ ...prev, online: false }));
        }
      })
      .catch(() => setServiceInfo((prev) => ({ ...prev, online: false })));
  }, []);

  const runTextSearch = React.useCallback(
    async (textToSearch: string) => {
      if (!clipLoaded) {
        onToast('warn', '#09 语图快搜模型已卸载，请先在左下角「算力与模型」加载');
        return;
      }
      const q = textToSearch.trim();
      if (!q) return;
      setLoading(true);
      try {
        const fd = new FormData();
        fd.append('mode', '09');
        fd.append('text', q);
        fd.append('top_k', String(topK));
        const res = await fetch('/m/09/search', {
          method: 'POST',
          headers: { 'X-Desk': '1' },
          body: fd,
        });
        if (!res.ok) throw new Error(`检索服务返回 ${res.status}`);
        const data = await res.json();
        const hits: SearchHit[] = Array.isArray(data.hits)
          ? data.hits
          : Array.isArray(data.results)
            ? data.results
            : [];
        setResults(hits);
        setLatencyMs(typeof data.ms === 'number' ? data.ms : null);
      } catch (err) {
        onToast('warn', err instanceof Error ? err.message : '语图快搜服务暂不可用');
      } finally {
        setLoading(false);
      }
    },
    [topK, clipLoaded, onToast],
  );

  const runImageSearch = React.useCallback(async () => {
    if (!clipLoaded) {
      onToast('warn', '#09 语图快搜模型已卸载，请先在左下角「算力与模型」加载');
      return;
    }
    if (!selectedFile) {
      onToast('warn', '请先选择一张现场快照或参考图');
      return;
    }
    setLoading(true);
    try {
      const fd = new FormData();
      fd.append('mode', '07');
      fd.append('file', selectedFile);
      fd.append('approved', 'yes');
      fd.append('minimum', String(thresholds.clipMinPct / 100));
      const res = await fetch('/m/09/search', {
        method: 'POST',
        headers: { 'X-Desk': '1' },
        body: fd,
      });
      if (!res.ok) throw new Error(`以图搜快照返回 ${res.status}`);
      const data = await res.json();
      const hits: SearchHit[] = Array.isArray(data.hits)
        ? data.hits
        : Array.isArray(data.results)
          ? data.results
          : [];
      setResults(hits);
      setLatencyMs(typeof data.ms === 'number' ? data.ms : null);
      onToast('success', `以图快搜完成，命中 ${hits.length} 条相似快照`);
    } catch (err) {
      onToast('warn', err instanceof Error ? err.message : '以图搜快照失败');
    } finally {
      setLoading(false);
    }
  }, [selectedFile, clipLoaded, thresholds.clipMinPct, onToast]);

  React.useEffect(() => {
    if (clipLoaded) {
      runTextSearch('广场密集人群聚集');
    }
  }, [clipLoaded, runTextSearch]);

  const filteredResults = React.useMemo(() => {
    return results.filter((hit) => {
      const pct =
        typeof hit.barPct === 'number'
          ? Math.round(hit.barPct)
          : Math.min(99, Math.max(10, Math.round(hit.score > 1 ? hit.score : hit.score * 100)));
      return pct >= thresholds.clipMinPct;
    });
  }, [results, thresholds.clipMinPct]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <section className="v-panel" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <KubaiIcon name="search" size={18} color="#7293F1" trigger="none" />
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink-primary)' }}>
                语图快搜 · 自然语言 & 以图搜快照
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                直连本地离线 {serviceInfo.modelName} ({serviceInfo.weightMb} MB) · 索引库 {serviceInfo.count} 张实拍快照
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div className="v-segmented">
              <button
                type="button"
                className={`v-seg-btn ${mode === 'text' ? 'is-active' : ''}`}
                onClick={() => setMode('text')}
              >
                语义搜画面
              </button>
              <button
                type="button"
                className={`v-seg-btn ${mode === 'image' ? 'is-active' : ''}`}
                onClick={() => setMode('image')}
              >
                以图搜快照
              </button>
            </div>
            <span
              className="status-pill tnum"
              style={{
                background: clipLoaded && serviceInfo.online ? 'var(--sem-green-tint)' : 'var(--sem-amber-tint)',
                color: clipLoaded && serviceInfo.online ? 'var(--sem-green-ink)' : 'var(--sem-amber-ink)',
              }}
            >
              <i className="dot" />
              {!clipLoaded ? '模型已卸载' : serviceInfo.online ? `在线 · ${serviceInfo.count} 条库` : '离线待机'}
            </span>
          </div>
        </div>

        {mode === 'text' ? (
          <>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="v-input"
                style={{ flex: 1, height: 34, fontSize: 13 }}
                value={queryText}
                placeholder="输入中文场景描述，例如：穿深色外套骑电动车、广场人群聚集..."
                onChange={(e) => setQueryText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') runTextSearch(queryText);
                }}
              />
              <button
                type="button"
                className="v-btn-seal"
                disabled={loading || !clipLoaded}
                onClick={() => runTextSearch(queryText)}
              >
                {loading ? '检索中...' : '语义检索 →'}
              </button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>快捷词：</span>
              {QUICK_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  className="v-btn v-btn-xs"
                  disabled={!clipLoaded}
                  onClick={() => {
                    setQueryText(p);
                    runTextSearch(p);
                  }}
                >
                  {p}
                </button>
              ))}
            </div>
          </>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <label className="v-btn" style={{ cursor: 'pointer' }}>
              <KubaiIcon name="camera" size={14} color="#7293F1" trigger="none" />
              上传现场快照 / 物品照片
              <input
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    setSelectedFile(f);
                    setPreviewUrl(URL.createObjectURL(f));
                  }
                }}
              />
            </label>
            {previewUrl && (
              <img
                src={previewUrl}
                alt="待检索快照"
                style={{ width: 52, height: 38, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--border-hairline)' }}
              />
            )}
            <button
              type="button"
              className="v-btn-seal"
              disabled={loading || !selectedFile || !clipLoaded}
              onClick={runImageSearch}
            >
              {loading ? '比对中...' : '以图检索相似快照 →'}
            </button>
            <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
              全过程本地特征向量比对，零外网、零人脸库
            </span>
          </div>
        )}
      </section>

      {/* Results with Adjustable Layout + Live Match Threshold Filter */}
      <section className="v-panel" style={{ padding: '12px 14px' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            marginBottom: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--ink-primary)' }}>
              命中快照结果（{filteredResults.length} / {results.length} 条）
            </span>
            {latencyMs !== null && (
              <span className="status-pill tnum" style={{ background: 'var(--sem-blue-tint)', color: 'var(--sem-blue-ink)' }}>
                CLIP 向量耗时 {latencyMs} ms
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <label className="search-thresh-inline tnum">
              <span>匹配阈值 ≥ {thresholds.clipMinPct}%</span>
              <input
                type="range"
                min={10}
                max={90}
                step={5}
                value={thresholds.clipMinPct}
                onChange={(e) => updateThreshold('clipMinPct', Number(e.target.value))}
              />
            </label>

            <div className="v-segmented" aria-label="调整展示布局">
              <button
                type="button"
                className={`v-seg-btn ${layoutMode === 'grid3' ? 'is-active' : ''}`}
                onClick={() => setLayoutMode('grid3')}
              >
                3列大图
              </button>
              <button
                type="button"
                className={`v-seg-btn ${layoutMode === 'grid4' ? 'is-active' : ''}`}
                onClick={() => setLayoutMode('grid4')}
              >
                4列紧凑
              </button>
              <button
                type="button"
                className={`v-seg-btn ${layoutMode === 'list' ? 'is-active' : ''}`}
                onClick={() => setLayoutMode('list')}
              >
                详单列表
              </button>
            </div>

            <button
              type="button"
              className="v-btn v-btn-xs tnum"
              onClick={() => setTopK((k) => (k === 9 ? 16 : 9))}
            >
              Top {topK}
            </button>
          </div>
        </div>

        <div
          className={
            layoutMode === 'list'
              ? 'search-list-mode'
              : layoutMode === 'grid4'
                ? 'search-grid cols-4'
                : 'search-grid'
          }
        >
          {filteredResults.map((hit, idx) => {
            const imgKey = hit.id || hit.key || '';
            const pct =
              typeof hit.barPct === 'number'
                ? Math.round(hit.barPct)
                : Math.min(99, Math.max(10, Math.round(hit.score > 1 ? hit.score : hit.score * 100)));
            return (
              <article key={`${imgKey}-${idx}`} className={`search-hit-card ${layoutMode === 'list' ? 'is-list-row' : ''}`}>
                <div className="search-hit-media">
                  <img
                    src={`/m/09/image/${encodeURIComponent(imgKey)}`}
                    alt={hit.note || imgKey}
                    loading="lazy"
                  />
                  <span className="search-hit-score tnum">
                    {hit.tier ? `${hit.tier} · ${pct}%` : `相似度 ${pct}%`}
                  </span>
                </div>
                <div className="search-hit-body">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--ink-primary)' }}>
                      {hit.camera || '黎黄陂路点位'}
                    </span>
                    <span className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                      {(hit.stamp || '实拍库').replace('T', ' ')}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {hit.note || hit.label || `#${hit.rank ?? idx + 1} 离线快照索引`}
                    </span>
                    <button
                      type="button"
                      className="v-btn v-btn-xs"
                      onClick={() => onNavigate('/cameras/CAM-DEMO-01')}
                    >
                      点位实况
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
          {!loading && filteredResults.length === 0 && (
            <div style={{ gridColumn: '1 / -1', padding: 32, textAlign: 'center', color: 'var(--ink-muted)' }}>
              {!clipLoaded
                ? '#09 语图快搜模型当前已卸载，请在左下角「算力与模型」重新加载。'
                : '当前匹配阈值下暂无快照，可适当调低右侧匹配阈值滑块或更换描述词。'}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
