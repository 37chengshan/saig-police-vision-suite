"""Local event policies. Never infer movement from one still."""
import math
from datetime import datetime, timezone, timedelta

import cv2 as cv
import numpy as np

VEHICLES = {"bicycle","motorcycle","car","truck","bus"}


def at(d):
    x,y,r,b=d["box"]
    return ((x+r)/2,b)


def inside(d,polygon):
    return cv.pointPolygonTest(np.asarray(polygon,np.float32),at(d),False)>=0


def in_window(t,start,end):
    if not (t and start and end) or start == end:
        return False
    if any(len(v) != 5 or v[2] != ':' or not (v[:2]+v[3:]).isdigit()
           or v[:2] > '23' or v[3:] > '59' for v in (start,end)):
        raise ValueError('时段须为 HH:MM')
    return start <= t < end if start < end else t >= start or t < end


def evaluate(seq,result,req,rgb):
    mode=req.get("mode")
    if not mode:
        return {}
    stamp=seq.last
    clock=datetime.fromtimestamp(stamp,timezone(timedelta(hours=8))).strftime("%H:%M") if stamp is not None else None
    window=in_window(clock,req.get("start"),req.get("end"))
    boxes=result["objects"]
    pedestrians=[d for d in boxes if d["kind"]=="person"]
    bikes={"bicycle","motorcycle"} if req.get("electric") else {"bicycle"}
    vehicles=[d for d in boxes if d["kind"] in VEHICLES]
    info: dict = {"motor":sum(d["kind"] not in bikes for d in vehicles),
          "bike":sum(d["kind"] in bikes for d in vehicles),"walk":len(pedestrians)}
    for d in vehicles:
        d["group"]="bike" if d["kind"] in bikes else "motor"
    flags=set()
    if mode=="02":
        def mounted(p,v):
            x,y,r,b=p['box']
            l,t,u,z=v['box']
            return (v['kind'] in ('bicycle','motorcycle') and min(r,u)-max(x,l)>.55*(r-x)
                    and y<t<b<z and (b-y)>.45*(z-t))
        riders=[p for p in pedestrians if any(mounted(p,v) for v in vehicles)]
        pedestrians=[p for p in pedestrians if p not in riders]
        info.update(walk=len(pedestrians),riders=len(riders))
        walk=req.get("walk") or [[0,0],[1,0],[1,1],[0,1]]
        bike_limit=float(req.get("bikeSpeedLimit", 15.0))
        motor_limit=float(req.get("motorSpeedLimit", 20.0))
        overspeed_list=[]
        for d in vehicles:
            sp=float(d.get("speed_kmh", 0.0))
            d["overspeed"]=False
            if d.get("entered"):
                flags.add("车辆驶入禁行区")
            if d["kind"] in bikes and inside(d, walk) and sp > bike_limit:
                d["overspeed"]=True
                overspeed_list.append(d)
                flags.add("非机动车超速穿行")
            elif d["kind"] not in bikes and (d["inside"] or inside(d, walk)) and sp > motor_limit:
                d["overspeed"]=True
                overspeed_list.append(d)
                flags.add("机动车超速穿行")
            if (d["kind"] in bikes and d.get("speed",0)>1.5*(d["box"][3]-d["box"][1]) and inside(d,walk)
                and sum(math.dist(at(p),at(d))<2.5*(d["box"][2]-d["box"][0]) for p in pedestrians)>=2):
                flags.add("非机动车快速穿行")
        info["occupied"]=sum(d["inside"] for d in vehicles)
        info["overspeedCount"]=len(overspeed_list)
    elif mode=="01":
        if result["level"]:
            flags.add(["蓝","黄","橙","红"][result["level"]]+"级客流提示")
    elif mode == '05':
        conf = req.get('config', {})
        exclude = req.get('exclude') or []
        valid = [p for p in pedestrians if p['inside'] and not (exclude and inside(p, exclude))]
        info['effective'] = len(valid)
        if window or stamp is None:
            seq.active = []
            seq.stationary.clear()
            if window:
                info.update(quiet=True, info='活动时段静默')
        else:
            tracks = {p['track'] for p in valid}
            seq.stationary = {k:v for k,v in seq.stationary.items() if k in tracks}
            history = getattr(seq, 'active', [])
            if history and stamp - history[-1][0] > 2:
                history = []
            seq.active = [(t,n) for t,n in history if stamp-t <= conf.get('span',30)]
            seq.active.append((stamp, len(valid)))
            base = seq.active[0][1]
            limit = max(base + conf.get('delta',5), base * (1+conf.get('ratio',50)/100))
            if len(seq.active) >= 3 and min(n for _,n in seq.active[-2:]) >= limit:
                flags.add('人数突增')
            still = [p for p in valid if p.get('still',0) >= conf.get('stay',120)]
            if any(sum(math.dist(at(p),at(q)) <= .23 for q in still) >= conf.get('minPeople',6) for p in still):
                flags.add('持续围聚')
            info['info'] = f'白名单外 {len(valid)} 人，窗口起点 {base} 人，持续停留 {len(still)} 人'
    elif mode=="06":
        props=[d for d in boxes if d["kind"]=="blade"]
        if props:
            flags.add("疑似长刀类物品")
            info["focus"]=max(props,key=lambda d:d["score"])
    elif mode == '08':
        pairs = {}
        if req.get('enabled') is True and window:
            from objects import attached
            excluded = req.get('exclude') or []
            previous = getattr(seq, 'cover_pairs', {})
            people = [p for p in pedestrians if p['inside'] and not (excluded and inside(p,excluded))]
            for d in boxes:
                if d['kind'] not in ('cover','parcel'):
                    continue
                for p in people:
                    if not attached(d,p):
                        continue
                    if d['kind'] == 'parcel':
                        flags.add('大件包裹随行')
                    else:
                        key = (p['track'],d['track'])
                        pairs[key] = previous.get(key,stamp)
                        duration = min(stamp-pairs[key],p['still'])
                        info['info'] = f'遮挡物停留 {duration:g} / 15 秒'
                        if duration >= 15:
                            flags.add('遮挡物持续停留')
        else:
            info.update(quiet=True,info='提示已关闭')
            seq.stationary.clear()
            seq.prev = []
        seq.cover_pairs = pairs
    elif mode in ('03','04'):
        from pose import skeleton, fall, conflict
        bodies = {}
        for p in pedestrians:
            if p['inside']:
                pose = skeleton(rgb,p)
                if pose:
                    bodies[p['track']] = pose
        info['poses'] = len(bodies)
        if mode == '03':
            duration = req.get('duration',10)
            candidates = [(track,b['lying']) for track,b in bodies.items()]
            if fall(seq,stamp,candidates,duration):
                flags.add('疑似倒地持续')
            if stamp is None:
                info['info'] = '单图无法确认持续时间，请人工核对'
            elif seq.falls:
                start, count, _ = min(seq.falls.values())
                seconds = stamp - start
                info.update(seconds=seconds, consecutive=count,
                            info=f'卧姿连续 {count} 张，已持续 {seconds:g} 秒；至少 3 张且超过 {duration} 秒提示')
            else:
                info['info'] = '未见明确卧姿，遮挡时请人工核对'
        else:
            if conflict(seq,stamp,bodies):
                flags.add('疑似肢体冲突')
            info['info'] = ('手臂接近，等待回撤与相对位移' if any(
                v[3] is not None for v in getattr(seq,'interactions',{}).values()) else '未见连续冲突动作')
    events=sorted(flags-seq.flags)
    if mode in ('03','04') or (mode=='02' and '车辆驶入禁行区' in flags):
        events=sorted(flags)
    seq.flags=flags
    return dict(events=events,**info)
