import * as React from 'react';
import { KubaiIcon } from './KubaiIcon';
import {
  CAPABILITY_ORDER,
  getCapabilityTheme,
  type AlertRecord,
  type CameraListItem,
  type KubaiIconKey,
} from '../types';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  cameras: CameraListItem[];
  alerts: AlertRecord[];
  onNavigate: (path: string) => void;
  onOpenPublicScreen: () => void;
}

interface CommandEntry {
  id: string;
  group: '控制台与大屏' | '街区摄像头 (7路)' | '视觉安防能力 (9项)' | '近期预警直达';
  label: string;
  meta?: string;
  sub: string;
  keywords: string;
  icon: KubaiIconKey;
  color: string;
  external?: boolean;
  onSelect: () => void;
}

const FALLBACK_CAMERAS: Array<{
  id: string;
  name: string;
  zone: string;
  keywords: string;
}> = [
  {
    id: 'CAM-DEMO-01',
    name: '黎黄陂路全景演示机',
    zone: '演示专区 · 全功能接入',
    keywords: '黎黄陂 全景 演示 刀具 跌倒 冲突 客流 车流 聚集 遮面 大件 cam demo 01',
  },
  {
    id: 'C01',
    name: '北入口广场',
    zone: '黎黄陂路北段',
    keywords: '北入口 北口 广场 黎黄陂 北段 c01',
  },
  {
    id: 'C02',
    name: '中心商业步行街',
    zone: '黎黄陂路中段',
    keywords: '中心 商业 步行街 黎黄陂 中段 c02',
  },
  {
    id: 'C03',
    name: '巴公房子广场',
    zone: '巴公房子片区',
    keywords: '巴公 巴公房子 历史建筑 广场 商圈 c03',
  },
  {
    id: 'C04',
    name: '南出口沿江通道',
    zone: '沿江大道南口',
    keywords: '南出口 南口 沿江 江滩 通道 c04',
  },
  {
    id: 'C05',
    name: '鄱阳街西口人行道',
    zone: '鄱阳街片区',
    keywords: '鄱阳 鄱阳街 西口 人行道 c05',
  },
  {
    id: 'C06',
    name: '兰陵路夜市入口',
    zone: '兰陵路片区',
    keywords: '兰陵 兰陵路 夜市 入口 c06',
  },
];

const CAPABILITY_KEYWORDS: Record<string, string> = {
  '01': '大客流 客流 拥挤 密度 人群 断面 crowd flow',
  '02': '车流测速 车流 测速 机动车 非机动车 禁行 占道 traffic speed',
  '03': '跌倒守护 跌倒 倒地 姿态 救助 老人 fall pose',
  '04': '激烈冲突 冲突 推搡 打架 肢体 治安 conflict fight',
  '05': '异常聚集 聚集 滞留 扎堆 聚簇 gather',
  '06': '管制刀具 刀具 持刀 锐器 长刀 危险物 knife weapon',
  '07': '跨镜轨迹 跨镜 轨迹 追踪 接力 衣着 reid track',
  '08': '遮面与大件 遮面 大件 箱包 行李箱 蒙面 mask parcel luggage',
  '09': '语图快搜 语图 快搜 语义 以图搜图 检索 clip search',
};

function isSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true;
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++;
  }
  return i === needle.length;
}

function scoreEntry(rawQuery: string, entry: CommandEntry): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 1;
  const tokens = q.split(/\s+/).filter(Boolean);
  const label = entry.label.toLowerCase();
  const meta = (entry.meta || '').toLowerCase();
  const sub = entry.sub.toLowerCase();
  const kw = entry.keywords.toLowerCase();
  const fullHay = `${label} ${meta} ${sub} ${kw}`;
  const compactShort = `${label}${meta}${kw}`.replace(/[\s·\-_/()（）]+/g, '');

  let total = 0;
  for (const tok of tokens) {
    const compactTok = tok.replace(/[\s·\-_/]+/g, '');
    if (label === tok) {
      total += 240;
    } else if (label.startsWith(tok)) {
      total += 180;
    } else if (label.includes(tok)) {
      total += 140;
    } else if (meta.includes(tok)) {
      total += 115;
    } else if (kw.includes(tok) || sub.includes(tok) || fullHay.includes(tok)) {
      total += 85;
    } else if (compactTok.length >= 2 && isSubsequence(compactTok, compactShort)) {
      total += 35;
    } else {
      return 0;
    }
  }
  return total;
}

const GROUP_ORDER: Array<CommandEntry['group']> = [
  '控制台与大屏',
  '街区摄像头 (7路)',
  '视觉安防能力 (9项)',
  '近期预警直达',
];

export function CommandPalette({
  open,
  onClose,
  cameras,
  alerts,
  onNavigate,
  onOpenPublicScreen,
}: CommandPaletteProps) {
  const [query, setQuery] = React.useState('');
  const [activeIndex, setActiveIndex] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const rowRefs = React.useRef<Map<number, HTMLButtonElement>>(new Map());
  const lastPointerRef = React.useRef<{ x: number; y: number }>({ x: -1, y: -1 });

  React.useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const allEntries = React.useMemo<CommandEntry[]>(() => {
    const pages: CommandEntry[] = [
      {
        id: 'nav-overview',
        group: '控制台与大屏',
        label: '平台总览',
        sub: '街区客流、车流与复核态势数据大盘',
        keywords: '总览 首页 大盘 统计 overview dashboard',
        icon: 'layout-dashboard',
        color: '#499DEE',
        onSelect: () => onNavigate('/overview'),
      },
      {
        id: 'nav-cameras',
        group: '控制台与大屏',
        label: '摄像头管理',
        sub: '7 路街区点位三视图巡检与模型绑定',
        keywords: '摄像头 点位 实况 巡检 视频流 cameras cctv',
        icon: 'cctv',
        color: '#00B0C2',
        onSelect: () => onNavigate('/cameras'),
      },
      {
        id: 'nav-capabilities',
        group: '控制台与大屏',
        label: '视觉功能总表',
        sub: '全部 9 项视觉安防算法与节点状态',
        keywords: '视觉功能 算法 能力 模型 绑定 capabilities',
        icon: 'layers',
        color: '#9B85EA',
        onSelect: () => onNavigate('/capabilities'),
      },
      {
        id: 'nav-review',
        group: '控制台与大屏',
        label: '预警复核台',
        sub: '11 帧取证、高德交互地图四象限人工复核与台账',
        keywords: '预警 复核 告警 审核 台账 确认 误报 review alert',
        icon: 'shield-check',
        color: '#C68C00',
        onSelect: () => onNavigate('/review'),
      },
      {
        id: 'nav-search',
        group: '控制台与大屏',
        label: '语图快搜工作台',
        sub: '离线中文自然语言与以图搜图历史归档检索',
        keywords: '语图快搜 搜索 以图搜图 语义 clip search',
        icon: 'search',
        color: '#D96FA5',
        onSelect: () => onNavigate('/search'),
      },
      {
        id: 'nav-track',
        group: '控制台与大屏',
        label: '跨镜轨迹工作台',
        sub: '零人脸衣着特征跨点位时空接力轨迹还原',
        keywords: '跨镜轨迹 追踪 轨迹 路径 reid track',
        icon: 'route',
        color: '#39B26F',
        onSelect: () => onNavigate('/track'),
      },
      {
        id: 'nav-resources',
        group: '控制台与大屏',
        label: '算力与模型监控',
        sub: '内存预算、CPU 算力分配与 9 大模型热加载演练',
        keywords: '算力 内存 模型 资源 演练 热加载 卸载 resources cpu',
        icon: 'activity',
        color: '#00B0C2',
        onSelect: () => onNavigate('/resources'),
      },
      {
        id: 'nav-public-screen',
        group: '控制台与大屏',
        label: '公共无图大屏',
        sub: '打开独立物理无图公共态势投屏编辑器 ↗',
        keywords: '公共投屏 公共无图大屏 无图端 投屏 大屏 kiosk screen',
        icon: 'tv',
        color: '#7293F1',
        external: true,
        onSelect: () => onOpenPublicScreen(),
      },
    ];

    const camSource =
      cameras.length > 0
        ? cameras.map((c) => {
            const fb = FALLBACK_CAMERAS.find((f) => f.id === c.camera.id);
            return {
              id: c.camera.id,
              name: c.camera.name,
              zone: c.camera.zone,
              keywords: fb?.keywords ?? `${c.camera.id} ${c.camera.name} ${c.camera.zone}`,
            };
          })
        : FALLBACK_CAMERAS;

    const camEntries: CommandEntry[] = camSource.map((cam) => ({
      id: `cam-${cam.id}`,
      group: '街区摄像头 (7路)',
      label: cam.name,
      meta: cam.id,
      sub: cam.zone,
      keywords: cam.keywords,
      icon: 'cctv',
      color: '#00B0C2',
      onSelect: () => onNavigate(`/cameras/${encodeURIComponent(cam.id)}`),
    }));

    const capEntries: CommandEntry[] = CAPABILITY_ORDER.map((sid) => {
      const cap = getCapabilityTheme(sid);
      const targetPath =
        sid === '07'
          ? '/track'
          : sid === '09'
            ? '/search'
            : `/capabilities?service=${cap.serviceId}`;
      return {
        id: `cap-${cap.serviceId}`,
        group: '视觉安防能力 (9项)',
        label: cap.name,
        meta: cap.categoryLabel,
        sub: cap.description,
        keywords: CAPABILITY_KEYWORDS[sid] ?? `${cap.name} ${cap.categoryLabel} ${cap.description}`,
        icon: cap.icon,
        color: cap.solid,
        onSelect: () => onNavigate(targetPath),
      };
    });

    const alertEntries: CommandEntry[] = alerts.slice(0, 6).map((a) => {
      const theme = getCapabilityTheme(a.serviceId);
      return {
        id: `alert-${a.eventId}`,
        group: '近期预警直达',
        label: a.kindLabel,
        meta: a.cameraName,
        sub: a.eventId,
        keywords: `${a.eventId} ${a.kindLabel} ${a.cameraName} ${a.zone} ${theme.name}`,
        icon: theme.icon,
        color: theme.solid,
        onSelect: () => onNavigate(`/review?event=${encodeURIComponent(a.eventId)}`),
      };
    });

    return [...pages, ...camEntries, ...capEntries, ...alertEntries];
  }, [cameras, alerts, onNavigate, onOpenPublicScreen]);

  const matchedFlat = React.useMemo(() => {
    const q = query.trim();
    if (!q) return allEntries;
    const scored = allEntries
      .map((entry, idx) => ({ entry, score: scoreEntry(q, entry), idx }))
      .filter((x) => x.score > 0);
    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return scored.map((x) => x.entry);
  }, [allEntries, query]);

  const sections = React.useMemo(() => {
    const q = query.trim();
    if (q) {
      // Preserve relevance order within flat list while grouping visually or showing ranked results cleanly
      const byGroup = new Map<CommandEntry['group'], CommandEntry[]>();
      for (const item of matchedFlat) {
        const list = byGroup.get(item.group) ?? [];
        list.push(item);
        byGroup.set(item.group, list);
      }
      const orderedGroups = [...byGroup.entries()];
      const flatOrdered: CommandEntry[] = [];
      const result: Array<{ group: CommandEntry['group']; items: Array<{ entry: CommandEntry; flatIdx: number }> }> = [];
      for (const [group, items] of orderedGroups) {
        const mapped = items.map((entry) => {
          const flatIdx = flatOrdered.length;
          flatOrdered.push(entry);
          return { entry, flatIdx };
        });
        result.push({ group, items: mapped });
      }
      return { groups: result, flat: flatOrdered };
    }

    const flatOrdered: CommandEntry[] = [];
    const result: Array<{ group: CommandEntry['group']; items: Array<{ entry: CommandEntry; flatIdx: number }> }> = [];
    for (const group of GROUP_ORDER) {
      const items = matchedFlat.filter((x) => x.group === group);
      if (items.length === 0) continue;
      const mapped = items.map((entry) => {
        const flatIdx = flatOrdered.length;
        flatOrdered.push(entry);
        return { entry, flatIdx };
      });
      result.push({ group, items: mapped });
    }
    return { groups: result, flat: flatOrdered };
  }, [matchedFlat, query]);

  React.useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  React.useEffect(() => {
    if (activeIndex >= sections.flat.length && sections.flat.length > 0) {
      setActiveIndex(0);
    }
  }, [activeIndex, sections.flat.length]);

  React.useEffect(() => {
    if (!open) return;
    const el = rowRefs.current.get(activeIndex);
    if (el) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open]);

  // Capture-phase Escape & Arrow/Enter navigation while Command Palette is open
  React.useEffect(() => {
    if (!open) return;
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        const total = sections.flat.length;
        if (total > 0) {
          setActiveIndex((prev) => (prev + 1) % total);
        }
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const total = sections.flat.length;
        if (total > 0) {
          setActiveIndex((prev) => (prev - 1 + total) % total);
        }
        return;
      }
      if (e.key === 'Enter' && !e.isComposing) {
        const target = sections.flat[activeIndex];
        if (target) {
          e.preventDefault();
          e.stopPropagation();
          target.onSelect();
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => window.removeEventListener('keydown', onWindowKeyDown, true);
  }, [open, onClose, sections.flat, activeIndex]);

  if (!open) return null;

  const activeEntry = sections.flat[activeIndex];

  return (
    <div
      className="cmd-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="cmd-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="全局快速检索指挥盘"
      >
        <div className="cmd-search-bar">
          <KubaiIcon name="search" size={15} color="#6B7280" trigger="none" />
          <input
            ref={inputRef}
            type="text"
            className="cmd-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索 7 路街区摄像头、9 项视觉能力、控制台页面或无图大屏…"
            aria-label="全局检索输入框"
            aria-activedescendant={activeEntry ? `cmd-opt-${activeEntry.id}` : undefined}
          />
          {query && (
            <button
              type="button"
              className="cmd-clear-btn"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="清空检索词"
            >
              清空
            </button>
          )}
          <span className="kbd-hint">ESC</span>
        </div>

        <div
          className="cmd-results-scroll"
          role="listbox"
          aria-label="全局指令匹配列表"
          onMouseMove={(e) => {
            lastPointerRef.current = { x: e.clientX, y: e.clientY };
          }}
        >
          {sections.groups.length > 0 ? (
            sections.groups.map((sec) => (
              <div key={sec.group} className="cmd-section">
                <div className="v-eyebrow cmd-section-title">{sec.group}</div>
                {sec.items.map(({ entry, flatIdx }) => {
                  const isActive = flatIdx === activeIndex;
                  return (
                    <button
                      key={entry.id}
                      id={`cmd-opt-${entry.id}`}
                      ref={(node) => {
                        if (node) rowRefs.current.set(flatIdx, node);
                        else rowRefs.current.delete(flatIdx);
                      }}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-active={isActive ? 'true' : 'false'}
                      className={`cmd-item ${isActive ? 'is-active' : ''}`}
                      onMouseMove={(e) => {
                        if (
                          e.clientX !== lastPointerRef.current.x ||
                          e.clientY !== lastPointerRef.current.y
                        ) {
                          setActiveIndex(flatIdx);
                        }
                      }}
                      onClick={() => {
                        entry.onSelect();
                        onClose();
                      }}
                    >
                      <KubaiIcon name={entry.icon} size={15} color={entry.color} trigger="parent" />
                      <span className="cmd-item-label">{entry.label}</span>
                      {entry.meta && <span className="cmd-item-meta tnum">{entry.meta}</span>}
                      <span className="cmd-item-sub">{entry.sub}</span>
                      {isActive && <span className="cmd-enter-badge">↵</span>}
                    </button>
                  );
                })}
              </div>
            ))
          ) : (
            <div className="cmd-empty-state">
              <span>未找到与「{query}」匹配的点位、能力或页面</span>
              <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                试试输入「黎黄陂路」「巴公」「刀具」「跌倒」或「无图大屏」
              </span>
            </div>
          )}
        </div>

        <div className="cmd-footer">
          <div className="cmd-footer-keys">
            <span className="cmd-key-pair">
              <span className="kbd-hint">↑</span>
              <span className="kbd-hint">↓</span>
              <span>移动</span>
            </span>
            <span className="cmd-key-pair">
              <span className="kbd-hint">↵</span>
              <span>直达</span>
            </span>
            <span className="cmd-key-pair">
              <span className="kbd-hint">ESC</span>
              <span>关闭</span>
            </span>
          </div>
          <span className="cmd-footer-count tnum">
            {sections.flat.length} 项直达指令
          </span>
        </div>
      </div>
    </div>
  );
}
