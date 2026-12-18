import React from 'react';
import type { BigScreenSnapshotData } from '../api';
import { type BigScreenTheme, type BigScreenWidgetItem, WIDGET_CATALOG } from '../schema';
import { KubaiLayeredIcon } from '../icons/KubaiIcon';
import { AmapPulseWidget } from './AmapPulseWidget';
import { AlertTickerWidget } from './AlertTickerWidget';
import {
  CanvasGroupBannerWidget,
  DutyClockWidget,
  KpiStatWidget,
  ResponseSlaWidget,
} from './KpiAndSlaWidgets';
import {
  AlertCategoryChartWidget,
  CameraHealthMatrixWidget,
  FlowTrendAreaWidget,
  ZoneCrowdingBarsWidget,
} from './TrendAndMatrixWidgets';

interface Props {
  item: BigScreenWidgetItem;
  snapshot: BigScreenSnapshotData;
  theme: BigScreenTheme;
  isEditing: boolean;
  linkedCameraId?: string | null;
  onLinkCamera?: (cameraId: string | null) => void;
  onUpdateProps?: (
    id: string,
    propPatch: Record<string, unknown>,
    titlePatch?: string,
    fontScalePatch?: number
  ) => void;
}

export const WidgetContent: React.FC<Props> = ({
  item,
  snapshot,
  theme,
  isEditing,
  linkedCameraId = null,
  onLinkCamera,
  onUpdateProps,
}) => {
  const catalog = WIDGET_CATALOG.find((c) => c.type === item.type);
  const hideHeader =
    item.type === 'duty-clock-placard' ||
    item.type === 'canvas-group-banner' ||
    Boolean(item.props.hideHeader);

  const handlePropUpdate = onUpdateProps
    ? (patch: Record<string, unknown>, title?: string) => onUpdateProps(item.id, patch, title)
    : undefined;

  const renderBody = () => {
    switch (item.type) {
      case 'amap-alert-pulse':
        return (
          <AmapPulseWidget
            snapshot={snapshot}
            theme={theme}
            isEditing={isEditing}
            linkedCameraId={linkedCameraId}
            propsConfig={item.props}
            onLinkCamera={onLinkCamera}
            onUpdateProps={handlePropUpdate}
          />
        );
      case 'alert-ticker-stream':
        return (
          <AlertTickerWidget
            snapshot={snapshot}
            propsConfig={item.props}
            linkedCameraId={linkedCameraId}
            onLinkCamera={onLinkCamera}
          />
        );
      case 'kpi-stat-card':
        return <KpiStatWidget snapshot={snapshot} propsConfig={item.props} />;
      case 'flow-trend-area':
        return <FlowTrendAreaWidget snapshot={snapshot} propsConfig={item.props} />;
      case 'alert-category-chart':
        return (
          <AlertCategoryChartWidget
            snapshot={snapshot}
            propsConfig={item.props}
            onUpdateProps={handlePropUpdate}
          />
        );
      case 'camera-health-matrix':
        return (
          <CameraHealthMatrixWidget
            snapshot={snapshot}
            linkedCameraId={linkedCameraId}
            onLinkCamera={onLinkCamera}
          />
        );
      case 'duty-clock-placard':
        return <DutyClockWidget snapshot={snapshot} title={item.title} propsConfig={item.props} />;
      case 'zone-crowding-bars':
        return (
          <ZoneCrowdingBarsWidget
            snapshot={snapshot}
            propsConfig={item.props}
            linkedCameraId={linkedCameraId}
            onLinkCamera={onLinkCamera}
          />
        );
      case 'response-sla-card':
        return <ResponseSlaWidget snapshot={snapshot} propsConfig={item.props} />;
      case 'canvas-group-banner':
        return (
          <CanvasGroupBannerWidget
            title={item.title}
            propsConfig={item.props}
            isEditing={isEditing}
            onUpdateProps={handlePropUpdate}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div
      className={`bs-widget-shell ${item.transparentCard ? 'is-glass' : ''}`}
      style={{ '--widget-font-scale': item.fontScale ?? 1 } as React.CSSProperties}
    >
      {!hideHeader && (
        <div className="bs-widget-header bs-drag-handle">
          <div className="bs-widget-header-left">
            {catalog && <KubaiLayeredIcon name={catalog.icon} size={16} />}
            <span className="bs-widget-eyebrow">{item.title}</span>
          </div>
          {item.free.locked && isEditing && (
            <span className="bs-widget-lock-pill">已锁定</span>
          )}
        </div>
      )}
      <div className={`bs-widget-body ${hideHeader ? 'is-full bs-drag-handle' : ''}`}>
        {renderBody()}
      </div>
    </div>
  );
};
