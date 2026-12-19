import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HTTPException } from 'hono/http-exception'

export const names=['客流密度','车辆驶入','倒地提示','肢体冲突','人员围聚','长条物品','外观候选','大件包裹','检索候选']
export const day = ms => new Date(ms+28800000).toISOString().slice(0,10)
export function check(ok,msg='请求格式有误',status=400) {
  if (!ok) throw new HTTPException(status,{message:msg})
}
const transitions={pending:{confirm:'confirmed',falseAlarm:'falseAlarm'},confirmed:{resolve:'resolved'}}
const signals={'03':['疑似倒地持续'],'04':['疑似肢体冲突'],'05':['人数突增','持续围聚'],'08':['遮挡物持续停留','大件包裹随行']}
const HEALTH_ISSUES={
  occlusion:{label:'镜头遮挡',action:'建议现场检修并清理遮挡物'},
  blur:{label:'镜头模糊',action:'建议擦镜头或重新对焦'},
  raindrop:{label:'雨滴水渍',action:'建议擦镜头或开启雨刷/加热'},
  dark:{label:'画面过暗',action:'建议检修补光灯或摄像机电源'},
  overexposed:{label:'画面过曝',action:'建议调整曝光参数或遮光罩'},
  frozen:{label:'画面冻结',action:'建议重启摄像机或检查网络链路'},
}
export const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const validDay = d => /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d)
export class Store {
  constructor(file,clock=Date.now){
    this.db=new DatabaseSync(file)
    this.clock=clock
    this.autoSeedLocal=file!==':memory:' && !/board-/.test(String(file))
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS alerts(
        id TEXT PRIMARY KEY, source TEXT NOT NULL, at INTEGER NOT NULL,
        payload TEXT NOT NULL, state TEXT DEFAULT 'pending', version INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS daily ON alerts(source, at);
      CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, data BLOB);
      CREATE TABLE IF NOT EXISTS reviews(
        requestId TEXT PRIMARY KEY, id TEXT REFERENCES alerts(id), at INTEGER,
        actor TEXT, action TEXT, reason TEXT, before TEXT, after TEXT, version INTEGER,
        UNIQUE(id,version));
    `)
    const date=day(clock())
    if(!this.db.prepare("SELECT 1 FROM alerts WHERE source='mock' LIMIT 1").get()){
      this.write(()=>{
        for(let i=0;i<18;i++){
          const at=Date.parse(date+'T00:00:00+08:00')+Math.max(0,Math.min(16*3600000,clock()-Date.parse(date+'T00:00:00+08:00'))-i*187000)
          const id='E'+String(i+1).padStart(2,'0')
          const order=i%9
          const e={schemaVersion:1,eventId:id,source:'mock',orderId:String(order+1).padStart(2,'0'),
            cameraId:'C'+(1+i%4),kind:names[order],capturedAt:new Date(at).toISOString(),
            evidence:Array.from({length:order===3?11:1},(_,j)=>({
              assetId:id+'-'+j,role:order===3?j-5:0,capturedAt:new Date(at+(order===3?j-5:0)*1000).toISOString()}))}
          this.db.prepare("INSERT INTO alerts(id,source,at,payload) VALUES(?,'mock',?,?)").run(id,at,JSON.stringify(e))
        }
      })
    }
    if(this.autoSeedLocal) this.ensureLocalSeeds(date)
  }
  ensureLocalSeeds(date){
    if(!validDay(date)) return
    const from=Date.parse(date+'T00:00:00+08:00'),to=from+86400000
    if(this.db.prepare("SELECT 1 FROM alerts WHERE source='local' AND at>=? AND at<? LIMIT 1").get(from,to)) return
    const seedDir=join(import.meta.dirname,'public','seed_local')
    const specs=[
      {suf:'01',file:'seed_01.jpg',orderId:'05',cam:'C1',kind:'持续围聚',state:'pending',offMin:6},
      {suf:'02',file:'seed_02.jpg',orderId:'03',cam:'C2',kind:'疑似倒地持续',state:'pending',offMin:14},
      {suf:'03',file:'seed_03.jpg',orderId:'03',cam:'C3',kind:'设备维护 · 镜头模糊',state:'pending',offMin:23,
        extra:{alertType:'camera_health',healthIssue:'blur',healthLabel:'镜头模糊',healthAction:'建议擦镜头或重新对焦',
          metrics:{sharpness_lap:28.4,occlusion_pct:4,raindrop_blobs:0,brightness:118}}},
      {suf:'04',file:'seed_04.jpg',orderId:'09',cam:'C4',kind:'设备维护 · 雨滴水渍',state:'pending',offMin:31,
        extra:{alertType:'camera_health',healthIssue:'raindrop',healthLabel:'雨滴水渍',healthAction:'建议擦镜头或开启雨刷/加热',
          metrics:{sharpness_lap:41.2,occlusion_pct:12,raindrop_blobs:19,brightness:126}}},
      {suf:'05',file:'seed_05.jpg',orderId:'01',cam:'C1',kind:'客流密度',state:'confirmed',offMin:45,
        extra:{people:29},reason:'人工核对北入口客流高峰属实，已通知巡逻岗引导分流'},
      {suf:'06',file:'seed_06.jpg',orderId:'02',cam:'C2',kind:'车辆驶入',state:'confirmed',offMin:58,
        reason:'步行街转角非机动车穿行提示已确认，现场劝导驶离'},
      {suf:'07',file:'seed_07.jpg',orderId:'07',cam:'C1',kind:'外观候选',state:'pending',offMin:72},
    ]
    const anchor=Math.min(to-120000,Math.max(from+5400000,this.clock()))
    const tag=date.replace(/-/g,'')
    this.write(()=>{
      const insAsset=this.db.prepare('INSERT OR IGNORE INTO assets VALUES(?,?)')
      const insAlert=this.db.prepare("INSERT OR IGNORE INTO alerts(id,source,at,payload,state,version) VALUES(?,'local',?,?,?,?)")
      const insRev=this.db.prepare('INSERT OR IGNORE INTO reviews VALUES(?,?,?,?,?,?,?,?,?)')
      for(const sp of specs){
        const fp=join(seedDir,sp.file)
        if(!existsSync(fp)) continue
        const bytes=readFileSync(fp)
        const assetId=hash(bytes)
        const at=Math.max(from+60000,anchor-sp.offMin*60000)
        const capturedAt=new Date(at).toISOString()
        const eventId=`L${sp.orderId}-SEED-${tag}-${sp.suf}`
        const payload={
          eventId,orderId:sp.orderId,cameraId:sp.cam,capturedAt,schemaVersion:1,source:'local',
          kind:sp.kind,evidence:[{assetId,role:0,capturedAt,sha256:assetId}],...(sp.extra||{})
        }
        const ver=sp.state==='confirmed'?1:0
        insAsset.run(assetId,bytes)
        insAlert.run(eventId,at,JSON.stringify(payload),sp.state,ver)
        if(sp.state==='confirmed'){
          insRev.run(`seed-rev-${tag}-${sp.suf}`,eventId,at+45000,'值班席 A','confirm',sp.reason||'人工复核确认','pending','confirmed',1)
        }
      }
    })
  }
  write(fn){
    this.db.exec('BEGIN IMMEDIATE')
    try {const value=fn();this.db.exec('COMMIT');return value}
    catch(e){this.db.exec('ROLLBACK');throw e}
  }
  ingest(e,jpeg){
    check(e?.schemaVersion===1 && e.source==='local' && /^0[1-9]$/.test(e.orderId)
      && /^C[1-4]$/.test(e.cameraId) && /^L[\w-]{1,64}$/.test(e.eventId))
    const at=Date.parse(e.capturedAt)
    check(Number.isFinite(at) && /(?:Z|[+-]\d\d:\d\d)$/.test(e.capturedAt) && validDay(e.capturedAt.slice(0,10)))
    const bytes=Buffer.from(jpeg||'','base64')
    check(bytes.length>4 && bytes.length<=12*1024*1024 && ((bytes.readUInt16BE(0)===65496 &&
      bytes.readUInt16BE(bytes.length-2)===65497)||bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'),'需要本地 JPEG 或 PNG 证据')
    const assetId=hash(bytes)
    const {eventId,orderId,cameraId,capturedAt}=e
    const payload={eventId,orderId,cameraId,capturedAt,schemaVersion:1,source:'local',
      kind:names[Number(orderId)-1],evidence:[{assetId,role:0,capturedAt,sha256:assetId}]}
    if(signals[orderId] && Array.isArray(e.events)){
      const matches=signals[orderId].filter(name=>e.events.includes(name))
      if(matches.length)payload.kind=matches.join('、')
    }
    if(e.alertType==='camera_health'){
      const issue=typeof e.healthIssue==='string' && HEALTH_ISSUES[e.healthIssue] ? e.healthIssue : 'blur'
      const meta=HEALTH_ISSUES[issue]
      const label=typeof e.healthLabel==='string' && e.healthLabel.trim() ? e.healthLabel.trim().slice(0,24) : meta.label
      const action=typeof e.healthAction==='string' && e.healthAction.trim() ? e.healthAction.trim().slice(0,64) : meta.action
      payload.alertType='camera_health'
      payload.healthIssue=issue
      payload.healthLabel=label
      payload.healthAction=action
      payload.kind=`设备维护 · ${label}`
      if(e.metrics && typeof e.metrics==='object'){
        const clean={}
        for(const k of ['sharpness_lap','occlusion_pct','raindrop_blobs','brightness','frame_diff']){
          if(Number.isFinite(Number(e.metrics[k]))) clean[k]=Number(e.metrics[k])
        }
        if(Object.keys(clean).length) payload.metrics=clean
      }
    }
    if(e.simulated===true)payload.simulated=true
    if(Array.isArray(e.curve)&&e.curve.length<=600&&e.curve.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)))payload.curve=e.curve
    if(Number.isSafeInteger(e.people) && e.people>=0) payload.people=e.people
    if(Array.isArray(e.zone) && e.zone.length<=100 && e.zone.every(p=>Array.isArray(p)&&p.length===2&&p.every(x=>Number.isFinite(x)&&x>=0&&x<=1))) payload.zone=e.zone
    return this.write(()=>{
      const prior=this.db.prepare('SELECT payload FROM alerts WHERE id=?').get(eventId)
      if(prior){
        const frozen=JSON.parse(prior.payload)
        frozen.evidence=frozen.evidence.filter(a=>a.role===0)
        check(JSON.stringify(frozen)===JSON.stringify(payload),'同号提示内容不一致',409)
        return {eventId,duplicate:true}
      }
      this.db.prepare('INSERT OR IGNORE INTO assets VALUES(?,?)').run(assetId,bytes)
      this.db.prepare("INSERT INTO alerts(id,source,at,payload) VALUES(?,'local',?,?)").run(eventId,at,JSON.stringify(payload))
      return {eventId}
    })
  }
  append(id,{jpeg,role,capturedAt}){
    const bytes=Buffer.from(jpeg,'base64')
    check(Number.isInteger(role)&&role!==0&&Math.abs(role)<=5&&bytes.length<=12*1024*1024)
    return this.write(()=>{
      const entry=this.db.prepare('SELECT payload FROM alerts WHERE id=?').get(id)
      check(entry,'找不到提示',404)
      const payload=JSON.parse(entry.payload)
      const when=Date.parse(capturedAt)
      check(payload.source==='local'&&payload.orderId==='04'&&/(?:Z|[+-]\d\d:\d\d)$/.test(capturedAt)&&
        payload.evidence.every(a=>a.role===role||(when-Date.parse(a.capturedAt))*(role-a.role)>0),'请按抓拍时间补图')
      const assetId=hash(bytes)
      const old=payload.evidence.find(a=>a.role===role)
      if(old){
        check(old.assetId===assetId&&old.capturedAt===capturedAt,'证据位置已占用',409)
        return {duplicate:true}
      }
      check(!payload.evidence.some(a=>a.assetId===assetId),'不接受重复帧',409)
      payload.evidence.push({assetId,role,capturedAt,sha256:assetId})
      payload.evidence.sort((a,b)=>a.role-b.role)
      this.db.prepare('INSERT OR IGNORE INTO assets VALUES(?,?)').run(assetId,bytes)
      this.db.prepare('UPDATE alerts SET payload=? WHERE id=?').run(JSON.stringify(payload),id)
      return {count:payload.evidence.length}
    })
  }
  review(id,body,actor){
    const {action,expectedVersion,requestId}=body
    const reason=typeof body.reason==='string'?body.reason.trim():''
    check(/^[\w-]{8,80}$/.test(requestId) && Number.isSafeInteger(expectedVersion)
      && ['confirm','falseAlarm','resolve','confirmResolve','reopen'].includes(action))
    check(reason.length<=240 && (action==='confirm'||reason.length>0),'请填写原因或处置结果')
    return this.write(()=>{
      const prior=this.db.prepare('SELECT * FROM reviews WHERE requestId=?').get(requestId)
      if(prior){
        check(prior.id===id && prior.actor===actor && prior.action===(action==='confirmResolve'?'resolve':action) && prior.reason===reason && prior.version===expectedVersion+(action==='confirmResolve'?2:1),'重复请求内容不同',409)
        return prior
      }
      const row=this.db.prepare('SELECT * FROM alerts WHERE id=?').get(id)
      check(row,'找不到提示',404)
      const combined=action==='confirmResolve'&&row.state==='pending'
      const reopen=action==='reopen'&&['resolved','falseAlarm'].includes(row.state)
      const next=combined?'resolved':reopen?'pending':transitions[row.state]?.[action]
      check(next && row.version===expectedVersion,'记录已变更，请重新查看',409)
      const insert=this.db.prepare('INSERT INTO reviews VALUES(?,?,?,?,?,?,?,?,?)')
      const now=this.clock()
      if(combined){
        insert.run('confirm:'+requestId,id,now,actor,'confirm','人工确认并处置',row.state,'confirmed',++row.version)
        row.state='confirmed'
      }
      insert.run(requestId,id,now,actor,combined?'resolve':action,reason,row.state,next,++row.version)
      this.db.prepare('UPDATE alerts SET state=?,version=? WHERE id=?').run(next,row.version,id)
      return this.db.prepare('SELECT * FROM reviews WHERE requestId=?').get(requestId)
    })
  }
  detail(id){
    const item=this.db.prepare('SELECT * FROM alerts WHERE id=?').get(id)
    check(item,'找不到提示',404)
    return {...JSON.parse(item.payload),state:item.state,version:item.version,
      reviews:this.db.prepare('SELECT * FROM reviews WHERE id=? ORDER BY version').all(id)}
  }
  daily(date,source,screen=false){
    check(validDay(date) && ['mock','local'].includes(source))
    if(source==='local' && this.autoSeedLocal && date===day(this.clock())) this.ensureLocalSeeds(date)
    const from=Date.parse(date+'T00:00:00+08:00'),to=from+86400000
    const counts={pending:0,confirmed:0,falseAlarm:0,resolved:0}
    const points={C1:0,C2:0,C3:0,C4:0},types={}
    const cameraHealth={
      C1:{cameraId:'C1',status:'normal',label:'画质正常',state:'ok'},
      C2:{cameraId:'C2',status:'normal',label:'画质正常',state:'ok'},
      C3:{cameraId:'C3',status:'normal',label:'画质正常',state:'ok'},
      C4:{cameraId:'C4',status:'normal',label:'画质正常',state:'ok'},
    }
    const seenHealth=new Set()
    const entries=this.db.prepare(`SELECT a.*,
      (SELECT after FROM reviews r WHERE r.id=a.id AND r.at<? ORDER BY version DESC LIMIT 1) AS final
      FROM alerts a WHERE source=? AND a.at>=? AND a.at<? ORDER BY at DESC,id`).all(to,source,from,to)
    const list=entries.map(row=>{
      const e=JSON.parse(row.payload)
      const st=row.final||'pending'
      counts[st]++
      points[e.cameraId]++
      types[e.kind]=(types[e.kind]||0)+1
      if((e.alertType==='camera_health'||String(e.kind||'').includes('设备维护'))&&!seenHealth.has(e.cameraId)){
        seenHealth.add(e.cameraId)
        if(st==='resolved'||st==='falseAlarm'){
          cameraHealth[e.cameraId]={cameraId:e.cameraId,status:'normal',label:'已检修正常',state:st,eventId:e.eventId,updatedAt:e.capturedAt}
        }else{
          cameraHealth[e.cameraId]={
            cameraId:e.cameraId,status:e.healthIssue||'blur',label:e.healthLabel||String(e.kind||'镜头异常').replace(/^设备维护\s*·\s*/,''),
            action:e.healthAction||'',state:st,eventId:e.eventId,updatedAt:e.capturedAt,
            ...(e.metrics?{metrics:e.metrics}:{}),
          }
        }
      }
      const {eventId,kind,orderId,cameraId,capturedAt}=e
      const healthMeta=e.alertType==='camera_health'?{alertType:'camera_health',healthIssue:e.healthIssue,healthLabel:e.healthLabel}:{}
      return screen ? {eventId,kind,orderId,cameraId,capturedAt,state:st,...healthMeta}
        : {...e,state:row.state,version:row.version}
    })
    const actions=this.db.prepare(`SELECT count(*) AS n FROM reviews JOIN alerts USING(id)
      WHERE source=? AND reviews.at>=? AND reviews.at<?`).get(source,from,to).n
    return {date,source,counts,actions,points,types,cameraHealth,list,screen,generatedAt:this.clock()}
  }
}
