const $ = id => document.getElementById(id)
const SITES = { C1: '北入口广场', C2: '步行街转角', C3: '中心广场', C4: '南出口通道' }
const PIN_POS = { C1: [24, 30], C2: [65, 25], C3: [40, 66], C4: [76, 74] }
const STATE_LABELS = { pending: '待复核', confirmed: '已确认', falseAlarm: '已排除', resolved: '已处置' }
const KIND_ZH = { car: '机动车', truck: '货车', bus: '客车', motorcycle: '电动/摩托', bicycle: '自行车', person: '行人' }
const ZONE_POLY = [[0.14, 0.36], [0.86, 0.36], [0.92, 0.94], [0.08, 0.94]]

let activeTab = 'monitor'
let cameraId = 'C3'
let sourceLabel = '街区车流实景'
let includeElectric = true
let showBoxes = true
let showZone = true
let inflight = false
let runId = 0
let batchId = 'b-' + Date.now()
let seqTimeMs = Date.now()
let latestDet = null
let liveStream = null
let historyBars = Array(20).fill({ v: 10, alarm: false })
let alertLogged = false
let dailyData = null
let filterStatus = ''
let selectedEventId = ''
let pendingEdit = null
let leafletMap = null
let mapOverlay = null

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
  $('pane-review').hidden = tab !== 'review'
  $('pane-report').hidden = tab !== 'report'
  const titles = { monitor: '车流统计与违规穿行实时监测', review: '穿行预警复核台', report: '执勤台账' }
  $('page-title').textContent = titles[tab] || titles.monitor
  if (tab === 'review') { initMapIfNeeded(); setTimeout(() => leafletMap?.invalidateSize(), 60); renderReviewPane() }
  else if (tab === 'report') renderReportPane()
}

$('elec-toggle').onclick = () => {
  includeElectric = !includeElectric
  $('elec-toggle').setAttribute('aria-checked', String(includeElectric))
  $('elec-dot').className = 'dot ' + (includeElectric ? 'resolved' : 'falseAlarm')
  $('elec-label').textContent = includeElectric ? '含电动二轮车' : '仅机动车'
}

document.addEventListener('click', ev => {
  const tb = ev.target.closest('[data-tab]')
  if (tb) { switchTab(tb.dataset.tab); return }
  const cb = ev.target.closest('[data-cam]')
  if (cb) {
    cameraId = cb.dataset.cam
    document.querySelectorAll('[data-cam]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cam === cameraId)))
    $('stage-title').textContent = `${cameraId} ${SITES[cameraId]} · ${sourceLabel}`
  }
})

function resetStreamState(label, licenseText) {
  runId += 1
  batchId = 'b-' + Date.now()
  seqTimeMs = Date.now()
  latestDet = null
  alertLogged = false
  historyBars = Array(20).fill({ v: 10, alarm: false })
  sourceLabel = label
  $('stage-title').textContent = `${cameraId} ${SITES[cameraId]} · ${label}`
  $('demo-license').textContent = licenseText
  $('scrub-alerts').innerHTML = ''
  $('video-stage').classList.remove('alerting')
  renderBars()
}

function stopWebcam() {
  if (liveStream) { liveStream.getTracks().forEach(t => t.stop()); liveStream = null }
  video.srcObject = null
  $('cam-live-label').textContent = '实时摄像头'
}

function loadDemo() {
  stopWebcam()
  resetStreamState('街区车流实景', '公开数据：Open Traffic Sample (CC0 / Academic Open)')
  video.src = '/traffic.webm'
  video.load()
  video.play().catch(() => {})
  $('play-label').textContent = '暂停'
}
document.querySelectorAll('#demo-switch .demo-btn').forEach(b => { b.onclick = () => loadDemo() })

$('video-input').onchange = e => {
  const f = e.target.files?.[0]; if (!f) return
  stopWebcam()
  resetStreamState(f.name, `本地视频：${f.name}`)
  video.src = URL.createObjectURL(f); video.load(); video.play().catch(() => {})
  $('play-label').textContent = '暂停'
  e.target.value = ''
}

$('cam-live-btn').onclick = async () => {
  if (liveStream) { loadDemo(); return }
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

async function logAlert(kindText) {
  const evId = `L02-${Date.now() % 100000000}`
  await api('/api/alerts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      schemaVersion: 1, eventId: evId, cameraId, source: 'local',
      capturedAt: new Date().toISOString().replace('Z', '+00:00'),
      kind: kindText, people: (latestDet?.motor || 0) + (latestDet?.bike || 0),
      jpeg: captureJpegBase64(),
    }),
  }).catch(() => {})
  await loadDaily(evId)
}
$('push-snapshot-btn').onclick = () => { if (latestDet) logAlert((latestDet.events || [])[0] || '禁行区车辆关注') }

function drawOverlay() {
  const rect = overlay.getBoundingClientRect()
  const w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height))
  if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h }
  octx.clearRect(0, 0, w, h)
  if (video.readyState < 2) return

  const vw = video.videoWidth || 640, vh = video.videoHeight || 360
  const sc = Math.min(w / vw, h / vh), dw = vw * sc, dh = vh * sc
  const ox = (w - dw) / 2, oy = (h - dh) / 2

  if (showZone) {
    octx.beginPath()
    ZONE_POLY.forEach(([x, y], i) => { if (i === 0) octx.moveTo(ox + x * dw, oy + y * dh); else octx.lineTo(ox + x * dw, oy + y * dh) })
    octx.closePath()
    octx.fillStyle = 'rgba(220, 38, 38, 0.06)'; octx.fill()
    octx.strokeStyle = 'rgba(220, 38, 38, 0.65)'; octx.lineWidth = 1.6; octx.setLineDash([6, 4]); octx.stroke(); octx.setLineDash([])
  }

  if (showBoxes && latestDet?.objects?.length) {
    for (const o of latestDet.objects) {
      const [x1, y1, x2, y2] = o.box
      const px = ox + x1 * dw, py = oy + y1 * dh, pw = (x2 - x1) * dw, ph = (y2 - y1) * dh
      const isVeh = o.group === 'motor' || o.group === 'bike'
      const col = isVeh && o.inside ? '#DC2626' : (isVeh ? '#D97706' : '#1F4FA3')
      octx.strokeStyle = col; octx.lineWidth = isVeh ? 2.2 : 1.5
      octx.strokeRect(px, py, pw, ph)
      const lbl = `${KIND_ZH[o.kind] || o.kind} ${Math.round((o.score || 0.6) * 100)}%`
      octx.font = '600 11.5px "PingFang SC", sans-serif'
      const tw = octx.measureText(lbl).width + 10
      octx.fillStyle = col; octx.fillRect(px, Math.max(4, py - 20), tw, 18)
      octx.fillStyle = '#FFFFFF'; octx.fillText(lbl, px + 5, Math.max(17, py - 6))
    }
  }
}

async function detectLiveFrame() {
  if (inflight || video.readyState < 2 || video.paused || activeTab !== 'monitor') return
  const rid = runId
  inflight = true
  try {
    gctx.drawImage(video, 0, 0, grabCanvas.width, grabCanvas.height)
    const b64 = grabCanvas.toDataURL('image/jpeg', 0.80).split(',')[1]
    seqTimeMs += 600
    const data = await api('/api/analyze', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: '02', cameraId, batch: batchId,
        zone: ZONE_POLY, walk: ZONE_POLY, limits: [5, 10, 15],
        threshold: 0.30, electric: includeElectric, videoFrame: true, noPreview: true,
        capturedAt: new Date(seqTimeMs).toISOString().replace('Z', '+00:00'),
        data: b64,
      }),
    })
    if (rid !== runId) return
    latestDet = data
    const motor = data.motor || 0, bike = data.bike || 0, occ = data.occupied || 0
    const evs = data.events || []
    const alarm = evs.length > 0 || occ > 0

    $('kpi-veh').textContent = `${motor} / ${bike}`
    $('kpi-walk-sub').textContent = `步行 ${data.walk || 0} · 骑行 ${data.riders || 0}`
    $('kpi-ms').textContent = `${Math.round(data.ms || 0)} ms`
    $('live-fps').textContent = `${Math.round(data.ms || 0)} ms/帧`
    $('kpi-occ').textContent = `${occ} 辆`
    $('kpi-occ').className = 'kpi-num num ' + (alarm ? 'danger' : 'ok')
    $('kpi-event-sub').textContent = evs[0] || (occ > 0 ? '禁行区车辆停留' : '通行正常')
    $('video-stage').classList.toggle('alerting', alarm)
    $('verdict-chip').className = 'verdict-chip ' + (alarm ? 'danger' : 'ok')
    $('verdict-chip').textContent = evs[0] || (occ > 0 ? `禁行区车辆 · ${occ} 辆` : `正常 · 车 ${motor + bike}`)
    setStatus(alarm ? (evs[0] || `禁行区 ${occ} 辆`) : `正常 · ${Math.round(data.ms || 0)} ms`, alarm ? 'danger' : 'ok')

    historyBars.shift()
    historyBars.push({ v: Math.min(100, Math.max(12, (motor + bike) * 14)), alarm })
    renderBars()
    $('timeline-meta').textContent = `车 ${motor + bike} · ${fmtHms()}`
    drawOverlay()

    if (alarm) {
      if (video.duration && $('scrub-alerts').children.length < 16) {
        const dot = document.createElement('span'); dot.className = 'scrub-dot'
        dot.style.left = `${Math.min(99, Math.max(1, (video.currentTime / video.duration) * 100))}%`
        $('scrub-alerts').appendChild(dot)
      }
      if (!alertLogged) {
        alertLogged = true
        await logAlert(evs[0] || '车辆驶入禁行区')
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
    $('kpi-pending').textContent = `${pend} 条`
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

function renderReportPane() {
  const list = dailyData?.list || []
  $('report-meta').textContent = `${list.length} 条记录`
  $('report-tbody').innerHTML = list.map(e => `
    <tr><td class="num">${fmtTime(e.capturedAt)}</td><td>${esc(e.cameraId)}</td><td>${esc(e.kind)}</td>
    <td><span class="state-tag ${esc(e.state)}">${STATE_LABELS[e.state] || e.state}</span></td>
    <td><button type="button" class="ctrl-btn-sm" data-jump-ev="${esc(e.eventId)}">查看复核</button></td></tr>`).join('') || '<tr><td colspan="5">暂无记录</td></tr>'
}
$('report-tbody').onclick = ev => { const b = ev.target.closest('[data-jump-ev]'); if (!b) return; selectedEventId = b.dataset.jumpEv; switchTab('review') }
$('refresh-report-btn').onclick = () => loadDaily(selectedEventId)

tickClock()
setInterval(tickClock, 1000)
setInterval(detectLiveFrame, 480)
loadDemo()
loadDaily()
setInterval(() => { if (!document.hidden && !$('review-dialog')?.open) loadDaily() }, 4000)
