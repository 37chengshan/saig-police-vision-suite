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
const SITES = { C1: '北入口广场', C2: '商铺排队区', C3: '中心广场', C4: '地铁出口' }
const STATE_LABELS = { pending: '待复核', confirmed: '已确认', dismissed: '已排除' }
const DEMO_META = {
  crowd: { label: '聚集实景', license: '公开数据：Supervisely Pedestrian Crowd Tracking (MIT)' },
  normal: { label: '日常实景', license: '公开数据：Intel IoT DevKit people-detection (Apache-2.0)' },
  lens_occluded: { label: '镜头半遮挡', license: '公开街景镜头半遮挡工况（CC BY）' },
}

let activeTab = 'monitor'
let cameraId = 'C3'
let currentDemo = 'crowd'
let sourceLabel = '聚集实景'
let minPeople = 5
let minDwellSec = 5
let wlEnabled = true
let showBoxes = true
let showRings = true
let inflight = false
let runId = 0
let latestDet = null
let latestCamHealth = null
let needResetStream = false
let lastVideoSec = -1
let rtspUri = ''
let rtspActive = false
let liveStream = null
let historyBars = Array(20).fill({ v: 10, alarm: false })
let effSeries = []
let alertLogged = false
let reviewsData = { items: [], summary: { pending: 0, confirmed: 0, dismissed: 0 } }
let filterStatus = ''
let selectedEv = ''
let pendingDecide = null

const video = $('live-video')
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
      if (wasPlaying && !rtspActive) video.play().catch(() => {})
    } else if (tab === 'monitor' && $('monitor-stage-slot') && stageCard.parentElement !== $('monitor-stage-slot')) {
      $('monitor-stage-slot').appendChild(stageCard)
      if (wasPlaying && !rtspActive) video.play().catch(() => {})
    }
  }
  const titles = { monitor: '群体异常聚集实时监测', live: '实时画面与镜头状态监测', review: '聚集预警人工复核台', report: '巡防台账' }
  $('page-title').textContent = titles[tab] || titles.monitor
  if (tab === 'live' || tab === 'monitor') setTimeout(() => drawOverlay(), 50)
  if (tab === 'review') renderReviewPane()
  else if (tab === 'report') renderReportPane()
}

$('wl-toggle').onclick = async () => {
  wlEnabled = !wlEnabled
  $('wl-toggle').setAttribute('aria-checked', String(wlEnabled))
  $('wl-dot').className = 'dot ' + (wlEnabled ? 'resolved' : 'falseAlarm')
  $('wl-label').textContent = wlEnabled ? '白名单已启用' : '白名单已暂停'
  await api('/api/whitelists', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ camera: 'C3', enabled: wlEnabled }) }).catch(() => {})
}
$('thr-trigger').onclick = ev => {
  ev.stopPropagation()
  const open = $('thr-menu').hidden
  $('thr-menu').hidden = !open
  $('thr-trigger').setAttribute('aria-expanded', String(open))
  if ($('dwell-menu')) { $('dwell-menu').hidden = true; $('dwell-trigger').setAttribute('aria-expanded', 'false') }
}
$('dwell-trigger').onclick = ev => {
  ev.stopPropagation()
  const open = $('dwell-menu').hidden
  $('dwell-menu').hidden = !open
  $('dwell-trigger').setAttribute('aria-expanded', String(open))
  $('thr-menu').hidden = true
  $('thr-trigger').setAttribute('aria-expanded', 'false')
}

document.addEventListener('click', ev => {
  const tb = ev.target.closest('[data-tab]')
  if (tb) { switchTab(tb.dataset.tab); return }
  const cb = ev.target.closest('[data-cam]')
  if (cb) {
    cameraId = cb.dataset.cam
    document.querySelectorAll('[data-cam]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cam === cameraId)))
    $('stage-title').textContent = `${cameraId} ${SITES[cameraId]} · ${sourceLabel}`
    return
  }
  const topt = ev.target.closest('[data-thr]')
  if (topt) {
    minPeople = Number(topt.dataset.thr)
    $('thr-label').textContent = `聚集人数 ≥ ${minPeople} 人`
    $('kpi-thr-sub').textContent = `阈值 ≥${minPeople} 人 且 ≥${minDwellSec}s`
    document.querySelectorAll('[data-thr]').forEach(b => b.setAttribute('aria-selected', String(b === topt)))
    $('thr-menu').hidden = true
    $('thr-trigger').setAttribute('aria-expanded', 'false')
    return
  }
  const dopt = ev.target.closest('[data-dwell]')
  if (dopt) {
    minDwellSec = Number(dopt.dataset.dwell)
    $('dwell-label').textContent = `滞留时长 ≥ ${minDwellSec} 秒`
    $('kpi-thr-sub').textContent = `阈值 ≥${minPeople} 人 且 ≥${minDwellSec}s`
    document.querySelectorAll('[data-dwell]').forEach(b => b.setAttribute('aria-selected', String(b === dopt)))
    $('dwell-menu').hidden = true
    $('dwell-trigger').setAttribute('aria-expanded', 'false')
    return
  }
  if (!ev.target.closest('#thr-picker')) {
    $('thr-menu').hidden = true
    $('thr-trigger').setAttribute('aria-expanded', 'false')
  }
  if (!ev.target.closest('#dwell-picker') && $('dwell-menu')) {
    $('dwell-menu').hidden = true
    $('dwell-trigger').setAttribute('aria-expanded', 'false')
  }
})

function resetStreamState(label, licenseText) {
  runId += 1
  latestDet = null
  needResetStream = true
  lastVideoSec = -1
  alertLogged = false
  effSeries = []
  historyBars = Array(20).fill({ v: 10, alarm: false })
  sourceLabel = label
  $('stage-title').textContent = `${cameraId} ${SITES[cameraId]} · ${label}`
  $('demo-license').textContent = licenseText
  $('scrub-alerts').innerHTML = ''
  $('video-stage').classList.remove('alerting', 'observing')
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
    $('chb-msg').textContent = `${ch.action || '建议现场清理'}${detTxt}`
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
  currentDemo = key
  document.querySelectorAll('#demo-switch .demo-btn, #live-demo-switch .demo-btn').forEach(b => b.classList.toggle('active', b.dataset.demo === key))
  const meta = DEMO_META[key] || DEMO_META.crowd
  resetStreamState(meta.label, meta.license)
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
    rtspUri = uri
    rtspActive = true
    video.pause()
    video.hidden = true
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
  stopWebcam()
  document.querySelectorAll('#demo-switch .demo-btn').forEach(b => b.classList.remove('active'))
  resetStreamState(f.name, `本地视频：${f.name}`)
  video.src = URL.createObjectURL(f); video.load(); video.play().catch(() => {})
  $('play-label').textContent = '暂停'
  e.target.value = ''
}

$('cam-live-btn').onclick = async () => {
  if (liveStream) { loadDemo(currentDemo); return }
  if (!navigator.mediaDevices?.getUserMedia) { setStatus('浏览器不支持摄像头', 'danger'); return }
  try {
    liveStream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 360 }, audio: false })
    document.querySelectorAll('#demo-switch .demo-btn').forEach(b => b.classList.remove('active'))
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
$('toggle-rings').onclick = () => { showRings = !showRings; $('toggle-rings').classList.toggle('active', showRings); $('toggle-rings').setAttribute('aria-pressed', String(showRings)); drawOverlay() }

function renderBars() {
  $('timeline-bars').innerHTML = historyBars.map((item, i) => {
    const cls = item.alarm ? 'peak' : (i === historyBars.length - 1 ? 'active' : '')
    return `<div class="t-bar ${cls}"><span style="height:${Math.max(10, Math.min(100, item.v))}%"></span></div>`
  }).join('')
}

function captureSnapshotDataUrl() {
  const c = document.createElement('canvas'); c.width = 640; c.height = 360
  const cx = c.getContext('2d'); cx.fillStyle = '#0F172A'; cx.fillRect(0, 0, 640, 360)
  const vw = video.videoWidth || 640, vh = video.videoHeight || 360
  const sc = Math.min(640 / vw, 360 / vh), dw = vw * sc, dh = vh * sc
  cx.drawImage(video, (640 - dw) / 2, (360 - dh) / 2, dw, dh)
  cx.drawImage(overlay, 0, 0, 640, 360)
  return c.toDataURL('image/jpeg', 0.82)
}

$('push-snapshot-btn').onclick = async () => {
  if (!latestDet) return
  await api('/api/reviews', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      camera: cameraId, kind: latestDet.alertKind || '聚集核查',
      effective: latestDet.effective || 0, baseline: minPeople,
      curve: effSeries.slice(-16), image: captureSnapshotDataUrl(),
    }),
  }).catch(() => {})
  await loadReviews()
}

function drawOverlay() {
  const rect = overlay.getBoundingClientRect()
  const w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height))
  if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h }
  octx.clearRect(0, 0, w, h)
  if (video.readyState < 2 || !latestDet) return

  const vw = video.videoWidth || 640, vh = video.videoHeight || 360
  const sc = Math.min(w / vw, h / vh), dw = vw * sc, dh = vh * sc
  const ox = (w - dw) / 2, oy = (h - dh) / 2

  // 1. Whitelist exclusion zone polygon
  if (latestDet.exclude?.length >= 3) {
    octx.beginPath()
    latestDet.exclude.forEach(([px, py], idx) => {
      if (idx === 0) octx.moveTo(ox + px * dw, oy + py * dh)
      else octx.lineTo(ox + px * dw, oy + py * dh)
    })
    octx.closePath()
    octx.fillStyle = 'rgba(21, 128, 61, 0.10)'; octx.fill()
    octx.strokeStyle = 'rgba(21, 128, 61, 0.72)'; octx.lineWidth = 1.5; octx.setLineDash([5, 4]); octx.stroke(); octx.setLineDash([])
  }

  // 2. Cluster rings (confirmed = red solid, observing < minDwellSec = amber dashed)
  if (showRings && latestDet.clusters?.length) {
    for (const c of latestDet.clusters) {
      const cx = ox + c.cx * dw, cy = oy + c.cy * dh
      const rx = Math.max(24, (c.rx || 0.08) * dw), ry = Math.max(20, (c.ry || 0.08) * dh)
      const isConf = !!c.confirmed
      octx.beginPath(); octx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
      octx.fillStyle = isConf ? 'rgba(220, 38, 38, 0.16)' : 'rgba(217, 119, 6, 0.13)'
      octx.fill()
      octx.strokeStyle = isConf ? '#DC2626' : '#D97706'
      octx.lineWidth = isConf ? 2.4 : 1.9
      if (!isConf) octx.setLineDash([6, 4])
      octx.stroke()
      octx.setLineDash([])
      const dwellVal = Number(c.dwellSec || 0).toFixed(1)
      const reqVal = Number(c.minDwellSec || minDwellSec).toFixed(0)
      const lbl = isConf
        ? `异常聚集 ${c.count} 人 · 滞留 ${dwellVal}s`
        : `观察中 ${c.count} 人 · ${dwellVal}s/${reqVal}s`
      octx.font = '600 12px "PingFang SC", sans-serif'
      const tw = octx.measureText(lbl).width + 12
      const lblX = Math.max(8, Math.min(w - tw - 8, cx - tw / 2))
      const topRoom = cy - ry - 26
      const lblY = topRoom >= 44 ? topRoom : Math.min(h - 30, cy + ry + 6)
      octx.fillStyle = isConf ? '#DC2626' : '#B45309'
      octx.fillRect(lblX, lblY, tw, 20)
      octx.fillStyle = '#FFFFFF'; octx.fillText(lbl, lblX + 6, lblY + 14)
    }
  }

  // 3. Person boxes (walk=police blue, observe=amber, confirmed gather=red, whitelist=green)
  if (showBoxes && latestDet.boxes?.length) {
    for (const b of latestDet.boxes) {
      const [x1, y1, x2, y2] = b.box
      const st = b.state || (b.wl ? 'wl' : (b.cluster ? 'gather' : 'walk'))
      octx.strokeStyle = st === 'wl' ? '#15803D' : (st === 'gather' ? '#DC2626' : (st === 'observe' ? '#D97706' : '#1F4FA3'))
      octx.lineWidth = st === 'gather' ? 2.2 : (st === 'observe' ? 1.8 : 1.3)
      octx.strokeRect(ox + x1 * dw, oy + y1 * dh, (x2 - x1) * dw, (y2 - y1) * dh)
    }
  }
}

async function detectLiveFrame() {
  if (inflight || (activeTab !== 'monitor' && activeTab !== 'live')) return
  if (!rtspActive && (video.readyState < 2 || video.paused)) return
  const rid = runId
  inflight = true
  try {
    let data
    if (rtspActive) {
      data = await api('/api/rtsp-frame', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uri: rtspUri, minPeople, minDwellSec }),
      })
      if (data.jpeg && $('stream-img')) $('stream-img').src = 'data:image/jpeg;base64,' + data.jpeg
    } else {
      gctx.drawImage(video, 0, 0, grabCanvas.width, grabCanvas.height)
      const blob = await new Promise(res => grabCanvas.toBlob(res, 'image/jpeg', 0.80))
      const fd = new FormData()
      fd.append('frame', blob, 'frame.jpg')
      fd.append('minPeople', String(minPeople))
      fd.append('minDwellSec', String(minDwellSec))
      if (!liveStream && Number.isFinite(video.currentTime)) {
        if (lastVideoSec >= 0 && video.currentTime < lastVideoSec - 0.5) needResetStream = true
        lastVideoSec = video.currentTime
        fd.append('videoTime', video.currentTime.toFixed(3))
      }
      if (needResetStream) { fd.append('reset', '1'); needResetStream = false }
      data = await api('/api/detect-frame', { method: 'POST', body: fd })
    }
    if (rid !== runId) return
    latestDet = data
    updateCamHealthUI(data.camera_health)
    effSeries.push(data.effective || 0)
    if (effSeries.length > 24) effSeries.shift()

    const staying = data.stayingPeople ?? 0
    const passing = data.passingPeople ?? 0
    const confCnt = data.confirmedClusters ?? 0
    const obsCnt = data.observingClusters ?? 0
    const isObs = !!data.observing && !data.alert
    const topCluster = (data.clusters || [])[0]

    __setKpi('kpi-eff', `${staying} / ${data.effective} 人`)
    $('kpi-eff').className = 'kpi-num num ' + (data.alert ? 'danger' : (isObs ? 'warn' : 'ok'))
    $('kpi-wl-sub').textContent = `过路忽略 ${passing} 人 · 白名单 ${data.whitelisted || 0} 人`
    __setKpi('kpi-clusters', `${confCnt} 确认 · ${obsCnt} 观察`)
    $('kpi-ms-sub').textContent = `单帧 ${Math.round(data.ms || 0)} ms · 最长滞留 ${Number(data.maxDwellSec || 0).toFixed(1)}s`
    $('live-fps').textContent = `${Math.round(data.ms || 0)} ms/帧`
    $('kpi-thr-sub').textContent = `阈值 ≥${minPeople} 人 且 ≥${minDwellSec}s`

    if (data.alert) {
      __setKpi('kpi-verdict', data.alertKind || '异常聚集')
      $('kpi-verdict').className = 'kpi-num danger'
      $('verdict-chip').className = 'verdict-chip danger'
      $('verdict-chip').textContent = topCluster
        ? `${data.alertKind || '异常聚集'} · ${topCluster.count} 人已滞留 ${Number(topCluster.dwellSec).toFixed(1)}s`
        : `${data.alertKind || '异常聚集'} · 滞留 ${staying} 人`
      setStatus(`${data.alertKind} · 滞留 ${Number(data.maxDwellSec || 0).toFixed(1)}s`, 'danger')
    } else if (isObs) {
      const obsD = Number(topCluster?.dwellSec || data.maxDwellSec || 0).toFixed(1)
      __setKpi('kpi-verdict', `观察中 ${obsD}s/${minDwellSec}s`)
      $('kpi-verdict').className = 'kpi-num warn'
      $('verdict-chip').className = 'verdict-chip warn'
      $('verdict-chip').textContent = `观察中 · ${topCluster?.count || staying} 人滞留 ${obsD}s / ${minDwellSec}s（未达警报时长）`
      setStatus(`观察中 ${obsD}s / ${minDwellSec}s · ${Math.round(data.ms || 0)} ms`, 'warn')
    } else {
      __setKpi('kpi-verdict', '正常通行')
      $('kpi-verdict').className = 'kpi-num ok'
      $('verdict-chip').className = 'verdict-chip ok'
      $('verdict-chip').textContent = `正常通行 · ${data.effective} 人（过路 ${passing} 人不计聚集）`
      setStatus(`正常通行 · ${Math.round(data.ms || 0)} ms`, 'ok')
    }
    $('video-stage').classList.toggle('alerting', !!data.alert)
    $('video-stage').classList.toggle('observing', isObs)

    historyBars.shift()
    historyBars.push({ v: Math.min(100, Math.round(((staying || data.effective || 0) / Math.max(10, minPeople * 3)) * 100)), alarm: !!data.alert })
    renderBars()
    $('timeline-meta').textContent = `滞留 ${staying} / 有效 ${data.effective} 人 · ${fmtHms()}`
    drawOverlay()

    if (data.alert) {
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
            camera: cameraId, kind: data.alertKind || '异常聚集',
            effective: topCluster?.count || staying || data.effective, baseline: minPeople,
            curve: effSeries.slice(-16), image: captureSnapshotDataUrl(),
          }),
        }).catch(() => {})
        await loadReviews()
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

async function loadReviews() {
  try {
    reviewsData = await api('/api/reviews')
    const sum = reviewsData.summary || { pending: 0, confirmed: 0, dismissed: 0 }
    $('nav-pending-badge').textContent = String(sum.pending)
    __setKpi('kpi-pending', `${sum.pending} 条`)
    $('kpi-pending-sub').textContent = `已确认 ${sum.confirmed} · 已排除 ${sum.dismissed}`
    $('recent-meta').textContent = `今日 ${reviewsData.items.length} 条`
    $('cam-cnt-C3').textContent = String(reviewsData.items.length)
    $('recent-list').innerHTML = reviewsData.items.slice(0, 6).map(r => `
      <button type="button" class="recent-item" data-jump-ev="${esc(r.event)}">
        <img class="recent-thumb" src="${esc(r.image)}" alt="抓拍">
        <div class="recent-info"><div class="recent-title">${esc(r.kind)} · ${r.effective} 人</div><div class="recent-sub num">${esc(r.camera)} · ${esc(r.stamp)}</div></div>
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
      <div class="recent-info"><div class="recent-title">${esc(r.kind)} · ${r.effective} 人</div><div class="recent-sub num">${esc(r.camera)} · ${esc(r.stamp)}</div></div>
      <span class="state-tag ${esc(r.state)}">${STATE_LABELS[r.state] || r.state}</span>
    </button>`).join('') || '<p class="card-desc">暂无预警</p>'
  const box = $('detail-panel')
  if (!cur) { box.innerHTML = '<p class="card-desc">暂无待复核记录</p>'; return }
  box.innerHTML = `
    <div class="card-head">
      <div><h2>${esc(cur.kind)} · ${cur.effective} 人</h2><p class="card-desc num">${esc(cur.camera)} · ${esc(cur.stamp)}</p></div>
      <span class="state-tag ${esc(cur.state)}">${STATE_LABELS[cur.state] || cur.state}</span>
    </div>
    <img class="detail-shot" src="${esc(cur.image)}" alt="聚集抓拍">
    <div class="detail-actions">
      <button type="button" class="btn-cta" data-decide="confirmed" ${cur.state === 'pending' ? '' : 'disabled'}>确认异常聚集 →</button>
      <button type="button" class="ctrl-btn" data-decide="dismissed" ${cur.state === 'pending' ? '' : 'disabled'}>排除误报</button>
    </div>
    <div class="history-list">${(cur.logs || []).map(l => `<div class="history-row"><b>${esc(l.action)}</b> · ${esc(l.note || '已记录')}<div class="sub-meta num">${esc(l.by)} · ${esc(l.time)}</div></div>`).join('') || '<div class="history-row">待值班复核</div>'}</div>`
}
$('status-filters').onclick = ev => { const b = ev.target.closest('[data-status]'); if (!b) return; filterStatus = b.dataset.status; document.querySelectorAll('#status-filters .pill-toggle').forEach(el => el.classList.toggle('active', el === b)); renderReviewPane() }
$('alert-feed').onclick = ev => { const b = ev.target.closest('[data-feed-id]'); if (!b) return; selectedEv = b.dataset.feedId; renderReviewPane() }
$('detail-panel').onclick = ev => {
  const b = ev.target.closest('[data-decide]'); if (!b || b.disabled) return
  pendingDecide = { ev: selectedEv, state: b.dataset.decide }
  $('dialog-title').textContent = b.dataset.decide === 'confirmed' ? '确认异常聚集' : '排除误报'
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
    camera: r => String(r.camera || ''),
    kind: r => String(r.kind || ''),
    effective: r => (r.effective != null ? Number(r.effective) : null),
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
    <tr><td class="num">${esc(r.stamp)}</td><td>${esc(r.camera)}</td><td>${esc(r.kind)}</td>
    <td class="num">${r.effective} 人</td><td><span class="state-tag ${esc(r.state)}">${STATE_LABELS[r.state] || r.state}</span></td>
    <td>${esc(r.note || '—')}</td></tr>`).join('') || '<tr><td colspan="6">暂无记录</td></tr>'
}
$('refresh-report-btn').onclick = () => loadReviews()

tickClock()
setInterval(tickClock, 1000)
setInterval(detectLiveFrame, 420)
loadDemo('crowd')
loadReviews()
setInterval(() => { if (!document.hidden && !$('review-dialog')?.open) loadReviews() }, 4000)
