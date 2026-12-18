import React from 'react';
import type { BigScreenWidgetItem } from './schema';
import { KubaiLineIcon } from './icons/KubaiIcon';

interface Props {
  item: BigScreenWidgetItem;
  onClose: () => void;
  onUpdateProps: (id: string, propPatch: Record<string, unknown>, titlePatch?: string, fontScalePatch?: number) => void;
}

const FONT_STEPS = [
  { label: '小', val: 0.9 },
  { label: '标准', val: 1.0 },
  { label: '较大', val: 1.15 },
  { label: '大号', val: 1.3 },
  { label: '特大', val: 1.45 },
];

const KPI_METRICS = [
  { key: 'today_crowd', label: '今日总客流', unit: '人次', hue: 250 },
  { key: 'online_cameras', label: '在线镜头', unit: '路', hue: 160 },
  { key: 'pending_reviews', label: '待确认提示', unit: '条', hue: 75 },
  { key: 'resolution_rate', label: '复核闭环率', unit: '%', hue: 160 },
];

export const WidgetConfigPopover: React.FC<Props> = ({ item, onClose, onUpdateProps }) => {
  const curFont = item.fontScale ?? 1.0;

  return (
    <div
      className="bs-cfg-popover"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="bs-cfg-head">
        <span className="bs-cfg-title">组件选项配置</span>
        <button
          type="button"
          className="bs-icon-btn bs-icon-ghost"
          onClick={onClose}
          aria-label="关闭配置"
        >
          <KubaiLineIcon name="x" size={13} />
        </button>
      </div>

      <div className="bs-cfg-field">
        <label className="bs-cfg-label">卡片标题</label>
        <input
          className="bs-cfg-input"
          value={item.title}
          onChange={(e) => onUpdateProps(item.id, {}, e.target.value)}
        />
      </div>

      <div className="bs-cfg-field">
        <div className="bs-cfg-label-row">
          <label className="bs-cfg-label">单卡字号缩放</label>
          <span className="bs-cfg-val bs-num">{Math.round(curFont * 100)}%</span>
        </div>
        <div className="bs-cfg-chip-row">
          {FONT_STEPS.map((s) => (
            <button
              key={s.val}
              type="button"
              className={`bs-opt-chip ${Math.abs(curFont - s.val) < 0.03 ? 'is-active' : ''}`}
              onClick={() => onUpdateProps(item.id, {}, undefined, s.val)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {item.type === 'kpi-stat-card' && (
        <div className="bs-cfg-field">
          <label className="bs-cfg-label">绑定指标</label>
          <div className="bs-cfg-chip-grid">
            {KPI_METRICS.map((m) => (
              <button
                key={m.key}
                type="button"
                className={`bs-opt-chip ${item.props.metric === m.key ? 'is-active' : ''}`}
                onClick={() =>
                  onUpdateProps(item.id, { metric: m.key, unit: m.unit, hue: m.hue }, m.label)
                }
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {item.type === 'amap-alert-pulse' && (
        <div className="bs-cfg-field">
          <label className="bs-cfg-label">地图图层与点位锁定</label>
          <div className="bs-cfg-chip-grid">
            <button
              type="button"
              className={`bs-opt-chip ${item.props.showFovCone !== false ? 'is-active' : ''}`}
              onClick={() => onUpdateProps(item.id, { showFovCone: item.props.showFovCone === false })}
            >
              朝向扇区
            </button>
            <button
              type="button"
              className={`bs-opt-chip ${Boolean(item.props.heatmapOverlay) ? 'is-active' : ''}`}
              onClick={() => onUpdateProps(item.id, { heatmapOverlay: !item.props.heatmapOverlay })}
            >
              密度热区
            </button>
            <button
              type="button"
              className={`bs-opt-chip ${Boolean(item.props.pinsLocked) ? 'is-active' : ''}`}
              onClick={() => onUpdateProps(item.id, { pinsLocked: !item.props.pinsLocked })}
            >
              {item.props.pinsLocked ? '点位已锁定' : '锁定点位'}
            </button>
            <button
              type="button"
              className={`bs-opt-chip ${Boolean(item.props.hideHeader) ? 'is-active' : ''}`}
              onClick={() => onUpdateProps(item.id, { hideHeader: !item.props.hideHeader })}
            >
              无顶栏全幅
            </button>
          </div>
        </div>
      )}

      {item.type === 'alert-ticker-stream' && (
        <div className="bs-cfg-field">
          <label className="bs-cfg-label">显示范围</label>
          <div className="bs-cfg-chip-row">
            <button
              type="button"
              className={`bs-opt-chip ${!item.props.priorityOnly ? 'is-active' : ''}`}
              onClick={() => onUpdateProps(item.id, { priorityOnly: false })}
            >
              全部预警
            </button>
            <button
              type="button"
              className={`bs-opt-chip ${Boolean(item.props.priorityOnly) ? 'is-active' : ''}`}
              onClick={() => onUpdateProps(item.id, { priorityOnly: true })}
            >
              仅紧急与待确认
            </button>
          </div>
        </div>
      )}

      {item.type === 'flow-trend-area' && (
        <div className="bs-cfg-field">
          <label className="bs-cfg-label">序列模式</label>
          <div className="bs-cfg-chip-row">
            <button
              type="button"
              className={`bs-opt-chip ${item.props.dualAxis !== false ? 'is-active' : ''}`}
              onClick={() => onUpdateProps(item.id, { dualAxis: true })}
            >
              客流 + 车流双轴
            </button>
            <button
              type="button"
              className={`bs-opt-chip ${item.props.dualAxis === false ? 'is-active' : ''}`}
              onClick={() => onUpdateProps(item.id, { dualAxis: false })}
            >
              仅客流趋势
            </button>
          </div>
        </div>
      )}

      {item.type === 'alert-category-chart' && (
        <div className="bs-cfg-field">
          <label className="bs-cfg-label">图表形态</label>
          <div className="bs-cfg-chip-row">
            <button
              type="button"
              className={`bs-opt-chip ${item.props.variant !== 'bar' ? 'is-active' : ''}`}
              onClick={() => onUpdateProps(item.id, { variant: 'donut' })}
            >
              分段圆环图
            </button>
            <button
              type="button"
              className={`bs-opt-chip ${item.props.variant === 'bar' ? 'is-active' : ''}`}
              onClick={() => onUpdateProps(item.id, { variant: 'bar' })}
            >
              横向条形排行
            </button>
          </div>
        </div>
      )}

      {item.type === 'zone-crowding-bars' && (
        <div className="bs-cfg-field">
          <label className="bs-cfg-label">承载警戒线</label>
          <div className="bs-cfg-chip-row">
            {[65, 75, 85].map((th) => (
              <button
                key={th}
                type="button"
                className={`bs-opt-chip ${Number(item.props.warnThresholdPct ?? 75) === th ? 'is-active' : ''}`}
                onClick={() => onUpdateProps(item.id, { warnThresholdPct: th })}
              >
                {th}%
              </button>
            ))}
          </div>
        </div>
      )}

      {item.type === 'duty-clock-placard' && (
        <div className="bs-cfg-field">
          <label className="bs-cfg-label">勤务等级</label>
          <div className="bs-cfg-chip-row">
            {['常态一级巡防', '二级大客流响应', '一级紧急响应'].map((lv) => (
              <button
                key={lv}
                type="button"
                className={`bs-opt-chip ${item.props.dutyLevel === lv ? 'is-active' : ''}`}
                onClick={() => onUpdateProps(item.id, { dutyLevel: lv })}
              >
                {lv}
              </button>
            ))}
          </div>
        </div>
      )}

      {item.type === 'canvas-group-banner' && (
        <div className="bs-cfg-field">
          <label className="bs-cfg-label">副标题说明</label>
          <input
            className="bs-cfg-input"
            value={String(item.props.subtitle ?? '')}
            onChange={(e) => onUpdateProps(item.id, { subtitle: e.target.value })}
          />
        </div>
      )}
    </div>
  );
};
