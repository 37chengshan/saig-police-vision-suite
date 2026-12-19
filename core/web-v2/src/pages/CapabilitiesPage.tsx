import * as React from 'react';
import { api } from '../api/client';
import { BindingPopover } from '../components/BindingPopover';
import { KubaiIcon } from '../components/KubaiIcon';
import { SortableTh, useTableSort } from '../components/TableSort';
import { getThresholdSummary, useModelControl, type ModelThresholds } from '../state/modelControl';
import {
  getCapabilityTheme,
  getStandaloneWorkbenchUrl,
  type CameraListItem,
  type TopologyResponse,
  type TopologyServiceNode,
} from '../types';

export interface CapabilitiesPageProps {
  topology: TopologyResponse | null;
  cameras: CameraListItem[];
  highlightedServiceId: string | null;
  onRefresh: () => Promise<void>;
  onNavigate: (path: string) => void;
  onToast: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}

const CATEGORY_TABS = [
  { key: 'all', label: '全部功能' },
  { key: 'crowd', label: '客流态势' },
  { key: 'traffic', label: '交通秩序' },
  { key: 'safety', label: '救助守护' },
  { key: 'security', label: '治安防控' },
  { key: 'search', label: '跨域检索' },
];

export function CapabilitiesPage({
  topology,
  cameras,
  highlightedServiceId,
  onRefresh,
  onNavigate,
  onToast,
}: CapabilitiesPageProps) {
  const { isModelLoaded, setModelLoaded, thresholds, updateThreshold, resetThresholds } = useModelControl();
  const [search, setSearch] = React.useState('');
  const [catFilter, setCatFilter] = React.useState('all');
  const [expandedId, setExpandedId] = React.useState<string | null>(highlightedServiceId);
  const [popoverState, setPopoverState] = React.useState<{
    service: TopologyServiceNode;
    rect: DOMRect;
  } | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (highlightedServiceId) {
      setExpandedId(highlightedServiceId);
    }
  }, [highlightedServiceId]);

  const camMap = React.useMemo(() => {
    const m = new Map<string, CameraListItem>();
    for (const c of cameras) m.set(c.camera.id, c);
    return m;
  }, [cameras]);

  const services = React.useMemo(() => {
    const list = topology?.services ?? [];
    const q = search.trim().toLowerCase();
    return list.filter((s) => {
      if (catFilter !== 'all' && s.category !== catFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.model.name.toLowerCase().includes(q) ||
        String(s.process.port).includes(q)
      );
    });
  }, [topology, search, catFilter]);

  const handleToggleCameraForService = async (
    serviceId: string,
    cameraId: string,
    nextEnabled: boolean,
  ) => {
    setSaving(true);
    try {
      await api.putBindingEdge({ cameraId, serviceId, enabled: nextEnabled });
      await onRefresh();
      const camName = camMap.get(cameraId)?.camera.name ?? cameraId;
      const capName = getCapabilityTheme(serviceId).name;
      onToast('success', `${nextEnabled ? '已绑定' : '已解绑'}：${camName} · ${capName}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '更新绑定失败');
    } finally {
      setSaving(false);
    }
  };

  const onlineCount = topology?.services.filter((s) => s.process.online).length ?? 0;
  const totalBindings = topology?.bindings.filter((b) => b.enabled).length ?? 0;

  const getThresholdNumeric = (serviceId: string, t: ModelThresholds): number => {
    switch (serviceId) {
      case '01':
        return t.crowdWarnCount;
      case '02':
        return t.bikeSpeedLimit;
      case '03':
        return Math.round(t.fallConf * 100);
      case '04':
        return Math.round(t.conflictScore * 100);
      case '05':
        return t.gatherMinPeople;
      case '06':
        return Math.round(t.knifeConf * 100);
      case '07':
        return Math.round(t.reidMinScore * 100);
      case '08':
        return Math.round(t.maskParcelConf * 100);
      case '09':
        return t.clipMinPct;
      default:
        return 0;
    }
  };

  const {
    sort: capSort,
    toggleSort: toggleCapSort,
    sortedRows: sortedServices,
  } = useTableSort(services, {
    capability: (s) => s.name,
    model: (s) => s.model.sizeMb,
    loaded: (s) => {
      if (!isModelLoaded(s.serviceId)) return 1_000_000;
      if (!s.process.online) return 999_999;
      return s.process.pingMs;
    },
    threshold: (s) => getThresholdNumeric(s.serviceId, thresholds),
    cameras: (s) => s.boundCameras.length,
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Top compact compute & service summary strip */}
      <div
        className="v-panel"
        style={{
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <KubaiIcon name="layers" size={16} color="#9B85EA" trigger="parent" />
            <span style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>
              视觉能力全局总表
            </span>
            <span className="v-eyebrow tnum">共 {topology?.services.length ?? 9} 项能力</span>
          </div>
          <span style={{ color: 'var(--border-hairline)' }}>|</span>
          <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
            服务心跳在线：
            <strong className="tnum" style={{ color: 'var(--ink-primary)', marginLeft: 3 }}>
              {onlineCount} / {topology?.services.length ?? 9}
            </strong>
          </span>
          <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
            活跃绑定链路：
            <strong className="tnum" style={{ color: 'var(--ink-primary)', marginLeft: 3 }}>
              {totalBindings} 路
            </strong>
          </span>
          <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
            估算吞吐：
            <strong className="tnum" style={{ color: 'var(--ink-primary)', marginLeft: 3 }}>
              {topology?.budget.activeEstimatedQps ?? 0} / {topology?.budget.globalSafeQps ?? 28} QPS
            </strong>
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div className="v-segmented">
            {CATEGORY_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                className={`v-seg-btn ${catFilter === tab.key ? 'is-active' : ''}`}
                onClick={() => setCatFilter(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="search-box">
            <KubaiIcon name="search" size={13} color="#6B7280" trigger="none" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜功能名、模型或端口..."
            />
          </div>
          <button
            type="button"
            className="v-btn v-btn-xs"
            onClick={() => {
              resetThresholds();
              onToast('info', '已恢复全部 9 项视觉算法默认告警阈值');
            }}
          >
            重置阈值
          </button>
        </div>
      </div>

      {/* Zero-card-wall high-density expandable master table */}
      <section className="v-panel" style={{ overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table className="v-table">
            <thead>
              <tr>
                <th style={{ width: 28 }} />
                <SortableTh sortKey="capability" sort={capSort} onToggle={toggleCapSort} style={{ width: 150 }}>
                  视觉功能
                </SortableTh>
                <SortableTh sortKey="model" sort={capSort} onToggle={toggleCapSort} style={{ width: 220 }}>
                  底层模型与计算设备
                </SortableTh>
                <SortableTh sortKey="loaded" sort={capSort} onToggle={toggleCapSort} style={{ width: 112 }}>
                  模型加载
                </SortableTh>
                <SortableTh sortKey="threshold" sort={capSort} onToggle={toggleCapSort} style={{ width: 175 }}>
                  告警阈值（实时生效）
                </SortableTh>
                <SortableTh sortKey="cameras" sort={capSort} onToggle={toggleCapSort}>
                  已绑定摄像头
                </SortableTh>
                <th style={{ width: 102, textAlign: 'right' }}>绑定管理</th>
              </tr>
            </thead>
            <tbody>
              {sortedServices.map((svc) => {
                const theme = getCapabilityTheme(svc.serviceId);
                const isOpen = expandedId === svc.serviceId;
                const loaded = isModelLoaded(svc.serviceId);
                const boundEdges = (topology?.bindings ?? []).filter(
                  (b) => b.serviceId === svc.serviceId,
                );
                const renderInlineThreshold = () => {
                  switch (svc.serviceId) {
                    case '01':
                      return (
                        <input
                          type="range"
                          min={5}
                          max={60}
                          value={thresholds.crowdWarnCount}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateThreshold('crowdWarnCount', Number(e.target.value))}
                        />
                      );
                    case '02':
                      return (
                        <input
                          type="range"
                          min={5}
                          max={35}
                          value={thresholds.bikeSpeedLimit}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateThreshold('bikeSpeedLimit', Number(e.target.value))}
                        />
                      );
                    case '03':
                      return (
                        <input
                          type="range"
                          min={25}
                          max={90}
                          step={5}
                          value={Math.round(thresholds.fallConf * 100)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateThreshold('fallConf', Number(e.target.value) / 100)}
                        />
                      );
                    case '04':
                      return (
                        <input
                          type="range"
                          min={25}
                          max={90}
                          step={5}
                          value={Math.round(thresholds.conflictScore * 100)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateThreshold('conflictScore', Number(e.target.value) / 100)}
                        />
                      );
                    case '05':
                      return (
                        <input
                          type="range"
                          min={3}
                          max={20}
                          value={thresholds.gatherMinPeople}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateThreshold('gatherMinPeople', Number(e.target.value))}
                        />
                      );
                    case '06':
                      return (
                        <input
                          type="range"
                          min={20}
                          max={90}
                          step={5}
                          value={Math.round(thresholds.knifeConf * 100)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateThreshold('knifeConf', Number(e.target.value) / 100)}
                        />
                      );
                    case '07':
                      return (
                        <input
                          type="range"
                          min={20}
                          max={85}
                          step={5}
                          value={Math.round(thresholds.reidMinScore * 100)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateThreshold('reidMinScore', Number(e.target.value) / 100)}
                        />
                      );
                    case '08':
                      return (
                        <input
                          type="range"
                          min={20}
                          max={90}
                          step={5}
                          value={Math.round(thresholds.maskParcelConf * 100)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateThreshold('maskParcelConf', Number(e.target.value) / 100)}
                        />
                      );
                    default:
                      return (
                        <input
                          type="range"
                          min={10}
                          max={90}
                          step={5}
                          value={thresholds.clipMinPct}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateThreshold('clipMinPct', Number(e.target.value))}
                        />
                      );
                  }
                };
                return (
                  <React.Fragment key={svc.serviceId}>
                    <tr
                      className="is-clickable"
                      data-kubai-trigger
                      style={{
                        background: isOpen ? 'var(--bg-hover)' : undefined,
                      }}
                      onClick={() => setExpandedId(isOpen ? null : svc.serviceId)}
                    >
                      <td style={{ paddingRight: 0 }}>
                        <span
                          style={{
                            display: 'inline-grid',
                            placeItems: 'center',
                            width: 18,
                            height: 18,
                            transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)',
                            transition: 'transform 160ms ease',
                            color: 'var(--ink-muted)',
                          }}
                        >
                          ▸
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <KubaiIcon name={theme.icon} size={18} color={theme.solid} trigger="parent" />
                          <div>
                            <div style={{ fontWeight: 600, color: 'var(--ink-primary)', fontSize: 12.5 }}>
                              {svc.name}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                              {theme.categoryLabel}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 500, color: 'var(--ink-primary)', fontSize: 12 }}>
                          {svc.model.name}
                        </div>
                        <div className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                          {svc.model.sizeMb.toFixed(1)} MB · {svc.model.device}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={loaded}
                            className="v-switch"
                            data-checked={loaded ? 'true' : 'false'}
                            onClick={(e) => {
                              e.stopPropagation();
                              setModelLoaded(svc.serviceId, !loaded);
                              onToast(
                                !loaded ? 'success' : 'info',
                                !loaded
                                  ? `已加载「${svc.name.replace(/^#\d{2}\s*/, '')}」模型`
                                  : `已卸载「${svc.name.replace(/^#\d{2}\s*/, '')}」模型（摄像头已联动停用）`,
                              );
                            }}
                          />
                          <span
                            className="tnum"
                            style={{
                              fontSize: 11,
                              color: loaded && svc.process.online ? 'var(--sem-green-ink)' : 'var(--ink-muted)',
                            }}
                          >
                            {!loaded ? '已卸载' : svc.process.online ? `${svc.process.pingMs}ms` : '离线'}
                          </span>
                        </div>
                      </td>
                      <td>
                        <div className="cap-thresh-cell" onClick={(e) => e.stopPropagation()}>
                          <span className="tnum" style={{ fontSize: 11, fontWeight: 600, color: 'var(--ink-primary)' }}>
                            {getThresholdSummary(svc.serviceId, thresholds)}
                          </span>
                          {renderInlineThreshold()}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', padding: '5px 0' }}>
                          {svc.boundCameras.length === 0 ? (
                            <span style={{ fontSize: 11.5, color: 'var(--ink-subtle)' }}>未绑定摄像头</span>
                          ) : (
                            svc.boundCameras.map((cid) => {
                              const camItem = camMap.get(cid);
                              return (
                                <button
                                  key={cid}
                                  type="button"
                                  className="cap-chip is-link"
                                  style={{
                                    background: theme.tint,
                                    color: theme.ink,
                                    borderColor: 'var(--border-subtle)',
                                  }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onNavigate(`/cameras/${encodeURIComponent(cid)}`);
                                  }}
                                >
                                  <span>{camItem?.camera.name ?? cid}</span>
                                  <span style={{ opacity: 0.7 }}>↗</span>
                                </button>
                              );
                            })
                          )}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <button
                            type="button"
                            className="v-btn v-btn-xs"
                            title={`在新标签页独立打开「${theme.name}」专项工作台 (:${svc.process.port})`}
                            onClick={(e) => {
                              e.stopPropagation();
                              window.open(
                                getStandaloneWorkbenchUrl(svc.serviceId, svc.process.port),
                                '_blank',
                                'noopener,noreferrer',
                              );
                            }}
                          >
                            独立工作台 ↗
                          </button>
                          <button
                            type="button"
                            className="v-btn v-btn-xs"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPopoverState({
                                service: svc,
                                rect: e.currentTarget.getBoundingClientRect(),
                              });
                            }}
                          >
                            增删绑定 ▾
                          </button>
                        </div>
                      </td>
                    </tr>

                    {isOpen && (
                      <tr>
                        <td colSpan={7} style={{ background: 'var(--bg-surface-2)', padding: '10px 16px 12px 38px', height: 'auto' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                              <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                                {theme.description}
                              </span>
                              <span className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                                权重文件：{svc.model.files.join(' · ')} · 协议：{svc.process.adapterCodec}
                              </span>
                            </div>

                            {boundEdges.length > 0 && (
                              <div
                                style={{
                                  display: 'grid',
                                  gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
                                  gap: 8,
                                }}
                              >
                                {boundEdges.map((edge) => {
                                  const cam = camMap.get(edge.cameraId)?.camera;
                                  return (
                                    <div
                                      key={`${edge.cameraId}-${edge.serviceId}`}
                                      style={{
                                        padding: '7px 10px',
                                        borderRadius: 7,
                                        background: 'var(--bg-panel)',
                                        border: '1px solid var(--border-hairline)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: 8,
                                      }}
                                    >
                                      <div
                                        style={{ minWidth: 0, cursor: 'pointer' }}
                                        onClick={() => onNavigate(`/cameras/${encodeURIComponent(edge.cameraId)}`)}
                                      >
                                        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-primary)' }}>
                                          {cam?.name ?? edge.cameraId}
                                        </div>
                                        <div className="tnum" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                                          采样 {edge.sampleHz} Hz · 阈值 {edge.threshold}
                                        </div>
                                      </div>
                                      <button
                                        type="button"
                                        role="switch"
                                        aria-checked={edge.enabled}
                                        className="v-switch"
                                        data-checked={edge.enabled ? 'true' : 'false'}
                                        disabled={saving}
                                        onClick={() =>
                                          handleToggleCameraForService(
                                            svc.serviceId,
                                            edge.cameraId,
                                            !edge.enabled,
                                          )
                                        }
                                      />
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {popoverState && (
        <BindingPopover
          title={`为「${popoverState.service.name}」增删绑定摄像头`}
          subtitle={`${popoverState.service.model.name} · :${popoverState.service.process.port}`}
          anchorRect={popoverState.rect}
          onClose={() => setPopoverState(null)}
          saving={saving}
          items={cameras.map((c) => {
            const latestSvc =
              topology?.services.find((s) => s.serviceId === popoverState.service.serviceId) ??
              popoverState.service;
            return {
              id: c.camera.id,
              label: c.camera.name,
              meta: `${c.camera.id} · ${c.camera.zone}`,
              checked: latestSvc.boundCameras.includes(c.camera.id),
            };
          })}
          onToggle={(cameraId, nextChecked) =>
            handleToggleCameraForService(popoverState.service.serviceId, cameraId, nextChecked)
          }
        />
      )}
    </div>
  );
}
