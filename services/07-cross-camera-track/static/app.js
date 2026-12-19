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
const STATE_LABELS = { pending: '待复核', confirmed: '已确认', dismissed: '已排除' }
const MAP_PINS = {
  C1: { name: 'C1 入口', full: '巴公房子入口', x: 86, y: 162 },
  C2: { name: 'C2 转角', full: '黎黄陂路转角', x: 344, y: 158 },
  C3: { name: 'C3 广场', full: '江岸中心广场', x: 146, y: 54 },
  C4: { name: 'C4 出口', full: '老街东侧出口', x: 276, y: 98 },
}

let activeTab = 'monitor'
let filterCam = ''
let autoHeadless = true
let lastFile = null
let lastHits = []
let lastHealthBlob = null
let lastHealthCam = 'C3'
let reviewsData = { items: [], summary: { pending: 0, confirmed: 0, dismissed: 0 } }
let filterStatus = ''
let selectedEv = ''
let pendingDecide = null
let liveTimer = null
let webcamStream = null
let rtspMode = false
let routePlayTimer = null
let bannerDismissedKey = ''

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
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
  const titles = {
    monitor: '跨镜物品与衣着外观检索',
    live: '实时画面与跨镜抓拍溯源',
    review: '寻踪线索复核台',
    report: '线索台账',
  }
  $('page-title').textContent = titles[tab] || titles.monitor
  if (tab === 'live') startLiveHealthLoop()
  else stopLiveHealthLoop()
  if (tab === 'review') renderReviewPane()
  else if (tab === 'report') renderReportPane()
}

function updateHealthBanner(ch, blob, cam = 'C3') {
  const box = $('cam-health-banner')
  if (!ch || ch.healthy) {
    box.hidden = true
    bannerDismissedKey = ''
    return
  }
  lastHealthBlob = blob
  lastHealthCam = cam
  const key = `${cam}:${ch.primary_issue || ch.status}`
  if (bannerDismissedKey === key) return
  const m = ch.metrics || {}
  $('cam-health-banner-title').textContent = `镜头画质预警 · ${ch.label}（${cam}）`
  $('cam-health-banner-desc').textContent = `${ch.action || '建议检查摄像头镜头'}；当前画质异常可能降低跨镜外观检索准确率（清晰度 ${m.sharpness_lap ?? '--'} · 遮挡 ${m.occlusion_pct ?? 0}% · 亮度 ${m.brightness ?? '--'}）`
  $('cam-health-report-btn').disabled = false
  $('cam-health-report-btn').textContent = '一键上报统一预警复核台 →'
  box.hidden = false
}

$('cam-health-dismiss-btn').onclick = () => {
  $('cam-health-banner').hidden = true
  bannerDismissedKey = `${lastHealthCam}:dismissed`
}

async function reportCurrentHealthToBoard(btn) {
  if (!lastHealthBlob) return
  if (btn) { btn.disabled = true; btn.textContent = '上报中…' }
  try {
    const fd = new FormData()
    fd.append('file', lastHealthBlob, 'camera-health.jpg')
    fd.append('camera', lastHealthCam || 'C3')
    const r = await api('/api/report-camera-health', { method: 'POST', body: fd })
    const msg = r.forwarded ? `已上报统一预警复核台（${r.eventId}）` : `已记录异常（统一预警复核台未连通）`
    setStatus(msg, r.forwarded ? 'ok' : 'pending')
    if (btn) btn.textContent = r.forwarded ? '已上报统一预警复核台' : '重试上报'
    if (!r.forwarded && btn) btn.disabled = false
  } catch (e) {
    setStatus(e.message, 'danger')
    if (btn) { btn.disabled = false; btn.textContent = '一键上报统一预警复核台 →' }
  }
}
$('cam-health-report-btn').onclick = () => reportCurrentHealthToBoard($('cam-health-report-btn'))
$('live-report-health-btn').onclick = () => reportCurrentHealthToBoard($('live-report-health-btn'))

function parseStampSec(s) {
  const m = /(\d\d):(\d\d):(\d\d)/.exec(String(s || ''))
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0
}
function fmtGap(sec) {
  if (sec <= 0) return '同刻'
  if (sec < 60) return `+${sec}秒`
  const mins = Math.floor(sec / 60), rem = sec % 60
  return rem ? `+${mins}分${rem}秒` : `+${mins}分`
}

function buildRouteStops(hits) {
  const sorted = [...(hits || [])].sort((a, b) => String(a.stamp).localeCompare(String(b.stamp)))
  const stops = []
  for (const h of sorted) {
    if (!MAP_PINS[h.camera]) continue
    const prev = stops[stops.length - 1]
    if (prev && prev.camera === h.camera) {
      if ((h.score || 0) > (prev.score || 0)) prev.score = h.score
      continue
    }
    stops.push({ ...h })
  }
  return stops
}

function renderRouteMap(hits, activeIdx = -1) {
  const stops = buildRouteStops(hits)
  const edgesEl = $('route-edges')
  const nodesEl = $('route-nodes')
  const tlEl = $('route-timeline')
  $('play-route-btn').disabled = stops.length < 2

  const edgeHtml = []
  for (let i = 0; i < stops.length - 1; i++) {
    const a = MAP_PINS[stops[i].camera], b = MAP_PINS[stops[i + 1].camera]
    const lit = activeIdx < 0 || i < activeIdx
    edgeHtml.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${lit ? '#1F4FA3' : '#CBD5E1'}" stroke-width="${lit ? 3 : 2}" stroke-dasharray="${lit ? '' : '4 4'}" stroke-linecap="round"/>`)
  }
  edgesEl.innerHTML = edgeHtml.join('')

  const stopOrderByCam = {}
  stops.forEach((s, idx) => { if (!(s.camera in stopOrderByCam)) stopOrderByCam[s.camera] = idx })
  nodesEl.innerHTML = Object.entries(MAP_PINS).map(([cam, p]) => {
    const idx = stopOrderByCam[cam]
    const inRoute = idx !== undefined
    const isCur = activeIdx >= 0 && stops[activeIdx]?.camera === cam
    const isPassed = activeIdx >= 0 && inRoute && idx <= activeIdx
    const fill = isCur ? '#1F4FA3' : (isPassed || (activeIdx < 0 && inRoute) ? '#EFF6FF' : '#FFFFFF')
    const stroke = isCur || isPassed || (activeIdx < 0 && inRoute) ? '#1F4FA3' : '#94A3B8'
    const textFill = isCur ? '#FFFFFF' : '#0F172A'
    return `
      <g>
        ${isCur ? `<circle cx="${p.x}" cy="${p.y}" r="22" fill="rgba(31,79,163,0.16)"/>` : ''}
        <circle cx="${p.x}" cy="${p.y}" r="14" fill="${fill}" stroke="${stroke}" stroke-width="${isCur ? 2.5 : 1.8}"/>
        <text x="${p.x}" y="${p.y + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="${textFill}">${cam}</text>
        <text x="${p.x}" y="${p.y + 28}" text-anchor="middle" font-size="11" fill="#475569">${p.name.slice(3)}</text>
      </g>`
  }).join('')

  if (!stops.length) {
    tlEl.innerHTML = '<span class="card-desc">暂无跨镜轨迹点位</span>'
    return
  }
  tlEl.innerHTML = stops.map((s, i) => {
    const gap = i > 0 ? fmtGap(parseStampSec(s.stamp) - parseStampSec(stops[i - 1].stamp)) : '起点'
    const cls = activeIdx === i ? 'route-step active' : (activeIdx > i ? 'route-step passed' : 'route-step')
    return `<span class="${cls} num">${i + 1}. ${esc(s.camera)} ${esc((s.stamp || '').slice(11, 19))} (${gap})</span>`
  }).join('<span class="route-arrow">→</span>')

  document.querySelectorAll('#match-grid .match-card').forEach(card => {
    const hitId = card.dataset.hitId
    card.classList.toggle('route-highlight', activeIdx >= 0 && stops[activeIdx]?.id === hitId)
  })
}

function stopRoutePlayback() {
  if (routePlayTimer) { clearInterval(routePlayTimer); routePlayTimer = null }
  $('play-route-btn').textContent = '按时序播放轨迹'
}

$('play-route-btn').onclick = () => {
  const stops = buildRouteStops(lastHits)
  if (stops.length < 2) return
  if (routePlayTimer) { stopRoutePlayback(); renderRouteMap(lastHits, -1); return }
  let step = 0
  $('play-route-btn').textContent = '停止轨迹播放'
  renderRouteMap(lastHits, step)
  routePlayTimer = setInterval(() => {
    step += 1
    if (step >= stops.length) {
      stopRoutePlayback()
      renderRouteMap(lastHits, stops.length - 1)
      return
    }
    renderRouteMap(lastHits, step)
  }, 900)
}

$('headless-toggle').onclick = () => {
  autoHeadless = !autoHeadless
  $('headless-toggle').setAttribute('aria-checked', String(autoHeadless))
  $('headless-dot').className = 'dot ' + (autoHeadless ? 'resolved' : 'falseAlarm')
  $('headless-label').textContent = autoHeadless ? '自动去头肩' : '整图外观'
  if (lastFile) runSearch(lastFile.blob, lastFile.label)
}

document.addEventListener('click', ev => {
  const tb = ev.target.closest('[data-tab]')
  if (tb) { switchTab(tb.dataset.tab); return }
  const cb = ev.target.closest('[data-cam]')
  if (cb) {
    filterCam = cb.dataset.cam
    document.querySelectorAll('[data-cam]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cam === filterCam)))
    if (lastFile) runSearch(lastFile.blob, lastFile.label)
  }
})

var sentTrackIds = new Set()
var __traceSorter = null
async function runSearch(blob, label) {
  lastFile = { blob, label }
  setStatus('检索中…', 'pending')
  try {
    const fd = new FormData()
    fd.append('file', blob, 'query.jpg')
    fd.append('autoHeadless', autoHeadless ? 'yes' : 'no')
    fd.append('minimum', '0.38')
    if (filterCam) fd.append('camera', filterCam)
    const data = await api('/search', { method: 'POST', body: fd })
    stopRoutePlayback()
    lastHits = data.hits || []
    __setKpi('kpi-ms', `${Math.round(data.ms || 0)} ms`)
    __setKpi('kpi-hits', `${lastHits.length} 条`)
    $('kpi-privacy-sub').textContent = data.headlessApplied ? '已自动裁去头肩' : '纯物品外观特征'
    $('query-meta').textContent = label
    $('query-preview-box').innerHTML = `<img src="data:image/jpeg;base64,${data.queryPreview}" alt="查询目标">`
    $('stage-desc').textContent = data.parsed || `${lastHits.length} 条跨镜候选`
    setStatus(`召回 ${lastHits.length} 条 · ${Math.round(data.ms || 0)} ms`, 'ok')
    updateHealthBanner(data.cameraHealth, blob, filterCam || 'C3')
    $('match-grid').innerHTML = lastHits.map(h => `
      <div class="match-card" data-hit-id="${esc(h.id)}">
        <img class="match-thumb" src="/image/${esc(h.id)}" alt="${esc(h.camera)} 抓拍">
        <div class="match-meta">
          <div class="match-row"><b>${esc(h.camera)}</b><span class="state-tag confirmed num">${Math.round((h.score || 0) * 100)}%</span></div>
          <div class="match-row"><span class="sub-meta num">${esc(h.stamp.replace('T', ' '))}</span><button type="button" class="ctrl-btn-sm" data-send-review="${esc(h.id)}" data-score="${h.score || 0}">${sentTrackIds.has(String(h.id)) ? '已送审' : '送复核'}</button></div>
        </div>
      </div>`).join('') || '<p class="card-desc">未命中高相似候选</p>'
    __traceSorter.resetPage()
    renderTraceTable()
    renderRouteMap(lastHits, -1)
  } catch (e) { setStatus(e.message, 'danger') }
}

async function handleSendTrackReview(ev) {
  const b = ev.target.closest('[data-send-review]'); if (!b || b.disabled) return
  b.disabled = true
  try {
    await api('/api/reviews', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemId: b.dataset.sendReview, score: Number(b.dataset.score || 0) }) })
    sentTrackIds.add(String(b.dataset.sendReview))
    document.querySelectorAll(`[data-send-review="${CSS.escape(b.dataset.sendReview)}"]`).forEach(el => { el.disabled = true; el.textContent = '已送审' })
    await loadReviews()
  } catch { b.disabled = false }
}
$('match-grid').onclick = handleSendTrackReview
if ($('trace-tbody')) $('trace-tbody').onclick = handleSendTrackReview

$('query-input').onchange = e => {
  const f = e.target.files?.[0]; if (!f) return
  document.querySelectorAll('#sample-switch .demo-btn').forEach(b => b.classList.remove('active'))
  runSearch(f, f.name)
  e.target.value = ''
}

$('ingest-input').onchange = async e => {
  const f = e.target.files?.[0]; if (!f) return
  setStatus('入库中…', 'pending')
  try {
    const fd = new FormData(); fd.append('file', f); fd.append('camera', filterCam || 'C3')
    const r = await api('/api/ingest', { method: 'POST', body: fd })
    setStatus(`已入库 · 共 ${r.total} 张`, 'ok')
    await loadCameras()
  } catch (err) { setStatus(err.message, 'danger') }
  e.target.value = ''
}

async function loadCameras() {
  try {
    const r = await api('/api/cameras')
    let sum = 0
    for (const c of r.cameras || []) {
      sum += c.count || 0
      const el = $('cam-cnt-' + c.id); if (el) el.textContent = String(c.count || 0)
    }
    $('cam-cnt-all').textContent = String(sum)
    __setKpi('kpi-total', `${sum} 张`)
  } catch {}
}

async function loadSamples() {
  try {
    const r = await api('/api/samples')
    const list = (r.samples || []).slice(0, 4)
    $('sample-switch').innerHTML = list.map((s, idx) => `<button type="button" class="demo-btn ${idx === 0 ? 'active' : ''}" data-sample="${esc(s.file)}" data-label="${esc(s.label)}">${esc(s.label)}</button>`).join('')
    $('sample-switch').onclick = async ev => {
      const b = ev.target.closest('[data-sample]'); if (!b) return
      document.querySelectorAll('#sample-switch .demo-btn').forEach(el => el.classList.toggle('active', el === b))
      const resp = await fetch(`/sample/${encodeURIComponent(b.dataset.sample)}`)
      const blob = await resp.blob()
      runSearch(blob, b.dataset.label)
    }
    if (list[0]) {
      const resp = await fetch(`/sample/${encodeURIComponent(list[0].file)}`)
      runSearch(await resp.blob(), list[0].label)
    }
  } catch {}
}

async function loadReviews() {
  try {
    reviewsData = await api('/api/reviews')
    const sum = reviewsData.summary || { pending: 0, confirmed: 0, dismissed: 0 }
    $('nav-pending-badge').textContent = String(sum.pending)
    __setKpi('kpi-pending', `${sum.pending} 条`)
    $('kpi-pending-sub').textContent = `已确认 ${sum.confirmed} · 已排除 ${sum.dismissed}`
    $('recent-meta').textContent = `${reviewsData.items.length} 条`
    $('recent-list').innerHTML = reviewsData.items.slice(0, 5).map(r => `
      <button type="button" class="recent-item" data-jump-ev="${esc(r.event)}">
        <img class="recent-thumb" src="/image/${esc(r.itemId)}" alt="线索">
        <div class="recent-info"><div class="recent-title">${esc(r.camera)} · ${Math.round((r.score || 0) * 100)}%</div><div class="recent-sub num">${esc(r.stamp)}</div></div>
        <span class="state-tag ${esc(r.state)}">${STATE_LABELS[r.state] || r.state}</span>
      </button>`).join('') || '<p class="card-desc">暂无线索</p>'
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
      <img class="recent-thumb" src="/image/${esc(r.itemId)}" alt="抓拍">
      <div class="recent-info"><div class="recent-title">${esc(r.cameraName || r.camera)} · ${Math.round((r.score || 0) * 100)}%</div><div class="recent-sub num">${esc(r.stamp)}</div></div>
      <span class="state-tag ${esc(r.state)}">${STATE_LABELS[r.state] || r.state}</span>
    </button>`).join('') || '<p class="card-desc">暂无线索</p>'
  const box = $('detail-panel')
  if (!cur) { box.innerHTML = '<p class="card-desc">暂无待复核线索</p>'; return }
  box.innerHTML = `
    <div class="card-head">
      <div><h2>${esc(cur.cameraName || cur.camera)} · 相似度 ${Math.round((cur.score || 0) * 100)}%</h2><p class="card-desc num">${esc(cur.event)} · ${esc(cur.stamp)}</p></div>
      <span class="state-tag ${esc(cur.state)}">${STATE_LABELS[cur.state] || cur.state}</span>
    </div>
    <img class="detail-shot" src="/image/${esc(cur.itemId)}" alt="线索抓拍">
    <div class="detail-actions">
      <button type="button" class="btn-cta" data-decide="confirmed" ${cur.state === 'pending' ? '' : 'disabled'}>确认线索 →</button>
      <button type="button" class="ctrl-btn" data-decide="dismissed" ${cur.state === 'pending' ? '' : 'disabled'}>排除候选</button>
    </div>`
}
$('status-filters').onclick = ev => { const b = ev.target.closest('[data-status]'); if (!b) return; filterStatus = b.dataset.status; document.querySelectorAll('#status-filters .pill-toggle').forEach(el => el.classList.toggle('active', el === b)); renderReviewPane() }
$('alert-feed').onclick = ev => { const b = ev.target.closest('[data-feed-id]'); if (!b) return; selectedEv = b.dataset.feedId; renderReviewPane() }
$('detail-panel').onclick = ev => {
  const b = ev.target.closest('[data-decide]'); if (!b || b.disabled) return
  pendingDecide = { ev: selectedEv, state: b.dataset.decide }
  $('dialog-title').textContent = b.dataset.decide === 'confirmed' ? '确认线索' : '排除候选'
  $('dialog-sub').textContent = selectedEv; $('dialog-reason').value = ''; $('dialog-error').textContent = ''; $('review-dialog').showModal()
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

__traceSorter = __createTableSorter({
  tableId: 'trace-table', pagerId: 'trace-pager', pageSize: 10,
  getters: {
    rank: h => Number(h._rank),
    camera: h => String(h.camera || ''),
    stamp: h => __parseSortTs(h.stamp),
    score: h => Number(h.score || 0),
    action: h => String(h.id || ''),
  },
  onChange: () => renderTraceTable(),
})

function renderTraceTable() {
  const wrap = $('trace-table-wrap'), tbody = $('trace-tbody')
  if (!wrap || !tbody) return
  if (!lastHits.length) { wrap.hidden = true; tbody.innerHTML = ''; return }
  wrap.hidden = false
  const enriched = lastHits.map((h, i) => ({ ...h, _rank: i + 1 }))
  const { rows } = __traceSorter.apply(enriched)
  tbody.innerHTML = rows.map(h => {
    const sent = sentTrackIds.has(String(h.id))
    return `<tr>
      <td class="num">#${h._rank}</td>
      <td>${esc(MAP_PINS[h.camera]?.name || h.camera)}</td>
      <td class="num">${esc((h.stamp || '').replace('T', ' '))}</td>
      <td class="num">${Math.round((h.score || 0) * 100)}%</td>
      <td><button type="button" class="ctrl-btn-sm" data-send-review="${esc(h.id)}" data-score="${h.score || 0}" ${sent ? 'disabled' : ''}>${sent ? '已送审' : '送复核'}</button></td>
    </tr>`
  }).join('')
}

const __reportSorter = __createTableSorter({
  tableId: 'report-table', pagerId: 'report-pager', pageSize: 10,
  getters: {
    event: r => String(r.event || ''),
    camera: r => String(r.cameraName || r.camera || ''),
    score: r => Number(r.score || 0),
    stamp: r => __parseSortTs(r.stamp),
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
    <tr><td class="num">${esc(r.event)}</td><td>${esc(r.cameraName || r.camera)}</td><td class="num">${Math.round((r.score || 0) * 100)}%</td>
    <td class="num">${esc(r.stamp)}</td><td><span class="state-tag ${esc(r.state)}">${STATE_LABELS[r.state] || r.state}</span></td>
    <td>${esc(r.note || '—')}</td></tr>`).join('') || '<tr><td colspan="6">暂无记录</td></tr>'
}
$('refresh-report-btn').onclick = () => loadReviews()

/* 独立「实时画面」视频源、镜头体检与抓拍跨镜溯源 */
function stopWebcam() {
  if (webcamStream) {
    webcamStream.getTracks().forEach(t => t.stop())
    webcamStream = null
  }
}

async function captureLiveBlob() {
  if (rtspMode) {
    const img = $('stream-img')
    if (!img.src || img.hidden) return null
    const resp = await fetch(img.src)
    return await resp.blob()
  }
  const v = $('live-video')
  if (!v || v.readyState < 2 || !v.videoWidth) return null
  const w = Math.min(720, v.videoWidth)
  const h = Math.max(240, Math.round(v.videoHeight * (w / v.videoWidth)))
  const cv = document.createElement('canvas')
  cv.width = w; cv.height = h
  cv.getContext('2d').drawImage(v, 0, 0, w, h)
  return await new Promise(resolve => cv.toBlob(resolve, 'image/jpeg', 0.9))
}

function applyLiveHealthUI(ch, blob) {
  const chip = $('live-health-chip')
  const txt = $('live-health-text')
  const mEl = $('live-metrics-text')
  const repBtn = $('live-report-health-btn')
  const cam = $('live-cam-select').value || 'C3'
  const bad = ch && !ch.healthy
  const tone = !bad ? 'ok' : (ch.severity === 'danger' ? 'danger' : 'warn')
  chip.className = 'health-chip ' + (bad ? tone : '')
  chip.querySelector('.dot').className = 'dot ' + (tone === 'warn' ? 'pending' : tone)
  txt.textContent = bad ? `镜头异常 · ${ch.label}（${ch.action}）` : '实时镜头监测中 · 画面正常'
  if (ch?.metrics) {
    mEl.textContent = `清晰度 ${ch.metrics.sharpness_lap} · 遮挡 ${ch.metrics.occlusion_pct}% · 雨滴 ${ch.metrics.raindrop_blobs} · 亮度 ${ch.metrics.brightness}`
  }
  repBtn.hidden = !bad
  updateHealthBanner(ch, blob, cam)
}

async function pollLiveHealth() {
  if (activeTab !== 'live') return
  const blob = await captureLiveBlob()
  if (!blob) return
  try {
    const fd = new FormData()
    fd.append('file', blob, 'live.jpg')
    const ch = await api('/api/camera-health', { method: 'POST', body: fd })
    applyLiveHealthUI(ch, blob)
  } catch {}
}

function startLiveHealthLoop() {
  stopLiveHealthLoop()
  setTimeout(pollLiveHealth, 450)
  liveTimer = setInterval(() => { if (!document.hidden && activeTab === 'live') pollLiveHealth() }, 2500)
}
function stopLiveHealthLoop() {
  if (liveTimer) { clearInterval(liveTimer); liveTimer = null }
}

$('live-source-switch').onclick = async ev => {
  const b = ev.target.closest('[data-live-src]')
  if (!b) return
  stopWebcam()
  rtspMode = false
  bannerDismissedKey = ''
  document.querySelectorAll('#live-source-switch .demo-btn').forEach(el => el.classList.toggle('active', el === b))
  $('stream-img').hidden = true
  const v = $('live-video')
  v.hidden = false
  v.srcObject = null
  v.src = b.dataset.liveSrc
  v.play().catch(() => {})
  if (b.dataset.liveCam) $('live-cam-select').value = b.dataset.liveCam
  setTimeout(pollLiveHealth, 450)
}

$('live-webcam-btn').onclick = async () => {
  try {
    stopWebcam()
    rtspMode = false
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
    webcamStream = stream
    document.querySelectorAll('#live-source-switch .demo-btn').forEach(el => el.classList.toggle('active', el.id === 'live-webcam-btn'))
    $('stream-img').hidden = true
    const v = $('live-video')
    v.hidden = false
    v.removeAttribute('src')
    v.srcObject = stream
    await v.play()
    setTimeout(pollLiveHealth, 500)
  } catch {
    setStatus('无法访问本机摄像头，请检查浏览器权限', 'danger')
  }
}

$('rtsp-pull-btn').onclick = async () => {
  const url = $('rtsp-url-input').value.trim()
  if (!url) return
  setStatus('正在拉取 RTSP 流帧…', 'pending')
  try {
    const r = await api('/api/rtsp/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    })
    stopWebcam()
    rtspMode = true
    $('live-video').hidden = true
    const img = $('stream-img')
    img.src = 'data:image/jpeg;base64,' + r.jpegBase64
    img.hidden = false
    const blob = await (await fetch(img.src)).blob()
    applyLiveHealthUI(r.cameraHealth, blob)
    setStatus('RTSP 实时帧拉取成功', 'ok')
  } catch (e) { setStatus(e.message, 'danger') }
}

$('live-capture-trace-btn').onclick = async () => {
  const blob = await captureLiveBlob()
  if (!blob) { setStatus('等待视频加载完成后再抓拍', 'pending'); return }
  autoHeadless = true
  $('headless-toggle').setAttribute('aria-checked', 'true')
  $('headless-dot').className = 'dot resolved'
  $('headless-label').textContent = '自动去头肩'
  const cam = $('live-cam-select').value || 'C1'
  switchTab('monitor')
  await runSearch(blob, `实时抓拍 · ${cam}（自动去头脸）`)
}

$('live-clock-text').textContent = fmtFullClock()
setInterval(() => { $('live-clock-text').textContent = fmtFullClock() }, 1000)
loadCameras()
loadSamples()
loadReviews()
