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
const STATE_LABELS = { pending: '待复核', confirmed: '已确认', falseAlarm: '已排除', resolved: '已处置' }
const OP_TITLES = { confirm: '确认预警提示', falseAlarm: '标记误报排除', resolve: '记录已到场处置', confirmResolve: '确认并派人检修擦洗', reopen: '重开待复核' }
const LIVE_STREAMS = [
  { cam: 'C1', name: '北入口广场', src: '/demos/c1_people.mp4', scene: '街景人流实时画面' },
  { cam: 'C2', name: '步行街转角', src: '/demos/c2_street.mp4', scene: '街区路口实时画面' },
  { cam: 'C3', name: '中心广场', src: '/demos/c3_blur.mp4', scene: '中心广场球机通道' },
  { cam: 'C4', name: '南出口通道', src: '/demos/c4_raindrops.mp4', scene: '南出口枪机通道' },
]

let activeTab = 'review'
let filterCam = ''
let filterStatus = ''
let dailyData = null
let selectedId = ''
let selectedEvIdx = 0
let pendingEdit = null
let leafletMap = null
let mapOverlay = null
let isScreenMode = false
let liveBuilt = false
let liveTimer = null
let focusCam = ''
const liveHealthMap = {}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const fmtTime = iso => iso ? new Date(iso).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '--'
const isCameraHealthAlert = e => Boolean(e && (e.alertType === 'camera_health' || String(e.kind || '').includes('设备维护')))
const fmtFullClock = (d = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(d)
  const g = t => parts.find(p => p.type === t)?.value || '00'
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`
}

async function api(url, opts) {
  const res = await fetch(url, opts)
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || '看板服务异常')
  return data
}

function switchTab(tab) {
  if (isScreenMode && tab === 'live') tab = 'review'
  activeTab = tab
  document.querySelectorAll('[data-tab]').forEach(el => el.classList.toggle('active', el.dataset.tab === tab))
  $('pane-review').hidden = tab !== 'review'
  $('pane-live').hidden = tab !== 'live'
  $('pane-report').hidden = tab !== 'report'
  const titles = {
    review: isScreenMode ? '公共态势无图大屏（脱敏统计）' : '联合预警人工复核台',
    live: '四路点位实时画面巡视',
    report: '今日值班日报台账',
  }
  $('page-title').textContent = titles[tab] || titles.review
  if (tab === 'review') {
    stopLiveMonitor()
    initMapIfNeeded()
    setTimeout(() => leafletMap?.invalidateSize(), 60)
    renderReviewPane()
  } else if (tab === 'live') {
    initLiveWall()
    startLiveMonitor()
  } else {
    stopLiveMonitor()
    renderReportPane()
  }
}

document.addEventListener('click', ev => {
  const tb = ev.target.closest('[data-tab]')
  if (tb) { switchTab(tb.dataset.tab); return }
  const cb = ev.target.closest('[data-cam]')
  if (cb) {
    filterCam = cb.dataset.cam
    document.querySelectorAll('[data-cam]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cam === filterCam)))
    if (activeTab === 'live' && filterCam) openFocusCam(filterCam)
    else renderReviewPane()
  }
})

$('status-filters').onclick = ev => {
  const b = ev.target.closest('[data-status]'); if (!b) return
  filterStatus = b.dataset.status
  document.querySelectorAll('#status-filters .pill-toggle').forEach(el => el.classList.toggle('active', el === b))
  if (activeTab !== 'review') switchTab('review')
  else renderReviewPane()
}
$('refresh-btn').onclick = () => loadDaily()

function initMapIfNeeded() {
  if (leafletMap || typeof L === 'undefined') return
  leafletMap = L.map('map', { crs: L.CRS.Simple, zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false })
  const resize = () => {
    const el = $('map'); const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return
    leafletMap.invalidateSize().setView([h / 2, w / 2], 0); mapOverlay?.remove(); mapOverlay = L.imageOverlay('/map.svg', [[0, 0], [h, w]]).addTo(leafletMap)
  }
  new ResizeObserver(resize).observe($('map')); resize()
}

function renderHealthStrip() {
  const ch = dailyData?.cameraHealth || {}
  const html = Object.keys(SITES).map(cam => {
    const rec = ch[cam] || { status: 'normal', label: '画质正常', state: 'ok' }
    const bad = rec.status && rec.status !== 'normal'
    const tone = bad ? (rec.status === 'occlusion' || rec.status === 'frozen' ? 'danger' : 'warn') : 'ok'
    return `
      <button type="button" class="health-pill ${tone}" data-strip-cam="${cam}" data-strip-ev="${esc(rec.eventId || '')}" aria-pressed="${filterCam === cam}">
        <i class="dot ${tone === 'warn' ? 'pending' : tone}"></i>
        <b>${cam} ${SITES[cam]}</b>
        <span>${esc(rec.label || '画质正常')}</span>
      </button>`
  }).join('')
  $('cam-health-items').innerHTML = html
}

$('cam-health-items').onclick = ev => {
  const b = ev.target.closest('[data-strip-cam]'); if (!b) return
  const cam = b.dataset.stripCam
  const evId = b.dataset.stripEv
  filterCam = filterCam === cam ? '' : cam
  document.querySelectorAll('[data-cam]').forEach(el => el.setAttribute('aria-pressed', String(el.dataset.cam === filterCam)))
  if (evId && filterCam) selectedId = evId
  if (activeTab !== 'review') switchTab('review')
  else renderReviewPane()
}

async function loadDaily(focusId = '') {
  try {
    dailyData = await api('/api/reports/daily?source=local')
    const list = dailyData.list || []
    const pend = list.filter(x => x.state === 'pending').length
    const handled = list.filter(x => x.state === 'confirmed' || x.state === 'resolved').length
    const maint = list.filter(isCameraHealthAlert).length

    $('nav-pending-badge').textContent = String(pend)
    __setKpi('kpi-pending', `${pend} 条`)
    __setKpi('kpi-handled', `${handled} 条`)
    $('kpi-total-sub').textContent = `今日实收 ${list.length} 条`
    __setKpi('kpi-actions', `${dailyData.actions || 0} 次`)
    __setKpi('kpi-maint', `${maint} 条`)
    $('cam-cnt-all').textContent = String(list.length)
    Object.keys(SITES).forEach(k => { const el = $('cam-cnt-' + k); if (el) el.textContent = String(list.filter(x => x.cameraId === k).length) })
    renderHealthStrip()
    if (focusId) selectedId = focusId
    if (activeTab === 'review') renderReviewPane()
    else if (activeTab === 'report') renderReportPane()
  } catch {}
}

function renderReviewPane() {
  initMapIfNeeded()
  const all = dailyData?.list || []
  const filtered = all.filter(e => {
    if (filterCam && e.cameraId !== filterCam) return false
    if (!filterStatus) return true
    if (filterStatus === 'camera_health') return isCameraHealthAlert(e)
    return e.state === filterStatus
  })
  $('review-count').textContent = `${filtered.length} 条`
  $('map-chip').textContent = filterCam ? `${filterCam} ${SITES[filterCam]}` : '全部点位'

  $('map').querySelectorAll('.map-pin-btn').forEach(b => b.remove())
  Object.entries(PIN_POS).forEach(([k, [x, y]]) => {
    const cnt = all.filter(e => e.cameraId === k).length
    const ch = dailyData?.cameraHealth?.[k]
    const warn = ch && ch.status !== 'normal'
    const btn = document.createElement('button')
    btn.type = 'button'; btn.className = 'map-pin-btn' + (warn ? ' health-warn' : '')
    btn.style.left = x + '%'; btn.style.top = y + '%'
    btn.setAttribute('aria-pressed', String(filterCam === k))
    btn.innerHTML = `<span>${k} ${SITES[k].replace(/广场|转角|通道/, '')}</span><b class="num">${cnt}</b>`
    btn.onclick = () => {
      filterCam = filterCam === k ? '' : k
      document.querySelectorAll('[data-cam]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cam === filterCam)))
      renderReviewPane()
    }
    $('map').appendChild(btn)
  })

  const cur = filtered.find(e => e.eventId === selectedId) || filtered[0]
  if (cur) selectedId = cur.eventId
  $('alert-feed').innerHTML = filtered.map(e => `
    <button type="button" class="feed-item" data-feed-id="${esc(e.eventId)}" aria-pressed="${cur && e.eventId === cur.eventId}">
      ${isScreenMode ? '' : `<img class="recent-thumb" src="/api/assets/${esc(e.evidence?.[0]?.assetId || '')}" alt="抓拍">`}
      <div class="recent-info">
        <div class="recent-title">${esc(e.kind || '异常提示')}</div>
        <div class="recent-sub num">${esc(e.cameraId)} · ${fmtTime(e.capturedAt)}</div>
      </div>
      <span class="state-tag ${esc(e.state)}">${STATE_LABELS[e.state] || e.state}</span>
    </button>`).join('') || '<p class="card-desc">暂无实时预警记录</p>'
  renderDetail(cur)
}
$('alert-feed').onclick = ev => { const b = ev.target.closest('[data-feed-id]'); if (!b) return; selectedId = b.dataset.feedId; selectedEvIdx = 0; renderReviewPane() }

async function renderDetail(item) {
  const box = $('detail-panel')
  if (isScreenMode) {
    const ch = dailyData?.cameraHealth || {}
    const rows = Object.keys(SITES).map(cam => {
      const rec = ch[cam] || { status: 'normal', label: '画质正常' }
      const cnt = dailyData?.points?.[cam] || 0
      return `<div class="history-row"><b>${cam} ${SITES[cam]}</b> · 镜头状态：${esc(rec.label)} · 今日预警 ${cnt} 条</div>`
    }).join('')
    box.innerHTML = `
      <div class="card-head">
        <div><h2>公共大屏脱敏态势汇总</h2><p class="card-desc">严格物理隔离：零抓拍图片、零复核入口，仅展示脱敏统计与点位状态</p></div>
        <span class="state-tag resolved">无图投屏</span>
      </div>
      <div class="history-list">${rows}</div>`
    return
  }
  if (!item) { box.innerHTML = '<p class="card-desc">等待各终端推送预警，点击左侧条目开始人工复核</p>'; return }
  let det = item
  try { det = await api(`/api/alerts/${item.eventId}`) } catch {}
  const evs = det.evidence || []
  const activeEv = evs[selectedEvIdx] || evs[0]
  const isHealth = isCameraHealthAlert(det)
  const metricsHtml = isHealth && det.metrics
    ? `<div class="maint-box"><div><div class="maint-title">${esc(det.healthLabel || det.kind)} · ${esc(det.healthAction || '建议派人现场检修擦洗')}</div><div class="maint-sub num">清晰度 ${det.metrics.sharpness_lap ?? '--'} · 遮挡率 ${det.metrics.occlusion_pct ?? 0}% · 雨滴 ${det.metrics.raindrop_blobs ?? 0} · 亮度 ${det.metrics.brightness ?? '--'}</div></div></div>`
    : (isHealth ? `<div class="maint-box"><div><div class="maint-title">${esc(det.healthLabel || det.kind)}</div><div class="maint-sub">${esc(det.healthAction || '建议派人现场检修擦洗镜头')}</div></div></div>` : '')

  const hist = (det.reviews || []).map(r => `
    <div class="history-row"><b>${esc(OP_TITLES[r.action] || r.action)}</b> · ${esc(r.reason || '已记录')}
    <div class="sub-meta num">${esc(r.actor)} · ${fmtTime(r.at)}</div></div>`).join('') || '<div class="history-row">待值班席复核</div>'

  const repairOp = det.state === 'pending' ? 'confirmResolve' : 'resolve'
  const actionsHtml = isHealth
    ? `<div class="detail-actions">
        <button type="button" class="ctrl-btn" data-op="confirm" ${det.state === 'pending' ? '' : 'disabled'}>确认异常</button>
        <button type="button" class="ctrl-btn" data-op="falseAlarm" ${det.state === 'pending' ? '' : 'disabled'}>误报排除</button>
        <button type="button" class="btn-cta" data-op="${repairOp}" data-preset-reason="已派人现场检修擦洗镜头，画质恢复正常" ${(det.state === 'pending' || det.state === 'confirmed') ? '' : 'disabled'}>已派人检修擦洗 →</button>
        <button type="button" class="ctrl-btn" data-op="reopen" ${(det.state === 'resolved' || det.state === 'falseAlarm') ? '' : 'disabled'}>重开复核</button>
      </div>`
    : `<div class="detail-actions">
        <button type="button" class="btn-cta" data-op="confirm" ${det.state === 'pending' ? '' : 'disabled'}>确认预警 →</button>
        <button type="button" class="ctrl-btn" data-op="falseAlarm" ${det.state === 'pending' ? '' : 'disabled'}>排除误报</button>
        <button type="button" class="ctrl-btn" data-op="resolve" ${det.state === 'confirmed' ? '' : 'disabled'}>已到场处置</button>
        <button type="button" class="ctrl-btn" data-op="reopen" ${(det.state === 'resolved' || det.state === 'falseAlarm') ? '' : 'disabled'}>重开复核</button>
      </div>`

  box.innerHTML = `
    <div class="card-head">
      <div>
        <h2>${esc(det.kind || '异常提示')}</h2>
        <p class="card-desc num">${esc(det.eventId)} · ${esc(det.cameraId)} ${esc(SITES[det.cameraId] || '')} · ${fmtTime(det.capturedAt)}</p>
      </div>
      <span class="state-tag ${esc(det.state)}">${STATE_LABELS[det.state] || det.state}</span>
    </div>
    ${metricsHtml}
    ${activeEv ? `<img class="detail-shot" src="/api/assets/${esc(activeEv.assetId)}" alt="复核证据图">` : ''}
    ${evs.length > 1 ? `<div class="ev-thumbs">${evs.map((e, i) => `<button type="button" class="ev-thumb-btn" data-ev-idx="${i}" aria-pressed="${i === selectedEvIdx}"><img src="/api/assets/${esc(e.assetId)}" alt="帧 ${i + 1}"></button>`).join('')}</div>` : ''}
    ${actionsHtml}
    <div class="sub-head"><span>审计留痕</span><span class="sub-meta num">${(det.reviews || []).length} 条</span></div>
    <div class="history-list">${hist}</div>`
}

$('detail-panel').onclick = ev => {
  if (isScreenMode) return
  const th = ev.target.closest('[data-ev-idx]')
  if (th) { selectedEvIdx = Number(th.dataset.evIdx); renderDetail(dailyData?.list.find(x => x.eventId === selectedId)); return }
  const op = ev.target.closest('[data-op]'); if (!op || op.disabled) return
  const cur = dailyData?.list.find(x => x.eventId === selectedId); if (!cur) return
  pendingEdit = { id: cur.eventId, action: op.dataset.op, expectedVersion: cur.version, requestId: 'rev-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6) }
  $('dialog-title').textContent = OP_TITLES[op.dataset.op] || '人工复核'
  $('dialog-sub').textContent = `${cur.cameraId} ${SITES[cur.cameraId] || ''} · ${fmtTime(cur.capturedAt)}`
  $('dialog-reason').value = op.dataset.presetReason || ''
  $('dialog-error').textContent = ''
  $('review-dialog').showModal()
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
    sourceTerm: e => String((e.eventId || '').slice(0, 3)),
    camera: e => `${e.cameraId || ''} ${SITES[e.cameraId] || ''}`.trim(),
    kind: e => String(e.kind || '异常提示'),
    state: e => String(STATE_LABELS[e.state] || e.state || ''),
    action: e => String(e.eventId || ''),
  },
  onChange: () => renderReportPane(),
})

function renderReportPane() {
  const list = dailyData?.list || []
  const { rows } = __reportSorter.apply(list)
  $('report-meta').textContent = `${dailyData?.date || ''} · ${list.length} 条 · 复核 ${dailyData?.actions || 0}`
  $('report-tbody').innerHTML = rows.map(e => `
    <tr><td class="num">${fmtTime(e.capturedAt)}</td><td><span class="order-tag">${esc(e.eventId.slice(0, 3))}</span></td>
    <td>${esc(e.cameraId)} ${esc(SITES[e.cameraId] || '')}</td><td>${esc(e.kind || '异常提示')}</td>
    <td><span class="state-tag ${esc(e.state)}">${STATE_LABELS[e.state] || e.state}</span></td>
    <td>${isScreenMode ? '<span class="sub-meta">大屏只读</span>' : `<button type="button" class="ctrl-btn-sm" data-jump-id="${esc(e.eventId)}">查看复核</button>`}</td></tr>`).join('') || '<tr><td colspan="6">今日暂无实时推送记录</td></tr>'
}
$('report-tbody').onclick = ev => { const b = ev.target.closest('[data-jump-id]'); if (!b) return; selectedId = b.dataset.jumpId; selectedEvIdx = 0; switchTab('review') }

/* 独立「实时画面」四路巡视 + 单路大视口 + 真实镜头健康检测 */
function captureVideoJpeg(video) {
  if (!video || video.readyState < 2 || !video.videoWidth) return ''
  const w = Math.min(640, video.videoWidth)
  const h = Math.max(180, Math.round(video.videoHeight * (w / video.videoWidth)))
  const cv = document.createElement('canvas')
  cv.width = w; cv.height = h
  cv.getContext('2d').drawImage(video, 0, 0, w, h)
  return cv.toDataURL('image/jpeg', 0.85).split(',')[1] || ''
}

function initLiveWall() {
  if (liveBuilt || isScreenMode) return
  liveBuilt = true
  $('live-wall-grid').innerHTML = LIVE_STREAMS.map(s => `
    <div class="live-tile" data-live-cam="${s.cam}">
      <div class="live-tile-stage" data-zoom-cam="${s.cam}" title="点击放大为独立大视口">
        <video id="live-vid-${s.cam}" src="${s.src}" autoplay muted loop playsinline></video>
        <div class="live-cam-tag">${s.cam} · ${s.name}</div>
        <div class="health-chip" id="live-chip-${s.cam}"><i class="dot ok"></i><span>体检中…</span></div>
      </div>
      <div class="live-tile-foot">
        <span class="sub-meta num" id="live-meta-${s.cam}">${s.scene}</span>
        <div class="overlay-toggles">
          <button type="button" class="ctrl-btn-sm" data-report-cam="${s.cam}" id="live-rep-${s.cam}" hidden>上报异常</button>
          <button type="button" class="ctrl-btn-sm" data-zoom-cam="${s.cam}">放大视口</button>
        </div>
      </div>
    </div>`).join('')
}

function updateLiveTileUI(cam, res) {
  liveHealthMap[cam] = res
  const chip = $('live-chip-' + cam)
  const meta = $('live-meta-' + cam)
  const repBtn = $('live-rep-' + cam)
  const bad = res && !res.healthy
  const tone = !bad ? 'ok' : (res.severity === 'danger' ? 'danger' : 'warn')
  if (chip) {
    chip.className = 'health-chip ' + (bad ? tone : '')
    chip.innerHTML = `<i class="dot ${tone === 'warn' ? 'pending' : tone}"></i><span>${esc(res?.label || '画面正常')}</span>`
  }
  if (meta && res?.metrics) {
    meta.textContent = `清晰度 ${res.metrics.sharpness_lap} · 遮挡 ${res.metrics.occlusion_pct}% · 雨滴 ${res.metrics.raindrop_blobs}`
  }
  if (repBtn) repBtn.hidden = !bad
  if (focusCam === cam) updateFocusHealthUI(cam, res)
}

function updateFocusHealthUI(cam, res) {
  const chip = $('live-focus-chip')
  const txt = $('live-focus-chip-text')
  const meta = $('live-focus-metrics')
  const rep = $('live-focus-report')
  const bad = res && !res.healthy
  const tone = !bad ? 'ok' : (res.severity === 'danger' ? 'danger' : 'warn')
  chip.className = 'health-chip ' + (bad ? tone : '')
  chip.querySelector('.dot').className = 'dot ' + (tone === 'warn' ? 'pending' : tone)
  txt.textContent = bad ? `${res.label} · ${res.action}` : '镜头画质正常'
  if (res?.metrics) {
    meta.textContent = `清晰度 ${res.metrics.sharpness_lap} · 遮挡率 ${res.metrics.occlusion_pct}% · 雨滴数 ${res.metrics.raindrop_blobs} · 亮度 ${res.metrics.brightness}`
  }
  rep.hidden = !bad
}

async function scanLiveStreams() {
  if (activeTab !== 'live' || isScreenMode) return
  for (const s of LIVE_STREAMS) {
    const vid = focusCam === s.cam ? $('live-focus-video') : $('live-vid-' + s.cam)
    const jpeg = captureVideoJpeg(vid)
    if (!jpeg) continue
    try {
      const res = await api('/api/camera-health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cameraId: s.cam, jpeg }),
      })
      updateLiveTileUI(s.cam, res)
    } catch {}
  }
}

function startLiveMonitor() {
  if (isScreenMode) return
  stopLiveMonitor()
  setTimeout(scanLiveStreams, 450)
  liveTimer = setInterval(() => { if (!document.hidden && activeTab === 'live') scanLiveStreams() }, 3500)
}
function stopLiveMonitor() {
  if (liveTimer) { clearInterval(liveTimer); liveTimer = null }
}

function openFocusCam(cam) {
  const s = LIVE_STREAMS.find(x => x.cam === cam)
  if (!s) return
  focusCam = cam
  $('live-wall-grid').hidden = true
  $('live-focus-wrap').hidden = false
  $('live-grid-btn').hidden = false
  $('live-view-title').textContent = `${s.cam} ${s.name} · 独立大视口巡视`
  $('live-focus-name').textContent = `${s.cam} ${s.name}`
  const v = $('live-focus-video')
  if (v.getAttribute('src') !== s.src) { v.src = s.src; v.play().catch(() => {}) }
  if (liveHealthMap[cam]) updateFocusHealthUI(cam, liveHealthMap[cam])
  setTimeout(scanLiveStreams, 300)
}

function closeFocusCam() {
  focusCam = ''
  $('live-focus-wrap').hidden = true
  $('live-wall-grid').hidden = false
  $('live-grid-btn').hidden = true
  $('live-view-title').textContent = '四路点位实时巡视与镜头体检'
}

async function reportLiveCameraHealth(cam) {
  const vid = focusCam === cam ? $('live-focus-video') : $('live-vid-' + cam)
  const jpeg = captureVideoJpeg(vid)
  const res = liveHealthMap[cam]
  if (!jpeg || !res || res.healthy) return
  const eid = `L10-CH-${cam}-${Date.now().toString(36).slice(-5)}`
  await api('/api/alerts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      schemaVersion: 1, source: 'local', eventId: eid, orderId: '06', cameraId: cam,
      capturedAt: new Date().toISOString(), jpeg,
      alertType: 'camera_health',
      healthIssue: res.primary_issue || res.status || 'blur',
      healthLabel: res.label || '镜头异常',
      healthAction: res.action || '建议派人检修擦洗',
      metrics: res.metrics || {},
    }),
  })
  await loadDaily(eid)
  filterStatus = 'camera_health'
  document.querySelectorAll('#status-filters .pill-toggle').forEach(el => el.classList.toggle('active', el.dataset.status === 'camera_health'))
  switchTab('review')
}

$('live-wall-grid').onclick = ev => {
  const rep = ev.target.closest('[data-report-cam]')
  if (rep) { reportLiveCameraHealth(rep.dataset.reportCam); return }
  const z = ev.target.closest('[data-zoom-cam]')
  if (z) openFocusCam(z.dataset.zoomCam)
}
$('live-focus-back').onclick = closeFocusCam
$('live-grid-btn').onclick = closeFocusCam
$('live-scan-now').onclick = scanLiveStreams
$('live-focus-report').onclick = () => { if (focusCam) reportLiveCameraHealth(focusCam) }

async function bootstrap() {
  try {
    const h = await api('/api/health')
    if (h.screen) {
      isScreenMode = true
      document.body.classList.add('screen-mode')
      $('nav-live-btn')?.remove()
      $('pane-live')?.remove()
      $('review-dialog')?.remove()
      $('run-status-text').textContent = '无图大屏只读 · 零图片隔离'
      $('page-title').textContent = '公共态势无图大屏（脱敏统计）'
    }
  } catch {}
  $('live-clock-text').textContent = fmtFullClock()
  setInterval(() => { $('live-clock-text').textContent = fmtFullClock() }, 1000)
  await loadDaily()
  setInterval(() => { if (!document.hidden && !$('review-dialog')?.open) loadDaily() }, 4000)
}
bootstrap()
