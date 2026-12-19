function __fmtKpiHtml(raw) {
  const s = String(raw ?? '');
  const e = x => String(x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  if (!/[0-9]/.test(s) && !/^[\s\-−/·:%]+$/.test(s)) {
    if (s.includes('--')) return e(s).replace(/([^\s¥￥$+\-−.,:：%/·×0-9]+(?:\/[^\s¥￥$+\-−.,:：%/·×0-9]+)*)/g, '<span class="kpi-unit" style="font-size:13px">$1</span>');
    return `<span class="kpi-word" style="font-size:18px">${e(s)}</span>`;
  }
  return e(s).replace(/([^\s¥￥$+\-−.,:：%/·×0-9]+(?:\/[^\s¥￥$+\-−.,:：%/·×0-9]+)*)/g, '<span class="kpi-unit" style="font-size:13px">$1</span>');
}
function __setKpi(id, raw) { const el = document.getElementById(id); if (el) el.innerHTML = __fmtKpiHtml(raw); }

const $ = id => document.getElementById(id)
const SITES = { C1: '北入口广场', C2: '步行街转角', C3: '中心步行街', C4: '斑马线南口' }
const STATE_LABELS = { pending: '待复核', confirmed: '已确认', falseAlarm: '已排除', resolved: '已处置' }
const KIND_ZH = { car: '机动车', truck: '货车', bus: '客车', motorcycle: '电动/摩托', bicycle: '自行车', person: '行人' }
const GROUP_SHORT = { motor: '机动', bike: '非机动', person: '行人' }

const DEMOS = {
  ped_street: {
    label: '步行街混行',
    src: '/ped_street.webm',
    license: 'Wikimedia Commons · Traffic on Slovenska street 2 (CC BY 3.0)',
    zone: [[0.02, 0.56], [0.68, 0.56], [0.80, 0.96], [0.02, 0.96]],
    walk: [[0.02, 0.50], [0.82, 0.50], [0.96, 0.98], [0.02, 0.98]],
  },
  crosswalk_mix: {
    label: '斑马线非机动',
    src: '/crosswalk_mix.webm',
    license: 'Wikimedia Commons · Tyumen Crosswalk Courier (CC BY-SA 4.0)',
    zone: [[0.06, 0.62], [0.86, 0.62], [0.94, 0.96], [0.04, 0.96]],
    walk: [[0.04, 0.56], [0.94, 0.56], [0.98, 0.98], [0.02, 0.98]],
  },
  lens_raindrops: {
    label: '镜头雨滴水渍',
    src: '/lens_raindrops.mp4',
    license: '公开街景镜头雨滴水渍工况测试集（CC BY）',
    zone: [[0.05, 0.58], [0.88, 0.58], [0.94, 0.95], [0.04, 0.95]],
    walk: [[0.04, 0.52], [0.94, 0.52], [0.98, 0.98], [0.02, 0.98]],
  },
}

let activeTab = 'monitor'
let cameraId = 'C3'
let activeDemo = 'ped_street'
let sourceLabel = DEMOS.ped_street.label
let includeElectric = true
let modelTier = 'cpu'
let showBoxes = true
let showZone = true
let inflight = false
let runId = 0
let batchId = 'b-' + Date.now()
let seqTimeMs = Date.now()
let lastVidSec = -1
let latestDet = null
let latestCamHealth = null
let rtspUri = ''
let rtspActive = false
let liveStream = null
let historyBars = Array(20).fill({ v: 10, alarm: false })
let lastAlertAt = {}
let dailyData = null
let filterStatus = ''
let selectedEventId = ''
let pendingEdit = null
let leafletMap = null
let mapOverlay = null

// Interactive polygon drawing & hover state
let savedZones = {}
let drawingZone = false
let draftPoints = []
let hoveredIdx = -1
let hoverPos = null

const video = $('live-video')
const overlay = $('overlay-canvas')
const octx = overlay.getContext('2d')
const grabCanvas = document.createElement('canvas')
grabCanvas.width = 640
grabCanvas.height = 360
const gctx = grabCanvas.getContext('2d')

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const fmtTime = iso => iso ? new Date(iso).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '--'
const fmtSec = sec => { const s = Math.max(0, Math.floor(sec || 0)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` }
const fmtHms = (d = new Date()) => d.toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
const fmtFullClock = (d = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(d)
  const g = t => parts.find(p => p.type === t)?.value || '00'
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`
}

function currentZone() {
  if (savedZones[cameraId]?.length >= 3) return savedZones[cameraId]
  return (DEMOS[activeDemo] || DEMOS.ped_street).zone
}
function currentWalk() {
  return (DEMOS[activeDemo] || DEMOS.ped_street).walk
}

async function api(url, opts) {
  const res = await fetch(url, opts)
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || '本地服务异常')
  return data
}

function setStatus(text, tone = 'ok') {
  $('run-status').innerHTML = `<i class="dot ${tone}"></i><span id="run-status-text">${esc(text)}</span>`
}

function tickClock() {
  const now = new Date()
  $('live-clock-text').textContent = fmtFullClock(now)
  const ax = $('time-axis')
  if (ax) {
    const marks = []
    for (let i = 4; i >= 0; i--) marks.push(`<span>${fmtHms(new Date(now.getTime() - i * 3000))}</span>`)
    ax.innerHTML = marks.join('')
  }
}

function switchTab(tab) {
  activeTab = tab
  document.querySelectorAll('[data-tab]').forEach(el => {
    const on = el.dataset.tab === tab
    el.classList.toggle('active', on)
    if (el.getAttribute('role') === 'tab') el.setAttribute('aria-selected', String(on))
  })
  $('pane-monitor').hidden = tab !== 'monitor'
  $('pane-live').hidden = tab !== 'live'
  $('pane-review').hidden = tab !== 'review'
  $('pane-report').hidden = tab !== 'report'
  const stageCard = $('stage-card')
  const wasPlaying = !video.paused
  if (stageCard) {
    if (tab === 'live' && $('live-stage-slot') && stageCard.parentElement !== $('live-stage-slot')) {
      $('live-stage-slot').appendChild(stageCard)
      if (wasPlaying && !rtspActive) video.play().catch(() => {})
    } else if (tab === 'monitor' && $('monitor-stage-slot') && stageCard.parentElement !== $('monitor-stage-slot')) {
      $('monitor-stage-slot').appendChild(stageCard)
      if (wasPlaying && !rtspActive) video.play().catch(() => {})
    }
  }
  const titles = { monitor: '步行街车流统计与禁行穿行监测', live: '实时画面与镜头状态监测', review: '穿行预警复核台', report: '执勤台账' }
  $('page-title').textContent = titles[tab] || titles.monitor
  if (tab === 'live' || tab === 'monitor') setTimeout(() => drawOverlay(), 50)
  if (tab === 'review') { initMapIfNeeded(); setTimeout(() => leafletMap?.invalidateSize(), 60); renderReviewPane() }
  else if (tab === 'report') renderReportPane()
}

$('elec-toggle').onclick = () => {
  includeElectric = !includeElectric
  $('elec-toggle').setAttribute('aria-checked', String(includeElectric))
  $('elec-dot').className = 'dot ' + (includeElectric ? 'resolved' : 'falseAlarm')
  $('elec-label').textContent = includeElectric ? '含电动二轮车' : '仅机动车'
}

document.querySelectorAll('#tier-switch .tier-btn').forEach(btn => {
  btn.onclick = () => {
    modelTier = btn.dataset.tier
    document.querySelectorAll('#tier-switch .tier-btn').forEach(b => b.classList.toggle('active', b === btn))
    $('tier-sub').textContent = modelTier === 'gpu' ? 'GPU 高精 · ≤400 MB' : 'CPU 轻量 · 19.21 MiB'
    $('kpi-tier-sub').textContent = modelTier === 'gpu' ? 'GPU 档（无卡自动回退）' : 'CPU 轻量 · ≤1 秒'
  }
})

document.addEventListener('click', ev => {
  const tb = ev.target.closest('[data-tab]')
  if (tb) { switchTab(tb.dataset.tab); return }
  const cb = ev.target.closest('[data-cam]')
  if (cb) {
    cameraId = cb.dataset.cam
    document.querySelectorAll('[data-cam]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cam === cameraId)))
    $('stage-title').textContent = `${cameraId} ${SITES[cameraId]} · ${sourceLabel}`
    cancelDraw()
    drawOverlay()
  }
})

function resetStreamState(label, licenseText) {
  runId += 1
  batchId = 'b-' + Date.now()
  seqTimeMs = Date.now()
  latestDet = null
  hoveredIdx = -1
  lastAlertAt = {}
  historyBars = Array(20).fill({ v: 10, alarm: false })
  sourceLabel = label
  $('stage-title').textContent = `${cameraId} ${SITES[cameraId]} · ${label}`
  $('demo-license').textContent = licenseText
  $('scrub-alerts').innerHTML = ''
  $('video-stage').classList.remove('alerting')
  $('bike-chip').hidden = true
  renderBars()
  renderTargetList()
}

function stopWebcam() {
  if (liveStream) { liveStream.getTracks().forEach(t => t.stop()); liveStream = null }
  rtspActive = false
  rtspUri = ''
  if ($('stream-img')) $('stream-img').hidden = true
  video.hidden = false
  video.srcObject = null
  $('cam-live-label').textContent = '实时摄像头'
  if ($('live-cam-btn')) $('live-cam-btn').textContent = '本机 / USB 摄像头'
  if ($('rtsp-connect-btn')) $('rtsp-connect-btn').textContent = '接入 RTSP/USB'
}

function updateCamHealthUI(ch) {
  latestCamHealth = ch || null
  const banner = $('cam-health-banner')
  const chip = $('cam-health-chip')
  if (!banner || !chip) return
  if (ch && ch.healthy === false) {
    const m = ch.metrics || {}
    const details = []
    if (m.occlusion_pct >= 20) details.push(`遮挡 ${Math.round(m.occlusion_pct)}%`)
    if (m.raindrop_blobs >= 3) details.push(`水滴 ${m.raindrop_blobs} 处`)
    if (m.brightness < 40) details.push(`亮度 ${Math.round(m.brightness)}`)
    const detTxt = details.length ? `（${details.join(' · ')}）` : ''
    $('chb-label').textContent = `⚠ ${ch.label || '镜头异常'}`
    $('chb-msg').textContent = `${ch.action || '建议现场检修'}${detTxt}`
    banner.hidden = false
    chip.className = 'health-chip ' + (ch.severity === 'danger' ? 'danger' : 'warn')
    chip.innerHTML = `<i class="dot danger"></i><span>${esc(ch.label || '镜头异常')}</span>`
  } else {
    banner.hidden = true
    chip.className = 'health-chip'
    chip.innerHTML = '<i class="dot ok"></i><span>镜头清晰</span>'
  }
}

function loadDemo(key = 'ped_street') {
  const cfg = DEMOS[key] || DEMOS.ped_street
  activeDemo = key
  stopWebcam()
  updateCamHealthUI(null)
  document.querySelectorAll('#demo-switch .demo-btn, #live-demo-switch .demo-btn').forEach(b => b.classList.toggle('active', b.dataset.demo === key))
  resetStreamState(cfg.label, cfg.license)
  video.src = cfg.src
  video.load()
  video.play().catch(() => {})
  $('play-label').textContent = '暂停'
}
document.querySelectorAll('#demo-switch .demo-btn, #live-demo-switch .demo-btn').forEach(b => { b.onclick = () => loadDemo(b.dataset.demo) })

if ($('live-cam-btn')) $('live-cam-btn').onclick = () => $('cam-live-btn').click()
if ($('rtsp-connect-btn')) {
  $('rtsp-connect-btn').onclick = () => {
    if (rtspActive) { loadDemo(activeDemo); return }
    const uri = ($('rtsp-uri-input')?.value || '').trim()
    if (!uri) { setStatus('请输入局域网 RTSP 地址或 USB 编号 0', 'pending'); return }
    stopWebcam()
    rtspUri = uri
    rtspActive = true
    video.pause()
    video.hidden = true
    $('stream-img').hidden = false
    resetStreamState(`网络流 ${uri}`, `私有局域网流：${uri}`)
    $('rtsp-connect-btn').textContent = '断开流'
    setStatus(`正在拉取 ${uri}`, 'ok')
  }
}
if ($('chb-push-btn')) {
  $('chb-push-btn').onclick = async () => {
    if (!latestCamHealth) return
    const btn = $('chb-push-btn')
    btn.disabled = true
    try {
      const evId = `L02-CH-${Date.now()}`
      const body = {
        schemaVersion: 1,
        orderId: '02',
        eventId: evId,
        cameraId,
        source: 'local',
        alertType: 'camera_health',
        capturedAt: new Date().toISOString().replace('Z', '+00:00'),
        events: ['镜头异常告警'],
        note: `${latestCamHealth.label}：${latestCamHealth.action || ''}`,
        jpeg: captureJpegBase64(),
      }
      await api('/api/alerts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {})
      const fwd = await api('/api/forward-board', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      setStatus(fwd.ok ? `镜头告警已上报统一预警复核台（${evId}）` : `已记录至本机复核台（${fwd.error || '3047 未连通'}）`, fwd.ok ? 'ok' : 'pending')
      await loadDaily(evId)
    } catch (e) { setStatus(e.message, 'danger') } finally { btn.disabled = false }
  }
}
function getCalibParams() {
  const roadWidthM = Math.max(3, Math.min(30, parseFloat($('calib-road-w')?.value || '8.0') || 8.0))
  const bikeSpeedLimit = Math.max(5, Math.min(40, parseFloat($('calib-bike-lim')?.value || '15') || 15))
  const motorSpeedLimit = Math.max(5, Math.min(60, parseFloat($('calib-motor-lim')?.value || '20') || 20))
  if ($('calib-summary')) $('calib-summary').textContent = `标定：车长 4.5m / 通道 ${roadWidthM.toFixed(1)}m`
  return { roadWidthM, bikeSpeedLimit, motorSpeedLimit }
}
;['calib-road-w', 'calib-bike-lim', 'calib-motor-lim'].forEach(id => {
  if ($(id)) $(id).onchange = () => getCalibParams()
})

$('video-input').onchange = e => {
  const f = e.target.files?.[0]; if (!f) return
  stopWebcam()
  document.querySelectorAll('#demo-switch .demo-btn').forEach(b => b.classList.remove('active'))
  resetStreamState(f.name, `本地视频：${f.name}`)
  video.src = URL.createObjectURL(f); video.load(); video.play().catch(() => {})
  $('play-label').textContent = '暂停'
  e.target.value = ''
}

$('cam-live-btn').onclick = async () => {
  if (liveStream) { loadDemo(activeDemo); return }
  if (!navigator.mediaDevices?.getUserMedia) { setStatus('浏览器不支持摄像头', 'danger'); return }
  try {
    liveStream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 360 }, audio: false })
    resetStreamState('本机摄像头', '本机实时摄像头流（离线处理）')
    video.src = ''; video.srcObject = liveStream; await video.play()
    $('cam-live-label').textContent = '停止摄像头'; $('play-label').textContent = '暂停'
  } catch { stopWebcam(); setStatus('未检测到可用摄像头', 'pending') }
}

$('play-btn').onclick = () => {
  if (video.paused) { video.play().catch(() => {}); $('play-label').textContent = '暂停' }
  else { video.pause(); $('play-label').textContent = '播放' }
}
$('scrub-track').onclick = ev => {
  if (!video.duration) return
  const r = ev.currentTarget.getBoundingClientRect()
  video.currentTime = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * video.duration
}
$('toggle-boxes').onclick = () => { showBoxes = !showBoxes; $('toggle-boxes').classList.toggle('active', showBoxes); $('toggle-boxes').setAttribute('aria-pressed', String(showBoxes)); drawOverlay() }
$('toggle-zone').onclick = () => { showZone = !showZone; $('toggle-zone').classList.toggle('active', showZone); $('toggle-zone').setAttribute('aria-pressed', String(showZone)); drawOverlay() }

// Interactive polygon zone drawing & SQLite persistence
async function loadSavedZones() {
  try { savedZones = await api('/api/zones') } catch { savedZones = {} }
  drawOverlay()
}
function cancelDraw() {
  drawingZone = false
  draftPoints = []
  overlay.classList.remove('drawing')
  $('draw-zone-btn').textContent = '绘制禁行区'
  $('save-zone-btn').hidden = true
  $('zone-hint').hidden = true
}
$('draw-zone-btn').onclick = () => {
  if (drawingZone) { cancelDraw(); drawOverlay(); return }
  drawingZone = true
  draftPoints = []
  showZone = true
  $('toggle-zone').classList.add('active')
  overlay.classList.add('drawing')
  $('draw-zone-btn').textContent = '取消绘制'
  $('save-zone-btn').hidden = false
  $('zone-hint').hidden = false
  $('zone-hint').textContent = '点击画布标点 · 至少 3 点后保存'
  drawOverlay()
}
$('save-zone-btn').onclick = async () => {
  if (draftPoints.length < 3) {
    $('zone-hint').textContent = '请至少标注 3 个顶点'
    return
  }
  const poly = draftPoints.map(([x, y]) => [Number(x.toFixed(4)), Number(y.toFixed(4))])
  try {
    await api(`/api/zones/${cameraId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ polygon: poly }) })
    savedZones[cameraId] = poly
    cancelDraw()
    setStatus(`${cameraId} 禁行区已保存`, 'ok')
    drawOverlay()
  } catch (e) { setStatus(e.message, 'danger') }
}
$('reset-zone-btn').onclick = async () => {
  cancelDraw()
  try { await api(`/api/zones/${cameraId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reset: true }) }) } catch {}
  delete savedZones[cameraId]
  setStatus(`${cameraId} 已恢复默认步行禁行区`, 'ok')
  drawOverlay()
}

function stageMetrics() {
  const rect = overlay.getBoundingClientRect()
  const w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height))
  const vw = video.videoWidth || 640, vh = video.videoHeight || 360
  const sc = Math.min(w / vw, h / vh), dw = vw * sc, dh = vh * sc
  return { rect, w, h, dw, dh, ox: (w - dw) / 2, oy: (h - dh) / 2 }
}

overlay.onclick = ev => {
  if (!drawingZone) return
  const m = stageMetrics()
  const nx = Math.max(0.01, Math.min(0.99, (ev.clientX - m.rect.left - m.ox) / m.dw))
  const ny = Math.max(0.01, Math.min(0.99, (ev.clientY - m.rect.top - m.oy) / m.dh))
  draftPoints.push([nx, ny])
  $('zone-hint').textContent = `已标 ${draftPoints.length} 点${draftPoints.length >= 3 ? ' · 可点击「保存区域」' : ''}`
  drawOverlay()
}

overlay.onmousemove = ev => {
  if (drawingZone || !showBoxes || !latestDet?.objects?.length) {
    hoveredIdx = -1; $('box-tooltip').hidden = true; return
  }
  const m = stageMetrics()
  const mx = ev.clientX - m.rect.left, my = ev.clientY - m.rect.top
  let best = -1, bestArea = Infinity
  latestDet.objects.forEach((o, idx) => {
    const [x1, y1, x2, y2] = o.box
    const px = m.ox + x1 * m.dw, py = m.oy + y1 * m.dh, pw = (x2 - x1) * m.dw, ph = (y2 - y1) * m.dh
    if (mx >= px && mx <= px + pw && my >= py && my <= py + ph) {
      const a = pw * ph
      if (a < bestArea) { bestArea = a; best = idx }
    }
  })
  hoveredIdx = best
  if (best >= 0) {
    const o = latestDet.objects[best]
    const isVeh = o.group === 'motor' || o.group === 'bike'
    const zoneTxt = isVeh ? (o.inside ? '禁行区内' : '区外正常') : (o.inside ? '步行区内' : '人行区外')
    const spTxt = (o.speed_kmh > 0) ? ` · ${Number(o.speed_kmh).toFixed(1)} km/h${o.overspeed ? ' 超速' : ''}` : ''
    const tip = $('box-tooltip')
    tip.textContent = `${KIND_ZH[o.kind] || o.kind} #${o.track || '-'} · ${Math.round((o.score || 0) * 100)}%${spTxt} · ${zoneTxt}`
    tip.style.left = `${Math.min(m.w - 170, Math.max(8, mx + 12))}px`
    tip.style.top = `${Math.max(8, my - 30)}px`
    tip.hidden = false
  } else {
    $('box-tooltip').hidden = true
  }
  drawOverlay()
  highlightTargetRow(best)
}
overlay.onmouseleave = () => {
  hoveredIdx = -1; $('box-tooltip').hidden = true; drawOverlay(); highlightTargetRow(-1)
}

function highlightTargetRow(idx) {
  document.querySelectorAll('#target-list .target-row').forEach(el => {
    el.classList.toggle('hovered', Number(el.dataset.objIdx) === idx)
  })
}

function renderTargetList() {
  const objs = latestDet?.objects || []
  $('target-meta').textContent = `${objs.length} 个目标`
  if (!objs.length) {
    $('target-list').innerHTML = '<p class="card-desc">等待检测</p>'
    return
  }
  const sorted = objs.map((o, idx) => ({ o, idx })).sort((a, b) => {
    const pa = (a.o.group && a.o.inside) ? 3 : (a.o.group ? 2 : 1)
    const pb = (b.o.group && b.o.inside) ? 3 : (b.o.group ? 2 : 1)
    return pb - pa || (b.o.score || 0) - (a.o.score || 0)
  })
  $('target-list').innerHTML = sorted.slice(0, 12).map(({ o, idx }) => {
    const isVeh = o.group === 'motor' || o.group === 'bike'
    const sp = Number(o.speed_kmh || 0)
    const spHtml = isVeh ? `<span class="speed-pill num ${o.overspeed ? 'over' : ''}">${sp > 0 ? sp.toFixed(1) + ' km/h' : '静止'}</span>` : ''
    const tagCls = o.overspeed ? 'in-danger' : (isVeh && o.inside ? (o.group === 'bike' ? 'in-warn' : 'in-danger') : (o.inside ? 'in-ok' : 'out'))
    const tagTxt = o.overspeed ? '超速穿行' : (isVeh && o.inside ? (o.group === 'bike' ? '非机动穿行' : '禁行区内') : (o.inside ? '步行区' : '区外'))
    return `<button type="button" class="target-row" data-obj-idx="${idx}">
      <span><b>${esc(KIND_ZH[o.kind] || o.kind)}</b> <span class="num" style="color:var(--muted)">${Math.round((o.score || 0) * 100)}%</span> ${spHtml}</span>
      <span class="target-tag ${tagCls}">${tagTxt}</span>
    </button>`
  }).join('')
}
$('target-list').onmouseover = ev => {
  const b = ev.target.closest('[data-obj-idx]'); if (!b) return
  hoveredIdx = Number(b.dataset.objIdx); drawOverlay(); highlightTargetRow(hoveredIdx)
}
$('target-list').onmouseleave = () => { hoveredIdx = -1; drawOverlay(); highlightTargetRow(-1) }

function renderBars() {
  $('timeline-bars').innerHTML = historyBars.map((item, i) => {
    const cls = item.alarm ? 'peak' : (i === historyBars.length - 1 ? 'active' : '')
    return `<div class="t-bar ${cls}"><span style="height:${Math.max(10, Math.min(100, item.v))}%"></span></div>`
  }).join('')
}

function captureJpegBase64() {
  const c = document.createElement('canvas'); c.width = 640; c.height = 360
  const cx = c.getContext('2d'); cx.fillStyle = '#0F172A'; cx.fillRect(0, 0, 640, 360)
  const vw = video.videoWidth || 640, vh = video.videoHeight || 360
  const sc = Math.min(640 / vw, 360 / vh), dw = vw * sc, dh = vh * sc
  cx.drawImage(video, (640 - dw) / 2, (360 - dh) / 2, dw, dh)
  cx.drawImage(overlay, 0, 0, 640, 360)
  return c.toDataURL('image/jpeg', 0.82).split(',')[1]
}

async function logAlert(eventKind) {
  const validKinds = ['车辆驶入禁行区', '非机动车快速穿行', '非机动车超速穿行', '机动车超速穿行', '镜头异常告警']
  const evList = validKinds.includes(eventKind) ? [eventKind] : ['车辆驶入禁行区']
  const evId = `L02-${Date.now()}-${Math.floor(Math.random() * 90 + 10)}`
  await api('/api/alerts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      schemaVersion: 1,
      orderId: '02',
      eventId: evId,
      cameraId,
      source: 'local',
      capturedAt: new Date().toISOString().replace('Z', '+00:00'),
      events: evList,
      zone: currentZone(),
      people: (latestDet?.motor || 0) + (latestDet?.bike || 0),
      speedKmh: Number(latestDet?.max_speed_kmh || 0),
      jpeg: captureJpegBase64(),
    }),
  })
  await loadDaily(evId)
}
$('push-snapshot-btn').onclick = () => {
  if (!latestDet) return
  const k = (latestDet.events || [])[0] || (latestDet._fastBike ? '非机动车快速穿行' : '车辆驶入禁行区')
  logAlert(k).catch(e => setStatus(e.message, 'danger'))
}

function drawOverlay() {
  const m = stageMetrics()
  if (overlay.width !== m.w || overlay.height !== m.h) { overlay.width = m.w; overlay.height = m.h }
  octx.clearRect(0, 0, m.w, m.h)
  if (video.readyState < 2) return

  const poly = drawingZone ? draftPoints : currentZone()
  if (showZone && poly.length >= 2) {
    octx.beginPath()
    poly.forEach(([x, y], i) => {
      const px = m.ox + x * m.dw, py = m.oy + y * m.dh
      if (i === 0) octx.moveTo(px, py); else octx.lineTo(px, py)
    })
    if (!drawingZone && poly.length >= 3) octx.closePath()
    octx.fillStyle = drawingZone ? 'rgba(31, 79, 163, 0.10)' : 'rgba(220, 38, 38, 0.08)'
    if (poly.length >= 3) octx.fill()
    octx.strokeStyle = drawingZone ? '#1F4FA3' : 'rgba(220, 38, 38, 0.78)'
    octx.lineWidth = 1.8; octx.setLineDash([6, 4]); octx.stroke(); octx.setLineDash([])
    // Zone label badge at top-left corner of polygon
    if (!drawingZone && poly.length >= 3) {
      const lx = m.ox + poly[0][0] * m.dw + 6, ly = m.oy + poly[0][1] * m.dh + 16
      octx.font = '600 11px "PingFang SC", sans-serif'
      const zt = '步行禁行区'
      const zw = octx.measureText(zt).width + 10
      octx.fillStyle = 'rgba(185, 28, 28, 0.84)'; octx.fillRect(lx, ly - 13, zw, 17)
      octx.fillStyle = '#FFFFFF'; octx.fillText(zt, lx + 5, ly)
    }
    if (drawingZone) {
      poly.forEach(([x, y]) => {
        const px = m.ox + x * m.dw, py = m.oy + y * m.dh
        octx.beginPath(); octx.arc(px, py, 4.5, 0, Math.PI * 2)
        octx.fillStyle = '#1F4FA3'; octx.fill()
        octx.strokeStyle = '#FFFFFF'; octx.lineWidth = 1.5; octx.stroke()
      })
    }
  }

  if (showBoxes && latestDet?.objects?.length) {
    // Sort by alert priority then area descending so important boxes claim non-overlapping labels first
    const items = latestDet.objects.map((o, idx) => {
      const [x1, y1, x2, y2] = o.box
      const px = m.ox + x1 * m.dw, py = m.oy + y1 * m.dh, pw = (x2 - x1) * m.dw, ph = (y2 - y1) * m.dh
      const relArea = (x2 - x1) * (y2 - y1)
      const isVeh = o.group === 'motor' || o.group === 'bike'
      const prio = (idx === hoveredIdx ? 10 : 0) + (isVeh && o.inside ? 5 : 0) + (isVeh ? 2 : 0)
      return { o, idx, px, py, pw, ph, relArea, isVeh, prio }
    })

    // 1. Draw subtle motion trails + all crisp boxes first
    for (const it of items) {
      const isHov = it.idx === hoveredIdx
      const col = it.o.overspeed ? '#DC2626' : (it.isVeh && it.o.inside
        ? (it.o.group === 'bike' ? '#D97706' : '#DC2626')
        : (it.isVeh ? '#0F766E' : '#1F4FA3'))
      if (it.isVeh && Array.isArray(it.o.trail) && it.o.trail.length >= 2) {
        octx.beginPath()
        it.o.trail.forEach(([tx, ty], ti) => {
          const px = m.ox + tx * m.dw, py = m.oy + ty * m.dh
          if (ti === 0) octx.moveTo(px, py); else octx.lineTo(px, py)
        })
        octx.strokeStyle = col
        octx.globalAlpha = 0.6
        octx.lineWidth = 2
        octx.stroke()
        octx.globalAlpha = 1
      }
      octx.strokeStyle = col
      octx.lineWidth = isHov ? 3 : (it.o.overspeed || (it.isVeh && it.o.inside) ? 2.2 : 1.5)
      octx.strokeRect(it.px, it.py, it.pw, it.ph)
    }

    // 2. Non-overlapping labels ONLY for large/medium targets (includes real speed km/h!)
    const placed = []
    const hits = r => placed.some(p => !(r.x + r.w + 3 < p.x || p.x + p.w + 3 < r.x || r.y + r.h + 3 < p.y || p.y + p.h + 3 < r.y))
    items.sort((a, b) => b.prio - a.prio || b.relArea - a.relArea)
    octx.font = '600 11px "PingFang SC", sans-serif'
    for (const it of items) {
      const isSmall = it.pw < 52 || it.ph < 42 || it.relArea < 0.012
      if (isSmall && !(it.isVeh && it.o.inside) && !it.o.overspeed) continue
      if (placed.length >= 6) break
      const col = it.o.overspeed ? '#DC2626' : (it.isVeh && it.o.inside
        ? (it.o.group === 'bike' ? '#D97706' : '#DC2626')
        : (it.isVeh ? '#0F766E' : '#1F4FA3'))
      const nameStr = KIND_ZH[it.o.kind] || GROUP_SHORT[it.o.group] || it.o.kind
      const spStr = it.isVeh && Number(it.o.speed_kmh || 0) > 0 ? ` · ${Number(it.o.speed_kmh).toFixed(1)} km/h` : ''
      const lbl = `${nameStr} ${Math.round((it.o.score || 0) * 100)}%${spStr}`
      const tw = octx.measureText(lbl).width + 8, th = 17
      const lx = Math.max(4, Math.min(m.w - tw - 4, it.px))
      const ly = Math.max(4, it.py - th - 2)
      const rect = { x: lx, y: ly, w: tw, h: th }
      if (hits(rect)) continue
      placed.push(rect)
      octx.fillStyle = col; octx.fillRect(lx, ly, tw, th)
      octx.fillStyle = '#FFFFFF'; octx.fillText(lbl, lx + 4, ly + 12.5)
    }
  }
}

async function detectLiveFrame() {
  if (inflight || (activeTab !== 'monitor' && activeTab !== 'live') || drawingZone) return
  if (!rtspActive && (video.readyState < 2 || video.paused)) return
  const rid = runId
  inflight = true
  try {
    if (!rtspActive && !liveStream && Number.isFinite(video.currentTime)) {
      const curSec = video.currentTime
      const dSec = (lastVidSec >= 0 && curSec > lastVidSec && curSec - lastVidSec <= 2.0) ? (curSec - lastVidSec) : 0.45
      lastVidSec = curSec
      seqTimeMs += Math.max(80, Math.round(dSec * 1000))
    } else {
      lastVidSec = -1
      seqTimeMs = Math.max(seqTimeMs + 100, Date.now())
    }
    const zone = currentZone()
    const calib = getCalibParams()
    let data
    if (rtspActive) {
      data = await api('/api/rtsp-frame', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uri: rtspUri, cameraId, batch: batchId, tier: modelTier,
          zone, walk: currentWalk(), limits: [5, 10, 15],
          threshold: 0.28, electric: includeElectric, videoFrame: true,
          ...calib,
          capturedAt: new Date(seqTimeMs).toISOString().replace('Z', '+00:00'),
        }),
      })
      if (data.jpeg && $('stream-img')) $('stream-img').src = 'data:image/jpeg;base64,' + data.jpeg
    } else {
      gctx.drawImage(video, 0, 0, grabCanvas.width, grabCanvas.height)
      const b64 = grabCanvas.toDataURL('image/jpeg', 0.80).split(',')[1]
      data = await api('/api/analyze', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: '02', cameraId, batch: batchId, tier: modelTier,
          zone, walk: currentWalk(), limits: [5, 10, 15],
          threshold: 0.28, electric: includeElectric, videoFrame: true, noPreview: true,
          ...calib,
          capturedAt: new Date(seqTimeMs).toISOString().replace('Z', '+00:00'),
          data: b64,
        }),
      })
    }
    if (rid !== runId) return
    updateCamHealthUI(data.camera_health)
    const objs = data.objects || []
    const motor = data.motor || 0, bike = data.bike || 0, occ = data.occupied || 0
    const evs = [...(data.events || [])]
    const bikeInZone = objs.some(o => o.group === 'bike' && o.inside)
    const motorInZone = objs.some(o => o.group === 'motor' && o.inside)
    const fastBike = evs.includes('非机动车超速穿行') || evs.includes('非机动车快速穿行') || (bikeInZone && (data.walk || 0) >= 1)
    if (fastBike && !evs.includes('非机动车超速穿行') && !evs.includes('非机动车快速穿行')) evs.push('非机动车快速穿行')
    if (motorInZone && !evs.includes('车辆驶入禁行区')) evs.unshift('车辆驶入禁行区')
    data._fastBike = fastBike
    data.events = evs
    latestDet = data

    const alarm = evs.length > 0 || occ > 0
    const ms = Math.round(data.ms || 0)
    const avgSp = Number(data.avg_speed_kmh || 0)
    const maxSp = Number(data.max_speed_kmh || 0)

    __setKpi('kpi-veh', `${motor} / ${bike}`)
    $('kpi-walk-sub').textContent = `步行 ${data.walk || 0} · 骑行 ${data.riders || 0}`
    if ($('kpi-speed')) __setKpi('kpi-speed', `${avgSp.toFixed(1)} / ${maxSp.toFixed(1)} km/h`)
    $('kpi-ms').textContent = `单帧 ${ms} ms · 道宽 ${calib.roadWidthM.toFixed(1)}m`
    $('live-fps').textContent = `${ms} ms/帧 · 最高 ${maxSp.toFixed(1)} km/h`
    __setKpi('kpi-occ', `${occ} 辆`)
    $('kpi-occ').className = 'kpi-num num ' + (alarm ? 'danger' : 'ok')
    $('kpi-event-sub').textContent = evs[0] || (occ > 0 ? '禁行区车辆占用' : '通行正常')
    $('video-stage').classList.toggle('alerting', alarm)
    $('verdict-chip').className = 'verdict-chip ' + (alarm ? 'danger' : 'ok')
    $('verdict-chip').textContent = evs[0] || (occ > 0 ? `禁行区车辆 · ${occ} 辆` : `正常 · 车 ${motor + bike}`)
    $('bike-chip').hidden = !(fastBike && evs[0] !== '非机动车快速穿行')
    setStatus(alarm ? `${evs[0]} · ${ms} ms` : `正常 · ${ms} ms`, alarm ? 'danger' : 'ok')

    historyBars.shift()
    historyBars.push({ v: Math.min(100, Math.max(12, (motor + bike) * 16 + (data.walk || 0) * 5)), alarm })
    renderBars()
    renderTargetList()
    $('timeline-meta').textContent = `车 ${motor + bike} · 人 ${data.walk || 0} · ${fmtHms()}`
    drawOverlay()

    if (alarm) {
      if (video.duration && $('scrub-alerts').children.length < 16) {
        const dot = document.createElement('span'); dot.className = 'scrub-dot'
        dot.style.left = `${Math.min(99, Math.max(1, (video.currentTime / video.duration) * 100))}%`
        $('scrub-alerts').appendChild(dot)
      }
      const now = Date.now()
      for (const kind of (evs.length ? evs : ['车辆驶入禁行区'])) {
        const key = `${cameraId}:${kind}`
        if (!lastAlertAt[key] || now - lastAlertAt[key] > 12000) {
          lastAlertAt[key] = now
          await logAlert(kind).catch(() => {})
        }
      }
    }
  } catch {} finally { inflight = false }
}

video.ontimeupdate = () => {
  const cur = video.currentTime || 0, dur = video.duration || 0
  $('time-cur').textContent = fmtSec(cur); $('time-dur').textContent = fmtSec(dur)
  $('frame-counter').textContent = `LIVE · ${fmtSec(cur)} / ${fmtSec(dur)}`
  if (dur > 0) $('scrub-fill').style.width = `${Math.min(100, (cur / dur) * 100).toFixed(1)}%`
  drawOverlay()
}

async function loadDaily(focusId = '') {
  try {
    dailyData = await api('/api/reports/daily?source=local')
    const list = dailyData.list || []
    const pend = list.filter(x => x.state === 'pending').length
    $('nav-pending-badge').textContent = String(pend)
    __setKpi('kpi-pending', `${pend} 条`)
    $('kpi-pending-sub').textContent = `累计 ${list.length} · 复核 ${dailyData.actions || 0}`
    $('recent-meta').textContent = `今日 ${list.length} 条`
    Object.keys(SITES).forEach(k => { const el = $('cam-cnt-' + k); if (el) el.textContent = String(list.filter(x => x.cameraId === k).length) })
    $('recent-list').innerHTML = list.slice(0, 6).map(e => `
      <button type="button" class="recent-item" data-jump-ev="${esc(e.eventId)}">
        <img class="recent-thumb" src="/api/assets/${esc(e.evidence?.[0]?.assetId || '')}" alt="抓拍">
        <div class="recent-info"><div class="recent-title">${esc(e.kind)}</div><div class="recent-sub num">${esc(e.cameraId)} · ${fmtTime(e.capturedAt)}</div></div>
        <span class="state-tag ${esc(e.state)}">${STATE_LABELS[e.state] || e.state}</span>
      </button>`).join('') || '<p class="card-desc">暂无预警</p>'
    if (focusId) selectedEventId = focusId
    if (activeTab === 'review') renderReviewPane()
    if (activeTab === 'report') renderReportPane()
  } catch {}
}
$('recent-list').onclick = ev => { const b = ev.target.closest('[data-jump-ev]'); if (!b) return; selectedEventId = b.dataset.jumpEv; switchTab('review') }

function initMapIfNeeded() {
  if (leafletMap || typeof L === 'undefined') return
  leafletMap = L.map('map', { crs: L.CRS.Simple, zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false })
  const resize = () => {
    const el = $('map'); const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return
    leafletMap.invalidateSize().setView([h / 2, w / 2], 0); mapOverlay?.remove(); mapOverlay = L.imageOverlay('/map.svg', [[0, 0], [h, w]]).addTo(leafletMap)
  }
  new ResizeObserver(resize).observe($('map')); resize()
}

function renderReviewPane() {
  const list = (dailyData?.list || []).filter(e => !filterStatus || e.state === filterStatus)
  $('review-count').textContent = `${list.length} 条`
  const cur = list.find(e => e.eventId === selectedEventId) || list[0]
  if (cur) selectedEventId = cur.eventId
  $('alert-feed').innerHTML = list.map(e => `
    <button type="button" class="feed-item" data-feed-id="${esc(e.eventId)}" aria-pressed="${cur && e.eventId === cur.eventId}">
      <img class="recent-thumb" src="/api/assets/${esc(e.evidence?.[0]?.assetId || '')}" alt="抓拍">
      <div class="recent-info"><div class="recent-title">${esc(e.kind)}</div><div class="recent-sub num">${esc(e.cameraId)} · ${fmtTime(e.capturedAt)}</div></div>
      <span class="state-tag ${esc(e.state)}">${STATE_LABELS[e.state] || e.state}</span>
    </button>`).join('') || '<p class="card-desc">暂无记录</p>'
  const box = $('detail-panel')
  if (!cur) { box.innerHTML = '<p class="card-desc">暂无待复核记录</p>'; return }
  box.innerHTML = `
    <div class="card-head">
      <div><h2>${esc(cur.kind)}</h2><p class="card-desc num">${esc(cur.cameraId)} ${esc(SITES[cur.cameraId] || '')} · ${fmtTime(cur.capturedAt)}</p></div>
      <span class="state-tag ${esc(cur.state)}">${STATE_LABELS[cur.state] || cur.state}</span>
    </div>
    <img class="detail-shot" src="/api/assets/${esc(cur.evidence?.[0]?.assetId || '')}" alt="穿行抓拍">
    <div class="detail-actions">
      <button type="button" class="btn-cta" data-op="confirm" ${cur.state === 'pending' ? '' : 'disabled'}>确认违规 →</button>
      <button type="button" class="ctrl-btn" data-op="falseAlarm" ${cur.state === 'pending' ? '' : 'disabled'}>排除误报</button>
      <button type="button" class="ctrl-btn" data-op="resolve" ${cur.state === 'confirmed' ? '' : 'disabled'}>已劝离处置</button>
    </div>`
}
$('status-filters').onclick = ev => { const b = ev.target.closest('[data-status]'); if (!b) return; filterStatus = b.dataset.status; document.querySelectorAll('#status-filters .pill-toggle').forEach(el => el.classList.toggle('active', el === b)); renderReviewPane() }
$('alert-feed').onclick = ev => { const b = ev.target.closest('[data-feed-id]'); if (!b) return; selectedEventId = b.dataset.feedId; renderReviewPane() }
$('detail-panel').onclick = ev => {
  const b = ev.target.closest('[data-op]'); if (!b || b.disabled) return
  const cur = dailyData?.list.find(x => x.eventId === selectedEventId); if (!cur) return
  pendingEdit = { id: cur.eventId, action: b.dataset.op, expectedVersion: cur.version, requestId: 'rev-' + Date.now() }
  $('dialog-title').textContent = b.textContent; $('dialog-sub').textContent = cur.eventId
  $('dialog-reason').value = ''; $('dialog-error').textContent = ''; $('review-dialog').showModal()
}
$('dialog-cancel').onclick = () => $('review-dialog').close()
$('review-form').onsubmit = async ev => {
  ev.preventDefault(); if (!pendingEdit) return
  try {
    await api(`/api/alerts/${pendingEdit.id}/reviews`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...pendingEdit, reason: $('dialog-reason').value }) })
    $('review-dialog').close(); await loadDaily(pendingEdit.id)
  } catch (e) { $('dialog-error').textContent = e.message }
}

function __parseSortTs(v) {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).trim(); if (!s) return null
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s) ? s.replace(/\s+/, 'T') : s)
  if (!Number.isNaN(t)) return t
  const hm = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  return hm ? Number(hm[1]) * 3600 + Number(hm[2]) * 60 + Number(hm[3] || 0) : null
}
function __sortArrowSvg(dir) {
  const uc = dir === 'asc' ? '#1F4FA3' : 'currentColor', dc = dir === 'desc' ? '#1F4FA3' : 'currentColor'
  const uw = dir === 'asc' ? '1.75' : '1.4', dw = dir === 'desc' ? '1.75' : '1.4'
  const uo = dir === 'asc' ? '1' : (dir === 'desc' ? '0.22' : '0.42'), dno = dir === 'desc' ? '1' : (dir === 'asc' ? '0.22' : '0.42')
  return `<svg class="th-sort-icon" viewBox="0 0 10 12" width="9" height="11" aria-hidden="true"><path d="M2.1 4.4L5 1.5L7.9 4.4" fill="none" stroke="${uc}" stroke-width="${uw}" stroke-linecap="round" stroke-linejoin="round" opacity="${uo}"/><path d="M2.1 7.6L5 10.5L7.9 7.6" fill="none" stroke="${dc}" stroke-width="${dw}" stroke-linecap="round" stroke-linejoin="round" opacity="${dno}"/></svg>`
}
function __createTableSorter(opts) {
  const state = { key: null, dir: 'none', page: 1, pageSize: opts.pageSize || 10 }
  let bound = false
  function syncHeaders() {
    const thead = document.getElementById(opts.tableId)?.querySelector('thead'); if (!thead) return
    thead.querySelectorAll('th[data-sort-key]').forEach(th => {
      const k = th.getAttribute('data-sort-key'), dir = state.key === k ? state.dir : 'none'
      th.setAttribute('scope', 'col'); th.setAttribute('tabindex', '0')
      th.setAttribute('aria-sort', dir === 'asc' ? 'ascending' : (dir === 'desc' ? 'descending' : 'none'))
      th.setAttribute('data-sort-dir', dir); th.setAttribute('title', '点击切换升序 ↑ / 降序 ↓ / 恢复默认')
      th.classList.add('th-sortable'); th.classList.toggle('is-sorted', dir !== 'none')
      const raw = th.querySelector('.th-sort-label')?.textContent ?? th.textContent.trim()
      th.innerHTML = `<span class="th-sort-inner"><span class="th-sort-label"></span>${__sortArrowSvg(dir)}</span>`
      th.querySelector('.th-sort-label').textContent = raw
    })
    if (!bound) {
      bound = true
      const toggle = th => {
        const k = th?.getAttribute('data-sort-key'); if (!k) return
        if (state.key !== k || state.dir === 'none') { state.key = k; state.dir = 'asc' }
        else if (state.dir === 'asc') state.dir = 'desc'
        else { state.key = null; state.dir = 'none' }
        state.page = 1; syncHeaders(); opts.onChange?.()
      }
      thead.addEventListener('click', ev => toggle(ev.target.closest('th[data-sort-key]')))
      thead.addEventListener('keydown', ev => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return
        const th = ev.target.closest('th[data-sort-key]'); if (!th) return
        ev.preventDefault(); toggle(th); th.focus()
      })
    }
  }
  function apply(rows) {
    syncHeaders()
    const src = Array.isArray(rows) ? rows : []
    let sorted = src.slice()
    if (state.key && state.dir !== 'none' && opts.getters?.[state.key] && src.length > 1) {
      const g = opts.getters[state.key], f = state.dir === 'asc' ? 1 : -1
      sorted = src.map((item, idx) => ({ item, idx, val: g(item, idx) })).sort((a, b) => {
        const ae = a.val == null || a.val === '' || Number.isNaN(a.val), be = b.val == null || b.val === '' || Number.isNaN(b.val)
        if (ae && be) return a.idx - b.idx; if (ae) return 1; if (be) return -1
        const c = ((typeof a.val === 'number' && typeof b.val === 'number') ? (a.val - b.val) : String(a.val).localeCompare(String(b.val), 'zh-CN', { numeric: true, sensitivity: 'base' })) * f
        return c !== 0 ? c : a.idx - b.idx
      }).map(x => x.item)
    }
    const total = sorted.length, totalPages = Math.max(1, Math.ceil(total / state.pageSize))
    state.page = Math.min(Math.max(1, state.page), totalPages)
    const pager = opts.pagerId ? document.getElementById(opts.pagerId) : null
    if (pager) {
      if (total <= state.pageSize) { pager.hidden = true; pager.innerHTML = '' }
      else {
        pager.hidden = false
        pager.innerHTML = `<span class="num">第 ${state.page} / ${totalPages} 页 · 共 ${total} 条</span><div class="table-pager-btns"><button type="button" class="ctrl-btn-sm" data-pg="prev" ${state.page <= 1 ? 'disabled' : ''}>上一页</button><button type="button" class="ctrl-btn-sm" data-pg="next" ${state.page >= totalPages ? 'disabled' : ''}>下一页</button></div>`
        if (!pager.__b) { pager.__b = true; pager.addEventListener('click', ev => { const b = ev.target.closest('[data-pg]'); if (!b || b.disabled) return; state.page += b.dataset.pg === 'prev' ? -1 : 1; opts.onChange?.() }) }
      }
    }
    return { rows: sorted.slice((state.page - 1) * state.pageSize, state.page * state.pageSize), total }
  }
  setTimeout(syncHeaders, 0)
  return { state, apply, resetPage() { state.page = 1 } }
}

const __reportSorter = __createTableSorter({
  tableId: 'report-table', pagerId: 'report-pager', pageSize: 10,
  getters: {
    time: e => __parseSortTs(e.capturedAt),
    camera: e => `${e.cameraId || ''} ${SITES?.[e.cameraId] || ''}`.trim(),
    kind: e => String(e.kind || ''),
    speed: e => (e.speedKmh != null && !Number.isNaN(Number(e.speedKmh)) ? Number(e.speedKmh) : null),
    state: e => String(STATE_LABELS[e.state] || e.state || ''),
    action: e => String(e.eventId || ''),
  },
  onChange: () => renderReportPane(),
})

function renderReportPane() {
  const list = dailyData?.list || []
  const { rows } = __reportSorter.apply(list)
  $('report-meta').textContent = `${list.length} 条记录`
  $('report-tbody').innerHTML = rows.map(e => `
    <tr><td class="num">${fmtTime(e.capturedAt)}</td><td>${esc(e.cameraId)}</td><td>${esc(e.kind)}</td>
    <td class="num">${e.speedKmh != null ? Number(e.speedKmh).toFixed(1) : '--'}</td>
    <td><span class="state-tag ${esc(e.state)}">${STATE_LABELS[e.state] || e.state}</span></td>
    <td><button type="button" class="ctrl-btn-sm" data-jump-ev="${esc(e.eventId)}">查看复核</button></td></tr>`).join('') || '<tr><td colspan="6">暂无记录</td></tr>'
}
$('report-tbody').onclick = ev => { const b = ev.target.closest('[data-jump-ev]'); if (!b) return; selectedEventId = b.dataset.jumpEv; switchTab('review') }
$('refresh-report-btn').onclick = () => loadDaily(selectedEventId)

tickClock()
setInterval(tickClock, 1000)
setInterval(detectLiveFrame, 450)
loadSavedZones()
loadDemo('ped_street')
loadDaily()
setInterval(() => { if (!document.hidden && !$('review-dialog')?.open) loadDaily() }, 4000)
