import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { bodyLimit } from 'hono/body-limit'
import exifr from 'exifr'
import { getConnInfo } from '@hono/node-server/conninfo'
import { basicAuth } from 'hono/basic-auth'
import { HTTPException } from 'hono/http-exception'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdirSync,readFileSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { Store,check,day } from './store.js'

async function verifyAsset(base64){
  check(typeof base64==='string','缺少证据')
  const raw=Buffer.from(base64,'base64')
  let gps
  try{gps=await exifr.gps(raw)}catch{check(false,'证据图片无法解析')}
  check(!gps&&!/GPSLatitude|GPSLongitude/.test(raw.toString('latin1')),'请使用无定位信息的图片，保留生成标识')
}
let worker
const queue=[]
function analyze(input){
  check(queue.length<3,'请稍后再试',429)
  if(!worker){
    const proc=worker=spawn(process.env.PYTHON||'python3',[join(import.meta.dirname,'../item46-vision/vision.py')],{stdio:['pipe','pipe','inherit'],env:{...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',NO_ALBUMENTATIONS_UPDATE:'1',HF_HUB_DISABLE_TELEMETRY:'1'}})
    const stop=()=>{
      if(worker!==proc)return
      worker=null
      for(const job of queue.splice(0))job.reject(new HTTPException(503,{message:'识别服务不可用，请核对依赖和本地模型'}))
    }
    proc.on('error',stop).on('close',stop)
    proc.stdin.on('error',stop)
    createInterface({input:proc.stdout}).on('line',line=>{
      if(worker!==proc)return
      const job=queue.shift()
      try{job.resolve(JSON.parse(line))}catch{job.reject(new Error('识别返回异常'))}
    })
  }
  return new Promise((resolve,reject)=>{
    queue.push({resolve,reject})
    worker.stdin.write(JSON.stringify(input)+'\n')
  })
}

// Follow the fullstack-kit server's createApp(db) pattern, with a separate database and origin.
export function createApp(store,{screen=false,host='127.0.0.1',pass}={}){
  const app=new Hono()
  const remoteAuth=pass?basicAuth({username:'desk',password:pass}):null
  app.onError((e,c)=>c.json({error:e instanceof HTTPException?e.message:'本地服务异常'},e.status||500))
  app.use('*',async(c,next)=>{
    const origin=c.req.header('origin')
    const authority=c.req.header('host')||''
    const requested=authority.split(':')[0]
    const remote=requested!=='127.0.0.1'
    check(requested===host||!remote,'未授权地址',403)
    if(host!=='127.0.0.1'&&!remote)check(getConnInfo(c).remote.address==='127.0.0.1','仅限本机',403)
    c.set('remote',remote)
    check((!origin || origin==='http://'+authority),'仅限本机或指定局域网访问',403)
    c.header('Cache-Control','no-store')
    c.header('X-Content-Type-Options','nosniff')
    c.header('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    if(c.req.method==='POST')check(c.req.header('content-type')==='application/json','仅接受 JSON',415)
    if(remote&&remoteAuth)return remoteAuth(c,next)
    await next()
  })

  app.use('/api/*',bodyLimit({maxSize:18*1024*1024}))
  for(const [url,resource] of Object.entries({
    '/leaflet.js':'leaflet/dist/leaflet.js','/leaflet.css':'leaflet/dist/leaflet.css',
    '/simpleheat.js':'simpleheat/simpleheat.js'
  })) app.get(url,c=>c.body(readFileSync(join(import.meta.dirname,'node_modules',resource)),200,
      {'content-type':url.endsWith('.css')?'text/css':'text/javascript'}))
  if(!screen){
    app.get('/decode.js',c=>c.body(readFileSync(join(import.meta.dirname,'decode.js')),200,{'content-type':'text/javascript'}))
    for(const vid of ['traffic.webm','ped_street.webm','crosswalk_mix.webm','lens_raindrops.mp4']){
      app.get('/'+vid,c=>c.body(readFileSync(join(import.meta.dirname,'public',vid)),200,{'content-type':vid.endsWith('.mp4')?'video/mp4':'video/webm'}))
    }
  }
  for(const file of ['index.html','motion.js','app.js','style.css','map.svg',...screen?[]:['vision.html','vision.js','traffic.css','icons.js']]){
    app.get(file==='index.html'?'/':'/'+file,c=>{
      const mime={html:'text/html',css:'text/css',js:'text/javascript',svg:'image/svg+xml'}[file.split('.')[1]]
      return c.body(readFileSync(join(import.meta.dirname,'public',file)),200,{'content-type':mime+';charset=utf-8'})
    })
  }
  app.get('/api/health',c=>c.json({ok:true,order:'02',product:'路盾交通眼',offline:true}))
  app.get('/api/zones',c=>c.json(store.zones()))
  app.post('/api/zones/:cam',async c=>{
    check(!c.get('remote'),'仅支持本机配置',403)
    const body=await c.req.json()
    if(body.reset) return c.json(store.resetZone(c.req.param('cam')))
    return c.json(store.saveZone(c.req.param('cam'),body.polygon))
  })
  app.get('/api/reports/export.csv',c=>{
    const dt=c.req.query('date')||day(store.clock())
    const src=c.req.query('source')||'local'
    const rows=store.daily(dt,src,screen).list||[]
    const lines=['事件编号,点位,类型,车速(km/h),时间,状态']
    for(const r of rows)lines.push([r.eventId,r.cameraId,r.kind,r.speedKmh??'',r.capturedAt,r.state].map(v=>`"${String(v||'').replace(/"/g,'""')}"`).join(','))
    return c.body('\ufeff'+lines.join('\n'),200,{'content-type':'text/csv;charset=utf-8','content-disposition':`attachment; filename="traffic-${dt}.csv"`})
  })
  app.get('/api/reports/daily',c=>c.json(store.daily(c.req.query('date')||day(store.clock()),c.req.query('source')||'mock',screen)))
  if(screen)return app
  app.get('/api/alerts',c=>c.json(store.daily(c.req.query('date')||day(store.clock()),c.req.query('source')||'mock').list))
  app.get('/api/alerts/:id',c=>c.json(store.detail(c.req.param('id'))))
  app.get('/api/assets/:id',c=>{
    const row=store.db.prepare('SELECT data FROM assets WHERE id=?').get(c.req.param('id'))
    check(row,'证据缺失',404)
    return c.body(row.data,200,{'Content-Type':row.data[0]===137?'image/png':'image/jpeg'})
  })
  app.post('/api/alerts/:id/reviews',async c=>c.json(store.review(c.req.param('id'),await c.req.json(),c.get('remote')?'值班席 B':'值班席 A')))
  {
    app.post('/api/alerts',async c=>{
      check(!c.get('remote'),'仅支持本机录入',403)
      const body=await c.req.json()
      await verifyAsset(body.jpeg)
      return c.json(store.ingest(body,body.jpeg))
    })
    app.post('/api/alerts/:id/evidence',async c=>{
      check(!c.get('remote'),'仅支持本机录入',403)
      const data=await c.req.json()
      await verifyAsset(data.jpeg)
      return c.json(store.append(c.req.param('id'),data))
    })
    app.post('/api/rtsp-frame',async c=>{
      check(!c.get('remote'),'仅支持本机拉流',403)
      const body=await c.req.json()
      const uri=String(body.uri||'').trim()
      const isIdx=/^\d{1,2}$/.test(uri)
      const isLan=/^rtsp:\/\/(?:[^@\s]+@)?(?:127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)(?::\d+)?(?:\/.*)?$/i.test(uri)
      check(isIdx||isLan,'仅允许本机 USB 索引（如 0）或私有局域网 RTSP/ONVIF 地址',400)
      const result=await analyze({...body,mode:'02',rtspGrab:true,uri})
      check(!result.error,result.error)
      return c.json(result)
    })
    app.post('/api/camera-health',async c=>{
      check(!c.get('remote'),'仅支持本机分析',403)
      const input=await c.req.json()
      check(typeof input.data==='string','缺少图像数据')
      const result=await analyze({cameraHealthOnly:true,data:input.data})
      check(!result.error,result.error)
      return c.json(result)
    })
    app.post('/api/forward-board',async c=>{
      check(!c.get('remote'),'仅支持本机转发',403)
      const body=await c.req.json()
      const boardPort=Number(process.env.MAIN_BOARD_PORT||3047)
      try{
        const resp=await fetch(`http://127.0.0.1:${boardPort}/api/alerts`,{
          method:'POST',
          headers:{'content-type':'application/json'},
          body:JSON.stringify(body),
          signal:AbortSignal.timeout(3000),
        })
        const txt=await resp.text()
        let out={}
        try{out=JSON.parse(txt)}catch{out={raw:txt}}
        return c.json({ok:resp.ok,status:resp.status,...out})
      }catch(e){
        return c.json({ok:false,error:'主看板 3047 未连通（已写入本机复核台）'},200)
      }
    })
    app.post('/api/analyze',async c=>{
      check(!c.get('remote'),'仅支持本机分析',403)
      const input=await c.req.json()
      check(typeof input.data==='string' && /^C[1-4]$/.test(input.cameraId))
      const result=await analyze(input)
      check(!result.error,result.error)
      return c.json(result)
    })
  }
  return app
}

if(import.meta.main){
  const dir=resolve(process.env.BOARD_DIR||join(import.meta.dirname,'data'))
  mkdirSync(dir,{recursive:true,mode:0o700})
  const store=new Store(join(dir,'board.sqlite'))
  const port=Number(process.env.BOARD_PORT||process.env.PORT||3047)
  const start=(host,port,options={})=>serve({fetch:createApp(store,{host,...options}).fetch,hostname:options.pass?'0.0.0.0':host,port},
    ()=>console.log(options.screen?'无图大屏':'值班席','http://'+host+':'+port))
  const {DESK_IP,DESK_PASS}=process.env
  const lan=DESK_IP && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(DESK_IP) &&
    /^\d+\.\d+\.\d+\.\d+$/.test(DESK_IP) && DESK_PASS?.length>=16
  const status=await analyze({warmup:true})
  if(status.error)throw Error(status.error)
  console.log('车辆检测预热完成',status)
  if(lan)start(DESK_IP,port,{pass:DESK_PASS})
  else start('127.0.0.1',port)
  if(process.env.DISABLE_LEGACY_SCREEN!=='1')start('127.0.0.1',port+100,{screen:true})
}
