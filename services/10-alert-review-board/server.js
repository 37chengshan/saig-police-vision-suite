import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { bodyLimit } from 'hono/body-limit'
import exifr from 'exifr'
import { getConnInfo } from '@hono/node-server/conninfo'
import { basicAuth } from 'hono/basic-auth'
import { HTTPException } from 'hono/http-exception'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdirSync,readFileSync,statSync,createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { join,resolve } from 'node:path'
import { Store,check,day } from './store.js'
import { loadAmapEnv,registerAmapRoutes } from './amap_proxy.js'

async function verifyAsset(base64){
  check(typeof base64==='string','缺少证据')
  const raw=Buffer.from(base64,'base64')
  let gps
  try{gps=await exifr.gps(raw)}catch{check(false,'证据图片无法解析')}
  check(!gps&&!/GPSLatitude|GPSLongitude/.test(raw.toString('latin1')),'请使用无定位信息的图片，保留生成标识')
}
let worker
const queue=[]
let healthWorker
const healthQueue=[]
function checkCameraHealth(jpegBase64,{timeoutMs=10000}={}){
  check(healthQueue.length<12,'镜头体检队列繁忙，请稍后再试',429)
  if(!healthWorker){
    const proc=healthWorker=spawn(process.env.PYTHON||'python3',[join(import.meta.dirname,'camera_health.py')],{stdio:['pipe','pipe','inherit']})
    const stop=()=>{
      if(healthWorker!==proc)return
      healthWorker=null
      for(const job of healthQueue.splice(0)){
        clearTimeout(job.timer)
        job.reject(new HTTPException(503,{message:'镜头健康检测进程不可用'}))
      }
    }
    proc.on('error',stop).on('close',stop)
    proc.stdin.on('error',stop)
    createInterface({input:proc.stdout}).on('line',line=>{
      if(healthWorker!==proc)return
      const job=healthQueue.shift()
      if(!job)return
      clearTimeout(job.timer)
      try{job.resolve(JSON.parse(line))}catch{job.reject(new Error('镜头健康返回异常'))}
    })
  }
  return new Promise((resolve,reject)=>{
    const job={resolve,reject,timer:null}
    job.timer=setTimeout(()=>{
      const idx=healthQueue.indexOf(job)
      if(idx>=0)healthQueue.splice(idx,1)
      reject(new HTTPException(504,{message:'镜头健康检测超时'}))
    },timeoutMs)
    healthQueue.push(job)
    healthWorker.stdin.write(JSON.stringify({jpeg:jpegBase64})+'\n')
  })
}
const visionState={ready:false,warming:false,model:null,ms:null,error:null}
function analyze(input,{timeoutMs=45000}={}){
  check(queue.length<4,'识别队列繁忙，请稍后再试',429)
  if(!worker){
    const proc=worker=spawn(process.env.PYTHON||'python3',[join(import.meta.dirname,'../item46-vision/vision.py')],{stdio:['pipe','pipe','inherit'],env:{...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',NO_ALBUMENTATIONS_UPDATE:'1',HF_HUB_DISABLE_TELEMETRY:'1'}})
    const stop=()=>{
      if(worker!==proc)return
      worker=null
      visionState.ready=false
      visionState.warming=false
      for(const job of queue.splice(0)){
        clearTimeout(job.timer)
        job.reject(new HTTPException(503,{message:'识别服务不可用，请核对依赖和本地模型'}))
      }
    }
    proc.on('error',stop).on('close',stop)
    proc.stdin.on('error',stop)
    createInterface({input:proc.stdout}).on('line',line=>{
      if(worker!==proc)return
      const job=queue.shift()
      if(!job)return
      clearTimeout(job.timer)
      try{job.resolve(JSON.parse(line))}catch{job.reject(new Error('识别返回异常'))}
    })
  }
  return new Promise((resolve,reject)=>{
    const job={resolve,reject,timer:null}
    job.timer=setTimeout(()=>{
      const idx=queue.indexOf(job)
      if(idx>=0)queue.splice(idx,1)
      reject(new HTTPException(504,{message:'本地识别超时，请换一张图或稍后重试'}))
    },timeoutMs)
    queue.push(job)
    worker.stdin.write(JSON.stringify(input)+'\n')
  })
}

// Follow the fullstack-kit server's createApp(db) pattern, with a separate database and origin.
export function createApp(store,{screen=false,host='127.0.0.1',pass}={}){
  const app=new Hono()
  const amapCfg=loadAmapEnv(import.meta.dirname)
  const remoteAuth=pass?basicAuth({username:'desk',password:pass}):null
  const csp=amapCfg.enabled
    ? "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https://webapi.amap.com https://*.amap.com https://*.is.autonavi.com; img-src 'self' data: blob: https://*.amap.com https://*.is.autonavi.com; media-src 'self' blob:; connect-src 'self' data: blob: https://*.amap.com https://*.is.autonavi.com; style-src 'self' 'unsafe-inline' https://*.amap.com; font-src 'self' data: https://*.amap.com; worker-src 'self' blob:; child-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    : "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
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
    c.header('Content-Security-Policy',csp)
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
  for(const file of ['index.html','motion.js','app.js','style.css','map.svg',...screen?[]:['vision.html','vision.js']]){
    app.get(file==='index.html'?'/':'/'+file,c=>{
      const mime={html:'text/html',css:'text/css',js:'text/javascript',svg:'image/svg+xml'}[file.split('.')[1]]
      return c.body(readFileSync(join(import.meta.dirname,'public',file)),200,{'content-type':mime+';charset=utf-8'})
    })
  }
  registerAmapRoutes(app,amapCfg)
  app.get('/api/health',c=>c.json({ok:true,service:'saig-alert-board',screen,amap:amapCfg.enabled}))
  app.get('/api/reports/daily',c=>c.json(store.daily(c.req.query('date')||day(store.clock()),c.req.query('source')||'mock',screen)))
  app.get('/api/reports/daily.csv',c=>{
    const d=c.req.query('date')||day(store.clock())
    const src=c.req.query('source')||'local'
    const rep=store.daily(d,src,screen)
    const stateZh={pending:'待复核',confirmed:'已确认',falseAlarm:'误报',resolved:'已处置'}
    const csvCell=v=>'"'+String(v??'').replace(/"/g,'""')+'"'
    const rows=[['事件编号','预警类型','点位','抓拍时间(北京)','状态','复核次数','最新复核席位','最新处置备注','最新复核时间']]
    for(const item of rep.list){
      const detail=screen?null:store.detail(item.eventId)
      const last=detail?.reviews?.at(-1)
      const capBj=new Date(item.capturedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
      const revBj=last?new Date(last.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):''
      rows.push([item.eventId,item.kind,item.cameraId,capBj,stateZh[item.state]||item.state,detail?.reviews?.length||0,last?.actor||'',last?.reason||'',revBj])
    }
    const body='\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n'
    return c.body(body,200,{
      'content-type':'text/csv;charset=utf-8',
      'content-disposition':`attachment; filename="daily-report-${d}.csv"`
    })
  })
  if(screen)return app
  app.get('/demos/:file',c=>{
    const name=c.req.param('file')
    check(/^(c1_people|c2_street|c3_blur|c4_raindrops)\.mp4$/.test(name),'实景视频不存在',404)
    const filePath=join(import.meta.dirname,'public','demos',name)
    const st=statSync(filePath)
    const range=c.req.header('range')
    if(range){
      const m=/bytes=(\d+)-(\d*)/.exec(range)
      if(m){
        const start=Number(m[1])
        const end=m[2]?Math.min(Number(m[2]),st.size-1):st.size-1
        if(start<=end && start<st.size){
          const stream=createReadStream(filePath,{start,end})
          return new Response(Readable.toWeb(stream),{
            status:206,
            headers:{
              'Content-Type':'video/mp4',
              'Content-Range':`bytes ${start}-${end}/${st.size}`,
              'Accept-Ranges':'bytes',
              'Content-Length':String(end-start+1),
              'Cache-Control':'no-store',
            }
          })
        }
      }
    }
    return new Response(Readable.toWeb(createReadStream(filePath)),{
      status:200,
      headers:{'Content-Type':'video/mp4','Accept-Ranges':'bytes','Content-Length':String(st.size),'Cache-Control':'no-store'}
    })
  })
  app.post('/api/camera-health',async c=>{
    check(!c.get('remote'),'仅支持本机镜头体检',403)
    const body=await c.req.json()
    check(typeof body.jpeg==='string' && body.jpeg.length>16,'缺少画面帧数据')
    const result=await checkCameraHealth(body.jpeg)
    check(!result.error,result.error)
    return c.json({...result,cameraId:body.cameraId||''})
  })
  app.get('/scenes/:file',c=>{
    const name=c.req.param('file')
    check(/^s0[1-9]\.jpg$/.test(name),'证据缺失',404)
    return c.body(readFileSync(join(import.meta.dirname,'public','scenes',name)),200,{'content-type':'image/jpeg'})
  })
  app.get('/api/vision-status',c=>c.json({...visionState,queued:queue.length}))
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
  if(lan)start(DESK_IP,port,{pass:DESK_PASS})
  else start('127.0.0.1',port)
  if(process.env.DISABLE_LEGACY_SCREEN!=='1')start('127.0.0.1',port+100,{screen:true})
  if(process.env.BOARD_ONLY!=='1'){
    visionState.warming=true
    analyze({warmup:true},{timeoutMs:90000}).then(status=>{
      visionState.warming=false
      if(status.error){visionState.error=status.error;console.warn('预热异常',status.error);return}
      visionState.ready=true
      visionState.model=status.model||null
      visionState.ms=status.ms||null
      console.log('预热就绪',status)
    }).catch(error=>{
      visionState.warming=false
      visionState.error=error?.message||'本地识别模型未就绪'
      if(process.env.VISION_MODEL==='dfine-traffic')throw error
      console.warn('模型未就绪，仅提供看板:',visionState.error)
    })
  }
}
