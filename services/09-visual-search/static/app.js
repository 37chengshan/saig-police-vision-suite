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

let activeTab = 'search'
let filterCam = ''
let lastHits = []
let sentCount = 0
let liveTimer = null
let webcamStream = null
let rtspMode = false
let lastHealthBlob = null
let lastHealthCam = 'C4'
let bannerDismissedKey = ''
let liveBusy = false

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const fmtFullClock = (d = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(d)
  const g = t => parts.find(p => p.type === t)?.value || '00'
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`
}

async function postForm(url, fd) {
  const res = await fetch(url, { method: 'POST', headers: { 'X-Desk': '1' }, body: fd })
  if (!res.ok) {
    let msg = '请求失败'
    try { msg = (await res.json()).error || msg } catch {}
    throw new Error(msg)
  }
  return res
}

function setStatus(text, tone = 'ok') {
  $('run-status').innerHTML = `<i class="dot ${tone}"></i><span id="run-status-text">${esc(text)}</span>`
}

function switchTab(tab) {
  activeTab = tab
  document.querySelectorAll('[data-tab]').forEach(el => el.classList.toggle('active', el.dataset.tab === tab))
  $('pane-search').hidden = tab !== 'search'
  $('pane-live').hidden = tab !== 'live'
  $('pane-library').hidden = tab !== 'library'
  const titles = { search: '自然语言画面检索', live: '实时画面语义匹配与镜头体检', library: '本地素材库管理' }
  $('page-title').textContent = titles[tab] || titles.search
  if (tab === 'live') startLiveLoop()
  else stopLiveLoop()
}

function updateHealthBanner(ch, blob, cam = 'C4') {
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
  $('cam-health-banner-desc').textContent = `${ch.action || '建议检查摄像头镜头'}；画质异常可能降低自然语言语义检索准确率（清晰度 ${m.sharpness_lap ?? '--'} · 雨滴 ${m.raindrop_blobs ?? 0} · 遮挡 ${m.occlusion_pct ?? 0}% · 亮度 ${m.brightness ?? '--'}）`
  $('cam-health-report-btn').disabled = false
  $('cam-health-report-btn').textContent = '一键上报统一预警复核台 →'
  box.hidden = false
}

$('cam-health-dismiss-btn').onclick = () => {
  $('cam-health-banner').hidden = true
  bannerDismissedKey = `${lastHealthCam}:dismissed`
}

async function reportHealthToBoard(btn) {
  if (!lastHealthBlob) return
  if (btn) { btn.disabled = true; btn.textContent = '上报中…' }
  try {
    const fd = new FormData()
    fd.append('file', lastHealthBlob, 'camera-health.jpg')
    fd.append('camera', lastHealthCam || 'C4')
    const r = await (await postForm('/api/report-camera-health', fd)).json()
    const msg = r.forwarded ? `已上报统一预警复核台（${r.eventId}）` : '已记录异常（统一预警复核台未连通）'
    setStatus(msg, r.forwarded ? 'ok' : 'pending')
    if (btn) btn.textContent = r.forwarded ? '已上报统一预警复核台' : '重试上报'
    if (!r.forwarded && btn) btn.disabled = false
  } catch (e) {
    setStatus(e.message, 'danger')
    if (btn) { btn.disabled = false; btn.textContent = '一键上报统一预警复核台 →' }
  }
}
$('cam-health-report-btn').onclick = () => reportHealthToBoard($('cam-health-report-btn'))
$('live-report-health-btn').onclick = () => reportHealthToBoard($('live-report-health-btn'))

document.addEventListener('click', ev => {
  const tb = ev.target.closest('[data-tab]')
  if (tb) { switchTab(tb.dataset.tab); return }
  const cb = ev.target.closest('[data-cam]')
  if (cb) {
    filterCam = cb.dataset.cam
    document.querySelectorAll('[data-cam]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cam === filterCam)))
    if ($('query-text').value.trim()) doSearch($('query-text').value.trim())
    return
  }
  const qb = ev.target.closest('[data-q]')
  if (qb) {
    $('query-text').value = qb.dataset.q
    switchTab('search')
    doSearch(qb.dataset.q)
    return
  }
  const lq = ev.target.closest('[data-live-q]')
  if (lq) {
    $('query-text').value = lq.dataset.liveQ
    pollLiveMatch()
  }
})

$('model-switch').onclick = async ev => {
  const b = ev.target.closest('[data-model]'); if (!b) return
  const mode = b.dataset.model
  document.querySelectorAll('#model-switch .demo-btn').forEach(el => el.classList.toggle('active', el === b))
  setStatus('切换模型索引中…', 'pending')
  try {
    const fd = new FormData(); fd.append('mode', mode)
    const info = await (await postForm('/model', fd)).json()
    applyHealth(info)
    if ($('query-text').value.trim()) await doSearch($('query-text').value.trim())
    else setStatus('模型切换完成', 'ok')
  } catch (e) { setStatus(e.message, 'danger') }
}

function applyHealth(r) {
  const n = r.count ?? 0
  __setKpi('kpi-total', `${n} 张`)
  $('nav-lib-badge').textContent = String(n)
  $('cam-cnt-all').textContent = String(n)
  $('lib-meta').textContent = `当前索引 ${n} 张`
  if (r.weight_mb) $('model-meta-sub').textContent = `${r.weight_mb} MB · 离线`
  if (r.model_name) $('kpi-model-sub').textContent = r.model_name
  document.querySelectorAll('#model-switch .demo-btn').forEach(el => {
    el.classList.toggle('active', el.dataset.model === (r.backend || 'chinese_clip'))
  })
}

async function refreshCount() {
  try {
    const r = await (await fetch('/health')).json()
    applyHealth(r)
  } catch {}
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

const sentReviewIds = new Set()
const __hitSorter = __createTableSorter({
  tableId: 'hit-table', pagerId: 'hit-pager', pageSize: 10,
  getters: {
    rank: h => Number(h._rank),
    camera: h => String(h.camera || ''),
    tier: h => String(h._tier || ''),
    score: h => Number(h._bar),
    stamp: h => __parseSortTs(h.stamp),
    action: h => String(h.id || ''),
  },
  onChange: () => renderHitTable(),
})

function renderHitTable() {
  const wrap = $('hit-table-wrap'), tbody = $('hit-tbody')
  if (!wrap || !tbody) return
  if (!lastHits.length) {
    wrap.hidden = true
    tbody.innerHTML = ''
    return
  }
  wrap.hidden = false
  const tierCls = { high: 'resolved', medium: 'confirmed', low: 'pending' }
  const enriched = lastHits.map((h, i) => {
    const _rank = h.rank || (i + 1)
    const _tier = h.tier || (_rank <= 2 ? '高度匹配' : (_rank <= 5 ? '较匹配' : '相关候选'))
    const _tcls = tierCls[h.tierKey] || 'confirmed'
    const _bar = Number(h.barPct ?? Math.max(40, 96 - i * 6))
    return { ...h, _rank, _tier, _tcls, _bar }
  })
  const { rows } = __hitSorter.apply(enriched)
  tbody.innerHTML = rows.map(h => {
    const sent = sentReviewIds.has(String(h.id))
    return `<tr>
      <td class="num">#${h._rank}</td>
      <td>${esc(h.camera)}</td>
      <td><span class="state-tag ${h._tcls}">${esc(h._tier)}</span></td>
      <td class="num">${h._bar}%</td>
      <td class="num">${esc((h.stamp || '').replace('T', ' '))}</td>
      <td><button type="button" class="ctrl-btn-sm" data-review-id="${esc(h.id)}" ${sent ? 'disabled' : ''}>${sent ? '已送达看板' : '送复核看板'}</button></td>
    </tr>`
  }).join('')
}

async function doSearch(text) {
  const q = String(text || '').trim()
  if (!q) return
  setStatus('语义检索中…', 'pending')
  try {
    const fd = new FormData()
    fd.append('mode', '09')
    fd.append('text', q)
    fd.append('top_k', '9')
    if (filterCam) fd.append('camera', filterCam)
    const data = await (await postForm('/search', fd)).json()
    lastHits = data.hits || []
    __hitSorter.resetPage()
    __setKpi('kpi-ms', `${Math.round(data.ms || 0)} ms`)
    __setKpi('kpi-hits', `Top ${lastHits.length}`)
    $('export-zip-btn').disabled = lastHits.length === 0
    const parsed = data.parsed || q
    $('stage-desc').textContent = parsed
    $('parsed-strip').innerHTML = parsed.split('·').map(p => p.trim()).filter(Boolean).map(p => `<span class="parsed-tag">${esc(p)}</span>`).join('')
    setStatus(`命中 Top ${lastHits.length} · ${Math.round(data.ms || 0)} ms`, 'ok')

    const tierCls = { high: 'resolved', medium: 'confirmed', low: 'pending' }
    $('match-grid').innerHTML = lastHits.map((h, i) => {
      const rank = h.rank || (i + 1)
      const tier = h.tier || (rank <= 2 ? '高度匹配' : (rank <= 5 ? '较匹配' : '相关候选'))
      const tcls = tierCls[h.tierKey] || 'confirmed'
      const bar = h.barPct || Math.max(40, 96 - i * 6)
      const sent = sentReviewIds.has(String(h.id))
      return `
        <div class="match-card">
          <img class="match-thumb" src="/image/${esc(h.id)}" alt="第 ${rank} 名 · ${esc(h.camera)}">
          <div class="match-meta">
            <div class="match-row">
              <b>#${rank} · ${esc(h.camera)}</b>
              <span class="state-tag ${tcls}">${esc(tier)}</span>
            </div>
            <progress class="sim-progress" max="100" value="${bar}"></progress>
            <div class="match-row">
              <span class="sub-meta num">${esc((h.stamp || '').replace('T', ' '))}</span>
              <button type="button" class="ctrl-btn-sm" data-review-id="${esc(h.id)}" ${sent ? 'disabled' : ''}>${sent ? '已送达看板' : '送复核看板'}</button>
            </div>
          </div>
        </div>`
    }).join('') || '<p class="card-desc">未检索到匹配候选</p>'
    renderHitTable()
  } catch (e) {
    lastHits = []
    renderHitTable()
    __setKpi('kpi-hits', '已拦截')
    $('export-zip-btn').disabled = true
    $('parsed-strip').innerHTML = ''
    $('stage-desc').textContent = '已触发合规红线拦截，候选画面已清空'
    $('match-grid').innerHTML = `<div class="compliance-block-card" role="alert"><strong>合规红线硬拦截：本系统严禁人脸识别、身份核验与生物特征检索</strong><p>${esc(e.message || '仅支持描述衣物、随身物件与场景外观特征。')}</p></div>`
    setStatus(e.message, 'danger')
  }
}

$('search-form').onsubmit = ev => {
  ev.preventDefault()
  if (activeTab === 'live') pollLiveMatch()
  else doSearch($('query-text').value)
}

async function handleSendReviewClick(ev) {
  const b = ev.target.closest('[data-review-id]'); if (!b || b.disabled) return
  b.disabled = true
  try {
    const fd = new FormData(); fd.append('id', b.dataset.reviewId); fd.append('mode', '09')
    await postForm('/review', fd)
    sentCount += 1
    sentReviewIds.add(String(b.dataset.reviewId))
    __setKpi('kpi-sent', `${sentCount} 条`)
    document.querySelectorAll(`[data-review-id="${CSS.escape(b.dataset.reviewId)}"]`).forEach(el => {
      el.disabled = true
      el.textContent = '已送达看板'
    })
  } catch (e) {
    b.textContent = '重试送审'
    b.disabled = false
    setStatus(e.message, 'pending')
  }
}
$('match-grid').onclick = handleSendReviewClick
if ($('hit-tbody')) $('hit-tbody').onclick = handleSendReviewClick

$('export-zip-btn').onclick = async () => {
  if (!lastHits.length) return
  try {
    const fd = new FormData()
    lastHits.slice(0, 20).forEach(h => fd.append('id', h.id))
    const resp = await postForm('/export', fd)
    const blob = await resp.blob()
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = 'search-candidates.zip'; a.click()
  } catch (e) { setStatus(e.message, 'danger') }
}

$('ingest-input').onchange = async e => {
  const f = e.target.files?.[0]; if (!f) return
  setStatus('入库提取中…', 'pending')
  try {
    const fd = new FormData()
    fd.append('file', f); fd.append('site', filterCam || 'C3')
    fd.append('stamp', new Date().toISOString().slice(0, 19))
    fd.append('approved', 'yes')
    const r = await (await postForm('/auto', fd)).json()
    if (r.cameraHealth) updateHealthBanner(r.cameraHealth, f, filterCam || 'C3')
    setStatus(`已入库 ${(r.ids || []).length} 个目标`, 'ok')
    await refreshCount()
  } catch (err) { setStatus(err.message, 'danger') }
  e.target.value = ''
}

$('lib-load-demo').onclick = async () => {
  const fd = new FormData(); fd.append('library', 'demo')
  await postForm('/library', fd).catch(() => {})
  await refreshCount()
  setStatus('已载入 240 张公开街景', 'ok')
}
$('lib-clear-btn').onclick = async () => {
  const fd = new FormData(); fd.append('library', 'empty')
  await postForm('/library', fd).catch(() => {})
  lastHits = []; renderHitTable(); $('match-grid').innerHTML = '<p class="card-desc">图库已清空</p>'; __setKpi('kpi-hits', '0 条')
  $('lib-health-summary').hidden = true
  $('lib-health-grid').innerHTML = ''
  await refreshCount()
  setStatus('图库已清空', 'ok')
}

/* 真实「图库画质体检」：调用 camera_health.py 扫描全库抓拍 */
$('lib-health-scan-btn').onclick = async () => {
  const btn = $('lib-health-scan-btn')
  btn.disabled = true
  btn.textContent = '全库体检扫描中…'
  setStatus('正在逐张扫描图库画质…', 'pending')
  try {
    const r = await (await postForm('/api/library/health-scan', new FormData())).json()
    const sum = r.summary || { total: 0, healthy: 0, abnormal: 0, byIssue: {}, ms: 0 }
    const issueNames = { dark: '过暗', blur: '模糊', occlusion: '遮挡', raindrop: '雨滴水渍', overexposed: '过曝' }
    const breakdown = Object.entries(sum.byIssue || {}).map(([k, v]) => `${issueNames[k] || k} ${v} 张`).join(' · ') || '全库画质良好'
    $('lib-health-summary').hidden = false
    $('lib-health-summary').innerHTML = `
      <div class="health-sum-row">
        <b>体检完成（${sum.total} 张 · ${sum.ms} ms）</b>
        <span class="state-tag resolved num">正常 ${sum.healthy} 张</span>
        <span class="state-tag ${sum.abnormal ? 'pending' : 'confirmed'} num">异常 ${sum.abnormal} 张</span>
        <span class="sub-meta">${esc(breakdown)}</span>
      </div>`
    $('lib-health-grid').innerHTML = (r.items || []).map(it => `
      <div class="match-card">
        <img class="match-thumb" src="/image/${esc(it.id)}" alt="${esc(it.camera)} ${esc(it.label)}">
        <div class="match-meta">
          <div class="match-row">
            <b>${esc(it.camera)}</b>
            <span class="state-tag ${it.severity === 'danger' ? 'pending' : 'confirmed'}">${esc(it.label)}</span>
          </div>
          <div class="match-row">
            <span class="sub-meta num">清晰度 ${it.metrics.sharpness_lap} · 亮度 ${it.metrics.brightness}</span>
            <button type="button" class="ctrl-btn-sm" data-scan-report-id="${esc(it.id)}" data-scan-cam="${esc(it.camera)}">上报统一预警复核台</button>
          </div>
        </div>
      </div>`).join('') || '<p class="card-desc" style="margin-top:10px">当前图库未发现偏暗、模糊或遮挡异常抓拍。</p>'
    setStatus(`图库画质体检完成：异常 ${sum.abnormal} / ${sum.total} 张`, 'ok')
  } catch (e) {
    setStatus(e.message, 'danger')
  } finally {
    btn.disabled = false
    btn.textContent = '图库画质体检 →'
  }
}

$('lib-health-grid').onclick = async ev => {
  const b = ev.target.closest('[data-scan-report-id]')
  if (!b) return
  b.disabled = true
  try {
    const resp = await fetch(`/image/${encodeURIComponent(b.dataset.scanReportId)}`)
    const blob = await resp.blob()
    const fd = new FormData()
    fd.append('file', blob, 'lib-issue.jpg')
    fd.append('camera', b.dataset.scanCam || 'C3')
    const r = await (await postForm('/api/report-camera-health', fd)).json()
    b.textContent = r.forwarded ? '已上报' : '已记录'
  } catch {
    b.disabled = false
  }
}

/* 独立「实时画面」：实时语义匹配 + 镜头画质预警 */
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
  const w = Math.min(640, v.videoWidth)
  const h = Math.max(200, Math.round(v.videoHeight * (w / v.videoWidth)))
  const cv = document.createElement('canvas')
  cv.width = w; cv.height = h
  cv.getContext('2d').drawImage(v, 0, 0, w, h)
  return await new Promise(resolve => cv.toBlob(resolve, 'image/jpeg', 0.88))
}

function applyLiveMatchResult(r, blob) {
  const stage = $('live-stage')
  const vChip = $('live-match-chip')
  const hChip = $('live-health-chip')
  const hTxt = $('live-health-text')
  const repBtn = $('live-report-health-btn')
  const cam = $('live-cam-select').value || 'C1'
  const q = r.query || $('query-text').value.trim() || '未输入描述'

  stage.classList.toggle('live-matched', Boolean(r.matched))
  vChip.className = 'verdict-chip ' + (r.matched ? 'ok' : '')
  vChip.textContent = r.matched
    ? `实时命中 · ${r.tier}（图库排位 #${r.rankInLibrary}/${r.totalLibrary} · ${r.ms}ms）`
    : `持续检索「${q}」· ${r.tier}（#${r.rankInLibrary || '--'}/${r.totalLibrary || 0}）`

  const ch = r.cameraHealth
  const bad = ch && !ch.healthy
  const tone = !bad ? 'ok' : (ch.severity === 'danger' ? 'danger' : 'warn')
  hChip.className = 'health-chip ' + (bad ? tone : '')
  hChip.querySelector('.dot').className = 'dot ' + (tone === 'warn' ? 'pending' : tone)
  hTxt.textContent = bad ? `镜头异常 · ${ch.label}（${ch.action}）` : '实时镜头监测中 · 画面正常'
  const m = ch?.metrics || {}
  $('live-metrics-text').textContent = `匹配词：${q} · 清晰度 ${m.sharpness_lap ?? '--'} · 雨滴 ${m.raindrop_blobs ?? 0} · 遮挡 ${m.occlusion_pct ?? 0}% · ${r.ms ?? '--'}ms`
  repBtn.hidden = !bad
  updateHealthBanner(ch, blob, cam)
}

async function pollLiveMatch() {
  if (activeTab !== 'live' || liveBusy) return
  const blob = await captureLiveBlob()
  if (!blob) return
  liveBusy = true
  try {
    const fd = new FormData()
    fd.append('file', blob, 'live.jpg')
    fd.append('text', $('query-text').value.trim() || '街区道路与行人')
    fd.append('camera', $('live-cam-select').value || 'C1')
    const r = await (await postForm('/api/live-match', fd)).json()
    applyLiveMatchResult(r, blob)
  } catch (e) {
    setStatus(e.message, 'pending')
  } finally {
    liveBusy = false
  }
}

function startLiveLoop() {
  stopLiveLoop()
  setTimeout(pollLiveMatch, 450)
  liveTimer = setInterval(() => { if (!document.hidden && activeTab === 'live') pollLiveMatch() }, 2200)
}
function stopLiveLoop() {
  if (liveTimer) { clearInterval(liveTimer); liveTimer = null }
}

$('live-source-switch').onclick = ev => {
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
  setTimeout(pollLiveMatch, 450)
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
    setTimeout(pollLiveMatch, 500)
  } catch {
    setStatus('无法访问本机摄像头，请检查浏览器权限', 'danger')
  }
}

$('rtsp-pull-btn').onclick = async () => {
  const url = $('rtsp-url-input').value.trim()
  if (!url) return
  setStatus('正在拉取 RTSP 流帧…', 'pending')
  try {
    const res = await fetch('/api/rtsp/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Desk': '1' },
      body: JSON.stringify({ url }),
    })
    const r = await res.json()
    if (!res.ok) throw new Error(r.error || 'RTSP 拉流失败')
    stopWebcam()
    rtspMode = true
    $('live-video').hidden = true
    const img = $('stream-img')
    img.src = 'data:image/jpeg;base64,' + r.jpegBase64
    img.hidden = false
    await pollLiveMatch()
    setStatus('RTSP 实时帧拉取成功', 'ok')
  } catch (e) { setStatus(e.message, 'danger') }
}

$('live-match-now-btn').onclick = () => pollLiveMatch()

$('live-clock-text').textContent = fmtFullClock()
setInterval(() => { $('live-clock-text').textContent = fmtFullClock() }, 1000)
refreshCount().then(() => {
  $('query-text').value = '穿红衣服的行人'
  doSearch('穿红衣服的行人')
})
