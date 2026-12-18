"""One-command local #02 evaluation. All reported boxes include small objects."""
import argparse
import hashlib
import json
import time
from pathlib import Path
from collections import Counter
import numpy as np
from traffic_sample import BASE, GROUP, pictures
from vision import Detector, image, overlap

# Frozen before inference, after inspecting the Flickr photo contact sheet.
IDS=[261888,242287,76547,414510,210299,577932,11149,119516,259830,571857,472623,
     76416,301135,301376,426166,343934,542625,205289,362682,531036,227511,37751,
     415536,469192,566758,280710,89556,423617,542423,534673,98392,405279,182441,
     51938,507015,579635,516677,329827,38210,209829]
LABELS={'person':'person','bicycle':'bike','motorcycle':'motor','car':'motor','bus':'motor','truck':'motor'}


def samples(base):
    for _,meta,ann,data in pictures(base):
        if meta['id'] not in IDS:
            continue
        w,h=meta['width'],meta['height']
        truth=[]
        for a in ann:
            x,y,bw,bh=a['bbox']
            truth.append(dict(kind=GROUP[a['category_id']],box=[x/w,y/h,(x+bw)/w,(y+bh)/h]))
        yield meta,data,truth


def measure(records,threshold):
    ref,pred,correct=Counter(),Counter(),Counter()
    exact=0
    for row in records:
        truth=row['truth']
        ref.update(item['kind'] for item in truth)
        used=set()
        found=[d for d in row['predictions'] if d['score']>=threshold and d['kind'] in LABELS]
        for d in sorted(found,key=lambda x:-x['score']):
            label=LABELS[d['kind']]
            pred[label]+=1
            iou,idx=max(((overlap(d['box'],a['box']),i) for i,a in enumerate(truth)
                         if i not in used and label==a['kind']),default=(0,-1))
            if iou>=.5:
                used.add(idx)
                correct[label]+=1
        exact+=int(len(found)==len(used)==len(truth))
    def metrics(gt,p,tp):
        return dict(gt=gt,tp=tp,fp=p-tp,fn=gt-tp,precision=round(tp/max(p,1),4),
                    recall=round(tp/max(gt,1),4),accuracy=round(tp/max(gt+p-tp,1),4),
                    f1=round(2*tp/max(gt+p,1),4))
    return dict(images=len(records),exact=exact,threshold=threshold,
                overall=metrics(ref.total(),pred.total(),correct.total()),
                by_class={k:metrics(ref[k],pred[k],correct[k]) for k in ['motor','bike','person']})


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--root',type=Path,default=BASE)
    p.add_argument('--model',choices=['yolox','rtdetr','dfine'],default='yolox')
    p.add_argument('--view',choices=['single','multi','tiles'],default='single')
    p.add_argument('--threshold',type=float,help='same confidence threshold as the review desk')
    p.add_argument('--sequences',type=Path,help='approved still-image sequence manifest')
    args=p.parse_args()
    threshold=args.threshold if args.threshold is not None else {'rtdetr':.45,'dfine':.6,'yolox':.35}[args.model]
    if not .05<=threshold<=.95:
        p.error('threshold must be between 0.05 and 0.95')
    if args.model!='yolox':
        from rtdetr import RTDetector
        net=RTDetector(args.model,args.view)
    else:
        if args.view!='single':
            p.error('multi-view inference requires dfine or rtdetr')
        net=Detector()
    dummy=np.random.default_rng(123).integers(0,256,(640,640,3),dtype=np.uint8)
    for _ in range(3):
        net.detect(dummy)
    rows=[]
    for meta,data,truth in samples(args.root):
        t=time.perf_counter()
        found=net.detect(image(data),threshold)
        rows.append(dict(id=meta['id'],source=meta['flickr_url'],sha256=hashlib.sha256(data).hexdigest(),
                         truth=truth,predictions=found,ms=round((time.perf_counter()-t)*1000,2)))
    if [r['id'] for r in rows]!=IDS:
        raise RuntimeError('COCO subset incomplete')
    elapsed=[r['ms'] for r in rows]
    summary=measure(rows,threshold)
    summary.update(model=args.model,view=args.view,device=getattr(net,'device','cpu'),first_ms=elapsed[0],max_ms=max(elapsed),
                   p95_ms=round(float(np.percentile(elapsed,95)),2))
    from traffic_sequences import evaluate_sequences
    summary['sequences']=evaluate_sequences(args.sequences,net,rows,threshold)
    out=Path('runs')/(args.model if args.view=='single' else args.model+'-'+args.view)
    out.mkdir(parents=True,exist_ok=True)
    import csv
    with (out/'ATTRIBUTION.csv').open('w',encoding='utf-8-sig') as file:
        table=csv.writer(file)
        table.writerow(['COCO id','Flickr file','Flickr page','license','usage'])
        for row in rows:
            pic=row['source'].split('/')[-1].split('_')[0]
            table.writerow([row['id'],row['source'],'https://www.flickr.com/photo.gne?id='+pic,'CC BY 2.0','local evaluation only; verify author before display'])
    (out/'predictions.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2))
    (out/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2))
    print(json.dumps(summary,ensure_ascii=False,indent=2))

if __name__=='__main__':
    main()
