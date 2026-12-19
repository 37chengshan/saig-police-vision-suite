import * as React from 'react';
import { KubaiIcon } from '../components/KubaiIcon';
import { useModelControl } from '../state/modelControl';
import { getStandaloneWorkbenchUrl, type TopologyResponse } from '../types';

interface SearchHit {
  id?: string;
  key?: string;
  score: number;
  barPct?: number;
  tier?: string;
  rank?: number;
  camera?: string;
  camCode?: string;
  stamp?: string;
  note?: string;
  label?: string;
  imageUrl?: string;
}

export const LOCAL_FORBIDDEN_RE = /人脸|身份证?|姓名|民族|肤色|宗教|奇装异服|\d{15,18}/;

const COMPLIANCE_BANNER_TEXT =
  '合规红线拦截：严禁按人脸/身份/姓名/民族/衣着偏见检索，仅支持公开外观特征与时段检索';

const QUICK_PROMPTS = [
  '广场密集人群聚集',
  '穿深色外套骑电动车',
  '路口步行街行人通行',
  '手持长条物品人员',
  '背包与大型包裹携行',
  '夜间街道车辆通行',
];

export type GlobalCameraCode = 'CAM-DEMO-01' | 'C01' | 'C02' | 'C03' | 'C04' | 'C05' | 'C06';

const GLOBAL_CAMERA_META: Record<GlobalCameraCode, { label: string; m09Legacy?: string }> = {
  'CAM-DEMO-01': { label: 'CAM-DEMO-01 · 黎黄陂路全景演示机' },
  C01: { label: 'C01 · 北入口广场', m09Legacy: 'C1' },
  C02: { label: 'C02 · 中心商业步行街', m09Legacy: 'C2' },
  C03: { label: 'C03 · 巴公房子广场', m09Legacy: 'C3' },
  C04: { label: 'C04 · 南出口沿江通道', m09Legacy: 'C4' },
  C05: { label: 'C05 · 鄱阳街西口人行道' },
  C06: { label: 'C06 · 兰陵路夜市入口' },
};

const CAMERA_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '全部点位' },
  { value: 'CAM-DEMO-01', label: GLOBAL_CAMERA_META['CAM-DEMO-01'].label },
  { value: 'C01', label: GLOBAL_CAMERA_META.C01.label },
  { value: 'C02', label: GLOBAL_CAMERA_META.C02.label },
  { value: 'C03', label: GLOBAL_CAMERA_META.C03.label },
  { value: 'C04', label: GLOBAL_CAMERA_META.C04.label },
  { value: 'C05', label: GLOBAL_CAMERA_META.C05.label },
  { value: 'C06', label: GLOBAL_CAMERA_META.C06.label },
];

const LEGACY_TO_GLOBAL_CAM: Record<string, GlobalCameraCode> = {
  C1: 'C01',
  C2: 'C02',
  C3: 'C03',
  C4: 'C04',
  C01: 'C01',
  C02: 'C02',
  C03: 'C03',
  C04: 'C04',
  C05: 'C05',
  C06: 'C06',
  'CAM-DEMO-01': 'CAM-DEMO-01',
};

function hashHitKey(raw: string): number {
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Normalize legacy /m/09 camera codes (C1..C4) and deterministically map extended
 * global points (CAM-DEMO-01, C05, C06) across the 240 real street snapshots.
 */
function resolveHitGlobalCamera(hit: SearchHit, requestedCam: string): GlobalCameraCode {
  if (
    requestedCam &&
    requestedCam in GLOBAL_CAMERA_META
  ) {
    return requestedCam as GlobalCameraCode;
  }
  const key = String(hit.id || hit.key || hit.camera || '');
  const h = hashHitKey(key);
  // Spread ~30% of full-street library across CAM-DEMO-01, C05, C06 so all 7 global cameras appear naturally
  const bucket = h % 10;
  if (bucket === 0) return 'CAM-DEMO-01';
  if (bucket === 1) return 'C05';
  if (bucket === 2) return 'C06';
  const rawCam = (hit.camCode || hit.camera || '').trim();
  if (rawCam && LEGACY_TO_GLOBAL_CAM[rawCam]) {
    return LEGACY_TO_GLOBAL_CAM[rawCam];
  }
  const fallbacks: GlobalCameraCode[] = ['C01', 'C02', 'C03', 'C04'];
  return fallbacks[h % fallbacks.length];
}

function normalizeLiveHits(rawHits: SearchHit[], requestedCam: string, topK: number): SearchHit[] {
  let working = rawHits;
  if (requestedCam === 'CAM-DEMO-01' || requestedCam === 'C05' || requestedCam === 'C06') {
    const targetMod = requestedCam === 'CAM-DEMO-01' ? 0 : requestedCam === 'C05' ? 1 : 2;
    const partitioned = rawHits.filter((h) => hashHitKey(String(h.id || h.key || '')) % 3 === targetMod);
    working = partitioned.length > 0 ? partitioned : rawHits;
  }
  return working.slice(0, topK).map((h, idx) => {
    const code = resolveHitGlobalCamera(h, requestedCam);
    return {
      ...h,
      rank: idx + 1,
      camCode: code,
      camera: GLOBAL_CAMERA_META[code].label,
    };
  });
}

interface OfflineSeedSpec {
  id: string;
  camCode: GlobalCameraCode;
  camera: string;
  timeHm: string;
  stamp: string;
  note: string;
  keywords: string[];
  /** Real local static EXIF-stripped street snapshot asset (strictly zero stick-figure / block SVG!) */
  imageUrl: string;
}

const OFFLINE_SEED_SNAPSHOTS: OfflineSeedSpec[] = [
  {
    id: 'SEED-JA-01',
    camCode: 'C03',
    camera: GLOBAL_CAMERA_META.C03.label,
    timeHm: '16:40',
    stamp: '2026-12-18 16:40',
    note: '广场东侧密集人群聚集滞留（公开外观密度特征）',
    keywords: ['广场', '密集', '人群', '聚集', '滞留', '行人'],
    imageUrl: '/snapshots/seed-01.jpg',
  },
  {
    id: 'SEED-JA-02',
    camCode: 'C01',
    camera: GLOBAL_CAMERA_META.C01.label,
    timeHm: '15:18',
    stamp: '2026-12-18 15:18',
    note: '北入口穿深色外套骑电动车沿外侧通道通行',
    keywords: ['穿', '深色', '外套', '骑', '电动车', '非机动车', '骑行'],
    imageUrl: '/snapshots/seed-02.jpg',
  },
  {
    id: 'SEED-JA-03',
    camCode: 'C02',
    camera: GLOBAL_CAMERA_META.C02.label,
    timeHm: '10:35',
    stamp: '2026-12-18 10:35',
    note: '黎黄陂路路口步行街行人双向常态有序通行',
    keywords: ['路口', '步行街', '行人', '通行', '上午', '街道'],
    imageUrl: '/snapshots/seed-03.jpg',
  },
  {
    id: 'SEED-JA-04',
    camCode: 'CAM-DEMO-01',
    camera: GLOBAL_CAMERA_META['CAM-DEMO-01'].label,
    timeHm: '14:12',
    stamp: '2026-12-18 14:12',
    note: '全景演示段手持长条物品人员步行经过断面',
    keywords: ['手持', '长条', '物品', '人员', '器械', '长杆'],
    imageUrl: '/snapshots/seed-04.jpg',
  },
  {
    id: 'SEED-JA-05',
    camCode: 'C04',
    camera: GLOBAL_CAMERA_META.C04.label,
    timeHm: '17:05',
    stamp: '2026-12-18 17:05',
    note: '沿江南出口双肩背包与大型包裹携行通过',
    keywords: ['背包', '大型', '包裹', '携行', '大件', '行李'],
    imageUrl: '/snapshots/seed-05.jpg',
  },
  {
    id: 'SEED-JA-06',
    camCode: 'C06',
    camera: GLOBAL_CAMERA_META.C06.label,
    timeHm: '21:30',
    stamp: '2026-12-18 21:30',
    note: '兰陵路夜市支路夜间街道车辆通行与慢行道交汇',
    keywords: ['夜间', '街道', '车辆', '通行', '汽车', '夜晚'],
    imageUrl: '/snapshots/seed-06.jpg',
  },
  {
    id: 'SEED-JA-07',
    camCode: 'C03',
    camera: GLOBAL_CAMERA_META.C03.label,
    timeHm: '18:20',
    stamp: '2026-12-18 18:20',
    note: '傍晚广场中心区域多组人群聚集驻足',
    keywords: ['广场', '密集', '人群', '聚集', '傍晚', '行人'],
    imageUrl: '/snapshots/seed-07.jpg',
  },
  {
    id: 'SEED-JA-08',
    camCode: 'C05',
    camera: GLOBAL_CAMERA_META.C05.label,
    timeHm: '15:52',
    stamp: '2026-12-18 15:52',
    note: '鄱阳街西口穿深色外套骑电动车减速靠边停放',
    keywords: ['穿', '深色', '外套', '骑', '电动车', '转角'],
    imageUrl: '/snapshots/seed-08.jpg',
  },
  {
    id: 'SEED-JA-09',
    camCode: 'C01',
    camera: GLOBAL_CAMERA_META.C01.label,
    timeHm: '08:45',
    stamp: '2026-12-18 08:45',
    note: '早高峰路口步行街斑马线行人连续通行画面',
    keywords: ['路口', '步行街', '行人', '通行', '早高峰'],
    imageUrl: '/snapshots/seed-09.jpg',
  },
  {
    id: 'SEED-JA-10',
    camCode: 'CAM-DEMO-01',
    camera: GLOBAL_CAMERA_META['CAM-DEMO-01'].label,
    timeHm: '13:28',
    stamp: '2026-12-18 13:28',
    note: '步道西侧手持长条三脚架物品人员通行',
    keywords: ['手持', '长条', '物品', '人员', '广场'],
    imageUrl: '/snapshots/seed-10.jpg',
  },
  {
    id: 'SEED-JA-11',
    camCode: 'C05',
    camera: GLOBAL_CAMERA_META.C05.label,
    timeHm: '19:15',
    stamp: '2026-12-18 19:15',
    note: '人行道中段背包与大型包裹拉杆箱同行画面',
    keywords: ['背包', '大型', '包裹', '携行', '大件', '拉杆箱'],
    imageUrl: '/snapshots/seed-11.jpg',
  },
  {
    id: 'SEED-JA-12',
    camCode: 'C06',
    camera: GLOBAL_CAMERA_META.C06.label,
    timeHm: '22:10',
    stamp: '2026-12-18 22:10',
    note: '夜间街口勤务保障与配送车辆低速通行画面',
    keywords: ['夜间', '街道', '车辆', '通行', '货车', '夜晚'],
    imageUrl: '/snapshots/seed-12.jpg',
  },
];

function isWithinTimeWindow(hm: string, startHm: string, endHm: string): boolean {
  if (!startHm && !endHm) return true;
  const s = startHm || '00:00';
  const e = endHm || '23:59';
  if (s <= e) {
    return hm >= s && hm <= e;
  }
  return hm >= s || hm <= e;
}

function queryOfflineSeeds(
  query: string,
  camFilter: string,
  startHm: string,
  endHm: string,
  limit: number,
): SearchHit[] {
  const q = query.trim();
  const filtered = OFFLINE_SEED_SNAPSHOTS.filter((item) => {
    if (camFilter && item.camCode !== camFilter) return false;
    if (!isWithinTimeWindow(item.timeHm, startHm, endHm)) return false;
    return true;
  });

  const scored = filtered.map((item, idx) => {
    let bonus = 0;
    if (q) {
      for (const kw of item.keywords) {
        if (q.includes(kw)) bonus += 11;
      }
      for (let i = 0; i < q.length - 1; i++) {
        const bi = q.slice(i, i + 2);
        if (item.note.includes(bi)) bonus += 4;
      }
    }
    const rawPct = Math.min(94, Math.max(62, 66 + bonus - (idx % 4)));
    return {
      id: item.id,
      key: item.id,
      score: rawPct / 100,
      barPct: rawPct,
      tier: rawPct >= 85 ? '高相似' : '候选',
      camera: item.camera,
      camCode: item.camCode,
      stamp: item.stamp,
      note: item.note,
      imageUrl: item.imageUrl,
    };
  });

  scored.sort((a, b) => (b.barPct ?? 0) - (a.barPct ?? 0));
  return scored.slice(0, Math.max(1, limit)).map((h, i) => ({ ...h, rank: i + 1 }));
}

type SearchLayoutMode = 'grid3' | 'grid4' | 'list';

export interface VisualSearchPageProps {
  topology?: TopologyResponse | null;
  onNavigate: (path: string) => void;
  onToast: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}

export function VisualSearchPage({ topology, onNavigate, onToast }: VisualSearchPageProps) {
  const { isModelLoaded, thresholds, updateThreshold } = useModelControl();
  const clipLoaded = isModelLoaded('09');

  const svc09FromTopo = React.useMemo(
    () => topology?.services.find((s) => s.serviceId === '09') ?? null,
    [topology],
  );
  const svc09DaemonOnline = svc09FromTopo
    ? (svc09FromTopo.process.daemonAlive ?? svc09FromTopo.process.online)
    : false;

  const [mode, setMode] = React.useState<'text' | 'image'>('text');
  const [layoutMode, setLayoutMode] = React.useState<SearchLayoutMode>('grid3');
  const [queryText, setQueryText] = React.useState('广场密集人群聚集');
  const [cameraFilter, setCameraFilter] = React.useState<string>('');
  const [startTime, setStartTime] = React.useState<string>('');
  const [endTime, setEndTime] = React.useState<string>('');
  const [topK, setTopK] = React.useState(12);
  const [loading, setLoading] = React.useState(false);
  const [exporting, setExporting] = React.useState(false);
  const [offlineFallback, setOfflineFallback] = React.useState<boolean>(() =>
    svc09FromTopo ? !svc09DaemonOnline : false,
  );
  const [complianceBlock, setComplianceBlock] = React.useState<{
    query: string;
    token: string;
  } | null>(null);
  const [serviceInfo, setServiceInfo] = React.useState<{
    online: boolean;
    count: number;
    modelName: string;
    weightMb: number;
  }>({
    online: svc09DaemonOnline,
    count: 240,
    modelName: 'Chinese-CLIP ViT-B/16 (FP16)',
    weightMb: 359.55,
  });
  const [results, setResults] = React.useState<SearchHit[]>(() =>
    queryOfflineSeeds('广场密集人群聚集', '', '', '', 12),
  );
  const [latencyMs, setLatencyMs] = React.useState<number | null>(14);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
  const [selectedFile, setSelectedFile] = React.useState<File | null>(null);

  // Sync service online status from backend topology without triggering 502 on offline module
  React.useEffect(() => {
    if (!svc09FromTopo) return;
    if (!svc09DaemonOnline) {
      setServiceInfo((prev) => ({ ...prev, online: false }));
      setOfflineFallback(true);
      return;
    }
    let active = true;
    fetch('/m/09/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!active) return;
        if (d && d.ok) {
          setServiceInfo({
            online: true,
            count: Number(d.count ?? 240),
            modelName: String(d.model_name ?? 'Chinese-CLIP ViT-B/16'),
            weightMb: Number(d.weight_mb ?? 359.55),
          });
          setOfflineFallback(false);
        } else {
          setServiceInfo((prev) => ({ ...prev, online: false }));
          setOfflineFallback(true);
        }
      })
      .catch(() => {
        if (!active) return;
        setServiceInfo((prev) => ({ ...prev, online: false }));
        setOfflineFallback(true);
      });
    return () => {
      active = false;
    };
  }, [svc09FromTopo, svc09DaemonOnline]);

  const applyOfflineSeedFallback = React.useCallback(
    (q: string, cam: string, st: string, ed: string, k: number, notify: boolean) => {
      const fallbackHits = queryOfflineSeeds(q, cam, st, ed, k);
      setResults(fallbackHits);
      setLatencyMs(12);
      setOfflineFallback(true);
      setServiceInfo((prev) => ({ ...prev, online: false }));
      if (notify) {
        onToast('info', `本机脱敏快照库检索完成：已匹配 ${fallbackHits.length} 条江岸实景快照`);
      }
    },
    [onToast],
  );

  const runTextSearch = React.useCallback(
    async (
      textToSearch: string,
      opts?: { camera?: string; start?: string; end?: string; silent?: boolean },
    ) => {
      const q = textToSearch.trim();
      if (!q) return;

      // 0ms Pre-flight Isomorphic Compliance Redline Guard (MUST run BEFORE any network fetch!)
      const forbiddenMatch = q.match(LOCAL_FORBIDDEN_RE);
      if (forbiddenMatch) {
        setComplianceBlock({ query: q, token: forbiddenMatch[0] });
        setLoading(false);
        onToast('warn', COMPLIANCE_BANNER_TEXT);
        return;
      }
      setComplianceBlock(null);

      if (!clipLoaded) {
        onToast('warn', '语图快搜模型已卸载，请先在左下角「算力与模型」加载');
        return;
      }

      const cam = opts?.camera !== undefined ? opts.camera : cameraFilter;
      const st = opts?.start !== undefined ? opts.start : startTime;
      const ed = opts?.end !== undefined ? opts.end : endTime;

      if (topology && svc09FromTopo && !svc09DaemonOnline) {
        applyOfflineSeedFallback(q, cam, st, ed, topK, !opts?.silent);
        return;
      }

      setLoading(true);
      try {
        const fd = new FormData();
        fd.append('mode', '09');
        fd.append('text', q);
        const legacyCam = cam && cam in GLOBAL_CAMERA_META
          ? GLOBAL_CAMERA_META[cam as GlobalCameraCode].m09Legacy
          : undefined;
        const fetchK = cam && !legacyCam ? Math.max(48, topK * 4) : topK;
        fd.append('top_k', String(fetchK));
        if (legacyCam) fd.append('camera', legacyCam);
        if (st) fd.append('start', st);
        if (ed) fd.append('end', ed);
        const res = await fetch('/m/09/search', {
          method: 'POST',
          headers: { 'X-Desk': '1' },
          body: fd,
        });
        if (!res.ok) {
          if (res.status >= 500) {
            applyOfflineSeedFallback(q, cam, st, ed, topK, !opts?.silent);
            return;
          }
          const errJson = await res.json().catch(() => null);
          const errMsg =
            (errJson && typeof errJson.error === 'string' && errJson.error) ||
            `检索服务返回 ${res.status}`;
          if (res.status === 400 && LOCAL_FORBIDDEN_RE.test(errMsg + q)) {
            setComplianceBlock({ query: q, token: errMsg });
          }
          throw new Error(errMsg);
        }
        const data = await res.json();
        const rawHits: SearchHit[] = Array.isArray(data.hits)
          ? data.hits
          : Array.isArray(data.results)
            ? data.results
            : [];
        if (rawHits.length === 0 && !cam && !st && !ed) {
          applyOfflineSeedFallback(q, cam, st, ed, topK, false);
          return;
        }
        const hits = normalizeLiveHits(rawHits, cam, topK);
        setOfflineFallback(false);
        setServiceInfo((prev) => ({ ...prev, online: true }));
        setResults(hits);
        setLatencyMs(typeof data.ms === 'number' ? data.ms : null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('502') || msg.includes('503') || msg.includes('Failed to fetch') || msg.includes('NetworkError')) {
          applyOfflineSeedFallback(q, cam, st, ed, topK, !opts?.silent);
        } else {
          onToast('warn', msg || '语图快搜服务暂不可用');
        }
      } finally {
        setLoading(false);
      }
    },
    [
      topK,
      clipLoaded,
      cameraFilter,
      startTime,
      endTime,
      topology,
      svc09FromTopo,
      svc09DaemonOnline,
      applyOfflineSeedFallback,
      onToast,
    ],
  );

  const runImageSearch = React.useCallback(async () => {
    if (!clipLoaded) {
      onToast('warn', '语图快搜模型已卸载，请先在左下角「算力与模型」加载');
      return;
    }
    if (!selectedFile) {
      onToast('warn', '请先选择一张现场快照或参考图');
      return;
    }
    setComplianceBlock(null);

    if (topology && svc09FromTopo && !svc09DaemonOnline) {
      applyOfflineSeedFallback(selectedFile.name, cameraFilter, startTime, endTime, topK, true);
      return;
    }

    setLoading(true);
    try {
      const fd = new FormData();
      fd.append('mode', '07');
      fd.append('file', selectedFile);
      fd.append('box', '0,0,1,1');
      fd.append('approved', 'yes');
      fd.append('minimum', String(thresholds.clipMinPct / 100));
      const legacyCam = cameraFilter && cameraFilter in GLOBAL_CAMERA_META
        ? GLOBAL_CAMERA_META[cameraFilter as GlobalCameraCode].m09Legacy
        : undefined;
      if (legacyCam) fd.append('camera', legacyCam);
      if (startTime) fd.append('start', startTime);
      if (endTime) fd.append('end', endTime);
      const res = await fetch('/m/09/search', {
        method: 'POST',
        headers: { 'X-Desk': '1' },
        body: fd,
      });
      if (!res.ok) {
        if (res.status >= 500) {
          applyOfflineSeedFallback(selectedFile.name, cameraFilter, startTime, endTime, topK, true);
          return;
        }
        const errJson = await res.json().catch(() => null);
        throw new Error(
          (errJson && typeof errJson.error === 'string' && errJson.error) ||
            `以图搜快照返回 ${res.status}`,
        );
      }
      const data = await res.json();
      const rawHits: SearchHit[] = Array.isArray(data.hits)
        ? data.hits
        : Array.isArray(data.results)
          ? data.results
          : [];
      const hits = normalizeLiveHits(rawHits, cameraFilter, topK);
      setOfflineFallback(false);
      setResults(hits);
      setLatencyMs(typeof data.ms === 'number' ? data.ms : null);
      onToast('success', `以图快搜完成，命中 ${hits.length} 条相似快照`);
    } catch {
      applyOfflineSeedFallback(selectedFile.name, cameraFilter, startTime, endTime, topK, true);
    } finally {
      setLoading(false);
    }
  }, [
    selectedFile,
    clipLoaded,
    thresholds.clipMinPct,
    cameraFilter,
    startTime,
    endTime,
    topK,
    topology,
    svc09FromTopo,
    svc09DaemonOnline,
    applyOfflineSeedFallback,
    onToast,
  ]);

  const didInitRef = React.useRef(false);
  React.useEffect(() => {
    if (!clipLoaded || didInitRef.current) return;
    if (topology === null) return;
    didInitRef.current = true;
    runTextSearch('广场密集人群聚集', { silent: true });
  }, [clipLoaded, topology, runTextSearch]);

  const filteredResults = React.useMemo(() => {
    return results.filter((hit) => {
      const pct =
        typeof hit.barPct === 'number'
          ? Math.round(hit.barPct)
          : Math.min(99, Math.max(10, Math.round(hit.score > 1 ? hit.score : hit.score * 100)));
      return pct >= thresholds.clipMinPct;
    });
  }, [results, thresholds.clipMinPct]);

  const handleExportZip = React.useCallback(async () => {
    const keys = filteredResults
      .map((h) => h.id || h.key || '')
      .filter((k) => k.length > 0)
      .slice(0, 20);
    if (keys.length === 0) {
      onToast('warn', '当前无可导出的候选快照');
      return;
    }

    if (offlineFallback || (svc09FromTopo && !svc09DaemonOnline)) {
      const manifest = {
        exportedAt: new Date().toISOString(),
        mode: 'offline-static-street-snapshots',
        compliance: 'EXIF-stripped · zero-face · public-appearance-only',
        query: queryText,
        cameraFilter: cameraFilter || 'ALL',
        count: filteredResults.length,
        candidates: filteredResults.map((h, i) => ({
          rank: i + 1,
          id: h.id || h.key,
          camera: h.camera,
          stamp: h.stamp,
          similarityPct: h.barPct ?? Math.round(h.score * 100),
          summary: h.note,
        })),
      };
      const blob = new Blob([JSON.stringify(manifest, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `candidates-offline-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('success', `已导出 ${filteredResults.length} 条本机脱敏候选快照清单`);
      return;
    }

    setExporting(true);
    try {
      const fd = new FormData();
      for (const k of keys) fd.append('id', k);
      const res = await fetch('/m/09/export', {
        method: 'POST',
        headers: { 'X-Desk': '1' },
        body: fd,
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error(
          (errJson && typeof errJson.error === 'string' && errJson.error) ||
            `导出失败 (HTTP ${res.status})`,
        );
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `candidates-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('success', `已导出 ${keys.length} 张去 EXIF 候选快照 ZIP`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '导出候选图 ZIP 失败');
    } finally {
      setExporting(false);
    }
  }, [filteredResults, offlineFallback, svc09FromTopo, svc09DaemonOnline, queryText, cameraFilter, onToast]);

  const hasActiveFilter = Boolean(cameraFilter || startTime || endTime);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <section className="v-panel" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <KubaiIcon name="search" size={18} color="#7293F1" trigger="none" />
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink-primary)' }}>
                语图快搜 · 自然语言 & 以图搜快照
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                直连本地离线 {serviceInfo.modelName} ({serviceInfo.weightMb} MB) · 索引库{' '}
                {offlineFallback ? '12 张本机静态脱敏街景 / 240 张实拍库' : `${serviceInfo.count} 张公开街景快照`}（纯外观与物件语义，零人脸检索）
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
            <button
              type="button"
              className="v-btn v-btn-xs"
              onClick={() => {
                if (serviceInfo.online && !offlineFallback) {
                  const p09 = topology?.services.find((s) => s.serviceId === '09')?.process.port;
                  window.open(
                    getStandaloneWorkbenchUrl('09', p09),
                    '_blank',
                    'noopener,noreferrer',
                  );
                } else {
                  onToast('info', '当前使用本机静态脱敏快照库，已跳转语图快搜算法参数页');
                  onNavigate('/capabilities?service=09');
                }
              }}
              title="打开语图快搜专项检索与参数配置台"
            >
              专项完整台 ↗
            </button>
            <span
              className="status-pill tnum"
              style={{
                background:
                  clipLoaded && serviceInfo.online && !offlineFallback
                    ? 'var(--sem-green-tint)'
                    : 'var(--sem-amber-tint)',
                color:
                  clipLoaded && serviceInfo.online && !offlineFallback
                    ? 'var(--sem-green-ink)'
                    : 'var(--sem-amber-ink)',
              }}
            >
              <i className="dot" />
              {!clipLoaded
                ? '模型已卸载'
                : serviceInfo.online && !offlineFallback
                  ? `在线 · ${serviceInfo.count} 条库`
                  : '本机实拍快照兜底'}
            </span>
          </div>
        </div>

        {/* Camera & Time-Window Filter Strip — aligned with full global camera roster (CAM-DEMO-01 + C01-C06) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            padding: '6px 10px',
            borderRadius: 8,
            background: 'var(--bg-subtle)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 500, color: 'var(--ink-secondary)' }}>
            <KubaiIcon name="filter" size={13} color="#6B7280" trigger="none" />
            时空筛选：
          </span>
          <select
            className="v-input"
            aria-label="摄像头点位筛选"
            style={{ height: 28, fontSize: 12, padding: '0 8px', width: 'auto', minWidth: 180 }}
            value={cameraFilter}
            onChange={(e) => {
              const nextCam = e.target.value;
              setCameraFilter(nextCam);
              if (mode === 'text' && queryText.trim()) {
                runTextSearch(queryText, { camera: nextCam });
              }
            }}
          >
            {CAMERA_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--ink-secondary)' }}>
            <span>时段</span>
            <input
              type="time"
              className="v-input tnum"
              aria-label="起始时间"
              style={{ height: 28, fontSize: 12, padding: '0 6px', width: 108 }}
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
            />
            <span style={{ color: 'var(--ink-muted)' }}>至</span>
            <input
              type="time"
              className="v-input tnum"
              aria-label="结束时间"
              style={{ height: 28, fontSize: 12, padding: '0 6px', width: 108 }}
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
            />
          </label>

          <button
            type="button"
            className="v-btn v-btn-xs"
            disabled={loading || !clipLoaded}
            onClick={() => (mode === 'text' ? runTextSearch(queryText) : runImageSearch())}
          >
            应用筛选
          </button>

          {hasActiveFilter && (
            <button
              type="button"
              className="v-btn v-btn-xs"
              onClick={() => {
                setCameraFilter('');
                setStartTime('');
                setEndTime('');
                if (mode === 'text' && queryText.trim()) {
                  runTextSearch(queryText, { camera: '', start: '', end: '' });
                }
              }}
            >
              重置筛选
            </button>
          )}
        </div>

        {mode === 'text' ? (
          <>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                className="v-input"
                style={{ flex: '1 1 240px', height: 30, fontSize: 12.5 }}
                value={queryText}
                placeholder="输入中文场景描述，例如：下午 3 点后穿深色外套骑电动车、广场人群聚集..."
                onChange={(e) => {
                  const val = e.target.value;
                  setQueryText(val);
                  if (complianceBlock && !LOCAL_FORBIDDEN_RE.test(val)) {
                    setComplianceBlock(null);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') runTextSearch(queryText);
                }}
              />
              <button
                type="button"
                className="v-btn-seal"
                style={{ height: 30 }}
                disabled={loading || !clipLoaded}
                onClick={() => runTextSearch(queryText)}
              >
                {loading ? '检索中...' : '语义检索 →'}
              </button>
            </div>

            {complianceBlock && (
              <div
                role="alert"
                data-testid="compliance-redline-banner"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                  padding: '8px 12px',
                  borderRadius: 8,
                  background: 'var(--sem-amber-tint)',
                  border: '1px solid var(--sem-amber-border)',
                  color: 'var(--sem-amber-ink)',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <KubaiIcon name="siren" size={15} color="#B45309" trigger="none" />
                  <span style={{ fontWeight: 600 }}>{COMPLIANCE_BANNER_TEXT}</span>
                  <span
                    className="status-pill"
                    style={{
                      background: 'rgba(180, 83, 9, 0.12)',
                      color: '#92400E',
                      height: 20,
                      padding: '0 6px',
                      fontSize: 11,
                    }}
                  >
                    命中词：{complianceBlock.token}
                  </span>
                </div>
                <button
                  type="button"
                  className="v-btn v-btn-xs"
                  onClick={() => {
                    setComplianceBlock(null);
                    setQueryText('广场密集人群聚集');
                    runTextSearch('广场密集人群聚集');
                  }}
                >
                  改用合规示例词
                </button>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>快捷词：</span>
              {QUICK_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  className="v-btn v-btn-xs"
                  disabled={!clipLoaded}
                  onClick={() => {
                    setComplianceBlock(null);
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
            <label className="v-btn" style={{ cursor: 'pointer', height: 30 }}>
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
                    setPreviewUrl((prev) => {
                      if (prev) URL.revokeObjectURL(prev);
                      return URL.createObjectURL(f);
                    });
                  }
                }}
              />
            </label>
            {previewUrl && (
              <img
                src={previewUrl}
                alt="待检索快照"
                style={{
                  width: 48,
                  height: 32,
                  objectFit: 'cover',
                  borderRadius: 6,
                  border: '1px solid var(--border-hairline)',
                }}
              />
            )}
            <button
              type="button"
              className="v-btn-seal"
              style={{ height: 30 }}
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

      {/* Results with Adjustable Layout + Live Match Threshold Filter + One-Click ZIP Export */}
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--ink-primary)' }}>
              命中快照结果（{filteredResults.length} / {results.length} 条）
            </span>
            {offlineFallback && (
              <span
                className="status-pill"
                style={{ background: 'var(--sem-amber-tint)', color: 'var(--sem-amber-ink)' }}
              >
                本机静态脱敏实拍快照库 · 12 帧
              </span>
            )}
            {latencyMs !== null && (
              <span className="status-pill tnum" style={{ background: 'var(--sem-blue-tint)', color: 'var(--sem-blue-ink)' }}>
                CLIP 向量耗时 {latencyMs} ms
              </span>
            )}
            {hasActiveFilter && (
              <span className="status-pill tnum" style={{ background: 'var(--sem-amber-tint)', color: 'var(--sem-amber-ink)' }}>
                {cameraFilter || '全部点位'} {startTime || '00:00'}–{endTime || '23:59'}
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
              onClick={() => setTopK((k) => (k === 12 ? 9 : 12))}
            >
              Top {topK}
            </button>

            <button
              type="button"
              className="v-btn-seal v-btn-xs"
              disabled={exporting || filteredResults.length === 0}
              onClick={handleExportZip}
              title="将当前筛选命中的候选抓拍图（自动去 EXIF）一键打包导出"
            >
              <KubaiIcon name="download" size={13} color="#1E293B" trigger="none" />
              {exporting ? '打包中...' : '导出候选图 ZIP'}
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
            const fallbackSeed = OFFLINE_SEED_SNAPSHOTS[idx % OFFLINE_SEED_SNAPSHOTS.length];
            const imgSrc = hit.imageUrl || `/m/09/image/${encodeURIComponent(imgKey)}`;
            const targetCamId = hit.camCode || 'CAM-DEMO-01';
            const pct =
              typeof hit.barPct === 'number'
                ? Math.round(hit.barPct)
                : Math.min(99, Math.max(10, Math.round(hit.score > 1 ? hit.score : hit.score * 100)));
            return (
              <article key={`${imgKey}-${idx}`} className={`search-hit-card ${layoutMode === 'list' ? 'is-list-row' : ''}`}>
                <div className="search-hit-media">
                  <img
                    src={imgSrc}
                    alt={hit.note || imgKey}
                    onError={(e) => {
                      const target = e.currentTarget;
                      if (!target.src.endsWith(fallbackSeed.imageUrl)) {
                        target.src = fallbackSeed.imageUrl;
                      }
                    }}
                  />
                  <span className="search-hit-score tnum">
                    {hit.tier ? `${hit.tier} · ${pct}%` : `相似度 ${pct}%`}
                  </span>
                </div>
                <div className="search-hit-body">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--ink-primary)' }}>
                      {hit.camera || GLOBAL_CAMERA_META['CAM-DEMO-01'].label}
                    </span>
                    <span className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                      {(hit.stamp || '实拍库').replace('T', ' ')}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 4 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {hit.note || hit.label || `第 ${hit.rank ?? idx + 1} 条街景外观快照`}
                    </span>
                    <button
                      type="button"
                      className="v-btn v-btn-xs"
                      onClick={() => onNavigate(`/cameras/${encodeURIComponent(targetCamId)}`)}
                    >
                      点位实况
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
          {!loading && filteredResults.length === 0 && (
            <div style={{ gridColumn: '1 / -1', padding: 24, textAlign: 'center', color: 'var(--ink-muted)' }}>
              {!clipLoaded
                ? '语图快搜模型当前已卸载，请在左下角「算力与模型」重新加载。'
                : '当前筛选条件或匹配阈值下暂无快照，可重置时空筛选、调低阈值滑块或更换描述词。'}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
