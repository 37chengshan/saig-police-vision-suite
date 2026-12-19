// 纯离线本地地图底图配置回执（已锁定零外网、零第三方地图请求）
export function loadAmapEnv() {
  return {
    enabled: false,
    jsKey: '',
    jsSecurityCode: '',
  }
}

export function registerAmapRoutes(app) {
  app.get('/api/map-config', c => c.json({ enabled: false, offline: true }))
}
