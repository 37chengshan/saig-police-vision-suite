import { ResourceContextCard } from '../components/ResourceContextCard';
import { KubaiIcon } from '../components/KubaiIcon';
import { getCapabilityTheme, type TopologyResponse } from '../types';

export interface ResourcesPageProps {
  topology: TopologyResponse | null;
  onNavigate: (path: string) => void;
  onToast: (tone: 'success' | 'error' | 'info' | 'warn', text: string) => void;
}

const DRILL_SCENES = [
  { id: '01', clip: 'crowd', title: '大客流拥挤演练', desc: '测试黎黄陂路高峰人流计数与密度预警' },
  { id: '02', clip: 'traffic', title: '步行街超速测速', desc: '测试电动车/非机动车速度标定与超速框选' },
  { id: '03', clip: 'fall', title: '路人跌倒守护', desc: '测试 12 关节无脸姿态跌倒识别' },
  { id: '04', clip: 'conflict', title: '激烈肢体冲突', desc: '测试 S3D 16 帧滑窗动作冲突研判' },
  { id: '08', clip: 'mask_parcel', title: '遮面与超大件核查', desc: '测试口罩蒙面/大件携行实时识别' },
  { id: '09', clip: 'search', title: '语图快搜实测', desc: '跳转 Chinese-CLIP 240 张实拍语义检索' },
];

export function ResourcesPage({ topology, onNavigate, onToast }: ResourcesPageProps) {
  const services = topology?.services ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)', gap: 14, alignItems: 'start' }}>
        <ResourceContextCard topology={topology} onNavigate={onNavigate} onToast={onToast} />

        {/* Innovative Quick 9-Scenario Rehearsal Launcher */}
        <section className="v-panel" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <KubaiIcon name="activity" size={16} color="#00B0C2" trigger="none" />
              <span style={{ fontWeight: 600, fontSize: 13.5, color: 'var(--ink-primary)' }}>
                创新功能 · 9 项警情一键联动演练台
              </span>
            </div>
            <span className="status-pill" style={{ background: 'var(--sem-blue-tint)', color: 'var(--sem-blue-ink)' }}>
              直达实景画框
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
            {DRILL_SCENES.map((sc) => {
              const theme = getCapabilityTheme(sc.id);
              return (
                <button
                  key={sc.id}
                  type="button"
                  className="drill-card-btn"
                  onClick={() => {
                    if (sc.clip === 'search') {
                      onNavigate('/search');
                    } else {
                      onToast('info', `正在切换至「${sc.title}」实景监测`);
                      onNavigate(`/cameras/CAM-DEMO-01?demo=${sc.clip}`);
                    }
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <KubaiIcon name={theme.icon} size={15} color={theme.solid} trigger="none" />
                    <strong style={{ fontSize: 12.5, color: 'var(--ink-primary)' }}>{sc.title}</strong>
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--ink-muted)', textAlign: 'left' }}>{sc.desc}</span>
                </button>
              );
            })}
          </div>

          {/* Per-service latency & memory table */}
          <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-secondary)', marginBottom: 8 }}>
              9 大本地离线推理进程实时心跳
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
              {services.map((s) => {
                const theme = getCapabilityTheme(s.serviceId);
                return (
                  <div
                    key={s.serviceId}
                    className="tnum"
                    style={{
                      padding: '6px 8px',
                      borderRadius: 7,
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-canvas)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      fontSize: 11.5,
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600 }}>
                      <i
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: '50%',
                          background: s.process.online ? theme.solid : '#CBD5E1',
                          display: 'inline-block',
                        }}
                      />
                      #{s.serviceId} {s.name}
                    </span>
                    <span style={{ color: s.process.online ? 'var(--sem-green-ink)' : 'var(--ink-muted)' }}>
                      {s.process.online ? `${s.process.pingMs}ms` : '离线'}
                    </span>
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
