"""Time-window evaluation. Synthetic probes are reported separately."""
import copy
import json
from vision import Sequence, image
from rules import evaluate

ZONE=[[.5,0],[1,0],[1,1],[.5,1]]
MOTOR={'car','truck','motorcycle','bus','bicycle'}


def triggered(s,boxes,t,frame,zone):
    r=s.update(boxes,zone,stamp=t,frame=frame)
    return '车辆驶入禁行区' in evaluate(s,r,{'mode':'02'},None)['events']


def synthetic(rows):
    # Replay translated detection and ground-truth coordinates, never labeled as actual captures.
    hits=total=0
    for row in rows:
        candidates=[d for d in row['truth'] if d['kind'] in ('bike','motor')]
        if not candidates:
            continue
        target=max(candidates,key=lambda d:d['box'][2]-d['box'][0])
        x,y,r,b=target['box']
        width=r-x
        s=Sequence()
        total+=1
        responses=[]
        for t in range(9):
            delta=.5-(x+r)/2+(t-4)*width/8
            boxes=copy.deepcopy(row['predictions'])
            from vision import overlap
            boxes=[d for d in boxes if d['kind'] in MOTOR and overlap(d['box'],target['box'])>=.5]
            for d in boxes:
                d['box'][0]+=delta
                d['box'][2]+=delta
            if triggered(s,boxes,t,str(t),ZONE):
                responses.append(t)
        hits+=int(any(abs(t-4)<=1 for t in responses))
    # Deterministic jitter near boundary, 3600 one-second intervals.
    import math
    s=Sequence()
    fp=0
    for t in range(3601):
        x=.47+.018*math.sin(t*.079)+.014*math.cos(t*.21)
        fp+=int(triggered(s,[dict(kind='car',box=[x-.1,.3,x+.1,.6])],t,str(t),ZONE))
    return dict(synthetic_only=True,translated_hits=hits,translated_targets=total,
                translated_recall=round(hits/max(total,1),4),jitter_fp_per_simulated_hour=fp)


def evaluate_sequences(path,net,rows,threshold):
    out={'synthetic':synthetic(rows),'observed':None}
    if not path:
        return out
    import hashlib
    from datetime import datetime
    manifest=json.loads(path.read_text())
    hits=events=fp=seconds=0
    for sample in manifest:
        if sample['source']!='consented-stills' or not sample['approval']:
            raise ValueError('需要授权的非监控定时抓拍')
        s=Sequence()
        remaining=list(sample['entry_seconds'])
        events+=len(remaining)
        last=None
        for index,item in enumerate(sample['frames']):
            dt=datetime.fromisoformat(item['at'])
            if dt.tzinfo is None:
                raise ValueError('缺少时区')
            t=dt.timestamp()
            if last is None:
                origin=t
            else:
                if not 0<t-last<=2:
                    raise ValueError('非连续抓拍')
                seconds+=t-last
            last=t
            raw=(path.parent/item['file']).read_bytes()
            boxes=net.detect(image(raw),threshold)
            if triggered(s,boxes,t,hashlib.sha256(raw).hexdigest(),sample['zone']):
                match=min(remaining,key=lambda x:abs(t-origin-x),default=None)
                if match is not None and abs(t-origin-match)<=1:
                    hits+=1
                    remaining.remove(match)
                else:
                    fp+=1
    out['observed']=dict(hits=hits,events=events,recall=hits/events if events else None,
                         false_positives=fp,seconds=seconds,fp_per_hour=fp*3600/seconds if seconds else None)
    return out
