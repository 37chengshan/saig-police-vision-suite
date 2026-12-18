import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Store} from './store.js'
import {createApp} from './server.js'

const date='2026-12-18'
const start=Date.parse(date+'T10:00:00+08:00')
const input=(action,expectedVersion,num,reason='')=>({action,expectedVersion,requestId:'request-'+num,reason})
test('18 条模拟提示、复核、幂等、跨日与落库恢复',()=>{
  const dir=mkdtempSync(join(tmpdir(),'board-'))
  let now=start
  const db=join(dir,'db')
  const s=new Store(db,()=>now)
  const review=(id,...args)=>s.review(id,input(...args),'值班席 A')
  assert.equal(s.detail('E04').evidence.length,11)
  assert.deepEqual(s.daily(date,'mock').points,{C1:5,C2:5,C3:4,C4:4})
  assert.throws(()=>review('E01','resolve',0,0,'越级'))
  assert.throws(()=>review('E02','falseAlarm',0,1,' '))
  const receipt=review('E01','confirm',0,2)
  assert.deepEqual(review('E01','confirm',0,2),receipt)
  assert.throws(()=>review('E01','falseAlarm',0,3,'并发'))
  review('E01','resolve',1,4,'结束')
  review('E02','falseAlarm',0,5,'演练')
  review('E03','confirm',0,6)
  const report=s.daily(date,'mock')
  assert.deepEqual(report.counts,{pending:15,confirmed:1,falseAlarm:1,resolved:1})
  assert.equal(report.actions,4)
  now+=86400000
  review('E03','resolve',1,7,'次日')
  s.db.close()
  const after=new Store(db,()=>now)
  assert.deepEqual(after.daily(date,'mock').counts,report.counts)
  assert.equal(after.daily('2026-12-19','mock').actions,1)
  assert.equal(after.detail('E03').reviews.length,2)
  after.db.close()
  rmSync(dir,{recursive:true})
})
test('大屏接口隔离与跨源拒绝',async()=>{
  const s=new Store(':memory:',()=>start)
  const screen=createApp(s,{screen:true})
  const headers={host:'127.0.0.1','content-type':'application/json'}
  const res=await screen.request('/api/reports/daily',{headers})
  assert.equal(res.status,200)
  assert.doesNotMatch(await res.text(),/evidence|assetId|reviews|jpeg/)
  for(const path of ['/api/assets/x','/api/alerts/E01','/vision.html'])
    assert.equal((await screen.request(path,{headers})).status,404)
  assert.equal((await screen.request('/api/alerts/E01/reviews',{headers,method:'POST'})).status,404)
  assert.equal((await createApp(s).request('/api/alerts',{headers:{...headers,origin:'https://example.com'}})).status,403)
  s.db.close()
})
test('检索候选导入保持人工待复核，重复回执不增加计数',async()=>{
  const s=new Store(':memory:',()=>start)
  const e={eventId:'L07-01',schemaVersion:1,source:'local',cameraId:'C1',orderId:'07',capturedAt:new Date(start).toISOString()}
  const mock=Buffer.from([255,216,1,2,255,217]).toString('base64')
  assert.throws(()=>s.ingest(e,''))
  s.ingest(e,mock)
  assert.ok(s.ingest(e,mock).duplicate)
  assert.throws(()=>s.ingest({...e,orderId:'09'},mock))
  assert.equal(s.daily(date,'local').counts.pending,1)
  s.db.close()
})
test('合并确认处置写两条记录，重新复核只追加',()=>{
  const s=new Store(':memory:',()=>start)
  const order=input('confirmResolve',0,1,'客流回落')
  for(let i=0;i<2;i++)s.review('E01',order,'值班席 A')
  assert.equal(s.detail('E01').reviews.length,2)
  s.review('E01',input('reopen',2,2,'补充核对'),'值班席 B')
  assert.equal(s.detail('E01').state,'pending')
  assert.deepEqual(s.detail('E01').reviews.map(r=>r.after),['confirmed','resolved','pending'])
  s.db.close()
})
test('单端口私网认证、同源页面和接口、无越权写入',async()=>{
  const s=new Store(':memory:',()=>start)
  const host='192.168.50.9'
  const pass=crypto.randomUUID()
  const app=createApp(s,{host,pass})
  const headers={host:host+':3047',origin:'http://'+host+':3047'}
  assert.equal((await app.request('/api/alerts',{headers})).status,401)
  headers.authorization='Basic '+Buffer.from('desk:'+pass).toString('base64')
  for(const path of ['/','/api/alerts','/api/reports/daily','/api/alerts/E01']){
    assert.equal((await app.request(path,{headers})).status,200)
  }
  headers['content-type']='application/json'
  assert.equal((await app.request('/api/alerts',{headers,method:'POST',body:'{}'})).status,403)
  const res=await app.request('/api/alerts/E03/reviews',{method:'POST',headers,body:JSON.stringify(input('confirm',0,9))})
  assert.equal((await res.json()).actor,'值班席 B')
  s.db.close()
})
test('本机 PNG 标识字节往返、证据前后排序、截止日界',async()=>{
  const s=new Store(':memory:',()=>start)
  const app=createApp(s)
  const headers={host:'127.0.0.1','content-type':'application/json'}
  // A 1x1 PNG with an ancillary iTXt label before IEND.
  const {crc32}=await import('node:zlib')
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  function tagged(text){
    const tag=Buffer.from('iTXtAIGC\0\0\0\0\0'+text)
    const size=Buffer.alloc(4),crc=Buffer.alloc(4)
    size.writeUInt32BE(tag.length-4)
    crc.writeUInt32BE(crc32(tag))
    return Buffer.concat([png.subarray(0,-12),size,tag,crc,png.subarray(-12)]).toString('base64')
  }
  const make=(role)=>({schemaVersion:1,source:'local',eventId:'L04-test',orderId:'04',cameraId:'C1',role,
    capturedAt:new Date(Date.parse('2026-12-18T23:59:59+08:00')+role*1000).toISOString(),jpeg:tagged('人工标识测试'+role)})
  const send=(url,e)=>app.request(url,{method:'POST',headers,body:JSON.stringify(e)})
  assert.equal((await send('/api/alerts',make(0))).status,200)
  assert.equal((await send('/api/alerts/L04-test/evidence',make(-2))).status,200)
  assert.equal((await send('/api/alerts/L04-test/evidence',{...make(-1),capturedAt:make(-3).capturedAt})).status,400)
  for(const r of [1,-1,2,-2,3,-3,4,-4,5,-5])assert.equal((await send('/api/alerts/L04-test/evidence',make(r))).status,200)
  const ev=s.detail('L04-test').evidence
  assert.deepEqual(ev.map(x=>x.role),[-5,-4,-3,-2,-1,0,1,2,3,4,5])
  const resp=await app.request('/api/assets/'+ev[5].assetId,{headers})
  assert.equal(Buffer.from(await resp.arrayBuffer()).toString('base64'),make(0).jpeg)
  assert.equal((await send('/api/alerts',{...make(1),eventId:'L04-next'})).status,200)
  assert.equal(s.daily('2026-12-18','local').list.length,1)
  assert.equal(s.daily('2026-12-19','local').list.length,1)
  s.db.close()
})

test('本机提示保留事件分支、点位、时间、截图摘要和聚集曲线，必须人工复核',()=>{
  const s=new Store(':memory:',()=>start)
  for(const [orderId,signal] of [['03','疑似倒地持续'],['05','人数突增'],['08','遮挡物持续停留']]){
    const capturedAt=new Date(start).toISOString(),eventId='L'+orderId+'-proof'
    const curve=[[start/1000-2,1],[start/1000-1,7],[start/1000,7]]
    s.ingest({schemaVersion:1,source:'local',eventId,orderId,cameraId:'C3',capturedAt,curve,
      events:[signal,'无关字段']},'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB')
    const e=s.detail(eventId)
    assert.deepEqual([e.kind,e.cameraId,e.state,e.evidence[0].capturedAt],[signal,'C3','pending',capturedAt])
    assert.match(e.evidence[0].sha256,/^[a-f0-9]{64}$/)
    assert.deepEqual(e.curve,curve)
    assert.equal(e.reviews.length,0)
  }
  s.db.close()
})

test('镜头异常 alertType=camera_health 上报落库、检修擦洗闭环留痕与点位状态汇总',()=>{
  const s=new Store(':memory:',()=>start)
  const mockJpg=Buffer.from([255,216,1,2,255,217]).toString('base64')
  const capturedAt=new Date(start).toISOString()
  const ev={
    schemaVersion:1,source:'local',eventId:'L07-CH-blur01',orderId:'07',cameraId:'C3',capturedAt,
    alertType:'camera_health',healthIssue:'blur',healthLabel:'镜头模糊',healthAction:'建议擦镜头或重新对焦',
    metrics:{sharpness_lap:6.1,occlusion_pct:2.1,brightness:101.7}
  }
  const r1=s.ingest(ev,mockJpg)
  assert.equal(r1.eventId,'L07-CH-blur01')
  assert.ok(s.ingest(ev,mockJpg).duplicate)
  const before=s.daily(date,'local')
  assert.equal(before.cameraHealth.C3.status,'blur')
  assert.equal(before.cameraHealth.C3.label,'镜头模糊')
  assert.equal(before.cameraHealth.C1.status,'normal')
  const det=s.detail('L07-CH-blur01')
  assert.equal(det.alertType,'camera_health')
  assert.equal(det.kind,'设备维护 · 镜头模糊')
  s.review('L07-CH-blur01',input('confirmResolve',0,20,'已派人检修擦洗镜头'),'值班席 A')
  const after=s.daily(date,'local')
  assert.equal(after.cameraHealth.C3.status,'normal')
  assert.equal(after.cameraHealth.C3.label,'已检修正常')
  assert.equal(after.counts.resolved,1)
  assert.equal(after.actions,2)
  s.db.close()
})

test('3147 无图大屏对镜头异常与实时巡视视频接口严格物理隔离',async()=>{
  const s=new Store(':memory:',()=>start)
  const mockJpg=Buffer.from([255,216,1,2,255,217]).toString('base64')
  s.ingest({
    schemaVersion:1,source:'local',eventId:'L09-CH-rain01',orderId:'09',cameraId:'C4',
    capturedAt:new Date(start).toISOString(),alertType:'camera_health',healthIssue:'raindrop',
    healthLabel:'雨滴水渍',healthAction:'建议擦镜头或开启雨刷/加热'
  },mockJpg)
  const screen=createApp(s,{screen:true})
  const headers={host:'127.0.0.1','content-type':'application/json'}
  const res=await screen.request('/api/reports/daily?date='+date+'&source=local',{headers})
  assert.equal(res.status,200)
  const text=await res.text()
  assert.doesNotMatch(text,/evidence|assetId|reviews|jpeg/)
  const data=JSON.parse(text)
  assert.equal(data.cameraHealth.C4.status,'raindrop')
  assert.equal(data.cameraHealth.C4.label,'雨滴水渍')
  assert.equal((await screen.request('/demos/c1_people.mp4',{headers})).status,404)
  assert.equal((await screen.request('/api/camera-health',{headers,method:'POST',body:JSON.stringify({jpeg:mockJpg})})).status,404)
  s.db.close()
})
