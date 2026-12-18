const $ = id => document.getElementById(id)
const canvas = $('photo')
const ctx = canvas.getContext('2d')
const full = [[0, 0], [1, 0], [1, 1], [0, 1]]
const colors = { zone: '#DC2626', walk: '#0D9488', exclude: '#7C3AED' }
const types = {
  cover: '遮挡物', parcel: '大件包裹', blade: '长刀候选',
  person: '行人', bike: '非机动车', motor: '机动车',
  knife: '长条物', suitcase: '行李箱', umbrella: '雨伞', backpack: '背包'
}

const MODE_META = {
  '01': {
    title: '大客流风险识别与预警',
    short: '大客流',
    scope: '区域人数 · 密度热力图 · 四级预警 · 10分钟趋势',
    sample: '/scenes/s01.jpg',
    sampleName: '模拟街景 · 巴公房子入口客流',
    note: '按划定区域统计实时人数与进出流，支持蓝/黄/橙/红四级阈值实时调节，连续序列或视频自动输出未来 10 分钟趋势。',
    layers: [{ id: 'zone', label: '统计区' }],
    presets: { zone: [[0.08, 0.16], [0.92, 0.16], [0.94, 0.92], [0.06, 0.92]] },
  },
  '02': {
    title: '车流统计与机动车、非机动车穿行识别',
    short: '车辆穿行',
    scope: '三类目标 · 步行区/禁行区绘制 · 高速穿行提示',
    sample: '/scenes/s02.jpg',
    sampleName: '模拟街景 · 黎黄陂路车辆穿行',
    note: '识别机动车、非机动车、行人三类目标；已预置可编辑禁行区与步行区，可重新绘制并本地保存。',
    layers: [{ id: 'zone', label: '禁行区' }, { id: 'walk', label: '步行区' }],
    presets: {
      zone: [[0.22, 0.42], [0.78, 0.42], [0.84, 0.90], [0.16, 0.90]],
      walk: [[0.04, 0.25], [0.96, 0.25], [0.96, 0.96], [0.04, 0.96]],
    },
  },
  '03': {
    title: '有人晕倒、跌倒识别',
    short: '倒地识别',
    scope: '倒地持续计时（默认10秒） · 区分坐蹲系鞋带 · 完整告警',
    sample: '/scenes/s03.jpg',
    sampleName: '模拟街景 · 老街路面倒地场景',
    note: '识别倒地并持续超过设定时长后提示，排除坐下、蹲下、系鞋带、拍照下蹲等正常动作；告警附截图、时间与点位。',
    layers: [{ id: 'zone', label: '监测区' }],
    presets: {},
  },
  '04': {
    title: '打架斗殴（激烈肢体冲突）识别',
    short: '肢体冲突',
    scope: '多人激烈冲突 · 区分打闹拥抱表演 · 前后各5张证据链',
    sample: '/scenes/s04.jpg',
    sampleName: '模拟街景 · 街区肢体冲突场景',
    note: '识别两人或多人激烈肢体冲突，排除打闹、拥抱、跳舞、表演；连续序列或视频触发时自动附带前后各 5 张共 11 帧送人工复核。',
    layers: [{ id: 'zone', label: '监测区' }],
    presets: {},
  },
  '05': {
    title: '异常聚集识别',
    short: '异常聚集',
    scope: '短时突增 · 持续围聚 · 排队/表演白名单与静默时段',
    sample: '/scenes/s05.jpg',
    sampleName: '模拟街景 · 中心广场聚集场景',
    note: '同时识别人数突增与长时间围聚；支持绘制排队/表演白名单区与活动静默时段，输出人数变化曲线并定位峰值帧。',
    layers: [{ id: 'zone', label: '监测区' }, { id: 'exclude', label: '白名单区' }],
    presets: {},
  },
  '08': {
    title: '特殊装束与遮面提示',
    short: '遮面包裹',
    scope: '默认关闭 · 手动时段开启 · 全脸遮挡停留与超大包裹',
    sample: '/scenes/s08.jpg',
    sampleName: '模拟街景 · 街区遮面与大件包裹',
    note: '提示默认关闭，需值班员在指定时段手动开启；汉服、cosplay、帽子口罩及民族/宗教服饰不提示、不打标签。',
    layers: [{ id: 'zone', label: '监测区' }, { id: 'exclude', label: '白名单区' }],
    presets: {},
  },
}

const STANDALONE_REDIRECTS = {
  '06': { title: '管制刀具类物品识别已独立运行', desc: '请直接打开独立工作台演示（实时检测、长条物防误报与局部放大复核）。', url: 'http://127.0.0.1:3046/' },
  '07': { title: '人与物跨镜轨迹溯源已独立运行', desc: '请直接打开独立工作台进行多点位外观轨迹检索与平面图轨迹绘制。', url: 'http://127.0.0.1:3146/' },
  '09': { title: '一句话查抓拍图片已独立运行', desc: '请直接打开独立工作台输入中文描述检索抓拍图片并一键导出。', url: 'http://127.0.0.1:3146/' },
  '10': { title: '统一预警看板', desc: '点击下方按钮直接进入值班预警与人工复核看板。', url: '/?source=local' },
}

const CAMERAS = { C1: 'C1 入口', C2: 'C2 转角', C3: 'C3 广场', C4: 'C4 出口' }
const LEVELS = [
  { name: '蓝级', cls: 'lvl-blue', desc: '平稳通行' },
  { name: '黄级', cls: 'lvl-yellow', desc: '轻度聚集' },
  { name: '橙级', cls: 'lvl-orange', desc: '建议疏导' },
  { name: '红级', cls: 'lvl-red', desc: '高密预警' },
]

let mode = '01'
let cameraId = 'C1'
let activeLayer = 'zone'
let unitMode = 'pct' // 'pct' | 'abs'
let zones = {}
let photo = null
let result = null
let points = null
let busy = false
let files = [] // Array<{ name, size, type, blob, url? }>
let frameResults = []
let lastFrameData = null // { base64, capturedAt, simulated, payload }
let abortCtrl = null

const isChecked = id => $(id).getAttribute('aria-checked') === 'true'
const setChecked = (id, v) => $(id).setAttribute('aria-checked', v ? 'true' : 'false')
const zoneKey = () => `zone:${cameraId}:${mode}`

function nowBeijingStamp() {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).formatToParts(new Date())
  const g = t => parts.find(p => p.type === t)?.value || '00'
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`
}

function bounds() {
  const cap = Number($('capacity').value)
  const scale = unitMode === 'abs' ? 1 : cap / 100
  const arr = $('limits').value.split(/[,，]/).map(v => Number(v.trim()) * scale)
  if (!Number.isFinite(cap) || cap < 1) throw Error('区域容量须为正数')
  if (arr.length !== 3 || !arr.every(Number.isFinite) || !(arr[0] > 0 && arr[0] < arr[1] && arr[1] < arr[2])) {
    throw Error('请输入三个递增正数（如 50,75,90）')
  }
  return arr
}

/* 引擎健康状态（非阻塞轮询，不卡页面） */
async function pollEngineStatus(tries = 0) {
  try {
    const res = await fetch('/api/vision-status')
    if (!res.ok) return
    const st = await res.json()
    if (st.ready) {
      $('engine-dot').className = 'rule-dot ready'
      $('engine-state').textContent = '本地离线 · 识别就绪'
      return
    }
    if (st.warming) {
      $('engine-dot').className = 'rule-dot warming'
      $('engine-state').textContent = '本地模型预热中…'
      if (tries < 24) setTimeout(() => pollEngineStatus(tries + 1), 1500)
      return
    }
    if (st.error) {
      $('engine-dot').className = 'rule-dot warn'
      $('engine-state').textContent = '本地模型待就绪'
    }
  } catch { /* ignore */ }
}

/* 顶部模式与侧栏状态同步 */
function syncModeUI() {
  const meta = MODE_META[mode]
  $('mode-title').textContent = meta.title
  $('mode-scope').textContent = meta.scope
  if ($('compliance-note')) $('compliance-note').textContent = meta.note
  document.querySelectorAll('[data-mode-item]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.modeItem === mode)
    btn.setAttribute('aria-current', btn.dataset.modeItem === mode ? 'page' : 'false')
  })
  document.querySelectorAll('[data-mobile-mode]').forEach(btn => {
    btn.setAttribute('aria-pressed', btn.dataset.mobileMode === mode ? 'true' : 'false')
  })
  document.querySelectorAll('[data-mode]').forEach(el => {
    el.hidden = !el.dataset.mode.split(' ').includes(mode)
  })
  $('window').textContent = mode === '08' ? '开启时段（北京时间）' : '静默时段（北京时间）'
  $('preset-zone').hidden = !Object.keys(meta.presets || {}).length

  // 绘制图层分段按钮
  activeLayer = meta.layers[0].id
  $('layer-tabs').innerHTML = meta.layers.map(l =>
    `<button type="button" role="tab" data-layer="${l.id}" aria-selected="${l.id === activeLayer}">${l.label}</button>`
  ).join('')
}

function renderMobileStrip() {
  $('mobile-mode-strip').innerHTML = Object.entries(MODE_META).map(([k, m]) =>
    `<button type="button" data-mobile-mode="${k}" aria-pressed="${k === mode}">${m.short}</button>`
  ).join('')
}

function loadZones() {
  const saved = JSON.parse(localStorage.getItem(zoneKey()) || 'null')
  if (saved && Object.keys(saved).length) {
    zones = saved
  } else {
    const presets = MODE_META[mode].presets || {}
    zones = Object.keys(presets).length ? structuredClone(presets) : {}
  }
}

/* 关键防卡死绘制：主画布限宽 <= 960px，热力图离屏限宽 <= 320px（< 2ms） */
function paint() {
  if (!photo) return
  const scale = Math.min(1, 960 / Math.max(1, photo.naturalWidth))
  const w = Math.max(1, Math.round(photo.naturalWidth * scale))
  const h = Math.max(1, Math.round(photo.naturalHeight * scale))
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  ctx.clearRect(0, 0, w, h)
  ctx.drawImage(photo, 0, 0, w, h)

  if (result && (mode === '05' || (mode === '01' && isChecked('heat')))) {
    const hw = Math.min(320, w)
    const hh = Math.max(1, Math.round(h * (hw / w)))
    const heat = document.createElement('canvas')
    heat.width = hw
    heat.height = hh
    const pts = (result.objects || [])
      .filter(d => d.kind === 'person' && d.inside)
      .map(({ box: [x, y, r, b] }) => [(x + r) * hw / 2, b * hh, 1])

    if (result.density && Array.isArray(result.density)) {
      pts.length = 0
      let maxV = 0.001
      for (const row of result.density) {
        for (const v of row) if (v > maxV) maxV = v
      }
      result.density.forEach((row, gy) => row.forEach((v, gx) => {
        if (v > 0) pts.push([(gx + 0.5) * hw / row.length, (gy + 0.5) * hh / result.density.length, v / maxV])
      }))
      if (pts.length) simpleheat(heat).radius(Math.max(5, hw / 42), Math.max(8, hw / 30)).max(1).data(pts).draw(0.05)
    } else if (pts.length) {
      simpleheat(heat).radius(Math.max(10, hw * 0.045), Math.max(16, hw * 0.075)).max(2).data(pts).draw(0.35)
    }

    if (pts.length) {
      const hctx = heat.getContext('2d')
      const imgData = hctx.getImageData(0, 0, hw, hh)
      const buf = imgData.data
      for (let i = 3; i < buf.length; i += 4) {
        const a = buf[i]
        if (a > 42 && (a % 48) < 4) buf[i] = 230
      }
      hctx.putImageData(imgData, 0, 0)
      ctx.save()
      ctx.globalAlpha = 0.72
      ctx.drawImage(heat, 0, 0, w, h)
      ctx.restore()
    }
  }

  // 绘制保存的或当前编辑中的多边形区域
  ctx.lineWidth = 2
  const layers = { ...zones }
  if (points) layers[activeLayer] = points
  for (const [k, poly] of Object.entries(layers)) {
    if (!poly || !poly.length) continue
    const col = colors[k] || '#1F4FA3'
    ctx.strokeStyle = col
    ctx.fillStyle = col + '18'
    ctx.beginPath()
    poly.forEach(([x, y], idx) => {
      const px = x * w, py = y * h
      if (idx === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    })
    if (poly.length >= 3) ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = col
    for (const [x, y] of poly) ctx.fillRect(x * w - 3, y * h - 3, 6, 6)
  }

  // 绘制检测框与标签
  for (const d of result?.objects || []) {
    if (result.density && d.kind === 'person') continue
    const [x, y, r, b] = d.box
    const bx = x * w, by = y * h, bw = (r - x) * w, bh = (b - y) * h
    const boxCol = d.inside ? '#0D9488' : '#D97706'
    ctx.strokeStyle = boxCol
    ctx.lineWidth = 2
    ctx.strokeRect(bx, by, bw, bh)
    const tag = `${types[d.group || d.kind] || d.kind} ${Math.round(100 * d.score)}%`
    ctx.font = '600 11.5px -apple-system, "PingFang SC", sans-serif'
    const tw = ctx.measureText(tag).width + 10
    const ty = Math.max(2, by - 19)
    ctx.fillStyle = 'rgba(17,24,39,0.76)'
    ctx.fillRect(bx, ty, tw, 17)
    ctx.fillStyle = '#FFFFFF'
    ctx.fillText(tag, bx + 5, ty + 12.5)
    if (d.from && d.group) {
      const tx = (x + r) * w / 2, ty2 = b * h
      const ang = Math.atan2(ty2 - d.from[1] * h, tx - d.from[0] * w)
      ctx.strokeStyle = '#DC2626'
      ctx.beginPath()
      ctx.moveTo(d.from[0] * w, d.from[1] * h)
      ctx.lineTo(tx, ty2)
      for (const a of [ang - 0.5, ang + 0.5]) {
        ctx.moveTo(tx, ty2)
        ctx.lineTo(tx - 11 * Math.cos(a), ty2 - 11 * Math.sin(a))
      }
      ctx.stroke()
    }
  }

  // 倒地持续时间环
  if (result && result.seconds != null) {
    const dur = Math.max(1, Number($('duration').value) || 10)
    const radius = 26
    ctx.lineWidth = 5
    ctx.strokeStyle = 'rgba(255,255,255,0.8)'
    ctx.beginPath()
    ctx.arc(44, 44, radius, 0, Math.PI * 2)
    ctx.stroke()
    ctx.strokeStyle = '#D97706'
    ctx.beginPath()
    ctx.arc(44, 44, radius, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(1, result.seconds / dur))
    ctx.stroke()
  }
}

function renderKPIs(r) {
  let items = []
  if (mode === '01') {
    const lv = LEVELS[r?.level || 0]
    items = [
      { label: '区域人数', val: r ? `${r.people} 人` : '--', accent: 'primary' },
      { label: '四级预警', val: r ? `${lv.name} · ${lv.desc}` : '蓝级 · 待测', accent: r?.level >= 2 ? 'danger' : r?.level === 1 ? 'pending' : 'ok' },
      { label: '进出人次', val: r ? `进 ${r.flow?.person_in || 0} / 出 ${r.flow?.person_out || 0}` : '--', accent: '' },
      { label: '单图耗时', val: r?.ms != null ? `${r.ms} ms` : '≤ 1000 ms', accent: 'ok' },
    ]
  } else if (mode === '02') {
    const flow = r ? Object.entries(r.flow || {}).filter(([k]) => /^(car|bicycle|motorcycle|bus|truck)_in$/.test(k)).reduce((s, [, v]) => s + v, 0) : 0
    items = [
      { label: '机动车 / 非机动车', val: r ? `${r.motor || 0} / ${r.bike || 0}` : '--', accent: 'primary' },
      { label: '画面行人', val: r ? `${r.walk || 0} 人` : '--', accent: '' },
      { label: '禁行区车辆 / 驶入', val: r ? `${r.occupied || 0} / ${flow}` : '--', accent: r?.occupied ? 'pending' : 'ok' },
      { label: '单图耗时', val: r?.ms != null ? `${r.ms} ms` : '≤ 1000 ms', accent: 'ok' },
    ]
  } else if (mode === '03') {
    items = [
      { label: '监测人数 / 有效姿态', val: r ? `${r.people} / ${r.poses ?? 0}` : '--', accent: 'primary' },
      { label: '倒地持续', val: r?.seconds != null ? `${r.seconds} 秒` : '0 秒', accent: r?.events?.length ? 'danger' : 'ok' },
      { label: '提示阈值', val: `≥ ${$('duration').value || 10} 秒`, accent: '' },
      { label: '单图耗时', val: r?.ms != null ? `${r.ms} ms` : '≤ 1000 ms', accent: 'ok' },
    ]
  } else if (mode === '04') {
    items = [
      { label: '监测人数 / 有效姿态', val: r ? `${r.people} / ${r.poses ?? 0}` : '--', accent: 'primary' },
      { label: '冲突研判', val: r?.events?.length ? '疑似冲突' : r ? '未见冲突' : '待检测', accent: r?.events?.length ? 'danger' : 'ok' },
      { label: '证据帧窗口', val: `${files.length} 帧（满配 11 帧）`, accent: '' },
      { label: '单图耗时', val: r?.ms != null ? `${r.ms} ms` : '≤ 1000 ms', accent: 'ok' },
    ]
  } else if (mode === '05') {
    items = [
      { label: '区域人数 / 白名单外', val: r ? `${r.people} / ${r.effective ?? r.people}` : '--', accent: 'primary' },
      { label: '聚集研判', val: r?.events?.length ? r.events.join('·') : r?.quiet ? '静默屏蔽' : r ? '正常流动' : '待检测', accent: r?.events?.length ? 'pending' : 'ok' },
      { label: '白名单区', val: zones.exclude ? '已配置' : '未划定', accent: '' },
      { label: '单图耗时', val: r?.ms != null ? `${r.ms} ms` : '≤ 1000 ms', accent: 'ok' },
    ]
  } else if (mode === '08') {
    items = [
      { label: '提示开关', val: isChecked('enable') ? '已手动开启' : '默认关闭', accent: isChecked('enable') ? 'pending' : '' },
      { label: '区域人数', val: r ? `${r.people} 人` : '--', accent: 'primary' },
      { label: '研判提示', val: r?.events?.length ? r.events.join('·') : r ? '未触发提示' : '待检测', accent: r?.events?.length ? 'pending' : 'ok' },
      { label: '单图耗时', val: r?.ms != null ? `${r.ms} ms` : '≤ 1000 ms', accent: 'ok' },
    ]
  }

  $('v-kpis').innerHTML = items.map(it =>
    `<div class="v-kpi-cell"><span>${it.label}</span><b class="num ${it.accent}">${it.val}</b></div>`
  ).join('')
}

function renderResult() {
  paint()
  renderKPIs(result)
  const r = result
  if (!r) {
    $('result-badge').className = 'status-pill falseAlarm'
    $('result-badge').textContent = '待检测'
    $('send-board').disabled = true
    return
  }

  $('send-board').disabled = !lastFrameData
  if (r.events?.length) {
    $('result-badge').className = 'status-pill pending'
    $('result-badge').textContent = '已触发提示'
  } else {
    $('result-badge').className = 'status-pill resolved'
    $('result-badge').textContent = '未见异常'
  }

  const flow = Object.entries(r.flow || {}).filter(([k]) => /^(car|bicycle|motorcycle|bus|truck)_in$/.test(k)).reduce((s, [, v]) => s + v, 0)
  const lv = LEVELS[r.level || 0]
  $('values').textContent = mode === '02'
    ? `机动车 ${r.motor || 0} · 非机动车 ${r.bike || 0} · 行人 ${r.walk || 0} · 骑乘候选 ${r.riders || 0} · 禁行区车辆 ${r.occupied || 0} · 累计驶入 ${flow}`
    : mode === '01'
      ? `区域 ${r.people} 人 · ${lv.name}（${lv.desc}）· 进 ${r.flow?.person_in || 0} / 出 ${r.flow?.person_out || 0}`
      : `区域 ${r.people} 人${r.effective != null ? ` · 白名单外 ${r.effective} 人` : ''}${r.poses != null ? ` · 有效姿态 ${r.poses} 人` : ''}`

  $('hint').textContent = r.events?.length
    ? `提示：${r.events.join('、')}`
    : r.info || ''

  const zoom = $('focus')
  zoom.hidden = !r.focus
  if (r.focus && photo) {
    const [x, y, rx, b] = r.focus.box
    const nw = photo.naturalWidth, nh = photo.naturalHeight
    zoom.width = 420
    zoom.height = Math.min(260, Math.max(90, Math.round(420 * (b - y) * nh / Math.max(1, (rx - x) * nw))))
    zoom.getContext('2d').drawImage(photo, x * nw, y * nh, (rx - x) * nw, (b - y) * nh, 0, 0, zoom.width, zoom.height)
  }

  $('curve').replaceChildren()
  if (['01', '05'].includes(mode)) {
    const list = (r.curve || []).map(p => p[1])
    if (list.length > 1) {
      const max = Math.max(...list, 1)
      const pts = list.map((n, i) => `${(i * 300 / (list.length - 1)).toFixed(1)},${(66 - n * 56 / max).toFixed(1)}`).join(' ')
      const box = document.createElement('div')
      box.className = 'v-curve-box'
      box.innerHTML = `<svg viewBox="0 0 300 72"><polyline fill="none" stroke="#1F4FA3" stroke-width="2" points="${pts}"/></svg><div class="v-curve-meta num"><span>序列人数曲线</span><b>峰值 ${max} 人</b></div>`
      $('curve').append(box)
      if (mode === '05') {
        const peak = document.createElement('button')
        peak.type = 'button'
        peak.className = 'btn-ghost-sm'
        const idx = Math.max(0, (r.frameIndex || 0) - list.length + 1 + list.indexOf(max))
        peak.textContent = `定位峰值 · 第 ${idx + 1} 张`
        peak.onclick = () => $('timeline').children[idx]?.click()
        $('curve').append(peak)
      }
    }
    if (mode === '01' && r.forecast) {
      const p = document.createElement('div')
      p.className = 'v-forecast num'
      p.textContent = `未来 10 分钟（人）：${r.forecast.join(' → ')}`
      $('curve').append(p)
    }
  }
}

async function previewBlob(blob) {
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    photo = img
    $('empty').hidden = true
    paint()
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function loadBuiltInSample() {
  const meta = MODE_META[mode]
  $('img-meta').textContent = '载入示例图…'
  try {
    const res = await fetch(meta.sample)
    if (!res.ok) throw Error('示例图载入失败')
    const blob = await res.blob()
    files = [{ name: `${mode}-sample.jpg`, size: blob.size, type: 'image/jpeg', blob }]
    await previewBlob(blob)
    $('img-meta').textContent = `${meta.sampleName} · 1 张`
    $('message').textContent = '已载入合法模拟示例图，可直接点击「开始识别 →」或上传本地抓拍图'
  } catch (e) {
    $('empty').hidden = false
    $('img-meta').textContent = '等待选图'
    $('message').textContent = e.message
  }
}

function resetState(loadSample = false) {
  loadZones()
  points = null
  result = null
  lastFrameData = null
  frameResults = []
  $('focus').hidden = true
  $('save').disabled = true
  $('send-board').disabled = true
  if ($('export-vision-csv')) $('export-vision-csv').disabled = true
  setChecked('enable', false)
  $('timeline').replaceChildren()
  $('alerts').replaceChildren()
  $('curve').replaceChildren()
  $('elapsed').textContent = '待识别'
  $('values').textContent = '待上传'
  $('hint').textContent = ''
  $('message').textContent = ''
  syncModeUI()
  renderKPIs(null)
  if (loadSample) {
    loadBuiltInSample()
  } else {
    files = []
    photo = null
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    $('empty').hidden = false
    $('img-meta').textContent = '待上传素材'
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(Error('图片读取失败'))
    reader.readAsDataURL(blob)
  })
}

async function postJson(path, body, signal) {
  const res = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Error(data.error || '本地服务响应异常')
  return data
}

function setRunning(on) {
  busy = on
  $('run').disabled = on
  $('run').textContent = on ? '识别中…' : '开始识别 →'
  $('cancel-run').hidden = !on
  $('scan-bar').hidden = !on
  $('draw').disabled = on
  $('save').disabled = on || !points
}

async function submitCurrentToBoard(autoLabel = null) {
  if (!lastFrameData) return
  const { base64, capturedAt, simulated, payload, events, people, curve } = lastFrameData
  const eventId = `L${mode}-${Date.now().toString(36)}`
  const sendEvents = events?.length ? events : [autoLabel || MODE_META[mode].title.slice(3)]
  await postJson('alerts', {
    eventId, orderId: mode, cameraId, schemaVersion: 1, source: 'local',
    capturedAt, people: Number.isSafeInteger(people) ? people : 0,
    zone: payload.zone, jpeg: base64, simulated, events: sendEvents, curve
  })
  const dayStr = new Date(Date.parse(capturedAt) + 28800000).toISOString().slice(0, 10)
  const link = document.createElement('a')
  link.className = 'v-alert-link'
  link.href = `/?source=local&date=${dayStr}&id=${eventId}`
  link.textContent = `已送至复核看板（${eventId} · ${sendEvents.join('、')}）→`
  $('alerts').prepend(link)
  return eventId
}

/* 主检测流程（带 30s 超时 + 随时可取消 + 不锁导航） */
$('run').onclick = async () => {
  if (busy) return
  const rawStamp = $('stamp').value.trim().replace(' ', 'T')
  const parsedStart = rawStamp ? Date.parse(rawStamp + (/(?:Z|[+-]\d\d:\d\d)$/.test(rawStamp) ? '' : '+08:00')) : NaN
  const simulated = !Number.isFinite(parsedStart)
  const batch = crypto.randomUUID()
  const intervalVal = Number($('interval').value) || 1
  const thresholdVal = Number($('threshold').value)

  try {
    if (!files.length) throw Error('请先上传图片或载入示例图')
    if (points) throw Error('当前区域尚未保存，请先点击「保存区域」')
    if (!Number.isFinite(thresholdVal) || thresholdVal < 0.05 || thresholdVal > 0.95) throw Error('置信度须在 0.05 – 0.95 之间')
    const limits = mode === '01' ? bounds() : [5, 10, 15]
    if (mode === '02' && !zones.zone) throw Error('请先绘制或恢复默认禁行区')

    let from = $('start').value.trim()
    let to = $('end').value.trim()
    if (['05', '08'].includes(mode) && (from || to) && (!/^\d\d:\d\d$/.test(from) || !/^\d\d:\d\d$/.test(to) || from === to)) {
      throw Error('时段须填写不同的 HH:MM（如 09:00 至 18:00）')
    }
    if (mode === '08' && !isChecked('enable')) {
      throw Error('该项提示默认关闭：请先打开右侧「手动开启时段提示」开关后再检测')
    }
    if (mode === '08' && (!from || !to)) {
      from = '00:00'; to = '23:59'
      $('start').value = from; $('end').value = to
    }

    abortCtrl = new AbortController()
    setRunning(true)
    frameResults = []
    if ($('export-vision-csv')) $('export-vision-csv').disabled = true
    $('timeline').replaceChildren()
    $('alerts').replaceChildren()
    const startedAt = performance.now()
    const pending = []
    let opened = false
    const atIndex = i => new Date((simulated ? Math.round(performance.timeOrigin + startedAt) : parsedStart) + i * 1000 * intervalVal).toISOString()

    for (let i = 0; i < files.length; i++) {
      if (abortCtrl.signal.aborted) break
      if (isChecked('real') && i > 0) {
        const waitMs = Math.max(0, i * intervalVal * 1000 - (performance.now() - startedAt))
        if (waitMs > 0) await new Promise(r => setTimeout(r, waitMs))
      }
      const capturedAt = atIndex(i)
      if (mode === '08') {
        const clock = new Date(Date.parse(capturedAt) + 28800000).toISOString().slice(11, 16)
        const active = from < to ? (from <= clock && clock < to) : (clock >= from || clock < to)
        if (!isChecked('enable') || (opened && !active)) {
          $('message').textContent = `已关闭 · 已处理 ${i} 张，其余未分析`
          return
        }
        opened ||= active
      }

      const f = files[i]
      if (f.size > 12 * 1024 * 1024) throw Error('单张图片不可超过 12 MB')
      $('message').textContent = `正在本地识别 ${i + 1} / ${files.length}…`
      const base64 = await blobToBase64(f.blob)
      const payload = {
        mode, cameraId,
        dense: isChecked('dense'),
        noPreview: true,
        config: {
          span: Number($('span').value) || 30,
          delta: Number($('delta').value) || 5,
          ratio: Number($('ratio').value) || 50,
          stay: Number($('stay').value) || 120,
          minPeople: Number($('minPeople').value) || 6,
        },
        batch,
        zone: zones.zone || full,
        walk: zones.walk,
        exclude: zones.exclude,
        data: base64,
        threshold: thresholdVal,
        limits,
        capturedAt,
        start: from,
        end: to,
        electric: isChecked('electric'),
        enabled: isChecked('enable'),
        duration: Number($('duration').value) || 10,
      }

      const t0 = performance.now()
      const timer = setTimeout(() => abortCtrl?.abort(), 30000)
      try {
        result = await postJson('analyze', payload, abortCtrl.signal)
      } finally {
        clearTimeout(timer)
      }
      result.frameIndex = i
      frameResults.push({
        index: i + 1,
        file: f.name,
        timeLabel: f.timeLabel || `#${i + 1}`,
        capturedAt,
        people: result.people,
        motor: result.motor ?? '',
        bike: result.bike ?? '',
        level: result.level ?? '',
        events: (result.events || []).join('、'),
        ms: result.ms ?? '',
      })
      if ($('export-vision-csv')) $('export-vision-csv').disabled = false
      lastFrameData = {
        base64, capturedAt, simulated, payload,
        events: result.events || [], people: result.people, curve: result.curve
      }

      await previewBlob(f.blob)
      renderResult()
      $('elapsed').textContent = `${result.ms != null ? result.ms : Math.round(performance.now() - t0)} ms`

      for (const e of pending) {
        if (i - e.index <= 5) {
          await postJson(`alerts/${e.id}/evidence`, { role: i - e.index, capturedAt, jpeg: base64 })
        }
      }

      if (result.events?.length) {
        const eventId = `L${mode}-${batch.slice(0, 8)}-${i}`
        await postJson('alerts', {
          eventId, orderId: mode, cameraId, schemaVersion: 1, source: 'local',
          capturedAt, people: result.people, zone: payload.zone,
          jpeg: base64, simulated, events: result.events, curve: result.curve
        })
        const dayStr = new Date(Date.parse(capturedAt) + 28800000).toISOString().slice(0, 10)
        const a = document.createElement('a')
        a.className = 'v-alert-link'
        a.href = `/?source=local&date=${dayStr}&id=${eventId}`
        a.textContent = `第 ${i + 1} 帧 · ${result.events.join('、')} · 去复核看板 →`
        $('alerts').append(a)
        if (mode === '04') {
          pending.push({ id: eventId, index: i })
          for (let j = Math.max(0, i - 5); j < i; j++) {
            await postJson(`alerts/${eventId}/evidence`, {
              role: j - i, capturedAt: atIndex(j), jpeg: await blobToBase64(files[j].blob)
            })
          }
        }
      }

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'v-frame-btn num' + (result.events?.length ? ' alert-hit' : '')
      btn.textContent = `${f.timeLabel || ('#' + (i + 1))} · ${result.people}人${result.events?.length ? ' · 预警' : ''}`
      const savedRes = { ...result, jpeg: null }
      const savedBlob = f.blob
      btn.onclick = async () => {
        if (busy) return
        result = savedRes
        await previewBlob(savedBlob)
        renderResult()
      }
      $('timeline').append(btn)
    }

    $('message').textContent = `完成 ${files.length} 张本地离线识别 · 总耗时 ${Math.round(performance.now() - startedAt)} ms`
  } catch (e) {
    $('message').textContent = e.name === 'AbortError' ? '已取消本次识别' : (e.message || '识别失败')
  } finally {
    abortCtrl = null
    setRunning(false)
  }
}

$('cancel-run').onclick = () => abortCtrl?.abort()
$('send-board').onclick = async () => {
  if (!lastFrameData) return
  $('send-board').disabled = true
  try {
    await submitCurrentToBoard()
    $('message').textContent = '已送至 #10 统一预警看板，等待值班人员人工复核'
  } catch (e) {
    $('message').textContent = e.message
  } finally {
    $('send-board').disabled = false
  }
}

/* 视频逐帧抽取（浏览器本地解码，零外传） */
async function extractVideoFrames(videoFile, maxFrames = 16) {
  const url = URL.createObjectURL(videoFile)
  try {
    const vid = document.createElement('video')
    vid.muted = true
    vid.playsInline = true
    vid.preload = 'auto'
    vid.src = url
    await new Promise((resolve, reject) => {
      vid.onloadedmetadata = resolve
      vid.onerror = () => reject(Error('无法解码该视频文件，请确认是 MP4 或 WebM 格式'))
    })
    const duration = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 4
    const interval = Math.max(0.4, Number($('interval').value) || 1)
    const count = Math.max(2, Math.min(maxFrames, Math.ceil(duration / interval)))
    const step = duration / count
    const scale = Math.min(1, 960 / Math.max(1, vid.videoWidth || 960))
    const cw = Math.max(160, Math.round((vid.videoWidth || 960) * scale))
    const ch = Math.max(90, Math.round((vid.videoHeight || 540) * scale))
    const off = document.createElement('canvas')
    off.width = cw; off.height = ch
    const octx = off.getContext('2d')
    const frames = []
    for (let i = 0; i < count; i++) {
      const t = Math.min(Math.max(0, duration - 0.08), (i + 0.15) * step)
      $('message').textContent = `本地抽帧 ${i + 1} / ${count}（${t.toFixed(1)}s）…`
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 1500)
        vid.onseeked = () => { clearTimeout(timer); resolve() }
        vid.onerror = () => { clearTimeout(timer); reject(Error('视频抽帧中断')) }
        vid.currentTime = t
      })
      octx.drawImage(vid, 0, 0, cw, ch)
      const blob = await new Promise(res => off.toBlob(res, 'image/jpeg', 0.86))
      if (blob) {
        frames.push({
          name: `${videoFile.name}-f${String(i + 1).padStart(2, '0')}.jpg`,
          timeLabel: `${t.toFixed(1)}s`,
          size: blob.size,
          type: 'image/jpeg',
          blob,
        })
      }
    }
    return { frames, step: Number(step.toFixed(2)) }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/* 文件选择与拖拽上传（支持图片序列与本地视频） */
async function handleFileList(list) {
  const arr = Array.from(list || [])
  const video = arr.find(f => /^video\/(mp4|webm|quicktime)$/i.test(f.type) || /\.(mp4|webm|mov)$/i.test(f.name))
  if (video) {
    try {
      const { frames, step } = await extractVideoFrames(video, 16)
      if (!frames.length) throw Error('未从视频中提取到有效画面')
      files = frames
      $('interval').value = String(step)
      result = null
      lastFrameData = null
      $('timeline').replaceChildren()
      $('alerts').replaceChildren()
      await previewBlob(files[0].blob)
      $('img-meta').textContent = `${video.name} · 已抽 ${files.length} 帧`
      $('message').textContent = `已从视频抽取 ${files.length} 帧（每 ${step} 秒一帧），点击「开始识别 →」逐帧本地推理`
      renderKPIs(null)
    } catch (e) {
      $('message').textContent = e.message || '视频读取失败'
    }
    return
  }
  const picked = arr
    .filter(f => ['image/jpeg', 'image/png'].includes(f.type))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
  if (!picked.length) {
    $('message').textContent = '请选择 JPEG / PNG 图片或 MP4 / WebM 视频'
    return
  }
  files = picked.map(f => ({ name: f.name, size: f.size, type: f.type, blob: f }))
  result = null
  lastFrameData = null
  $('timeline').replaceChildren()
  $('alerts').replaceChildren()
  await previewBlob(files[0].blob)
  $('img-meta').textContent = `${files[0].name}${files.length > 1 ? ` 等 ${files.length} 张` : ''}`
  $('message').textContent = `已载入 ${files.length} 张本地图片，可绘制区域或直接点击「开始识别 →」`
  renderKPIs(null)
}

$('files').onchange = () => { handleFileList($('files').files); $('files').value = '' }
$('load-sample').onclick = () => loadBuiltInSample()
if ($('empty-sample')) $('empty-sample').onclick = () => loadBuiltInSample()
if ($('export-vision-csv')) {
  $('export-vision-csv').onclick = () => {
    if (!frameResults.length) return
    const escCsv = v => '"' + String(v ?? '').replace(/"/g, '""') + '"'
    const hdr = ['帧号', '文件名', '时刻', '点位', '任务', '人数', '机动车', '非机动车', '预警等级', '触发提示', '耗时ms']
    const lines = [hdr, ...frameResults.map(r => [r.index, r.file, r.timeLabel, cameraId, MODE_META[mode].short, r.people, r.motor, r.bike, r.level, r.events, r.ms])]
    const csv = '\uFEFF' + lines.map(row => row.map(escCsv).join(',')).join('\r\n') + '\r\n'
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `识别结果-${MODE_META[mode].short}-${cameraId}.csv`
    document.body.appendChild(a); a.click(); a.remove()
    URL.revokeObjectURL(url)
    $('message').textContent = `已导出 ${frameResults.length} 帧识别结果 CSV`
  }
}
$('preview').ondragover = ev => { ev.preventDefault(); $('preview').classList.add('drag-over') }
$('preview').ondragleave = () => $('preview').classList.remove('drag-over')
$('preview').ondrop = ev => {
  ev.preventDefault()
  $('preview').classList.remove('drag-over')
  handleFileList(ev.dataTransfer?.files)
}

/* 区域绘制与保存 */
$('layer-tabs').onclick = ev => {
  const tab = ev.target.closest('[data-layer]')
  if (!tab) return
  activeLayer = tab.dataset.layer
  points = null
  $('save').disabled = true
  $('layer-tabs').querySelectorAll('[data-layer]').forEach(el =>
    el.setAttribute('aria-selected', el.dataset.layer === activeLayer ? 'true' : 'false')
  )
  paint()
}

$('draw').onclick = () => {
  if (!photo || busy) return
  points = []
  $('save').disabled = false
  $('message').textContent = '在画布上依次点击至少 3 个顶点，再点击「保存区域」'
  paint()
}

canvas.onclick = ev => {
  if (!points || busy) return
  const b = canvas.getBoundingClientRect()
  points.push([
    Number(((ev.clientX - b.left) / b.width).toFixed(4)),
    Number(((ev.clientY - b.top) / b.height).toFixed(4)),
  ])
  paint()
}

$('save').onclick = () => {
  if (!points || points.length < 3) {
    $('message').textContent = '至少需要点击 3 个顶点才能闭合区域'
    return
  }
  zones[activeLayer] = points
  localStorage.setItem(zoneKey(), JSON.stringify(zones))
  points = null
  $('save').disabled = true
  paint()
  renderKPIs(result)
  $('message').textContent = '区域已保存到本机浏览器，点击「开始识别 →」按新区域计算'
}

$('clear').onclick = () => {
  delete zones[activeLayer]
  localStorage.setItem(zoneKey(), JSON.stringify(zones))
  points = null
  $('save').disabled = true
  paint()
  renderKPIs(result)
  $('message').textContent = '已清空该区域'
}

$('preset-zone').onclick = () => {
  const presets = MODE_META[mode].presets || {}
  zones = structuredClone(presets)
  localStorage.setItem(zoneKey(), JSON.stringify(zones))
  points = null
  $('save').disabled = true
  paint()
  $('message').textContent = '已恢复默认演示区域'
}

/* 自写开关、步进器、分段器、点位下拉 */
document.addEventListener('click', ev => {
  const sw = ev.target.closest('.v-switch')
  if (sw) {
    const next = sw.getAttribute('aria-checked') !== 'true'
    sw.setAttribute('aria-checked', next ? 'true' : 'false')
    if (sw.id === 'heat') paint()
    if (sw.id === 'enable') {
      if (next && !$('start').value) { $('start').value = '00:00'; $('end').value = '23:59' }
      renderKPIs(result)
    }
    return
  }

  const stepBtn = ev.target.closest('.step-btn')
  if (stepBtn) {
    const inp = $(stepBtn.dataset.stepTarget)
    const delta = Number(stepBtn.dataset.stepDelta)
    const cur = Number(inp.value) || 0
    const next = Math.round((cur + delta) * 100) / 100
    const clamped = stepBtn.dataset.stepTarget === 'threshold'
      ? Math.min(0.95, Math.max(0.05, next))
      : Math.max(1, next)
    inp.value = String(clamped)
    inp.dispatchEvent(new Event('input'))
    return
  }

  const unitBtn = ev.target.closest('[data-unit]')
  if (unitBtn) {
    unitMode = unitBtn.dataset.unit
    $('unit-seg').querySelectorAll('[data-unit]').forEach(b =>
      b.setAttribute('aria-pressed', b.dataset.unit === unitMode ? 'true' : 'false')
    )
    if (unitMode === 'abs' && $('limits').value === '50,75,90') $('limits').value = '8,14,18'
    if (unitMode === 'pct' && $('limits').value === '8,14,18') $('limits').value = '50,75,90'
    $('limits').dispatchEvent(new Event('input'))
    return
  }

  const tw = ev.target.closest('[data-tw]')
  if (tw) {
    const [s, e] = tw.dataset.tw.split(',')
    $('start').value = s || ''
    $('end').value = e || ''
    return
  }

  const modeBtn = ev.target.closest('[data-mode-item],[data-mobile-mode]')
  if (modeBtn) {
    const nextMode = modeBtn.dataset.modeItem || modeBtn.dataset.mobileMode
    if (nextMode && MODE_META[nextMode] && nextMode !== mode) {
      mode = nextMode
      $('redirect-banner').hidden = true
      history.replaceState(null, '', `?mode=${mode}`)
      resetState(false)
    }
    return
  }

  if (!ev.target.closest('#camera-picker')) {
    $('camera-menu').hidden = true
    $('camera-trigger').setAttribute('aria-expanded', 'false')
  }
})

$('camera-trigger').onclick = ev => {
  ev.stopPropagation()
  const open = $('camera-menu').hidden
  $('camera-menu').hidden = !open
  $('camera-trigger').setAttribute('aria-expanded', open ? 'true' : 'false')
}

$('camera-menu').onclick = ev => {
  const opt = ev.target.closest('[data-cam-value]')
  if (!opt) return
  cameraId = opt.dataset.camValue
  $('camera-label').textContent = CAMERAS[cameraId]
  $('camera-menu').querySelectorAll('[data-cam-value]').forEach(el =>
    el.setAttribute('aria-selected', el.dataset.camValue === cameraId ? 'true' : 'false')
  )
  $('camera-menu').hidden = true
  $('camera-trigger').setAttribute('aria-expanded', 'false')
  resetState(false)
}

$('stamp-now').onclick = () => { $('stamp').value = nowBeijingStamp() }

for (const id of ['capacity', 'limits']) {
  $(id).oninput = () => {
    if (!result || mode !== '01') return
    try {
      result.level = bounds().filter(x => result.people >= x).length
      renderResult()
      $('message').textContent = '已按新阈值实时更新四级预警预览'
    } catch (e) {
      $('message').textContent = e.message
    }
  }
}

/* 初始化 */
const reqMode = new URLSearchParams(location.search).get('mode')
if (reqMode && STANDALONE_REDIRECTS[reqMode]) {
  const info = STANDALONE_REDIRECTS[reqMode]
  $('redirect-title').textContent = info.title
  $('redirect-desc').textContent = info.desc
  $('redirect-link').href = info.url
  $('redirect-banner').hidden = false
} else if (reqMode && MODE_META[reqMode]) {
  mode = reqMode
}

renderMobileStrip()
resetState(false)
pollEngineStatus()
