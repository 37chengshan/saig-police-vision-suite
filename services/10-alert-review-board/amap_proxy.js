// 高德 JS API 2.0 本地后端安全代理（仅转发只读地图底图/样式 GET 请求，安全密钥永不下发前端）
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function parseDotEnv(filePath) {
  const out = {}
  if (!filePath || !existsSync(filePath)) return out
  let content = ''
  try {
    content = readFileSync(filePath, 'utf8')
  } catch {
    return out
  }
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const k = line.slice(0, eq).trim()
    let v = line.slice(eq + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1)
    }
    if (k && v) out[k] = v
  }
  return out
}

export function loadAmapEnv(baseDir) {
  const fileEnv = parseDotEnv(process.env.AMAP_ENV_FILE || join(baseDir, '.env'))
  const jsKey = (process.env.AMAP_CC_KEY || fileEnv.AMAP_CC_KEY || '').trim()
  const jsSecurityCode = (process.env.AMAP_CC_SECURITY_CODE || fileEnv.AMAP_CC_SECURITY_CODE || '').trim()
  const validKey = jsKey && !jsKey.startsWith('your_')
  const validCode = jsSecurityCode && !jsSecurityCode.startsWith('your_')
  return {
    enabled: Boolean(validKey && validCode),
    jsKey: validKey ? jsKey : '',
    jsSecurityCode: validCode ? jsSecurityCode : '',
  }
}

function buildUpstreamUrl(pathname, searchParams, securityCode) {
  const rest = pathname.replace(/^\/_AMapService/, '')
  let base = 'https://restapi.amap.com'
  if (rest.startsWith('/v4/map/styles')) base = 'https://webapi.amap.com'
  else if (rest.startsWith('/v3/vectormap')) base = 'https://fmap01.amap.com'
  const target = new URL(base + rest)
  searchParams.forEach((v, k) => target.searchParams.append(k, v))
  target.searchParams.set('jscode', securityCode)
  return target
}

export function registerAmapRoutes(app, amapCfg) {
  app.get('/api/map-config', c => {
    if (!amapCfg.enabled) return c.json({ enabled: false })
    return c.json({
      enabled: true,
      key: amapCfg.jsKey,
      style: 'amap://styles/whitesmoke',
      center: [114.3036, 30.5892],
      zoom: 16.5,
    })
  })

  app.get('/_AMapService/*', async c => {
    if (!amapCfg.enabled) return c.json({ error: '地图代理未配置' }, 503)
    const reqUrl = new URL(c.req.url)
    const target = buildUpstreamUrl(reqUrl.pathname, reqUrl.searchParams, amapCfg.jsSecurityCode)
    try {
      const upstream = await fetch(target, {
        headers: {
          'User-Agent': c.req.header('user-agent') || 'saig-board/1.0',
          Referer: c.req.header('referer') || '',
        },
        signal: AbortSignal.timeout(10000),
      })
      const buf = Buffer.from(await upstream.arrayBuffer())
      return c.body(buf, upstream.status, {
        'content-type': upstream.headers.get('content-type') || 'application/octet-stream',
      })
    } catch {
      return c.json({ error: '地图底图服务暂不可用，已切换离线模式' }, 502)
    }
  })
}
