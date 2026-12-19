import React, { useEffect, useMemo, useRef, useState } from 'react';
import GridLayout, { type Layout } from 'react-grid-layout';
import Moveable from 'react-moveable';
import type { BigScreenSnapshotData } from './api';
import {
  type BigScreenLayoutSchema,
  type BigScreenWidgetItem,
  type DemoScenario,
  type FreePlacement,
  type PublicWidgetType,
  RGL_ROW_HEIGHT,
  type StatusCorner,
  WIDGET_CATALOG,
} from './schema';
import { WidgetContent } from './widgets/WidgetRenderer';
import { WidgetConfigPopover } from './WidgetConfigPopover';
import { GlobalStatusIndicator } from './GlobalStatusIndicator';
import { KubaiLineIcon } from './icons/KubaiIcon';

interface Props {
  layout: BigScreenLayoutSchema;
  snapshot: BigScreenSnapshotData;
  isEditing: boolean;
  scale: number;
  selectedId: string | null;
  linkedCameraId: string | null;
  scenario: DemoScenario;
  draggingWidgetType: PublicWidgetType | null;
  onSelect: (id: string | null) => void;
  onLinkCamera: (cameraId: string | null) => void;
  onGridChange: (updates: Array<{ i: string; x: number; y: number; w: number; h: number }>, pushHistory: boolean) => void;
  onFreeChange: (id: string, patch: Partial<FreePlacement>, pushHistory: boolean) => void;
  onUpdateProps: (
    id: string,
    propPatch: Record<string, unknown>,
    titlePatch?: string,
    fontScalePatch?: number
  ) => void;
  onDropAddWidget: (type: PublicWidgetType, pos: { x?: number; y?: number; pxX?: number; pxY?: number }) => void;
  onRemove: (id: string) => void;
  onDuplicate: (id: string) => void;
  onBringToFront: (id: string) => void;
  onSendToBack: (id: string) => void;
  onToggleLock: (id: string) => void;
  onToggleGlass: (id: string) => void;
  onChangeStatusCorner: (corner: StatusCorner) => void;
  onChangeScenario: (scenario: DemoScenario) => void;
}

export const DualModeStage: React.FC<Props> = ({
  layout,
  snapshot,
  isEditing,
  scale,
  selectedId,
  linkedCameraId,
  scenario,
  draggingWidgetType,
  onSelect,
  onLinkCamera,
  onGridChange,
  onFreeChange,
  onUpdateProps,
  onDropAddWidget,
  onRemove,
  onDuplicate,
  onBringToFront,
  onSendToBack,
  onToggleLock,
  onToggleGlass,
  onChangeStatusCorner,
  onChangeScenario,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const moveableRef = useRef<Moveable>(null);
  const pendingDragEventRef = useRef<MouseEvent | null>(null);
  const [altPressed, setAltPressed] = useState(false);
  const [configOpenId, setConfigOpenId] = useState<string | null>(null);
  const [moveableTarget, setMoveableTarget] = useState<HTMLElement | null>(null);
  const freeDragStateRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') setAltPressed(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') setAltPressed(false);
    };
    const onBlur = () => setAltPressed(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  useEffect(() => {
    if (configOpenId && configOpenId !== selectedId) {
      setConfigOpenId(null);
    }
  }, [selectedId, configOpenId]);

  const selectedItem = useMemo(
    () => layout.items.find((it) => it.id === selectedId) ?? null,
    [layout.items, selectedId]
  );

  useEffect(() => {
    if (!isEditing || layout.snapMode !== 'free' || !selectedId) {
      pendingDragEventRef.current = null;
      setMoveableTarget(null);
      return;
    }
    const el = cardRefs.current.get(selectedId) ?? null;
    setMoveableTarget(el);
  }, [isEditing, layout.snapMode, selectedId, layout.items]);

  // Immediate handoff for first-press drag on an unselected card once Moveable ref attaches
  useEffect(() => {
    if (!pendingDragEventRef.current || !moveableTarget || !selectedItem || selectedItem.free.locked) {
      return;
    }
    const ev = pendingDragEventRef.current;
    const rafId = requestAnimationFrame(() => {
      if (pendingDragEventRef.current === ev && moveableRef.current) {
        pendingDragEventRef.current = null;
        moveableRef.current.dragStart(ev);
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [selectedItem, moveableTarget]);

  const elementGuidelines = useMemo(() => {
    if (!isEditing || layout.snapMode !== 'free') return [];
    const list: HTMLElement[] = [];
    cardRefs.current.forEach((el, id) => {
      if (id !== selectedId && el) list.push(el);
    });
    return list;
  }, [isEditing, layout.snapMode, selectedId, layout.items]);

  const rglLayouts: Layout[] = useMemo(
    () =>
      layout.items.map((it) => ({
        i: it.id,
        x: it.grid.x,
        y: it.grid.y,
        w: it.grid.w,
        h: it.grid.h,
        minW: it.grid.minW,
        minH: it.grid.minH,
        static: !isEditing || Boolean(it.free.locked),
      })),
    [layout.items, isEditing]
  );

  const droppingItem = useMemo(() => {
    const catalog = draggingWidgetType
      ? WIDGET_CATALOG.find((c) => c.type === draggingWidgetType)
      : null;
    return {
      i: '__dropping__',
      w: catalog?.defaultGrid.w ?? 6,
      h: catalog?.defaultGrid.h ?? 6,
    };
  }, [draggingWidgetType]);

  const commitRgl = (next: Layout[], pushHistory: boolean) => {
    const filtered = next.filter((l) => l.i !== '__dropping__');
    onGridChange(
      filtered.map((l) => ({ i: l.i, x: l.x, y: l.y, w: l.w, h: l.h })),
      pushHistory
    );
  };

  const renderMicroToolbar = (item: BigScreenWidgetItem, isFree: boolean) => {
    const placeInside = isFree ? item.free.pxY < 54 : item.grid.y === 0;
    const isCfgOpen = configOpenId === item.id;
    return (
      <>
        <div
          className={`bs-micro-toolbar ${placeInside ? 'is-inside' : ''}`}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className={`bs-micro-btn ${isCfgOpen ? 'is-active' : ''}`}
            onClick={() => setConfigOpenId((cur) => (cur === item.id ? null : item.id))}
            title="打开组件配置（标题、单卡字号、绑定选项）"
          >
            <KubaiLineIcon name="pencil" size={12} />
            <span>配置</span>
          </button>
          <span className="bs-micro-sep" />
          {isFree && (
            <>
              <button
                type="button"
                className="bs-micro-btn"
                onClick={() => onBringToFront(item.id)}
                title={`置顶图层 (当前 z:${item.free.zIndex})`}
              >
                <KubaiLineIcon name="arrow-up-to-line" size={12} />
                <span>置顶</span>
              </button>
              <button
                type="button"
                className="bs-micro-btn"
                onClick={() => onSendToBack(item.id)}
                title="置底图层（适合地图底板）"
              >
                <KubaiLineIcon name="arrow-down-to-line" size={12} />
                <span>置底</span>
              </button>
              <button
                type="button"
                className={`bs-micro-btn ${item.free.locked ? 'is-active' : ''}`}
                onClick={() => onToggleLock(item.id)}
                title={item.free.locked ? '解锁位置' : '锁定位置防误拖'}
              >
                <KubaiLineIcon name={item.free.locked ? 'lock' : 'lock-open'} size={12} />
                <span>{item.free.locked ? '已锁' : '锁定'}</span>
              </button>
              <button
                type="button"
                className={`bs-micro-btn ${item.transparentCard ? 'is-active' : ''}`}
                onClick={() => onToggleGlass(item.id)}
                title="切换半透明毛玻璃浮卡（适合叠放在地图上）"
              >
                <KubaiLineIcon name="layers" size={12} />
                <span>浮卡</span>
              </button>
              <span className="bs-micro-sep" />
            </>
          )}
          <button
            type="button"
            className="bs-micro-btn"
            onClick={() => onDuplicate(item.id)}
            title="复制组件"
          >
            <KubaiLineIcon name="copy" size={12} />
          </button>
          <button
            type="button"
            className="bs-micro-btn is-danger"
            onClick={() => onRemove(item.id)}
            title="移除组件"
          >
            <KubaiLineIcon name="trash" size={12} />
          </button>
        </div>

        {isCfgOpen && (
          <WidgetConfigPopover
            item={item}
            onClose={() => setConfigOpenId(null)}
            onUpdateProps={onUpdateProps}
          />
        )}
      </>
    );
  };

  return (
    <div
      ref={stageRef}
      className={`bs-stage ${isEditing ? 'is-editing' : 'is-kiosk'} mode-${layout.snapMode}`}
      style={
        {
          width: layout.stage.baseWidth,
          height: layout.stage.baseHeight,
          transform: `scale(${scale})`,
          '--bs-font-scale': layout.fontScale ?? 1.0,
          '--bs-stage-scale': scale,
        } as React.CSSProperties
      }
      onMouseDown={(e) => {
        if (e.target === stageRef.current) {
          onSelect(null);
          setConfigOpenId(null);
        }
      }}
      onDragOver={(e) => {
        if (isEditing && layout.snapMode === 'free') {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={(e) => {
        if (!isEditing || layout.snapMode !== 'free') return;
        e.preventDefault();
        const type = (e.dataTransfer.getData('application/x-saig-widget') ||
          e.dataTransfer.getData('text/plain')) as PublicWidgetType;
        if (!type || !stageRef.current) return;
        const rect = stageRef.current.getBoundingClientRect();
        const pxX = (e.clientX - rect.left) / scale;
        const pxY = (e.clientY - rect.top) / scale;
        onDropAddWidget(type, { pxX: pxX - 180, pxY: pxY - 80 });
      }}
    >
      {layout.snapMode === 'grid' ? (
        <GridLayout
          className="bs-rgl-grid"
          layout={rglLayouts}
          cols={layout.stage.cols}
          rowHeight={RGL_ROW_HEIGHT}
          width={layout.stage.baseWidth}
          margin={[layout.stage.gap, layout.stage.gap]}
          containerPadding={[layout.stage.padding, layout.stage.padding]}
          transformScale={scale}
          compactType="vertical"
          preventCollision={false}
          isDraggable={isEditing}
          isResizable={isEditing}
          isDroppable={isEditing}
          droppingItem={droppingItem}
          draggableHandle=".bs-drag-handle"
          resizeHandles={isEditing ? ['se', 'e', 's', 'sw', 'ne', 'nw', 'w', 'n'] : []}
          onDragStop={(next) => commitRgl(next, true)}
          onResizeStop={(next) => commitRgl(next, true)}
          onDrop={(_next, item, e) => {
            const de = e as unknown as DragEvent;
            const type = (de?.dataTransfer?.getData('application/x-saig-widget') ||
              draggingWidgetType) as PublicWidgetType;
            if (type) {
              onDropAddWidget(type, { x: item.x, y: item.y });
            }
          }}
        >
          {layout.items.map((item) => {
            const isSelected = isEditing && selectedId === item.id;
            return (
              <div
                key={item.id}
                data-widget-id={item.id}
                className={`bs-card-frame ${isSelected ? 'is-selected' : ''} ${item.free.locked ? 'is-locked' : ''}`}
                onMouseDown={() => {
                  if (isEditing) onSelect(item.id);
                }}
              >
                {isSelected && renderMicroToolbar(item, false)}
                <WidgetContent
                  item={item}
                  snapshot={snapshot}
                  theme={layout.theme}
                  isEditing={isEditing}
                  linkedCameraId={linkedCameraId}
                  onLinkCamera={onLinkCamera}
                  onUpdateProps={onUpdateProps}
                />
              </div>
            );
          })}
        </GridLayout>
      ) : (
        <div
          className="bs-free-layer"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              onSelect(null);
              setConfigOpenId(null);
            }
          }}
        >
          {layout.items.map((item) => {
            const isSelected = isEditing && selectedId === item.id;
            return (
              <div
                key={item.id}
                data-widget-id={item.id}
                ref={(el) => {
                  if (el) cardRefs.current.set(item.id, el);
                  else cardRefs.current.delete(item.id);
                }}
                className={`bs-free-item bs-card-frame ${isSelected ? 'is-selected' : ''} ${
                  item.free.locked ? 'is-locked' : ''
                }`}
                style={{
                  width: item.free.pxW,
                  height: item.free.pxH,
                  transform: `translate3d(${item.free.pxX}px, ${item.free.pxY}px, 0)`,
                  zIndex: item.free.zIndex,
                }}
                onMouseDown={(e) => {
                  if (!isEditing) return;
                  e.stopPropagation();
                  const hitEl = e.target as HTMLElement | null;
                  const isInteractiveControl = Boolean(
                    hitEl?.closest(
                      'button, input, select, textarea, a, .bs-micro-toolbar, .bs-config-popover, .leaflet-control'
                    )
                  );
                  if (selectedId !== item.id) {
                    const cardEl = cardRefs.current.get(item.id) ?? e.currentTarget;
                    setMoveableTarget(cardEl);
                    onSelect(item.id);
                    if (!item.free.locked && !isInteractiveControl && e.button === 0) {
                      const nativeEvent = e.nativeEvent;
                      pendingDragEventRef.current = nativeEvent;
                      const cancelIfReleased = () => {
                        if (pendingDragEventRef.current === nativeEvent) {
                          pendingDragEventRef.current = null;
                        }
                      };
                      window.addEventListener('mouseup', cancelIfReleased, { once: true });
                      requestAnimationFrame(() => {
                        if (pendingDragEventRef.current === nativeEvent && moveableRef.current) {
                          pendingDragEventRef.current = null;
                          moveableRef.current.dragStart(nativeEvent);
                        }
                      });
                    }
                  }
                }}
              >
                {isSelected && renderMicroToolbar(item, true)}
                <WidgetContent
                  item={item}
                  snapshot={snapshot}
                  theme={layout.theme}
                  isEditing={isEditing}
                  linkedCameraId={linkedCameraId}
                  onLinkCamera={onLinkCamera}
                  onUpdateProps={onUpdateProps}
                />
              </div>
            );
          })}

          {isEditing && moveableTarget && selectedItem && (
            <Moveable
              ref={moveableRef}
              key={`${selectedItem.id}-${selectedItem.free.locked ? 'lock' : 'free'}`}
              target={moveableTarget}
              container={stageRef.current}
              draggable={!selectedItem.free.locked}
              resizable={!selectedItem.free.locked}
              throttleDrag={1}
              throttleResize={1}
              renderDirections={
                selectedItem.free.locked ? [] : ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se']
              }
              edge={false}
              origin={false}
              zoom={1 / Math.max(0.4, scale)}
              snappable={layout.showAlignmentGuides && !altPressed}
              snapThreshold={6}
              isDisplaySnapDigit={true}
              isDisplayInnerSnapDigit={true}
              snapGap={true}
              snapDirections={{
                top: true,
                left: true,
                bottom: true,
                right: true,
                center: true,
                middle: true,
              }}
              elementSnapDirections={{
                top: true,
                left: true,
                bottom: true,
                right: true,
                center: true,
                middle: true,
              }}
              elementGuidelines={elementGuidelines}
              verticalGuidelines={[16, 960, 1904]}
              horizontalGuidelines={[16, 540, 1064]}
              bounds={{ left: 0, top: 0, right: 1920, bottom: 1080 }}
              onDragStart={({ set }) => {
                freeDragStateRef.current = {
                  x: selectedItem.free.pxX,
                  y: selectedItem.free.pxY,
                  w: selectedItem.free.pxW,
                  h: selectedItem.free.pxH,
                };
                set([selectedItem.free.pxX, selectedItem.free.pxY]);
              }}
              onDrag={({ target, beforeTranslate }) => {
                const nx = Math.round(Math.max(0, Math.min(1920 - selectedItem.free.pxW, beforeTranslate[0])));
                const ny = Math.round(Math.max(0, Math.min(1080 - selectedItem.free.pxH, beforeTranslate[1])));
                target.style.transform = `translate3d(${nx}px, ${ny}px, 0)`;
                freeDragStateRef.current = {
                  x: nx,
                  y: ny,
                  w: selectedItem.free.pxW,
                  h: selectedItem.free.pxH,
                };
              }}
              onDragEnd={({ isDrag }) => {
                if (!isDrag || !freeDragStateRef.current) return;
                onFreeChange(
                  selectedItem.id,
                  {
                    pxX: freeDragStateRef.current.x,
                    pxY: freeDragStateRef.current.y,
                  },
                  true
                );
              }}
              onResizeStart={({ setOrigin, dragStart }) => {
                setOrigin(['%', '%']);
                freeDragStateRef.current = {
                  x: selectedItem.free.pxX,
                  y: selectedItem.free.pxY,
                  w: selectedItem.free.pxW,
                  h: selectedItem.free.pxH,
                };
                if (dragStart) {
                  dragStart.set([selectedItem.free.pxX, selectedItem.free.pxY]);
                }
              }}
              onResize={({ target, width, height, drag }) => {
                const nw = Math.round(Math.max(selectedItem.free.minPxW, Math.min(1920, width)));
                const nh = Math.round(Math.max(selectedItem.free.minPxH, Math.min(1080, height)));
                const nx = Math.round(Math.max(0, Math.min(1920 - nw, drag.beforeTranslate[0])));
                const ny = Math.round(Math.max(0, Math.min(1080 - nh, drag.beforeTranslate[1])));
                target.style.width = `${nw}px`;
                target.style.height = `${nh}px`;
                target.style.transform = `translate3d(${nx}px, ${ny}px, 0)`;
                freeDragStateRef.current = { x: nx, y: ny, w: nw, h: nh };
              }}
              onResizeEnd={({ isDrag }) => {
                if (!isDrag || !freeDragStateRef.current) return;
                onFreeChange(
                  selectedItem.id,
                  {
                    pxX: freeDragStateRef.current.x,
                    pxY: freeDragStateRef.current.y,
                    pxW: freeDragStateRef.current.w,
                    pxH: freeDragStateRef.current.h,
                  },
                  true
                );
              }}
            />
          )}
        </div>
      )}

      {/* Prominent Global Health & Emergency Status Indicator (visible in both Edit & Kiosk) */}
      <GlobalStatusIndicator
        snapshot={snapshot}
        corner={layout.statusCorner ?? 'bottom-right'}
        scenario={scenario}
        isEditing={isEditing}
        onChangeCorner={onChangeStatusCorner}
        onChangeScenario={onChangeScenario}
      />
    </div>
  );
};
