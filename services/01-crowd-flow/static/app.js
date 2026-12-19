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
const SITES = { C1: '北入口广场', C2: '步行街主干', C3: '中心广场', C4: '地铁换乘口' }
const STATE_LABELS = { pending: '待复核', confirmed: '已确认', dismissed: '已解除' }
const DEMO_META = {
  crowd: { label: '大客流实景', license: '公开数据：Supervisely Pedestrian Crowd Tracking (MIT)' },
  normal: { label: '日常实景', license: '公开数据：Intel IoT DevKit people-detection (Apache-2.0)' },
  lens_dark: { label: '镜头低照度', license: '公开街景镜头阴天低照度工况（CC BY）' },
}

let activeTab = 'monitor'
let cameraId = 'C3'
let currentDemo = 'crowd'
let sourceLabel = '大客流实景'
let photoMode = false
let showBoxes = true
let showHeat = true
let inflight = false
let runId = 0
let latestDet = null
let latestCamHealth = null
let latestForecastCount = null
let needResetStream = false
let rtspUri = ''
let rtspActive = false
let liveStream = null
let historyBars = Array(20).fill({ v: 10, alarm: false })
let countSeries = []
let alertLogged = false
let reviewsData = { items: [], summary: { pending: 0, confirmed: 0, dismissed: 0 } }
let filterStatus = ''
let selectedEv = ''
let pendingDecide = null

const video = $('live-video')
const photoImg = $('photo-img')
const overlay = $('overlay-canvas')
const octx = overlay.getContext('2d')
const grabCanvas = document.createElement('canvas')
grabCanvas.width = 640
grabCanvas.height = 360
const gctx = grabCanvas.getContext('2d')

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const fmtSec = sec => { const s = Math.max(0, Math.floor(sec || 0)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` }
const fmtHms = (d = new Date()) => d.toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
const fmtFullClock = (d = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(d)
  const g = t => parts.find(p => p.type === t)?.value || '00'
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`
}

async function api(url, opts = {}) {
  const headers = { 'X-Desk': '1', ...(opts.headers || {}) }
  const res = await fetch(url, { ...opts, headers })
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
      if (wasPlaying && !rtspActive && !photoMode) video.play().catch(() => {})
    } else if (tab === 'monitor' && $('monitor-stage-slot') && stageCard.parentElement !== $('monitor-stage-slot')) {
      $('monitor-stage-slot').appendChild(stageCard)
      if (wasPlaying && !rtspActive && !photoMode) video.play().catch(() => {})
    }
  }
  const titles = { monitor: '大客流实时密度与趋势监测', live: '实时画面与镜头状态监测', review: '客流预警人工复核台', report: '客流台账' }
  $('page-title').textContent = titles[tab] || titles.monitor
  if (tab === 'live' || tab === 'monitor') setTimeout(() => drawOverlay(), 50)
  if (tab === 'review') renderReviewPane()
  else if (tab === 'report') renderReportPane()
}

$('tier-trigger').onclick = ev => {
  ev.stopPropagation()
  const open = $('tier-menu').hidden
  $('tier-menu').hidden = !open
  $('tier-trigger').setAttribute('aria-expanded', String(open))
}

document.addEventListener('click', async ev => {
  const tb = ev.target.closest('[data-tab]')
  if (tb) { switchTab(tb.dataset.tab); return }
  const cb = ev.target.closest('[data-cam]')
  if (cb) {
    cameraId = cb.dataset.cam
    document.querySelectorAll('[data-cam]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cam === cameraId)))
    $('stage-title').textContent = `${cameraId} ${SITES[cameraId]} · ${sourceLabel}`
    return
  }
  const topt = ev.target.closest('[data-tier]')
  if (topt) {
    const [y, o, r] = topt.dataset.tier.split(',').map(Number)
    $('tier-label').textContent = `阈值 ${y} / ${o} / ${r}`
    document.querySelectorAll('[data-tier]').forEach(b => b.setAttribute('aria-selected', String(b === topt)))
    $('tier-menu').hidden = true
    $('tier-trigger').setAttribute('aria-expanded', 'false')
    await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ yellow: y, orange: o, red: r, capacity: Math.max(24, r + 6) }) }).catch(() => {})
    return
  }
  if (!ev.target.closest('#tier-picker')) {
    $('tier-menu').hidden = true
    $('tier-trigger').setAttribute('aria-expanded', 'false')
  }
})

function resetStreamState(label, licenseText) {
  runId += 1
  latestDet = null
  latestForecastCount = null
  needResetStream = true
  alertLogged = false
  countSeries = []
  historyBars = Array(20).fill({ v: 10, alarm: false })
  sourceLabel = label
  $('stage-title').textContent = `${cameraId} ${SITES[cameraId]} · ${label}`
  $('demo-license').textContent = licenseText
  $('scrub-alerts').innerHTML = ''
  $('video-stage').classList.remove('alerting')
  updateCamHealthUI(null)
  renderBars()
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

function stopWebcam() {
  if (liveStream) { liveStream.getTracks().forEach(t => t.stop()); liveStream = null }
  rtspActive = false
  rtspUri = ''
  if ($('stream-img')) $('stream-img').hidden = true
  video.hidden = false
  video.srcObject = null
  $('cam-live-label').textContent = '实时摄像头'
  if ($('rtsp-connect-btn')) $('rtsp-connect-btn').textContent = '接入 RTSP/USB'
}

function loadDemo(key) {
  stopWebcam()
  photoMode = false
  photoImg.hidden = true
  video.hidden = false
  currentDemo = key
  document.querySelectorAll('#demo-switch .demo-btn, #live-demo-switch .demo-btn').forEach(b => b.classList.toggle('active', b.dataset.demo === key))
  const meta = DEMO_META[key] || DEMO_META.crowd
  resetStreamState(meta.label, meta.license)
  api('/api/flow/reset', { method: 'POST' }).catch(() => {})
  video.src = `/api/demo-video/${key}`
  video.load()
  video.play().catch(() => {})
  $('play-label').textContent = '暂停'
  setStatus('实时识别中', 'ok')
}
document.querySelectorAll('#demo-switch .demo-btn, #live-demo-switch .demo-btn').forEach(b => { b.onclick = () => loadDemo(b.dataset.demo) })
if ($('live-cam-btn')) $('live-cam-btn').onclick = () => $('cam-live-btn').click()
if ($('rtsp-connect-btn')) {
  $('rtsp-connect-btn').onclick = () => {
    if (rtspActive) { loadDemo(currentDemo); return }
    const uri = ($('rtsp-uri-input')?.value || '').trim()
    if (!uri) { setStatus('请输入私有局域网 RTSP 地址或 USB 编号 0', 'pending'); return }
    stopWebcam()
    photoMode = false; photoImg.hidden = true; video.pause(); video.hidden = true
    rtspUri = uri
    rtspActive = true
    $('stream-img').hidden = false
    resetStreamState(`网络流 ${uri}`, `私有局域网流：${uri}`)
    $('rtsp-connect-btn').textContent = '断开流'
  }
}
if ($('chb-push-btn')) {
  $('chb-push-btn').onclick = async () => {
    if (!latestCamHealth) return
    const btn = $('chb-push-btn')
    btn.disabled = true
    try {
      const res = await api('/api/camera-health/report', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ camera: cameraId, label: latestCamHealth.label, image: captureSnapshotDataUrl() }),
      })
      setStatus(res.forwarded ? `镜头异常已上报统一预警复核台（${res.event}）` : `已记录至本机复核台（${res.event}）`, 'ok')
      await loadReviews()
    } catch (e) { setStatus(e.message, 'danger') } finally { btn.disabled = false }
  }
}

$('video-input').onchange = e => {
  const f = e.target.files?.[0]; if (!f) return
  stopWebcam(); photoMode = false; photoImg.hidden = true; video.hidden = false
  document.querySelectorAll('#demo-switch .demo-btn').forEach(b => b.classList.remove('active'))
  resetStreamState(f.name, `本地视频：${f.name}`)
  video.src = URL.createObjectURL(f); video.load(); video.play().catch(() => {})
  $('play-label').textContent = '暂停'
  e.target.value = ''
}

$('photo-input').onchange = async e => {
  const f = e.target.files?.[0]; if (!f) return
  stopWebcam(); video.pause(); video.hidden = true; photoMode = true
  document.querySelectorAll('#demo-switch .demo-btn').forEach(b => b.classList.remove('active'))
  resetStreamState(`高密照片 · ${f.name}`, `单图密度估测（6.8 MB LiteCrowdFPN）：${f.name}`)
  photoImg.src = URL.createObjectURL(f); photoImg.hidden = false
  setStatus('密度估测中', 'pending')
  try {
    const fd = new FormData(); fd.append('file', f)
    const data = await api('/api/analyze-photo', { method: 'POST', body: fd })
    latestDet = data
    updateKpis(data)
    drawOverlay()
  } catch (err) { setStatus(err.message, 'danger') }
  e.target.value = ''
}

$('cam-live-btn').onclick = async () => {
  if (liveStream) { loadDemo(currentDemo); return }
  if (!navigator.mediaDevices?.getUserMedia) { setStatus('浏览器不支持摄像头', 'danger'); return }
  try {
    liveStream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 360 }, audio: false })
    photoMode = false; photoImg.hidden = true; video.hidden = false
    document.querySelectorAll('#demo-switch .demo-btn').forEach(b => b.classList.remove('active'))
    resetStreamState('本机摄像头', '本机实时摄像头流（离线处理）')
    video.src = ''; video.srcObject = liveStream; await video.play()
    $('cam-live-label').textContent = '停止摄像头'; $('play-label').textContent = '暂停'
  } catch { stopWebcam(); setStatus('未检测到可用摄像头', 'pending') }
}

$('play-btn').onclick = () => {
  if (photoMode) { loadDemo(currentDemo); return }
  if (video.paused) { video.play().catch(() => {}); $('play-label').textContent = '暂停' }
  else { video.pause(); $('play-label').textContent = '播放' }
}
$('reset-flow-btn').onclick = () => api('/api/flow/reset', { method: 'POST' }).then(() => { __setKpi('kpi-flow', '进 0 / 出 0') }).catch(() => {})
$('scrub-track').onclick = ev => {
  if (!video.duration || photoMode) return
  const r = ev.currentTarget.getBoundingClientRect()
  video.currentTime = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * video.duration
}
$('toggle-boxes').onclick = () => { showBoxes = !showBoxes; $('toggle-boxes').classList.toggle('active', showBoxes); $('toggle-boxes').setAttribute('aria-pressed', String(showBoxes)); drawOverlay() }
$('toggle-heat').onclick = () => { showHeat = !showHeat; $('toggle-heat').classList.toggle('active', showHeat); $('toggle-heat').setAttribute('aria-pressed', String(showHeat)); drawOverlay() }

function renderBars() {
  $('timeline-bars').innerHTML = historyBars.map((item, i) => {
    const cls = item.alarm ? 'peak' : (i === historyBars.length - 1 ? 'active' : '')
    return `<div class="t-bar ${cls}"><span style="height:${Math.max(10, Math.min(100, item.v))}%"></span></div>`
  }).join('')
}

function captureSnapshotDataUrl() {
  const c = document.createElement('canvas'); c.width = 640; c.height = 360
  const cx = c.getContext('2d'); cx.fillStyle = '#0F172A'; cx.fillRect(0, 0, 640, 360)
  const src = photoMode ? photoImg : video
  const vw = photoMode ? (photoImg.naturalWidth || 640) : (video.videoWidth || 640)
  const vh = photoMode ? (photoImg.naturalHeight || 360) : (video.videoHeight || 360)
  const sc = Math.min(640 / vw, 360 / vh), dw = vw * sc, dh = vh * sc
  cx.drawImage(src, (640 - dw) / 2, (360 - dh) / 2, dw, dh)
  cx.drawImage(overlay, 0, 0, 640, 360)
  return c.toDataURL('image/jpeg', 0.82)
}

$('push-snapshot-btn').onclick = async () => {
  if (!latestDet) return
  await api('/api/reviews', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: latestDet.tierName || '客流关注', tier: latestDet.tier || 'orange',
      count: latestDet.count || 0, flowIn: latestDet.flowIn || 0, flowOut: latestDet.flowOut || 0,
      curve: countSeries.slice(-16), image: captureSnapshotDataUrl(),
    }),
  }).catch(() => {})
  await loadReviews()
}

function drawOverlay() {
  const rect = overlay.getBoundingClientRect()
  const w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height))
  if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h }
  octx.clearRect(0, 0, w, h)
  const ready = photoMode ? (photoImg.naturalWidth > 0) : (video.readyState >= 2)
  if (!ready || !latestDet) return

  const vw = photoMode ? (photoImg.naturalWidth || 640) : (video.videoWidth || 640)
  const vh = photoMode ? (photoImg.naturalHeight || 360) : (video.videoHeight || 360)
  const sc = Math.min(w / vw, h / vh), dw = vw * sc, dh = vh * sc
  const ox = (w - dw) / 2, oy = (h - dh) / 2

  // 1. Heatmap overlay (6x10 topdown grid)
  if (showHeat && latestDet.topdown?.length) {
    const grid = latestDet.topdown
    const rows = grid.length, cols = grid[0].length
    const maxV = Math.max(1, ...grid.flat())
    const cw = dw / cols, ch = dh / rows
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v = grid[r][c] / maxV
        if (v < 0.15) continue
        const gx = ox + (c + 0.5) * cw, gy = oy + (r + 0.5) * ch
        const grad = octx.createRadialGradient(gx, gy, 2, gx, gy, Math.max(cw, ch) * 1.1)
        const alpha = Math.min(0.45, v * 0.52)
        grad.addColorStop(0, latestDet.tierIdx >= 2 ? `rgba(220,38,38,${alpha})` : `rgba(31,79,163,${alpha})`)
        grad.addColorStop(1, 'rgba(31,79,163,0)')
        octx.fillStyle = grad
        octx.fillRect(ox + c * cw - cw * 0.3, oy + r * ch - ch * 0.3, cw * 1.6, ch * 1.6)
      }
    }
  }

  // 2. Virtual entrance/exit counting line
  if (typeof latestDet.gateY === 'number') {
    const gy = oy + latestDet.gateY * dh
    octx.strokeStyle = 'rgba(31, 79, 163, 0.72)'; octx.lineWidth = 1.5; octx.setLineDash([6, 4])
    octx.beginPath(); octx.moveTo(ox + 10, gy); octx.lineTo(ox + dw - 10, gy); octx.stroke()
    octx.setLineDash([])
  }

  // 3. Person bounding boxes
  if (showBoxes && latestDet.boxes?.length) {
    for (const b of latestDet.boxes) {
      const [x1, y1, x2, y2] = b.box
      octx.strokeStyle = b.inside ? (latestDet.tierIdx >= 2 ? '#DC2626' : '#1F4FA3') : 'rgba(148,163,184,0.65)'
      octx.lineWidth = b.inside ? 2 : 1.2
      octx.strokeRect(ox + x1 * dw, oy + y1 * dh, (x2 - x1) * dw, (y2 - y1) * dh)
    }
  }
}

function updateKpis(data) {
  const alarm = (data.tierIdx || 0) >= 2
  updateCamHealthUI(data.camera_health)
  __setKpi('kpi-count', `${data.count} 人`)
  $('kpi-count').className = 'kpi-num num ' + (alarm ? 'danger' : (data.tierIdx === 1 ? 'warn' : 'ok'))
  $('kpi-tier-sub').textContent = data.tierName || '蓝级正常'
  if (typeof data.flowIn === 'number') {
    const net = typeof data.flowNet === 'number' ? data.flowNet : (data.flowIn - (data.flowOut || 0))
    __setKpi('kpi-flow', `进 ${data.flowIn} / 出 ${data.flowOut}`)
    if ($('kpi-net-sub')) $('kpi-net-sub').textContent = `净增 ${net >= 0 ? '+' : ''}${net} 人 · 越线统计`
  }
  const tr = data.trend || '平稳'
  const trKey = data.trendKey || 'flat'
  const slope = Number(data.trendSlope || 0)
  if (data.forecast?.length) {
    latestForecastCount = data.forecast[data.forecast.length - 1].count
  }
  const predTxt = latestForecastCount != null ? `${latestForecastCount} 人` : `${data.count} 人`
  __setKpi('kpi-forecast', `${tr} · ${predTxt}`)
  $('kpi-forecast').className = 'kpi-num num ' + (trKey === 'up' ? 'warn' : (trKey === 'down' ? 'ok' : 'brand'))
  $('kpi-ms-sub').textContent = `10s 斜率 ${slope >= 0 ? '+' : ''}${slope.toFixed(2)}/s · 单帧 ${Math.round(data.ms || 0)} ms`
  $('live-fps').textContent = `${Math.round(data.ms || 0)} ms/帧 · ${tr}`
  $('video-stage').classList.toggle('alerting', alarm)
  $('verdict-chip').className = 'verdict-chip ' + (alarm ? 'danger' : (data.tierIdx === 1 ? 'warn' : 'ok'))
  $('verdict-chip').textContent = `${data.tierName || '蓝级正常'} · ${data.count} 人`
  setStatus(alarm ? `${data.tierName} · ${data.count} 人` : `正常 · ${data.count} 人`, alarm ? 'danger' : 'ok')

  const maxLim = Math.max(16, (data.limits?.red || 16) + 4)
  historyBars.shift()
  historyBars.push({ v: Math.min(100, Math.round((data.count / maxLim) * 100)), alarm })
  renderBars()
  $('timeline-meta').textContent = `${data.count} 人 · 趋势${tr} · ${fmtHms()}`
}

async function detectLiveFrame() {
  if (inflight || photoMode || (activeTab !== 'monitor' && activeTab !== 'live')) return
  if (!rtspActive && (video.readyState < 2 || video.paused)) return
  const rid = runId
  inflight = true
  try {
    let data
    if (rtspActive) {
      data = await api('/api/rtsp-frame', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uri: rtspUri }),
      })
      if (data.jpeg && $('stream-img')) $('stream-img').src = 'data:image/jpeg;base64,' + data.jpeg
    } else {
      gctx.drawImage(video, 0, 0, grabCanvas.width, grabCanvas.height)
      const blob = await new Promise(res => grabCanvas.toBlob(res, 'image/jpeg', 0.80))
      const fd = new FormData(); fd.append('frame', blob, 'frame.jpg')
      if (needResetStream) { fd.append('reset', '1'); needResetStream = false }
      data = await api('/api/detect-frame', { method: 'POST', body: fd })
    }
    if (rid !== runId || photoMode) return
    latestDet = data
    countSeries.push(data.count || 0)
    if (countSeries.length > 24) countSeries.shift()
    if (countSeries.length % 4 === 0) {
      api('/api/forecast', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: countSeries }) })
        .then(r => { if (r.forecast?.length) latestForecastCount = r.forecast[r.forecast.length - 1].count })
        .catch(() => {})
    }
    updateKpis(data)
    drawOverlay()

    if ((data.tierIdx || 0) >= 2) {
      if (video.duration && $('scrub-alerts').children.length < 16) {
        const dot = document.createElement('span'); dot.className = 'scrub-dot'
        dot.style.left = `${Math.min(99, Math.max(1, (video.currentTime / video.duration) * 100))}%`
        $('scrub-alerts').appendChild(dot)
      }
      if (!alertLogged) {
        alertLogged = true
        await api('/api/reviews', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: data.tierName || '橙级预警', tier: data.tier || 'orange',
            count: data.count, flowIn: data.flowIn || 0, flowOut: data.flowOut || 0,
            curve: countSeries.slice(-16), image: captureSnapshotDataUrl(),
          }),
        }).catch(() => {})
        await loadReviews()
      }
    }
  } catch {} finally { inflight = false }
}

video.ontimeupdate = () => {
  if (photoMode) return
  const cur = video.currentTime || 0, dur = video.duration || 0
  $('time-cur').textContent = fmtSec(cur); $('time-dur').textContent = fmtSec(dur)
  $('frame-counter').textContent = `LIVE · ${fmtSec(cur)} / ${fmtSec(dur)}`
  if (dur > 0) $('scrub-fill').style.width = `${Math.min(100, (cur / dur) * 100).toFixed(1)}%`
  drawOverlay()
}

async function loadReviews() {
  try {
    reviewsData = await api('/api/reviews')
    const sum = reviewsData.summary || { pending: 0, confirmed: 0, dismissed: 0 }
    $('nav-pending-badge').textContent = String(sum.pending)
    __setKpi('kpi-pending', `${sum.pending} 条`)
    $('kpi-pending-sub').textContent = `已确认 ${sum.confirmed} · 已解除 ${sum.dismissed}`
    $('recent-meta').textContent = `今日 ${reviewsData.items.length} 条`
    $('cam-cnt-C3').textContent = String(reviewsData.items.length)
    $('recent-list').innerHTML = reviewsData.items.slice(0, 6).map(r => `
      <button type="button" class="recent-item" data-jump-ev="${esc(r.event)}">
        <img class="recent-thumb" src="${esc(r.image)}" alt="抓拍">
        <div class="recent-info"><div class="recent-title">${esc(r.kind)} · ${r.count} 人</div><div class="recent-sub num">${esc(r.stamp)}</div></div>
        <span class="state-tag ${esc(r.state)}">${STATE_LABELS[r.state] || r.state}</span>
      </button>`).join('') || '<p class="card-desc">暂无预警</p>'
    if (activeTab === 'review') renderReviewPane()
    if (activeTab === 'report') renderReportPane()
  } catch {}
}
$('recent-list').onclick = ev => { const b = ev.target.closest('[data-jump-ev]'); if (!b) return; selectedEv = b.dataset.jumpEv; switchTab('review') }

function renderReviewPane() {
  const list = (reviewsData.items || []).filter(r => !filterStatus || r.state === filterStatus)
  $('review-count').textContent = `${list.length} 条`
  const cur = list.find(r => r.event === selectedEv) || list[0]
  if (cur) selectedEv = cur.event
  $('alert-feed').innerHTML = list.map(r => `
    <button type="button" class="feed-item" data-feed-id="${esc(r.event)}" aria-pressed="${cur && r.event === cur.event}">
      <img class="recent-thumb" src="${esc(r.image)}" alt="抓拍">
      <div class="recent-info"><div class="recent-title">${esc(r.kind)} · ${r.count} 人</div><div class="recent-sub num">${esc(r.stamp)}</div></div>
      <span class="state-tag ${esc(r.state)}">${STATE_LABELS[r.state] || r.state}</span>
    </button>`).join('') || '<p class="card-desc">暂无预警</p>'
  const box = $('detail-panel')
  if (!cur) { box.innerHTML = '<p class="card-desc">暂无待复核记录</p>'; return }
  box.innerHTML = `
    <div class="card-head">
      <div><h2>${esc(cur.kind)} · ${cur.count} 人</h2><p class="card-desc num">${esc(cur.event)} · ${esc(cur.stamp)} · 进 ${cur.flowIn} / 出 ${cur.flowOut}</p></div>
      <span class="state-tag ${esc(cur.state)}">${STATE_LABELS[cur.state] || cur.state}</span>
    </div>
    <img class="detail-shot" src="${esc(cur.image)}" alt="客流预警抓拍">
    <div class="detail-actions">
      <button type="button" class="btn-cta" data-decide="confirmed" ${cur.state === 'pending' ? '' : 'disabled'}>确认限流提示 →</button>
      <button type="button" class="ctrl-btn" data-decide="dismissed" ${cur.state === 'pending' ? '' : 'disabled'}>解除误报</button>
    </div>
    <div class="history-list">${(cur.logs || []).map(l => `<div class="history-row"><b>${esc(l.action)}</b> · ${esc(l.note || '已记录')}<div class="sub-meta num">${esc(l.by)} · ${esc(l.time)}</div></div>`).join('') || '<div class="history-row">待值班复核</div>'}</div>`
}
$('status-filters').onclick = ev => { const b = ev.target.closest('[data-status]'); if (!b) return; filterStatus = b.dataset.status; document.querySelectorAll('#status-filters .pill-toggle').forEach(el => el.classList.toggle('active', el === b)); renderReviewPane() }
$('alert-feed').onclick = ev => { const b = ev.target.closest('[data-feed-id]'); if (!b) return; selectedEv = b.dataset.feedId; renderReviewPane() }
$('detail-panel').onclick = ev => {
  const b = ev.target.closest('[data-decide]'); if (!b || b.disabled) return
  pendingDecide = { ev: selectedEv, state: b.dataset.decide }
  $('dialog-title').textContent = b.dataset.decide === 'confirmed' ? '确认客流预警' : '解除客流提示'
  $('dialog-sub').textContent = selectedEv
  $('dialog-reason').value = ''; $('dialog-error').textContent = ''; $('review-dialog').showModal()
}
$('dialog-cancel').onclick = () => $('review-dialog').close()
$('review-form').onsubmit = async ev => {
  ev.preventDefault(); if (!pendingDecide) return
  try {
    await api(`/api/reviews/${pendingDecide.ev}/decide`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: pendingDecide.state, note: $('dialog-reason').value }) })
    $('review-dialog').close(); await loadReviews()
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
    stamp: r => __parseSortTs(r.stamp),
    kind: r => String(r.kind || ''),
    count: r => (r.count != null ? Number(r.count) : null),
    flow: r => Number(r.flowIn || 0) * 10000 + Number(r.flowOut || 0),
    state: r => String(STATE_LABELS[r.state] || r.state || ''),
    note: r => String(r.note || ''),
  },
  onChange: () => renderReportPane(),
})

function renderReportPane() {
  const list = reviewsData.items || []
  const { rows } = __reportSorter.apply(list)
  $('report-meta').textContent = `${list.length} 条记录`
  $('report-tbody').innerHTML = rows.map(r => `
    <tr><td class="num">${esc(r.stamp)}</td><td>${esc(r.kind)}</td><td class="num">${r.count} 人</td>
    <td class="num">进 ${r.flowIn} / 出 ${r.flowOut}</td><td><span class="state-tag ${esc(r.state)}">${STATE_LABELS[r.state] || r.state}</span></td>
    <td>${esc(r.note || '—')}</td></tr>`).join('') || '<tr><td colspan="6">暂无记录</td></tr>'
}
$('refresh-report-btn').onclick = () => loadReviews()

tickClock()
setInterval(tickClock, 1000)
setInterval(detectLiveFrame, 420)
loadDemo('crowd')
loadReviews()
setInterval(() => { if (!document.hidden && !$('review-dialog')?.open) loadReviews() }, 4000)
