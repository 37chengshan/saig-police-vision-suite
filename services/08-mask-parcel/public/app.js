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
const SITES = { C1: '北入口广场', C2: '步行街转角', C3: '中心广场', C4: '南出口通道' }
const PIN_POS = { C1: [24, 30], C2: [65, 25], C3: [40, 66], C4: [76, 74] }
const STATE_LABELS = { pending: '待复核', confirmed: '已确认', falseAlarm: '已排除误报', resolved: '已处置' }
const OP_TITLES = { confirm: '确认关注提示', falseAlarm: '标记误报', resolve: '记录已核查' }
const DEMO_META = {
  mask_parcel: { label: '遮面与超大件', license: '公开数据：MS-COCO 2014 (CC-BY 4.0) & Wikimedia Commons (CC-BY)' },
  normal: { label: '日常通行干扰', license: '公开数据：AIRTLab Non-Violent Dataset (MIT / Academic Open)' },
  lens_blur: { label: '镜头模糊脏污', license: '真实镜头工况测试素材（模糊/脏污退化）' },
}

let activeTab = 'monitor'
let cameraId = 'C3'
let enabled = false // 强制默认关闭
let winStart = '07:00'
let winEnd = '23:00'
let checkTime = '14:00'
let showBoxes = true
let currentDemo = 'mask_parcel'
let sourceLabel = '遮面与超大件'
let needHealthReset = true
let lastHealthAlert = null
let pushedHealthKey = ''

let runId = 0
let inflight = false
let latestDet = null
let historyBars = Array(20).fill({ v: 10, alarm: false })
let loggedKinds = new Set()
let liveStream = null

let dailyData = null
let filterSite = ''
let filterStatus = ''
let selectedEventId = ''
let pendingReviewEdit = null
let leafletMap = null
let mapOverlay = null

const video = $('live-video')
const overlay = $('overlay-canvas')
const octx = overlay.getContext('2d')
const grabCanvas = document.createElement('canvas')
grabCanvas.width = 480
grabCanvas.height = 270
const gctx = grabCanvas.getContext('2d')

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const fmtTime = iso => iso ? new Date(iso).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '--'
const fmtSec = sec => {
  const s = Math.max(0, Math.floor(sec || 0))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}
const fmtFullClock = (d = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(d)
  const g = t => parts.find(p => p.type === t)?.value || '00'
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`
}
const fmtHms = (d = new Date()) => d.toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })

function setStatus(text, tone = 'ok') {
  $('run-status').innerHTML = `<i class="dot ${tone}"></i><span id="run-status-text">${esc(text)}</span>`
}

async function api(url, opts) {
  const res = await fetch(url, opts)
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || '本地服务异常')
  return data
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

function syncSwitchUI() {
  $('enable-toggle').setAttribute('aria-checked', String(enabled))
  $('enable-dot').className = 'dot ' + (enabled ? 'resolved' : 'falseAlarm')
  $('enable-label').textContent = enabled ? '提示已开启' : '提示已关闭'
  __setKpi('kpi-switch', enabled ? '手动开启' : '默认关闭')
  $('kpi-switch').className = 'kpi-num ' + (enabled ? 'ok' : '')
  $('kpi-switch-sub').textContent = `${winStart}–${winEnd}`
  $('win-label').textContent = `时段 ${winStart}–${winEnd}`
  if ($('silent-overlay')) $('silent-overlay').hidden = enabled
  if (!enabled) {
    latestDet = null
    drawOverlay()
    $('video-stage').classList.remove('alerting')
    $('verdict-chip').className = 'verdict-chip'
    $('verdict-chip').textContent = '默认关闭 · 静默'
    __setKpi('kpi-verdict', '默认静默')
    $('kpi-verdict').className = 'kpi-num'
    $('live-fps').textContent = '等待开启'
    setStatus('默认静默', 'falseAlarm')
  } else {
    setStatus(`已开启 · ${winStart}–${winEnd}`, 'ok')
  }
}

function switchTab(tab) {
  activeTab = tab
  document.querySelectorAll('[data-tab]').forEach(el => {
    const on = el.dataset.tab === tab
    el.classList.toggle('active', on)
    if (el.getAttribute('role') === 'tab') el.setAttribute('aria-selected', String(on))
  })
  const isLiveLike = tab === 'monitor' || tab === 'live'
  if ($('page-body')) $('page-body').classList.toggle('live-wide-mode', tab === 'live')
  $('pane-monitor').hidden = !isLiveLike
  $('pane-review').hidden = tab !== 'review'
  $('pane-report').hidden = tab !== 'report'
  const titles = { live: '实时画面监测（独立宽屏视口）', monitor: '全脸遮挡物与大件包裹限时核查', review: '巡检人工复核台', report: '巡检台账' }
  $('page-title').textContent = titles[tab] || titles.monitor
  if (isLiveLike) setTimeout(() => drawOverlay(), 50)
  if (tab === 'review') { initMapIfNeeded(); setTimeout(() => leafletMap?.invalidateSize(), 60); renderReviewPane() }
  else if (tab === 'report') renderReportPane()
}

$('enable-toggle').onclick = () => {
  enabled = !enabled
  loggedKinds.clear()
  syncSwitchUI()
  if (enabled) detectLiveFrame()
}
if ($('quick-enable-btn')) {
  $('quick-enable-btn').onclick = () => {
    enabled = true
    loggedKinds.clear()
    syncSwitchUI()
    detectLiveFrame()
  }
}
$('win-trigger').onclick = ev => {
  ev.stopPropagation()
  const open = $('win-menu').hidden
  $('win-menu').hidden = !open
  $('win-trigger').setAttribute('aria-expanded', String(open))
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
  const wb = ev.target.closest('[data-win]')
  if (wb) {
    const [s, e] = wb.dataset.win.split(',')
    winStart = s; winEnd = e
    document.querySelectorAll('[data-win]').forEach(b => b.setAttribute('aria-selected', String(b === wb)))
    $('win-menu').hidden = true
    $('win-trigger').setAttribute('aria-expanded', 'false')
    syncSwitchUI()
    return
  }
  if (!ev.target.closest('#win-picker')) {
    $('win-menu').hidden = true
    $('win-trigger').setAttribute('aria-expanded', 'false')
  }
})

function resetStreamState(label, licenseText) {
  runId += 1
  latestDet = null
  historyBars = Array(20).fill({ v: 10, alarm: false })
  loggedKinds.clear()
  needHealthReset = true
  lastHealthAlert = null
  pushedHealthKey = ''
  sourceLabel = label
  $('stage-title').textContent = `${cameraId} ${SITES[cameraId]} · ${label}`
  $('demo-license').textContent = licenseText
  $('scrub-alerts').innerHTML = ''
  $('video-stage').classList.remove('alerting')
  $('maint-box').hidden = true
  if ($('health-alert-banner')) $('health-alert-banner').hidden = true
  if ($('scale-readout')) $('scale-readout').hidden = true
  renderBars()
}

function stopWebcam() {
  if (liveStream) { liveStream.getTracks().forEach(t => t.stop()); liveStream = null }
  video.srcObject = null
  $('cam-live-label').textContent = '实时摄像头'
}

let remoteStreamTimer = null
let remoteStreamActive = false
function stopRemoteStream(notifyServer = true) {
  if (remoteStreamTimer) { clearInterval(remoteStreamTimer); remoteStreamTimer = null }
  if (remoteStreamActive && notifyServer) {
    api('/api/stream/disconnect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {})
  }
  remoteStreamActive = false
  if ($('stream-img')) { $('stream-img').hidden = true; $('stream-img').src = '' }
  video.hidden = false
  if ($('stream-btn-label')) $('stream-btn-label').textContent = '接入流地址'
  if ($('stream-disconnect-btn')) $('stream-disconnect-btn').hidden = true
}

function loadDemo(key, autoEnable = true) {
  stopWebcam()
  stopRemoteStream()
  currentDemo = key
  document.querySelectorAll('#demo-switch .demo-btn').forEach(b => b.classList.toggle('active', b.dataset.demo === key))
  const meta = DEMO_META[key] || DEMO_META.mask_parcel
  resetStreamState(meta.label, meta.license)
  if (autoEnable && !enabled) {
    enabled = true
    syncSwitchUI()
    $('stage-desc').textContent = '演示模式已自动开启 · 顶栏可随时切回默认静默'
  }
  video.src = `/api/demo-video/${key}`
  video.load()
  video.play().catch(() => {})
  $('play-label').textContent = '暂停'
}
document.querySelectorAll('#demo-switch .demo-btn').forEach(b => { b.onclick = () => loadDemo(b.dataset.demo, true) })

$('video-input').onchange = e => {
  const f = e.target.files?.[0]
  if (!f) return
  stopWebcam()
  document.querySelectorAll('#demo-switch .demo-btn').forEach(b => b.classList.remove('active'))
  resetStreamState(f.name, `本地导入：${f.name}`)
  video.src = URL.createObjectURL(f)
  video.load()
  video.play().catch(() => {})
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
    video.src = ''
    video.srcObject = liveStream
    await video.play()
    $('cam-live-label').textContent = '停止摄像头'
    $('play-label').textContent = '暂停'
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

function captureCompositeBase64() {
  const c = document.createElement('canvas')
  c.width = 720; c.height = 405
  const cx = c.getContext('2d')
  cx.fillStyle = '#0F172A'; cx.fillRect(0, 0, 720, 405)
  const vw = video.videoWidth || 720, vh = video.videoHeight || 405
  const sc = Math.min(720 / vw, 405 / vh)
  const dw = vw * sc, dh = vh * sc
  cx.drawImage(video, (720 - dw) / 2, (405 - dh) / 2, dw, dh)
  cx.drawImage(overlay, 0, 0, 720, 405)
  return c.toDataURL('image/jpeg', 0.84).split(',')[1]
}
$('export-frame-btn').onclick = () => {
  if (video.readyState < 2) return
  const a = document.createElement('a')
  a.href = 'data:image/jpeg;base64,' + captureCompositeBase64()
  a.download = `mask-parcel-${cameraId}-${Date.now()}.jpg`
  a.click()
}

function drawOverlay() {
  const rect = overlay.getBoundingClientRect()
  const w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height))
  if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h }
  octx.clearRect(0, 0, w, h)
  const simg = $('stream-img')
  const ready = remoteStreamActive ? (simg && simg.naturalWidth > 0) : (video.readyState >= 2)
  if (!enabled || !ready || !latestDet || !showBoxes) return

  const vw = remoteStreamActive ? (simg.naturalWidth || 640) : (video.videoWidth || 640)
  const vh = remoteStreamActive ? (simg.naturalHeight || 360) : (video.videoHeight || 360)
  const sc = Math.min(w / vw, h / vh)
  const dw = vw * sc, dh = vh * sc
  const ox = (w - dw) / 2, oy = (h - dh) / 2

  const ordered = [...(latestDet.boxes || [])].sort((a, b) => (a.kind === 'person' || a.kind === 'normal' ? 0 : 1) - (b.kind === 'person' || b.kind === 'normal' ? 0 : 1))
  for (const b of ordered) {
    const [x1, y1, x2, y2] = b.box
    const px = ox + x1 * dw, py = oy + y1 * dh, pw = (x2 - x1) * dw, ph = (y2 - y1) * dh
    const isAlert = b.kind === 'cover' || b.kind === 'parcel'
    const col = b.kind === 'cover' ? '#DC2626' : (b.kind === 'parcel' ? '#D97706' : (b.kind === 'normal' ? '#0F766E' : '#1F4FA3'))
    octx.strokeStyle = col; octx.lineWidth = isAlert ? 2.6 : 1.8
    octx.strokeRect(px, py, pw, ph)
    octx.font = '600 12px "PingFang SC", sans-serif'
    const lbl = b.kind === 'person' ? '行人参考(1.7m)' : b.label
    const tw = octx.measureText(lbl).width + 12
    const ly = isAlert ? Math.max(4, py - 23) : Math.min(h - 24, py + ph - 21)
    octx.fillStyle = col; octx.fillRect(px, ly, tw, 21)
    octx.fillStyle = '#FFFFFF'; octx.fillText(lbl, px + 6, ly + 15)
  }
}

function renderBars() {
  $('timeline-bars').innerHTML = historyBars.map((item, i) => {
    const cls = item.alarm ? 'peak' : (i === historyBars.length - 1 ? 'active' : '')
    return `<div class="t-bar ${cls}"><span style="height:${Math.max(10, Math.min(100, item.v))}%"></span></div>`
  }).join('')
}

function updateHealthChip(hm) {
  if (!hm) return
  const chip = $('cam-health-chip'), mbox = $('maint-box'), banner = $('health-alert-banner')
  const issue = hm.primary_issue || hm.issues?.[0] || null
  const shouldAlert = hm.should_alert !== undefined ? Boolean(hm.should_alert) : Boolean(issue)
  if (issue && shouldAlert) {
    const names = { occlusion: ['镜头遮挡', '建议现场检修并清理遮挡物'], blur: ['镜头模糊脏污', '建议擦拭镜头或重新对焦'], raindrop: ['雨滴水渍', '建议擦拭镜头或开启雨刷'], dark: ['画面过暗', '建议检修补光灯或供电'], overexposed: ['画面过曝', '建议调整曝光参数'], frozen: ['画面冻结', '建议重启摄像机或检查链路'] }
    const [lbl, act] = [hm.label || names[issue]?.[0] || '画质异常', hm.action || names[issue]?.[1] || '建议现场检修镜头']
    const isDanger = hm.severity === 'danger' || issue === 'occlusion' || issue === 'frozen'
    chip.className = 'health-chip ' + (isDanger ? 'danger' : 'warn')
    chip.innerHTML = `<i class="dot ${isDanger ? 'danger' : 'pending'}"></i><span>${esc(lbl)} · ${esc(act)}</span>`
    mbox.hidden = false
    $('maint-title').textContent = `设备维护 · ${lbl}`
    $('maint-sub').textContent = act
    if (banner) {
      banner.hidden = false
      banner.className = 'health-alert-banner' + (isDanger ? ' danger' : '')
      $('health-banner-dot').className = 'dot ' + (isDanger ? 'danger' : 'pending')
      $('health-banner-title').textContent = `${lbl} · ${act}`
      const m = hm.metrics || {}
      $('health-banner-metrics').textContent = `清晰度 ${m.sharpness_lap ?? '--'} · 遮挡 ${m.occlusion_pct ?? '--'}% · 雨滴 ${m.raindrop_blobs ?? '--'} · 亮度 ${m.brightness ?? '--'}`
      const key = `${cameraId}:${issue}`
      if (pushedHealthKey !== key) {
        $('push-health-btn').disabled = false
        $('push-health-btn').textContent = '上报统一预警复核台 →'
      }
    }
    lastHealthAlert = { issue, label: lbl, action: act }
  } else {
    chip.className = 'health-chip'
    chip.innerHTML = `<i class="dot ok"></i><span>镜头清晰</span>`
    mbox.hidden = true
    if (banner) banner.hidden = true
    lastHealthAlert = null
  }
}

if ($('push-health-btn')) {
  $('push-health-btn').onclick = async () => {
    if (!lastHealthAlert) return
    const btn = $('push-health-btn')
    btn.disabled = true
    btn.textContent = '上报中...'
    try {
      const b64 = captureCompositeBase64()
      const r = await api('/api/camera-health/push-board10', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cameraId, jpeg: b64, issue: lastHealthAlert.issue, label: lastHealthAlert.label, action: lastHealthAlert.action }),
      })
      pushedHealthKey = `${cameraId}:${lastHealthAlert.issue}`
      btn.textContent = r.pushedBoard10 ? `已上报统一预警复核台 (${r.eventId})` : `已生成记录 (${r.eventId})`
    } catch {
      btn.disabled = false
      btn.textContent = '重试上报复核台 →'
    }
  }
}

async function detectLiveFrame() {
  if (inflight || video.readyState < 2 || video.paused || (activeTab !== 'monitor' && activeTab !== 'live')) return
  const rid = runId
  inflight = true
  try {
    gctx.drawImage(video, 0, 0, grabCanvas.width, grabCanvas.height)
    const b64 = grabCanvas.toDataURL('image/jpeg', 0.78).split(',')[1]
    const resetH = needHealthReset
    needHealthReset = false
    if (!enabled) {
      const ch = await api('/api/camera-health', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jpeg: b64, reset: resetH }),
      })
      if (rid !== runId) return
      updateHealthChip(ch)
      return
    }
    const data = await api('/api/detect-frame', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jpeg: b64, enabled, start: winStart, end: winEnd, checkTime, resetHealth: resetH }),
    })
    if (rid !== runId || !enabled) return
    latestDet = data
    updateHealthChip(data.camera_health || data.health)

    const sr = $('scale-readout')
    if (sr) {
      const pms = data.parcel_metrics || []
      if (pms.length) {
        const top = pms.find(x => x.oversized) || pms[0]
        sr.hidden = false
        sr.className = 'scale-readout num' + (top.oversized ? ' oversized' : '')
        $('scale-readout-text').textContent = top.oversized
          ? `超大件判定依据：${top.reason}`
          : `随身包尺规放行：${top.reason}`
        $('scale-readout-sub').textContent = top.ref_source || '同帧人体标尺(1.7m)'
      } else {
        sr.hidden = true
      }
    }

    const hit = (data.events || []).length > 0
    __setKpi('kpi-ms', data.quiet ? '0 ms' : `${Math.round(data.ms)} ms`)
    $('live-fps').textContent = data.quiet ? '非时段静默' : `${Math.round(data.ms)} ms/帧`
    $('video-stage').classList.toggle('alerting', hit)
    if (data.quiet) {
      __setKpi('kpi-verdict', '时段外静默')
      $('kpi-verdict').className = 'kpi-num'
      $('verdict-chip').className = 'verdict-chip'
      $('verdict-chip').textContent = '非设定时段 · 静默'
    } else if (hit) {
      const kstr = data.events.join(' / ')
      __setKpi('kpi-verdict', kstr)
      $('kpi-verdict').className = 'kpi-num danger'
      $('verdict-chip').className = 'verdict-chip danger'
      $('verdict-chip').textContent = kstr
      setStatus(`触发提示 · ${kstr}`, 'danger')
    } else {
      __setKpi('kpi-verdict', '正常通行')
      $('kpi-verdict').className = 'kpi-num ok'
      $('verdict-chip').className = 'verdict-chip ok'
      $('verdict-chip').textContent = '正常通行'
      setStatus(`正常 · ${Math.round(data.ms)} ms`, 'ok')
    }

    const barH = hit ? 92 : Math.max(12, Math.round(Math.max(data.cover_score || 0, data.parcel_score || 0) * 100))
    historyBars.shift()
    historyBars.push({ v: barH, alarm: hit })
    renderBars()
    $('timeline-meta').textContent = `${hit ? data.events[0] : '正常'} · ${fmtHms()}`
    drawOverlay()

    if (hit) {
      if (video.duration) {
        const pctPos = Math.min(99, Math.max(1, (video.currentTime / video.duration) * 100))
        if ($('scrub-alerts').children.length < 16) {
          const dot = document.createElement('span')
          dot.className = 'scrub-dot'
          dot.style.left = `${pctPos}%`
          $('scrub-alerts').appendChild(dot)
        }
      }
      const key = data.events.join('+')
      if (!loggedKinds.has(key)) {
        loggedKinds.add(key)
        const evId = `L08-${Date.now() % 100000000}`
        await api('/api/alerts', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eventId: evId, cameraId, capturedAt: new Date().toISOString().replace('Z', '+00:00'),
            sourceLabel, window: `${winStart}–${winEnd}`, jpeg: captureCompositeBase64(), events: data.events,
          }),
        }).catch(() => {})
        await loadDaily(evId)
      }
    }
  } catch {
  } finally {
    inflight = false
  }
}

video.ontimeupdate = () => {
  const cur = video.currentTime || 0, dur = video.duration || 0
  $('time-cur').textContent = fmtSec(cur)
  $('time-dur').textContent = fmtSec(dur)
  $('frame-counter').textContent = `LIVE · ${fmtSec(cur)} / ${fmtSec(dur)}`
  if (dur > 0) $('scrub-fill').style.width = `${Math.min(100, (cur / dur) * 100).toFixed(1)}%`
  drawOverlay()
}

// ── 复核台与台账 ──────────────────────────────────────────────────────────────
async function loadDaily(focusId = '') {
  try {
    dailyData = await api('/api/reports/daily')
    const pend = dailyData.counts?.pending || 0
    $('nav-pending-badge').textContent = String(pend)
    __setKpi('kpi-pending', `${pend} 条`)
    $('kpi-pending-sub').textContent = `累计 ${dailyData.list.length} · 复核 ${dailyData.actions}`
    $('queue-desc').textContent = `今日 ${dailyData.list.length} 条`
    for (const c of ['C1', 'C2', 'C3', 'C4']) $('cam-cnt-' + c).textContent = String(dailyData.points?.[c] || 0)
    if (focusId) selectedEventId = focusId
    else if (!selectedEventId && dailyData.list.length) selectedEventId = dailyData.list[0].eventId
    renderRecentList()
    if (activeTab === 'review') renderReviewPane()
    if (activeTab === 'report') renderReportPane()
  } catch {}
}

function renderRecentList() {
  if (!dailyData) return
  $('recent-list').innerHTML = dailyData.list.slice(0, 6).map(e => `
    <button type="button" class="recent-row" data-open-ev="${esc(e.eventId)}">
      <img class="recent-thumb" src="/api/assets/${esc(e.evidence[0].assetId)}" alt="抓拍">
      <div class="recent-info"><div class="recent-title">${esc(e.kind)}</div><div class="recent-sub num">${esc(e.cameraId)} · ${fmtTime(e.capturedAt)}</div></div>
      <span class="state-tag ${esc(e.state)}">${STATE_LABELS[e.state] || e.state}</span>
    </button>`).join('') || '<p class="card-desc">暂无提示</p>'
}
$('recent-list').onclick = ev => { const r = ev.target.closest('[data-open-ev]'); if (!r) return; selectedEventId = r.dataset.openEv; switchTab('review') }
$('goto-review-btn').onclick = () => switchTab('review')

function initMapIfNeeded() {
  if (leafletMap) return
  leafletMap = L.map('map', { crs: L.CRS.Simple, zoomControl: false, attributionControl: false, dragging: false, keyboard: false, scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false, boxZoom: false })
  const resize = () => { const el = $('map'); const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return; leafletMap.invalidateSize().setView([h / 2, w / 2], 0); mapOverlay?.remove(); mapOverlay = L.imageOverlay('/map.svg', [[0, 0], [h, w]]).addTo(leafletMap) }
  new ResizeObserver(resize).observe($('map')); resize()
}

function renderReviewPane() {
  if (!dailyData) return
  const filtered = dailyData.list.filter(e => (!filterStatus || e.state === filterStatus) && (!filterSite || e.cameraId === filterSite))
  $('review-count').textContent = `${filtered.length} 条`
  $('map-chip').textContent = filterSite ? `${filterSite} ${SITES[filterSite]}` : '全部点位'
  $('map').querySelectorAll('.map-pin-btn').forEach(b => b.remove())
  Object.entries(PIN_POS).forEach(([k, [x, y]]) => {
    const cnt = dailyData.list.filter(e => e.cameraId === k).length
    const btn = document.createElement('button')
    btn.type = 'button'; btn.className = 'map-pin-btn'; btn.dataset.pin = k; btn.style.left = x + '%'; btn.style.top = y + '%'
    btn.setAttribute('aria-pressed', String(filterSite === k))
    btn.innerHTML = `<span>${k} ${SITES[k].replace(/广场|转角|通道/, '')}</span><b class="num">${cnt}</b>`
    btn.onclick = () => { filterSite = filterSite === k ? '' : k; renderReviewPane() }
    $('map').appendChild(btn)
  })
  const cur = filtered.find(e => e.eventId === selectedEventId) || filtered[0]
  if (cur) selectedEventId = cur.eventId
  $('alert-feed').innerHTML = filtered.map(e => `
    <button type="button" class="feed-item" data-feed-id="${esc(e.eventId)}" aria-pressed="${cur && e.eventId === cur.eventId}">
      <img class="recent-thumb" src="/api/assets/${esc(e.evidence[0].assetId)}" alt="抓拍">
      <div class="recent-info"><div class="recent-title">${esc(e.kind)}</div><div class="recent-sub num">${esc(e.cameraId)} · ${fmtTime(e.capturedAt)}</div></div>
      <span class="state-tag ${esc(e.state)}">${STATE_LABELS[e.state] || e.state}</span>
    </button>`).join('') || '<p class="card-desc">暂无记录</p>'
  renderDetail(cur)
}
$('status-filters').onclick = ev => { const b = ev.target.closest('[data-status]'); if (!b) return; filterStatus = b.dataset.status; document.querySelectorAll('#status-filters .pill-toggle').forEach(el => el.classList.toggle('active', el === b)); renderReviewPane() }
$('clear-site-btn').onclick = () => { filterSite = ''; renderReviewPane() }
$('alert-feed').onclick = ev => { const b = ev.target.closest('[data-feed-id]'); if (!b) return; selectedEventId = b.dataset.feedId; renderReviewPane() }

async function renderDetail(e) {
  const box = $('detail-panel')
  if (!e) { box.innerHTML = '<p class="card-desc">暂无待复核记录</p>'; return }
  box.innerHTML = `
    <div class="card-head">
      <div><h2>${esc(e.kind)}</h2><p class="card-desc num">${esc(e.cameraId)} ${esc(SITES[e.cameraId] || '')} · ${fmtTime(e.capturedAt)} · ${esc(e.window || '07:00–23:00')}</p></div>
      <span class="state-tag ${esc(e.state)}">${STATE_LABELS[e.state] || e.state}</span>
    </div>
    <img class="detail-shot" src="/api/assets/${esc(e.evidence[0].assetId)}" alt="核查抓拍">
    <div class="detail-actions">
      <button type="button" class="btn-cta" data-rev-op="confirm" ${e.state === 'pending' ? '' : 'disabled'}>确认提示 →</button>
      <button type="button" class="ctrl-btn" data-rev-op="falseAlarm" ${e.state === 'pending' ? '' : 'disabled'}>标记误报</button>
      <button type="button" class="ctrl-btn" data-rev-op="resolve" ${e.state === 'confirmed' ? '' : 'disabled'}>已核查</button>
      <button type="button" class="ctrl-btn" id="push-board10-btn" data-push-ev="${esc(e.eventId)}">推送联合看板</button>
      <a class="ctrl-btn" id="export-zip-btn" href="/api/alerts/${esc(e.eventId)}/export.zip" download>导出证据包</a>
    </div>
    <div class="sub-head"><span>复核日志</span><span class="sub-meta" id="push-status-msg"></span></div>
    <div class="history-list" id="detail-history"><div class="history-row">读取中…</div></div>`
  const det = await api('/api/alerts/' + e.eventId)
  $('detail-history').innerHTML = det.reviews.map(r => `
    <div class="history-row"><div><strong>${STATE_LABELS[r.before]} → ${STATE_LABELS[r.after]}</strong></div>
    ${r.reason ? `<div style="margin-top:3px;color:var(--text-2)">${esc(r.reason)}</div>` : ''}
    <div class="sub-meta num" style="margin-top:3px">${esc(r.actor)} · ${fmtTime(r.at)}</div></div>`).join('') || '<div class="history-row">待复核</div>'
}

$('detail-panel').onclick = async ev => {
  const pushBtn = ev.target.closest('[data-push-ev]')
  if (pushBtn) {
    pushBtn.disabled = true
    try {
      const r = await api(`/api/alerts/${pushBtn.dataset.pushEv}/push-board10`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      if ($('push-status-msg')) $('push-status-msg').textContent = r.pushedBoard10 ? '已推送至联合看板' : '联合看板未启动（已留存本机）'
    } catch { if ($('push-status-msg')) $('push-status-msg').textContent = '推送失败' }
    finally { pushBtn.disabled = false }
    return
  }
  const op = ev.target.closest('[data-rev-op]'); if (!op || op.disabled) return
  const cur = dailyData?.list.find(x => x.eventId === selectedEventId); if (!cur) return
  const act = op.dataset.revOp
  pendingReviewEdit = { id: cur.eventId, action: act, expectedVersion: cur.version, requestId: 'rev-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) }
  $('dialog-title').textContent = OP_TITLES[act] || '人工复核'
  $('dialog-sub').textContent = `${cur.cameraId} ${SITES[cur.cameraId] || ''} · ${fmtTime(cur.capturedAt)}`
  $('dialog-reason').value = ''; $('dialog-error').textContent = ''; $('review-dialog').showModal()
}
$('dialog-cancel').onclick = () => $('review-dialog').close()
$('review-form').onsubmit = async ev => {
  ev.preventDefault(); if (!pendingReviewEdit) return
  try {
    await api(`/api/alerts/${pendingReviewEdit.id}/reviews`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...pendingReviewEdit, reason: $('dialog-reason').value }) })
    $('review-dialog').close(); await loadDaily(pendingReviewEdit.id)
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
    camera: e => `${e.cameraId || ''} ${SITES[e.cameraId] || ''}`.trim(),
    kind: e => String(e.kind || ''),
    window: e => String(e.window || '07:00–23:00'),
    state: e => String(STATE_LABELS[e.state] || e.state || ''),
    action: e => String(e.eventId || ''),
  },
  onChange: () => renderReportPane(),
})

function renderReportPane() {
  if (!dailyData) return
  const list = dailyData.list || []
  const { rows } = __reportSorter.apply(list)
  $('report-meta').textContent = `${dailyData.date} · ${list.length} 条 · 复核 ${dailyData.actions}`
  $('report-tbody').innerHTML = rows.map(e => `
    <tr><td class="num">${fmtTime(e.capturedAt)}</td><td>${esc(e.cameraId)} ${esc(SITES[e.cameraId] || '')}</td><td>${esc(e.kind)}</td>
    <td class="num">${esc(e.window || '07:00–23:00')}</td><td><span class="state-tag ${esc(e.state)}">${STATE_LABELS[e.state] || e.state}</span></td>
    <td><button type="button" class="ctrl-btn-sm" data-jump-review="${esc(e.eventId)}">查看复核</button></td></tr>`).join('') || '<tr><td colspan="6">暂无记录</td></tr>'
}
$('report-tbody').onclick = ev => { const b = ev.target.closest('[data-jump-review]'); if (!b) return; selectedEventId = b.dataset.jumpReview; switchTab('review') }
$('refresh-report-btn').onclick = () => loadDaily(selectedEventId)

// ── 外接视频流弹窗（USB / RTSP / ONVIF / HTTP-MJPEG / 本地文件） ───────────
$('stream-btn').onclick = () => {
  $('stream-error').textContent = ''
  $('onvif-list').innerHTML = ''
  $('stream-disconnect-btn').hidden = !remoteStreamActive
  $('stream-dialog').showModal()
}
$('stream-cancel').onclick = () => $('stream-dialog').close()
$('stream-dialog').onclick = ev => {
  const p = ev.target.closest('[data-preset]')
  if (p) $('stream-url-input').value = p.dataset.preset
}
$('onvif-scan-btn').onclick = async () => {
  $('onvif-list').textContent = '扫描局域网 ONVIF 摄像机中…'
  try {
    const r = await api('/api/onvif/discover')
    const cams = r.cameras || []
    if (!cams.length) { $('onvif-list').textContent = '未发现局域网 ONVIF 设备，可手动输入 RTSP / HTTP / USB 0'; return }
    $('onvif-list').innerHTML = cams.map(c => `<button type="button" class="ctrl-btn-sm" data-preset="${esc(c.suggestedRtsp)}">${esc(c.ip)} · ${esc(c.suggestedRtsp)}</button>`).join('')
  } catch (e) { $('onvif-list').textContent = e.message }
}
$('stream-disconnect-btn').onclick = () => { stopRemoteStream(true); $('stream-dialog').close(); loadDemo(currentDemo, true) }
$('stream-form').onsubmit = async ev => {
  ev.preventDefault()
  const src = $('stream-url-input').value.trim()
  if (!src) { $('stream-error').textContent = '请输入流地址、设备号（如 0）或本地路径'; return }
  $('stream-error').textContent = ''
  try {
    stopWebcam()
    video.pause()
    video.hidden = true
    const simg = $('stream-img')
    simg.hidden = false
    await api('/api/stream/connect', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: src, fps: 2.0, cameraId, enabled: true, start: winStart, end: winEnd, checkTime }),
    })
    remoteStreamActive = true
    enabled = true
    syncSwitchUI()
    resetStreamState(`外接流 · ${src.slice(0, 28)}`, `实时外接流：${src}`)
    $('stream-btn-label').textContent = '已接外接流'
    $('stream-disconnect-btn').hidden = false
    $('stream-dialog').close()
    if (remoteStreamTimer) clearInterval(remoteStreamTimer)
    remoteStreamTimer = setInterval(async () => {
      if (!remoteStreamActive) return
      try {
        const st = await api('/api/stream/latest')
        if (st.error) { setStatus(`拉流异常：${st.error}`, 'danger'); return }
        if (st.jpeg) { simg.src = 'data:image/jpeg;base64,' + st.jpeg }
        if (st.result) {
          latestDet = st.result
          updateHealthChip(st.result.camera_health || st.health)
          const hit = (st.result.events || []).length > 0
          __setKpi('kpi-ms', `${Math.round(st.result.ms || 0)} ms`)
          $('frame-counter').textContent = `STREAM · #${st.frameIndex}`
          $('video-stage').classList.toggle('alerting', hit)
          $('verdict-chip').className = 'verdict-chip ' + (hit ? 'danger' : 'ok')
          $('verdict-chip').textContent = hit ? st.result.events.join(' / ') : '正常通行'
          __setKpi('kpi-verdict', hit ? st.result.events.join(' / ') : '正常通行')
          $('kpi-verdict').className = 'kpi-num ' + (hit ? 'danger' : 'ok')
          drawOverlay()
        }
      } catch {}
    }, 550)
  } catch (e) { $('stream-error').textContent = e.message; video.hidden = false; $('stream-img').hidden = true }
}

// ── 初始化：严格遵循红线默认关闭静默，显示一键开启引导；点击演示按钮或开关即刻开启实时推理 ──
syncSwitchUI()
tickClock()
setInterval(tickClock, 1000)
setInterval(() => { if (!remoteStreamActive) detectLiveFrame() }, 450)
loadDemo('mask_parcel', false)
loadDaily()
setInterval(() => { if (!document.hidden && !$('review-dialog')?.open) loadDaily() }, 4000)
