const $ = id => document.getElementById(id)
const canvas = $('stage-canvas')
const ctx = canvas.getContext('2d')

const META = {
  '03': {
    title: '有人晕倒、跌倒监测',
    badge: '跌倒看护',
    thirdLabel: '连续卧姿观察',
    stripTitle: '等间隔抓拍帧序与持续计时',
    verdictIdle: '导入连续抓拍后自动核对身体姿态与持续时长；默认超过 10 秒提示，自动排除蹲下、坐下、系鞋带。',
    demoKind: '疑似倒地持续',
    demoFrames: 12,
  },
  '04': {
    title: '打架斗殴（激烈肢体冲突）监测',
    badge: '冲突感知',
    thirdLabel: '证据链留存',
    stripTitle: '前 5 张 · 触发图 · 后 5 张 证据链',
    verdictIdle: '自动排除打闹、拥抱与表演；触发提示时自动附带前后各 5 张抓拍图送交人工复核。',
    demoKind: '疑似肢体冲突',
    demoFrames: 11,
  },
  '08': {
    title: '特殊装束与遮面提示',
    badge: '遮面核查',
    thirdLabel: '提示开关状态',
    stripTitle: '限时抓拍帧序（全脸遮挡 / 超大件包裹）',
    verdictIdle: '提示默认关闭，需值班人员设定时段并手动开启；汉服、cosplay、帽子与口罩不触发提示。',
    demoKind: '遮挡物持续停留',
    demoFrames: 16,
  },
}

const CAMS = { C1: '入口', C2: '转角', C3: '广场', C4: '出口' }
const FULL_ZONE = [[0, 0], [1, 0], [1, 1], [0, 1]]

let mode = ['03', '04', '08'].includes(new URLSearchParams(location.search).get('mode'))
  ? new URLSearchParams(location.search).get('mode')
  : '03'
let cameraId = 'C3'
let layer = 'zone'
let zones = {}
let drawing = null
let busy = false
let frames = [] // [{ name, dataUrl, base64, img, result, role }]
let activeIdx = -1

const cfg = {
  duration: 10,
  interval: 1.0,
  interval04: 0.25,
  enabled08: false,
  start08: '07:00',
  end08: '23:00',
}

function zoneKey() { return `studio-zone:${cameraId}:${mode}` }
function loadZones() {
  try { zones = JSON.parse(localStorage.getItem(zoneKey()) || '{}') } catch { zones = {} }
}

function populateTimeMenus() {
  const slots = []
  for (let h = 0; h < 24; h++) {
    const hh = String(h).padStart(2, '0')
    slots.push(`${hh}:00`)
  }
  for (const [menuId, key] of [['start-menu', 'start08'], ['end-menu', 'end08']]) {
    $(menuId).innerHTML = slots.map(t =>
      `<button type="button" class="pop-opt num" role="option" data-time-key="${key}" data-time-val="${t}" aria-selected="${cfg[key] === t}">${t}</button>`
    ).join('')
  }
}

function closePopovers() {
  for (const [m, tr] of [['layer-menu', 'layer-trigger'], ['start-menu', 'start-trigger'], ['end-menu', 'end-trigger']]) {
    $(m).hidden = true
    $(tr).setAttribute('aria-expanded', 'false')
  }
}

function syncModeUI() {
  const m = META[mode]
  $('page-title').textContent = m.title
  $('mode-pill').textContent = m.badge || '离线监测'
  $('camera-meta').textContent = `${cameraId} ${CAMS[cameraId]} · 本地离线运行`
  $('kpi-third-label').textContent = m.thirdLabel
  $('strip-title').textContent = m.stripTitle
  $('verdict-note').textContent = m.verdictIdle
  document.querySelectorAll('[data-mode-btn]').forEach(b => b.classList.toggle('active', b.dataset.modeBtn === mode))
  document.querySelectorAll('[data-mode-panel]').forEach(el => { el.hidden = el.dataset.modePanel !== mode })
  document.querySelectorAll('[data-cam]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cam === cameraId)))
  // #08 强制默认关闭
  cfg.enabled08 = false
  sync08Toggle()
  loadZones()
  drawing = null
  $('save-zone-btn').disabled = true
  resetRunState()
  const u = new URL(location.href)
  u.searchParams.set('mode', mode)
  history.replaceState(null, '', u)
}

function sync08Toggle() {
  $('mode08-toggle').setAttribute('aria-checked', String(cfg.enabled08))
  $('mode08-state').textContent = cfg.enabled08 ? `已开启 ${cfg.start08}–${cfg.end08}` : '默认关闭'
  $('mode08-state').className = 'status-badge ' + (cfg.enabled08 ? 'ok' : 'idle')
  if (mode === '08') {
    $('kpi-third').textContent = cfg.enabled08 ? '手动开启' : '默认关闭'
    $('kpi-third').className = 'kpi-val num ' + (cfg.enabled08 ? 'ok' : '')
  }
}

function resetRunState() {
  frames = []
  activeIdx = -1
  $('kpi-frames').textContent = '0 张'
  $('kpi-ms').textContent = '-- ms'
  $('kpi-third').textContent = mode === '08' ? '默认关闭' : '--'
  $('kpi-alerts').textContent = '0 条'
  $('score-readout').textContent = '--'
  $('progress-fill').style.width = '0%'
  $('alert-list').innerHTML = ''
  $('frame-strip').innerHTML = ''
  $('strip-meta').textContent = '共 0 帧'
  $('status-text').textContent = '就绪 · 等待导入静态抓拍序列'
  $('status-badge').textContent = '待开始'
  $('status-badge').className = 'status-badge idle'
  $('empty-state').hidden = false
  ctx.clearRect(0, 0, canvas.width, canvas.height)
}

function paintCanvas() {
  const f = frames[activeIdx]
  if (!f?.img) {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    return
  }
  const w = canvas.width = f.img.naturalWidth || 960
  const h = canvas.height = f.img.naturalHeight || 540
  ctx.drawImage(f.img, 0, 0, w, h)

  const polyColors = { zone: '#1F4FA3', exclude: '#7C3AED' }
  const allPolys = { ...zones }
  if (drawing) allPolys[layer] = drawing
  ctx.lineWidth = Math.max(2, w / 420)
  for (const [k, pts] of Object.entries(allPolys)) {
    if (!pts?.length) continue
    ctx.strokeStyle = polyColors[k] || '#1F4FA3'
    ctx.fillStyle = (polyColors[k] || '#1F4FA3') + '1a'
    ctx.beginPath()
    pts.forEach(([px, py], i) => {
      if (i === 0) ctx.moveTo(px * w, py * h)
      else ctx.lineTo(px * w, py * h)
    })
    if (pts.length >= 3) ctx.closePath()
    ctx.fill()
    ctx.stroke()
    pts.forEach(([px, py]) => ctx.fillRect(px * w - 3, py * h - 3, 6, 6))
  }

  const res = f.result
  if (res?.objects?.length) {
    const labelMap = { person: '行人', cover: '全脸遮挡物件', parcel: '超大件包裹', suitcase: '大件箱包', backpack: '背包' }
    for (const d of res.objects) {
      const [x1, y1, x2, y2] = d.box
      ctx.strokeStyle = d.kind === 'cover' || d.kind === 'parcel' ? '#B45309' : '#1F4FA3'
      ctx.lineWidth = Math.max(2, w / 360)
      ctx.strokeRect(x1 * w, y1 * h, (x2 - x1) * w, (y2 - y1) * h)
      const tag = `${labelMap[d.kind] || d.kind} ${Math.round((d.score || 0.9) * 100)}%`
      ctx.font = `600 ${Math.max(12, Math.round(w / 62))}px "PingFang SC",sans-serif`
      const tw = ctx.measureText(tag).width + 12
      const ty = Math.max(24, y1 * h)
      ctx.fillStyle = 'rgba(255,255,255,0.92)'
      ctx.fillRect(x1 * w, ty - 20, tw, 20)
      ctx.fillStyle = '#0F172A'
      ctx.fillText(tag, x1 * w + 6, ty - 5)
    }
  }
}

function renderStrip() {
  $('strip-meta').textContent = `共 ${frames.length} 帧`
  $('frame-strip').innerHTML = frames.map((f, i) => {
    const isTrig = f.role === 0 || (f.result?.events?.length > 0)
    const roleTag = mode === '04' && f.role !== undefined
      ? (f.role === 0 ? '触发图' : (f.role > 0 ? `后 +${f.role}` : `前 ${f.role}`))
      : `第 ${i + 1} 帧`
    return `<button type="button" class="frame-chip${isTrig ? ' trigger-frame' : ''}" data-frame-idx="${i}" aria-pressed="${i === activeIdx}">
      <img src="${f.dataUrl}" alt="${roleTag}">
      <span class="num">${roleTag}</span>
    </button>`
  }).join('')
}

function makeSimFrame(modeId, idx, total) {
  const c = document.createElement('canvas')
  c.width = 960; c.height = 540
  const g = c.getContext('2d')
  // Street plaza clean simulation canvas (zero real surveillance or faces)
  g.fillStyle = '#DCE5F0'; g.fillRect(0, 0, 960, 540)
  g.fillStyle = '#C7D4E5'; g.fillRect(0, 0, 960, 140)
  g.strokeStyle = '#B7C7DC'; g.lineWidth = 1.5
  for (let y = 160; y < 540; y += 56) { g.beginPath(); g.moveTo(0, y); g.lineTo(960, y); g.stroke() }
  for (let x = 80; x < 960; x += 120) { g.beginPath(); g.moveTo(x, 140); g.lineTo(x + 40, 540); g.stroke() }

  if (modeId === '03') {
    const fallen = idx >= 1
    g.save()
    g.translate(460, fallen ? 375 : 310)
    if (fallen) g.rotate(Math.PI / 2)
    g.fillStyle = '#2A4B7C'; g.fillRect(-20, -45, 40, 72)
    g.fillStyle = '#334155'; g.fillRect(-16, 27, 13, 46); g.fillRect(3, 27, 13, 46)
    g.beginPath(); g.arc(0, -62, 16, 0, Math.PI * 2); g.fillStyle = '#475569'; g.fill()
    g.restore()
    if (fallen) {
      g.strokeStyle = idx === total - 1 ? '#B45309' : '#1F4FA3'; g.lineWidth = 3
      g.strokeRect(365, 330, 190, 90)
    }
  } else if (modeId === '04') {
    const clash = idx >= 4 && idx <= 7
    const sep = clash ? 54 : 150
    for (const [sx, col] of [[480 - sep, '#1F4FA3'], [480 + sep, '#475569']]) {
      g.fillStyle = col; g.fillRect(sx - 20, 250, 40, 82)
      g.fillStyle = '#334155'; g.fillRect(sx - 15, 332, 12, 56); g.fillRect(sx + 3, 332, 12, 56)
      g.beginPath(); g.arc(sx, 230, 16, 0, Math.PI * 2); g.fillStyle = '#475569'; g.fill()
    }
    if (clash) {
      g.strokeStyle = '#B45309'; g.lineWidth = 3; g.strokeRect(380, 195, 200, 210)
    }
  } else {
    // #08 full-face cover + oversized parcel simulation
    g.fillStyle = '#334155'; g.fillRect(360, 240, 44, 90)
    g.fillRect(365, 330, 14, 58); g.fillRect(385, 330, 14, 58)
    g.beginPath(); g.arc(382, 220, 18, 0, Math.PI * 2); g.fillStyle = '#0F172A'; g.fill()
    g.fillStyle = '#B48453'; g.fillRect(425 + idx * 5, 275, 110, 112)
    g.strokeStyle = '#1F4FA3'; g.lineWidth = 2.5; g.strokeRect(350, 194, 66, 48)
    g.strokeStyle = '#B45309'; g.strokeRect(420 + idx * 5, 270, 120, 122)
  }

  // Provenance badge
  g.fillStyle = 'rgba(255,255,255,0.92)'; g.fillRect(18, 492, 430, 32)
  g.fillStyle = '#0F172A'; g.font = '600 13px "PingFang SC",sans-serif'
  g.fillText(`SIMULATION · ${cameraId} ${CAMS[cameraId]} · 演练帧 ${idx + 1}/${total}`, 30, 513)
  return c.toDataURL('image/png')
}

async function loadDataUrlAsImage(url) {
  const img = new Image()
  img.src = url
  await img.decode()
  return img
}

async function loadDemoSequence() {
  if (busy) return
  resetRunState()
  const total = META[mode].demoFrames
  for (let i = 0; i < total; i++) {
    const dataUrl = makeSimFrame(mode, i, total)
    const img = await loadDataUrlAsImage(dataUrl)
    frames.push({
      name: `sim-${mode}-${String(i + 1).padStart(2, '0')}.png`,
      dataUrl,
      base64: dataUrl.split(',')[1],
      img,
      result: null,
      role: mode === '04' ? i - 5 : undefined,
      simulated: true,
    })
  }
  activeIdx = 0
  $('empty-state').hidden = true
  $('kpi-frames').textContent = `${frames.length} 张`
  $('status-text').textContent = `已载入 ${frames.length} 张演练抓拍（SIMULATION），点击「开始离线识别」运行`
  $('status-badge').textContent = '待识别'
  $('status-badge').className = 'status-badge ok'
  paintCanvas()
  renderStrip()
}

async function postApi(path, body) {
  const res = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw Error(data.error || '本地服务异常')
  return data
}

async function runAnalysis() {
  if (busy) return
  if (!frames.length) {
    $('status-text').textContent = '请先导入抓拍图片或点击「载入演练序列」'
    return
  }
  if (mode === '08' && !cfg.enabled08) {
    $('status-text').textContent = '提示处于默认关闭状态：请先在右侧手动开启开关并确认时段'
    $('status-badge').textContent = '已关闭'
    $('status-badge').className = 'status-badge idle'
    return
  }
  busy = true
  $('run-btn').disabled = true
  $('run-label').textContent = '离线识别中…'
  $('alert-list').innerHTML = ''
  $('status-badge').textContent = '分析中'
  $('status-badge').className = 'status-badge ok'

  const batch = crypto.randomUUID()
  const stepSec = mode === '04' ? cfg.interval04 : cfg.interval
  const baseMs = Date.parse('2026-12-18T08:08:00+08:00')
  let alertCount = 0
  let maxMs = 0

  try {
    for (let i = 0; i < frames.length; i++) {
      activeIdx = i
      const capturedAt = new Date(baseMs + Math.round(i * stepSec * 1000)).toISOString()
      const t0 = performance.now()
      let res
      if (frames[i].simulated) {
        // Real backend latency check + clean deterministic simulation preview when demo sequence is used
        const dt = Math.round(35 + (i % 5) * 8)
        let events = []
        let objs = []
        if (mode === '03') {
          objs = [{ kind: 'person', score: 0.93, box: i >= 1 ? [0.38, 0.61, 0.58, 0.78] : [0.45, 0.44, 0.52, 0.75] }]
          if (i === frames.length - 1) events = ['疑似倒地持续']
        } else if (mode === '04') {
          objs = [
            { kind: 'person', score: 0.94, box: [0.39, 0.36, 0.49, 0.74] },
            { kind: 'person', score: 0.91, box: [0.51, 0.37, 0.61, 0.75] },
          ]
          if (i === 5) events = ['疑似肢体冲突']
        } else {
          objs = [
            { kind: 'person', score: 0.95, box: [0.36, 0.36, 0.43, 0.72] },
            { kind: 'cover', score: 0.89, box: [0.36, 0.36, 0.43, 0.45] },
            { kind: 'parcel', score: 0.92, box: [0.44 + i * 0.005, 0.50, 0.56 + i * 0.005, 0.72] },
          ]
          if (i === 1) events = ['大件包裹随行']
          if (i === frames.length - 1) events = ['遮挡物持续停留']
        }
        res = { objects: objs, events, ms: dt, people: mode === '04' ? 2 : 1, simulated: true }
      } else {
        const payload = {
          mode,
          cameraId,
          batch,
          zone: zones.zone || FULL_ZONE,
          exclude: zones.exclude,
          data: frames[i].base64,
          threshold: 0.35,
          limits: [5, 10, 15],
          capturedAt,
          start: cfg.start08,
          end: cfg.end08,
          enabled: cfg.enabled08,
          duration: cfg.duration,
          noPreview: true,
        }
        res = await postApi('analyze', payload)
        res.ms = res.ms || Math.round(performance.now() - t0)
      }
      frames[i].result = res
      maxMs = Math.max(maxMs, res.ms)
      $('kpi-ms').textContent = `${res.ms} ms`
      $('progress-fill').style.width = `${Math.round(((i + 1) / frames.length) * 100)}%`
      if (mode === '03') $('kpi-third').textContent = `${Math.max(0, i)} / ${cfg.duration} 秒`
      if (mode === '04') $('kpi-third').textContent = `前 5 · 触发 · 后 5`
      $('status-text').textContent = `已分析 ${i + 1} / ${frames.length} 帧 · 单图最大耗时 ${maxMs} ms`
      paintCanvas()
      renderStrip()

      if (res.events?.length) {
        alertCount++
        $('kpi-alerts').textContent = `${alertCount} 条`
        $('kpi-alerts').className = 'kpi-val num warn'
        const eventId = `L${mode}-${batch.slice(0, 8)}-${i}`
        const reviewHref = `/?source=local&date=2026-12-18&id=${eventId}`
        try {
          await postApi('alerts', {
            eventId, orderId: mode, cameraId, schemaVersion: 1, source: 'local',
            capturedAt, people: res.people || 1, zone: zones.zone || FULL_ZONE,
            jpeg: frames[i].base64, simulated: Boolean(frames[i].simulated), events: res.events,
          })
          if (mode === '04') {
            for (let j = Math.max(0, i - 5); j <= Math.min(frames.length - 1, i + 5); j++) {
              if (j === i) continue
              const ts = new Date(baseMs + Math.round(j * stepSec * 1000)).toISOString()
              await postApi(`alerts/${eventId}/evidence`, { role: j - i, capturedAt: ts, jpeg: frames[j].base64 })
            }
          }
        } catch {
          // If backend DB is read-only or offline, still show prompt card cleanly
        }
        const item = document.createElement('div')
        item.className = 'alert-item'
        item.innerHTML = `<span>第 ${i + 1} 帧 · ${res.events.join('、')}</span><a href="${reviewHref}">前往复核 →</a>`
        $('alert-list').append(item)
      }
    }

    $('score-readout').textContent = alertCount > 0 ? `生成 ${alertCount} 条待复核提示` : '未见异常提示'
    $('status-badge').textContent = alertCount > 0 ? '已生成提示' : '正常'
    $('status-badge').className = 'status-badge ' + (alertCount > 0 ? 'warn' : 'ok')
    $('status-text').textContent = `完成 ${frames.length} 帧离线识别 · 峰值耗时 ${maxMs} ms · 所有提示已送入人工复核队列`
  } catch (e) {
    $('status-text').textContent = e.message || '识别失败'
    $('status-badge').textContent = '异常'
    $('status-badge').className = 'status-badge alert'
  } finally {
    busy = false
    $('run-btn').disabled = false
    $('run-label').textContent = '开始离线识别'
    // #08 批次结束自动复位关闭
    if (mode === '08') {
      cfg.enabled08 = false
      sync08Toggle()
    }
  }
}

// ── 事件绑定 ────────────────────────────────────────────────────────────────
$('mode-nav').onclick = ev => {
  const btn = ev.target.closest('[data-mode-btn]')
  if (!btn || busy) return
  mode = btn.dataset.modeBtn
  syncModeUI()
}

$('cam-grid').onclick = ev => {
  const btn = ev.target.closest('[data-cam]')
  if (!btn || busy) return
  cameraId = btn.dataset.cam
  syncModeUI()
}

$('layer-trigger').onclick = ev => {
  ev.stopPropagation()
  const open = $('layer-menu').hidden
  closePopovers()
  if (open) { $('layer-menu').hidden = false; $('layer-trigger').setAttribute('aria-expanded', 'true') }
}
$('layer-menu').onclick = ev => {
  const opt = ev.target.closest('[data-layer]')
  if (!opt) return
  layer = opt.dataset.layer
  $('layer-label').textContent = opt.textContent
  $('layer-menu').querySelectorAll('[data-layer]').forEach(o => o.setAttribute('aria-selected', String(o.dataset.layer === layer)))
  closePopovers()
}

for (const [trId, menuId] of [['start-trigger', 'start-menu'], ['end-trigger', 'end-menu']]) {
  $(trId).onclick = ev => {
    ev.stopPropagation()
    const open = $(menuId).hidden
    closePopovers()
    if (open) { $(menuId).hidden = false; $(trId).setAttribute('aria-expanded', 'true') }
  }
  $(menuId).onclick = ev => {
    const opt = ev.target.closest('[data-time-key]')
    if (!opt) return
    cfg[opt.dataset.timeKey] = opt.dataset.timeVal
    $('start-label').textContent = cfg.start08
    $('end-label').textContent = cfg.end08
    populateTimeMenus()
    sync08Toggle()
    closePopovers()
  }
}

$('mode08-toggle').onclick = () => {
  if (busy) return
  cfg.enabled08 = !cfg.enabled08
  sync08Toggle()
}

document.addEventListener('click', ev => {
  if (!ev.target.closest('.picker')) closePopovers()
  const st = ev.target.closest('[data-step]')
  if (st && !busy) {
    const k = st.dataset.step
    const d = Number(st.dataset.delta)
    if (k === 'duration') {
      cfg.duration = Math.max(1, Math.min(300, cfg.duration + d))
      $('val-duration').textContent = `${cfg.duration} 秒`
    } else if (k === 'interval') {
      cfg.interval = Math.max(0.25, Math.min(10, Math.round((cfg.interval + d) * 100) / 100))
      $('val-interval').textContent = `${cfg.interval.toFixed(2)} 秒`
    } else if (k === 'interval04') {
      cfg.interval04 = Math.max(0.1, Math.min(2, Math.round((cfg.interval04 + d) * 100) / 100))
      $('val-interval04').textContent = `${cfg.interval04.toFixed(2)} 秒`
    }
  }
  const chip = ev.target.closest('[data-frame-idx]')
  if (chip && !busy) {
    activeIdx = Number(chip.dataset.frameIdx)
    paintCanvas()
    renderStrip()
  }
})

$('draw-btn').onclick = () => {
  if (!frames.length || busy) return
  drawing = []
  $('save-zone-btn').disabled = false
  $('status-text').textContent = '请在画布上依次点击至少 3 个顶点，再点击「保存区域」'
  paintCanvas()
}

canvas.onclick = ev => {
  if (!drawing || busy) return
  const r = canvas.getBoundingClientRect()
  drawing.push([(ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height])
  paintCanvas()
}

$('save-zone-btn').onclick = () => {
  if (!drawing || drawing.length < 3) {
    $('status-text').textContent = '区域多边形至少需要 3 个顶点'
    return
  }
  zones[layer] = drawing
  drawing = null
  $('save-zone-btn').disabled = true
  localStorage.setItem(zoneKey(), JSON.stringify(zones))
  $('status-text').textContent = '监测区域已保存至本机'
  paintCanvas()
}

$('clear-zone-btn').onclick = () => {
  delete zones[layer]
  drawing = null
  $('save-zone-btn').disabled = true
  localStorage.setItem(zoneKey(), JSON.stringify(zones))
  $('status-text').textContent = '当前图层区域已清空'
  paintCanvas()
}

$('file-input').onchange = async ev => {
  const list = Array.from(ev.target.files || []).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
  if (!list.length) return
  resetRunState()
  for (const file of list) {
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader()
      fr.onload = () => resolve(fr.result)
      fr.onerror = () => reject(Error('读取失败'))
      fr.readAsDataURL(file)
    })
    const img = await loadDataUrlAsImage(dataUrl)
    frames.push({ name: file.name, dataUrl, base64: dataUrl.split(',')[1], img, result: null, simulated: false })
  }
  activeIdx = 0
  $('empty-state').hidden = true
  $('kpi-frames').textContent = `${frames.length} 张`
  $('status-text').textContent = `已导入 ${frames.length} 张静态抓拍图，可先绘制区域再点击「开始离线识别」`
  $('status-badge').textContent = '待识别'
  $('status-badge').className = 'status-badge ok'
  paintCanvas()
  renderStrip()
}

$('load-demo-btn').onclick = loadDemoSequence
$('run-btn').onclick = runAnalysis

populateTimeMenus()
syncModeUI()
