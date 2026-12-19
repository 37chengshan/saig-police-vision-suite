import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  type PublicWidgetType,
  WIDGET_CATALOG,
  type WidgetCatalogEntry,
} from './schema';
import { KubaiLayeredIcon, KubaiLineIcon } from './icons/KubaiIcon';

interface Props {
  open: boolean;
  activeWidgetTypes: PublicWidgetType[];
  searchFocusTick?: number;
  onClose: () => void;
  onAddWidget: (type: PublicWidgetType) => void;
  onDragStartWidget: (type: PublicWidgetType) => void;
  onDragEndWidget: () => void;
  onResetView?: () => void;
  onEnterKiosk?: () => void;
}

const GROUPS: Array<{ id: WidgetCatalogEntry['group']; tone: string }> = [
  { id: '空间态势', tone: 'var(--oklch-blue)' },
  { id: '核心指标', tone: 'var(--oklch-green)' },
  { id: '实时告警', tone: 'var(--oklch-crimson)' },
  { id: '趋势分析', tone: 'var(--oklch-violet)' },
  { id: '设备与勤务', tone: 'var(--oklch-amber)' },
];

/**
 * Tiny crisp miniature UI preview (26x14) next to each tree item so users recognize
 * the chart/widget shape at a glance without heavy card boxes.
 */
const MicroWidgetGlyph: React.FC<{ type: PublicWidgetType }> = ({ type }) => {
  switch (type) {
    case 'amap-alert-pulse':
      return (
        <svg className="bs-tree-micro" viewBox="0 0 28 14" aria-hidden="true">
          <path d="M2 11 L10 5 L18 8 L26 2" stroke="var(--bs-border-strong)" strokeWidth="1" fill="none" />
          <circle cx="15" cy="7" r="5" fill="none" stroke="var(--oklch-crimson)" strokeOpacity="0.35" strokeWidth="1" />
          <circle cx="15" cy="7" r="2.2" fill="var(--oklch-crimson)" />
          <circle cx="7" cy="9" r="1.4" fill="var(--oklch-green)" />
        </svg>
      );
    case 'kpi-stat-card':
      return (
        <svg className="bs-tree-micro" viewBox="0 0 28 14" aria-hidden="true">
          <path d="M1 11 L6 9 L11 10 L16 5 L21 6 L27 2" fill="none" stroke="var(--oklch-blue)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'alert-ticker-stream':
      return (
        <svg className="bs-tree-micro" viewBox="0 0 28 14" aria-hidden="true">
          <rect x="1" y="2" width="2" height="3" rx="1" fill="var(--oklch-crimson)" />
          <rect x="5" y="2.5" width="21" height="2" rx="1" fill="var(--bs-border-strong)" />
          <rect x="1" y="6.5" width="2" height="3" rx="1" fill="var(--oklch-amber)" />
          <rect x="5" y="7" width="16" height="2" rx="1" fill="var(--bs-border-strong)" />
          <rect x="1" y="11" width="2" height="2.5" rx="1" fill="var(--oklch-green)" />
          <rect x="5" y="11" width="18" height="2" rx="1" fill="var(--bs-border)" />
        </svg>
      );
    case 'flow-trend-area':
      return (
        <svg className="bs-tree-micro" viewBox="0 0 28 14" aria-hidden="true">
          <path d="M1 12 L7 8 L14 9 L20 4 L27 5 L27 13 L1 13 Z" fill="var(--oklch-blue)" fillOpacity="0.18" />
          <path d="M1 12 L7 8 L14 9 L20 4 L27 5" fill="none" stroke="var(--oklch-blue)" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M1 10 L8 11 L15 7 L21 8 L27 6" fill="none" stroke="var(--oklch-green)" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      );
    case 'alert-category-chart':
      return (
        <svg className="bs-tree-micro" viewBox="0 0 28 14" aria-hidden="true">
          <circle cx="14" cy="7" r="5" fill="none" stroke="var(--oklch-blue)" strokeWidth="2.4" strokeDasharray="11 22" />
          <circle cx="14" cy="7" r="5" fill="none" stroke="var(--oklch-violet)" strokeWidth="2.4" strokeDasharray="8 24" strokeDashoffset="-12" />
          <circle cx="14" cy="7" r="5" fill="none" stroke="var(--oklch-amber)" strokeWidth="2.4" strokeDasharray="7 26" strokeDashoffset="-21" />
        </svg>
      );
    case 'zone-crowding-bars':
      return (
        <svg className="bs-tree-micro" viewBox="0 0 28 14" aria-hidden="true">
          <rect x="1" y="2" width="23" height="2.4" rx="1.2" fill="var(--oklch-crimson)" />
          <rect x="1" y="6" width="18" height="2.4" rx="1.2" fill="var(--oklch-amber)" />
          <rect x="1" y="10" width="12" height="2.4" rx="1.2" fill="var(--oklch-green)" />
        </svg>
      );
    case 'camera-health-matrix':
      return (
        <svg className="bs-tree-micro" viewBox="0 0 28 14" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <rect
              key={i}
              x={1 + i * 3.8}
              y={3}
              width="2.4"
              height="8"
              rx="1"
              fill={i === 4 ? 'var(--oklch-amber)' : i === 6 ? 'var(--oklch-crimson)' : 'var(--oklch-green)'}
            />
          ))}
        </svg>
      );
    case 'response-sla-card':
      return (
        <svg className="bs-tree-micro" viewBox="0 0 28 14" aria-hidden="true">
          <circle cx="14" cy="7" r="5" fill="none" stroke="var(--bs-border)" strokeWidth="2" />
          <circle cx="14" cy="7" r="5" fill="none" stroke="var(--oklch-green)" strokeWidth="2" strokeDasharray="26 8" strokeLinecap="round" />
        </svg>
      );
    case 'duty-clock-placard':
      return (
        <svg className="bs-tree-micro" viewBox="0 0 28 14" aria-hidden="true">
          <rect x="1" y="3" width="14" height="3" rx="1.5" fill="var(--bs-text-muted)" fillOpacity="0.45" />
          <rect x="1" y="8" width="9" height="2.2" rx="1" fill="var(--oklch-blue)" fillOpacity="0.7" />
          <rect x="18" y="4" width="9" height="6" rx="1.5" fill="var(--bs-border-strong)" />
        </svg>
      );
    case 'canvas-group-banner':
    default:
      return (
        <svg className="bs-tree-micro" viewBox="0 0 28 14" aria-hidden="true">
          <rect x="1" y="3" width="2.5" height="8" rx="1.2" fill="var(--oklch-blue)" />
          <rect x="6" y="4" width="18" height="2.4" rx="1" fill="var(--bs-text-muted)" fillOpacity="0.5" />
          <rect x="6" y="8" width="12" height="2" rx="1" fill="var(--bs-border-strong)" />
        </svg>
      );
  }
};

export const WidgetDrawer: React.FC<Props> = ({
  open,
  activeWidgetTypes,
  searchFocusTick = 0,
  onClose,
  onAddWidget,
  onDragStartWidget,
  onDragEndWidget,
  onResetView,
  onEnterKiosk,
}) => {
  const [hoveredType, setHoveredType] = useState<PublicWidgetType | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open || searchFocusTick === 0) return;
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, searchFocusTick]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isFiltering = normalizedQuery.length > 0;

  const filteredCatalog = useMemo(() => {
    if (!normalizedQuery) return WIDGET_CATALOG;
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    return WIDGET_CATALOG.filter((w) => {
      const hay = `${w.name} ${w.shortDesc} ${w.group} ${w.defaultTitle} ${w.type}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [normalizedQuery]);

  if (!open) return null;

  const countOf = (type: PublicWidgetType) =>
    activeWidgetTypes.filter((t) => t === type).length;

  const toggleGroup = (id: string) =>
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <aside className="bs-drawer" aria-label="数据组件目录树">
      <div className="bs-drawer-head">
        <div className="bs-drawer-head-left">
          <span className="bs-tree-spine-slot" aria-hidden="true">
            <KubaiLineIcon name="layers" size={16} />
          </span>
          <span className="bs-drawer-title">组件目录</span>
          <span className="bs-drawer-count bs-num">
            {isFiltering ? `${filteredCatalog.length}/${WIDGET_CATALOG.length} 项` : `${WIDGET_CATALOG.length} 项`}
          </span>
        </div>
        <button
          type="button"
          className="bs-icon-btn bs-icon-ghost"
          onClick={onClose}
          aria-label="收起组件栏"
        >
          <KubaiLineIcon name="x" size={14} />
        </button>
      </div>

      {/* Ultra-minimal 28px compact search box (locked to X = 22.0px spine: 8 + 1 + 5 = 14px + 16/2 = 22px) */}
      <div className="bs-drawer-search-bar">
        <div className="bs-drawer-search">
          <span className="bs-tree-spine-slot" aria-hidden="true">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" />
            </svg>
          </span>
          <input
            ref={searchInputRef}
            type="text"
            className="bs-drawer-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                if (searchQuery) {
                  setSearchQuery('');
                } else {
                  searchInputRef.current?.blur();
                }
              } else if (e.key === 'Enter' && filteredCatalog.length === 1) {
                e.preventDefault();
                onAddWidget(filteredCatalog[0].type);
              }
            }}
            placeholder="速搜 10 类无图组件…"
            aria-label="搜索无图组件"
          />
          {searchQuery ? (
            <button
              type="button"
              className="bs-search-clear"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
              aria-label="清空组件搜索"
              title="清空筛选 (Esc)"
            >
              <KubaiLineIcon name="x" size={12} />
            </button>
          ) : (
            <kbd className="bs-kbd-chip" title="按 / 聚焦组件速搜">
              /
            </kbd>
          )}
        </div>
      </div>

      <div className="bs-drawer-scroll">
        {filteredCatalog.length > 0 ? (
          GROUPS.map((group) => {
            const entries = filteredCatalog.filter((w) => w.group === group.id);
            if (entries.length === 0) return null;
            const isCollapsed = !isFiltering && Boolean(collapsed[group.id]);
            return (
              <section key={group.id} className="bs-tree-group">
                <button
                  type="button"
                  className="bs-tree-group-header"
                  onClick={() => toggleGroup(group.id)}
                  aria-expanded={!isCollapsed}
                >
                  <span className="bs-tree-spine-slot" aria-hidden="true">
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 12 12"
                      fill="none"
                      className={`bs-tree-chevron ${isCollapsed ? 'is-collapsed' : ''}`}
                    >
                      <path
                        d="M3 4.5L6 7.5L9 4.5"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                  <span className="bs-tree-group-title">{group.id}</span>
                  <span className="bs-tree-group-dot" style={{ background: group.tone }} />
                  <span className="bs-tree-group-count bs-num">{entries.length}</span>
                </button>

                {!isCollapsed && (
                  <ul className="bs-tree-branch-list" role="list">
                    {entries.map((entry, idx) => {
                      const used = countOf(entry.type);
                      const isLast = idx === entries.length - 1;
                      return (
                        <li
                          key={entry.type}
                          className={`bs-tree-item ${isLast ? 'is-last' : ''}`}
                        >
                          <div
                            className="bs-tree-row"
                            draggable
                            role="button"
                            tabIndex={0}
                            title={`${entry.name} · ${entry.shortDesc}（点击追加或拖入画布）`}
                            onMouseEnter={() => setHoveredType(entry.type)}
                            onMouseLeave={() => setHoveredType((c) => (c === entry.type ? null : c))}
                            onClick={() => onAddWidget(entry.type)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                onAddWidget(entry.type);
                              }
                            }}
                            onDragStart={(e) => {
                              e.dataTransfer.setData('text/plain', entry.type);
                              e.dataTransfer.setData('application/x-saig-widget', entry.type);
                              e.dataTransfer.effectAllowed = 'copy';
                              onDragStartWidget(entry.type);
                            }}
                            onDragEnd={onDragEndWidget}
                          >
                            <span className="bs-tree-icon">
                              <KubaiLayeredIcon
                                name={entry.icon}
                                size={16}
                                hovered={hoveredType === entry.type}
                              />
                            </span>
                            <span className="bs-tree-label">{entry.name}</span>
                            <MicroWidgetGlyph type={entry.type} />
                            <span className="bs-tree-trailing bs-num">
                              {used > 0 ? used : '+'}
                            </span>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })
        ) : (
          <div className="bs-tree-empty">
            <span>未找到「{searchQuery}」相关无图组件</span>
            <button
              type="button"
              className="bs-sc-btn"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
            >
              清空筛选
            </button>
          </div>
        )}
      </div>

      {/* Crisp keyboard shortcut hints: / Search · R Reset · F Kiosk · Esc Exit Focus */}
      <div className="bs-drawer-shortcuts" aria-label="大屏快捷键提示">
        <button
          type="button"
          className="bs-sc-btn"
          onClick={() => searchInputRef.current?.focus()}
          title="聚焦组件目录速搜 (/)"
        >
          <kbd className="bs-kbd-chip">/</kbd>
          <span>速搜</span>
        </button>
        <button
          type="button"
          className="bs-sc-btn"
          onClick={onResetView}
          title="复位画布视图与缩放比例 (R)"
        >
          <kbd className="bs-kbd-chip">R</kbd>
          <span>复位</span>
        </button>
        <button
          type="button"
          className="bs-sc-btn"
          onClick={onEnterKiosk}
          title="切换零工具栏纯净 Kiosk 投屏态 (F)"
        >
          <kbd className="bs-kbd-chip">F</kbd>
          <span>投屏</span>
        </button>
        <span className="bs-sc-item" title="退出选中聚焦或从投屏态返回编辑 (Esc)">
          <kbd className="bs-kbd-chip">Esc</kbd>
          <span>返回</span>
        </span>
      </div>

      <div className="bs-drawer-footer">
        <span className="bs-tree-spine-slot" aria-hidden="true">
          <KubaiLineIcon name="shield-check" size={16} />
        </span>
        <span>无图隔离 · 点击或拖入画布</span>
      </div>
    </aside>
  );
};
