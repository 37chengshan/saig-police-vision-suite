import React, { useEffect, useRef, useState } from 'react';
import {
  type BigScreenTheme,
  PRESET_TEMPLATES,
  type SnapMode,
} from './schema';
import type { SyncStatus } from './useBigScreenStore';
import { KubaiLayeredIcon, KubaiLineIcon } from './icons/KubaiIcon';

interface Props {
  layoutId: string;
  snapMode: SnapMode;
  showAlignmentGuides: boolean;
  theme: BigScreenTheme;
  fontScale: number;
  drawerOpen: boolean;
  canUndo: boolean;
  canRedo: boolean;
  syncStatus: SyncStatus;
  lastSavedText: string;
  sourceMode: 'live-rust' | 'offline-demo';
  onToggleDrawer: () => void;
  onSetSnapMode: (mode: SnapMode) => void;
  onToggleGuides: () => void;
  onSetFontScale: (scale: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onApplyTemplate: (templateId: string) => void;
  onResetView: () => void;
  onToggleTheme: () => void;
  onEnterKiosk: () => void;
}

const FONT_PRESETS = [
  { label: '95%', scale: 0.95 },
  { label: '100%', scale: 1.0 },
  { label: '110%', scale: 1.1 },
  { label: '125%', scale: 1.25 },
  { label: '140%', scale: 1.4 },
];

export const CanvasToolbar: React.FC<Props> = ({
  layoutId,
  snapMode,
  showAlignmentGuides,
  theme,
  fontScale,
  drawerOpen,
  canUndo,
  canRedo,
  syncStatus,
  lastSavedText,
  sourceMode,
  onToggleDrawer,
  onSetSnapMode,
  onToggleGuides,
  onSetFontScale,
  onUndo,
  onRedo,
  onApplyTemplate,
  onResetView,
  onToggleTheme,
  onEnterKiosk,
}) => {
  const [tplOpen, setTplOpen] = useState(false);
  const [fontOpen, setFontOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setTplOpen(false);
        setFontOpen(false);
      }
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, []);

  const currentTpl =
    PRESET_TEMPLATES.find((t) => t.layoutId === layoutId) ?? PRESET_TEMPLATES[0];

  return (
    <header ref={menuRef} className="bs-toolbar" role="toolbar" aria-label="大屏画布编辑器工具栏">
      <div className="bs-toolbar-group">
        <div className="bs-brand-mark">
          <KubaiLayeredIcon name="layout-dashboard" size={20} />
          <span className="bs-brand-name">态势投屏编辑器</span>
          <span className="bs-brand-port">公共无图端</span>
        </div>

        <span className="bs-toolbar-sep" />

        <button
          type="button"
          className={`bs-tool-btn ${drawerOpen ? 'is-active' : ''}`}
          onClick={onToggleDrawer}
          title="展开或收起左侧组件目录"
        >
          <KubaiLineIcon name="plus" size={14} />
          <span>组件目录</span>
        </button>

        {/* Dual-mode snap segmented switch (Shortcut: G) */}
        <div className="bs-seg-control" role="group" aria-label="画布吸附模式切换">
          <button
            type="button"
            className={`bs-seg-item ${snapMode === 'grid' ? 'is-active' : ''}`}
            onClick={() => onSetSnapMode('grid')}
            title="24列磁吸网格：自动对齐与碰撞推开 (快捷键 G)"
          >
            {snapMode === 'grid' && <i className="bs-seg-dot" />}
            <KubaiLineIcon name="layout-grid" size={13} />
            <span>磁吸网格</span>
          </button>
          <button
            type="button"
            className={`bs-seg-item ${snapMode === 'free' ? 'is-active' : ''}`}
            onClick={() => onSetSnapMode('free')}
            title="自由画布：1px 像素级摆放、叠层与八向缩放 (快捷键 G)"
          >
            {snapMode === 'free' && <i className="bs-seg-dot" />}
            <KubaiLineIcon name="move" size={13} />
            <span>自由画布</span>
          </button>
        </div>

        {snapMode === 'free' && (
          <button
            type="button"
            className={`bs-tool-btn ${showAlignmentGuides ? 'is-active' : ''}`}
            onClick={onToggleGuides}
            title="自由模式下是否显示 5px 兄弟卡片对齐参考线"
          >
            <KubaiLineIcon name="ruler" size={13} />
            <span>对齐线</span>
          </button>
        )}

        {/* Global Typography Size Control (custom stepper + preset popover) */}
        <div className="bs-popover-anchor">
          <div className="bs-font-stepper" role="group" aria-label="全局字号调节">
            <button
              type="button"
              className="bs-font-step-btn"
              onClick={() => onSetFontScale(Math.round((fontScale - 0.1) * 100) / 100)}
              title="缩小全屏字体"
            >
              A-
            </button>
            <button
              type="button"
              className="bs-font-step-val bs-num"
              onClick={() => {
                setFontOpen((v) => !v);
                setTplOpen(false);
              }}
              title="点击选择预设字号 (100% / 110% / 125%)"
            >
              {Math.round(fontScale * 100)}%
            </button>
            <button
              type="button"
              className="bs-font-step-btn"
              onClick={() => onSetFontScale(Math.round((fontScale + 0.1) * 100) / 100)}
              title="放大全屏字体"
            >
              A+
            </button>
          </div>

          {fontOpen && (
            <div className="bs-custom-menu bs-font-menu">
              <div className="bs-custom-menu-head">
                <span>全局字号缩放</span>
                <span className="bs-num">{Math.round(fontScale * 100)}%</span>
              </div>
              <input
                type="range"
                className="bs-font-slider"
                min={85}
                max={150}
                step={5}
                value={Math.round(fontScale * 100)}
                onChange={(e) => onSetFontScale(Number(e.target.value) / 100)}
              />
              <div className="bs-cfg-chip-row">
                {FONT_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className={`bs-opt-chip ${Math.abs(fontScale - p.scale) < 0.04 ? 'is-active' : ''}`}
                    onClick={() => onSetFontScale(p.scale)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="bs-toolbar-group">
        {/* Custom hairline template menu (no native <select>) */}
        <div className="bs-popover-anchor">
          <button
            type="button"
            className={`bs-tool-btn ${tplOpen ? 'is-active' : ''}`}
            onClick={() => {
              setTplOpen((v) => !v);
              setFontOpen(false);
            }}
          >
            <KubaiLineIcon name="layout-template" size={13} />
            <span>模板：{currentTpl.name}</span>
          </button>

          {tplOpen && (
            <div className="bs-custom-menu bs-tpl-menu">
              <div className="bs-custom-menu-head">选择预置布局模板</div>
              {PRESET_TEMPLATES.map((tpl) => {
                const active = tpl.layoutId === currentTpl.layoutId;
                return (
                  <button
                    key={tpl.layoutId}
                    type="button"
                    className={`bs-custom-menu-item ${active ? 'is-active' : ''}`}
                    onClick={() => {
                      onApplyTemplate(tpl.layoutId);
                      setTplOpen(false);
                    }}
                  >
                    <span className="bs-menu-item-main">
                      <strong>{tpl.name}</strong>
                      <small>{tpl.snapMode === 'grid' ? '24列磁吸标准版' : '自由画布全幅地图叠层'}</small>
                    </span>
                    {active && <KubaiLineIcon name="check" size={13} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <span className="bs-toolbar-sep" />

        {/* Undo / Redo / Reset View (R) */}
        <button
          type="button"
          className="bs-icon-btn"
          disabled={!canUndo}
          onClick={onUndo}
          title="撤销 (⌘Z)"
          aria-label="撤销"
        >
          <KubaiLineIcon name="undo-2" size={14} />
        </button>
        <button
          type="button"
          className="bs-icon-btn"
          disabled={!canRedo}
          onClick={onRedo}
          title="重做 (⌘⇧Z)"
          aria-label="重做"
        >
          <KubaiLineIcon name="redo-2" size={14} />
        </button>
        <button
          type="button"
          className="bs-icon-btn"
          onClick={onResetView}
          title="复位画布视图与字号比例 (快捷键 R)"
          aria-label="复位画布视图"
        >
          <KubaiLineIcon name="rotate-ccw" size={14} />
        </button>

        <span className="bs-toolbar-sep" />

        {/* Theme toggle */}
        <button
          type="button"
          className="bs-tool-btn"
          onClick={onToggleTheme}
          title="切换浅色指挥中心 / 深色光学暗室"
        >
          <KubaiLineIcon name={theme === 'obsidian-dark' ? 'sun' : 'moon'} size={14} />
          <span>{theme === 'obsidian-dark' ? '浅色指挥' : '深色暗室'}</span>
        </button>

        {/* Quiet auto-save status */}
        <span
          className="bs-sync-pill bs-num"
          title={
            sourceMode === 'live-rust'
              ? '已连接公共无图端实时接口'
              : '脱敏演示模式，修改实时保存在本地'
          }
        >
          <i
            className="bs-dot-sm"
            style={{
              background:
                syncStatus === 'synced'
                  ? 'var(--oklch-green)'
                  : syncStatus === 'saving'
                    ? 'var(--oklch-blue)'
                    : 'var(--oklch-amber)',
            }}
          />
          {syncStatus === 'saving'
            ? '保存中'
            : syncStatus === 'synced'
              ? `已同步 ${lastSavedText}`
              : `已暂存 ${lastSavedText}`}
        </span>

        {/* Pure Kiosk projection mode */}
        <button
          type="button"
          className="bs-tool-btn bs-kiosk-trigger"
          onClick={onEnterKiosk}
          title="一键切换零工具栏纯净 Kiosk 投屏态 (快捷键 F / Esc 返回编辑)"
        >
          <KubaiLineIcon name="maximize" size={13} />
          <span>纯净投屏</span>
          <kbd className="bs-kbd-chip">F</kbd>
        </button>
      </div>
    </header>
  );
};
