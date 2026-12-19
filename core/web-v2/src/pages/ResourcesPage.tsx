import { ResourceContextCard } from '../components/ResourceContextCard';
import { KubaiIcon } from '../components/KubaiIcon';
import { useModelControl } from '../state/modelControl';
import { getCapabilityTheme, type TopologyResponse } from '../types';

export interface ResourcesPageProps {
  topology: TopologyResponse | null;
  onNavigate: (path: string) => void;
  onToast: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}

const DRILL_SCENES: Array<{
  id: string;
  target: string;
  title: string;
  desc: string;
}> = [
  { id: '01', target: '/cameras/CAM-DEMO-01?demo=crowd', title: '大客流拥挤演练', desc: '黎黄陂路高峰人流计数与密度预警' },
  { id: '02', target: '/cameras/CAM-DEMO-01?demo=traffic', title: '步行街超速测速', desc: '电动车/非机动车速度标定与超速框选' },
  { id: '03', target: '/cameras/CAM-DEMO-01?demo=fall', title: '路人跌倒守护', desc: '12 关节无脸姿态跌倒识别与救助提醒' },
  { id: '04', target: '/cameras/CAM-DEMO-01?demo=conflict', title: '激烈肢体冲突', desc: '16 帧时空行为滑窗冲突实时研判' },
  { id: '05', target: '/cameras/CAM-DEMO-01?demo=gather', title: '异常聚集滞留', desc: '归一化空间聚簇与人员驻留计时预警' },
  { id: '06', target: '/cameras/CAM-DEMO-01?demo=knife', title: '管制刀具核验', desc: '双段危险长条物检测与局部特写核验' },
  { id: '07', target: '/track', title: '跨镜轨迹还原', desc: '无头脸衣着特征跨镜重识别追踪' },
  { id: '08', target: '/cameras/CAM-DEMO-01?demo=mask_parcel', title: '遮面与大件核查', desc: '核准时段蒙面遮挡与超大件携行识别' },
  { id: '09', target: '/search', title: '语图快搜实测', desc: '240 张实拍街景语义图文检索' },
];

export function ResourcesPage({ topology, onNavigate, onToast }: ResourcesPageProps) {
  const { isModelLoaded, setModelLoaded } = useModelControl();
  const services = topology?.services ?? [];
  const onlineLoadedCount = services.filter(
    (s) => isModelLoaded(s.serviceId) && (s.process.daemonAlive ?? s.process.online),
  ).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.12fr) minmax(0, 1fr)', gap: 14, alignItems: 'start' }}>
        <ResourceContextCard topology={topology} onNavigate={onNavigate} onToast={onToast} />

        {/* Full 9-Scenario Rehearsal Launcher + Live Synchronized 9-Process Heartbeat */}
        <section className="v-panel" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <KubaiIcon name="activity" size={16} color="#00B0C2" trigger="none" />
              <span style={{ fontWeight: 600, fontSize: 13.5, color: 'var(--ink-primary)' }}>
                9 类实战场景一键联动演练
              </span>
            </div>
            <span className="status-pill" style={{ background: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}>
              9 项全覆盖 · 直达实景
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
            {DRILL_SCENES.map((sc) => {
              const theme = getCapabilityTheme(sc.id);
              const loaded = isModelLoaded(sc.id);
              return (
                <button
                  key={sc.id}
                  type="button"
                  className="drill-card-btn"
                  style={{ opacity: loaded ? 1 : 0.72 }}
                  onClick={() => {
                    if (!loaded) {
                      onToast('warn', `「${theme.name}」当前已挂起释放，可先在算力面板恢复加载`);
                    } else if (sc.target.startsWith('/cameras/')) {
                      onToast('info', `正在切换至「${sc.title}」实景监测`);
                    }
                    onNavigate(sc.target);
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%' }}>
                    <KubaiIcon name={theme.icon} size={14} color={loaded ? theme.solid : '#94A3B8'} trigger="none" />
                    <strong style={{ fontSize: 12.5, color: 'var(--ink-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {sc.title}
                    </strong>
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--ink-muted)', textAlign: 'left', lineHeight: 1.38 }}>
                    {sc.desc}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Per-service latency & memory table — 100% synchronized with model load/unload state */}
          <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-secondary)' }}>
                9 大本地离线推理进程实时心跳
              </span>
              <span className="tnum" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                在线运行 {onlineLoadedCount} / {services.length || 9}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
              {services.map((s) => {
                const theme = getCapabilityTheme(s.serviceId);
                const loaded = isModelLoaded(s.serviceId);
                const daemonOnline = s.process.daemonAlive ?? s.process.online;
                const activeOnline = loaded && daemonOnline;
                const shortName = s.name.replace(/^#\d{2}\s*/, '');
                return (
                  <div
                    key={s.serviceId}
                    data-service-heartbeat={s.serviceId}
                    data-loaded={loaded ? 'true' : 'false'}
                    className="tnum"
                    style={{
                      padding: '6px 8px',
                      borderRadius: 7,
                      border: '1px solid var(--border-subtle)',
                      background: loaded ? 'var(--bg-canvas)' : 'var(--bg-subtle)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 4,
                      fontSize: 11.5,
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        fontWeight: 600,
                        color: loaded ? 'var(--ink-primary)' : 'var(--ink-muted)',
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <i
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: '50%',
                          background: activeOnline ? theme.solid : '#94A3B8',
                          display: 'inline-block',
                          flexShrink: 0,
                        }}
                      />
                      {shortName}
                    </span>

                    {!loaded ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        <span style={{ color: 'var(--ink-muted)', fontSize: 11 }}>已挂起释放</span>
                        <button
                          type="button"
                          onClick={() => {
                            setModelLoaded(s.serviceId, true);
                            onToast('success', `已恢复加载「${shortName}」模型，进程心跳同步上线`);
                          }}
                          style={{
                            border: '1px solid var(--border-hairline)',
                            background: 'var(--bg-panel)',
                            color: 'var(--ink-primary)',
                            borderRadius: 4,
                            padding: '1px 5px',
                            fontSize: 11,
                            fontWeight: 500,
                            cursor: 'pointer',
                            lineHeight: 1.3,
                          }}
                          title={`一键恢复加载「${shortName}」模型`}
                        >
                          恢复
                        </button>
                      </span>
                    ) : (
                      <span
                        style={{
                          color: activeOnline ? 'var(--sem-green-ink)' : 'var(--ink-muted)',
                          flexShrink: 0,
                        }}
                      >
                        {activeOnline ? `${s.process.pingMs || 2}ms` : '离线'}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
