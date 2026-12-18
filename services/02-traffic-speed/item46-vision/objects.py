"""Object-only zero-shot competition. All labels are objects, never identities."""
import hashlib
from pathlib import Path
from functools import lru_cache
import math

PATH=Path(__file__).parent/'models/grounding'
WORDS={
 '06':(['long knife','machete','sword','dagger'],['umbrella','selfie stick','baguette','folding fan','walking cane','phone']),
 '08':(['full face costume mask','ski mask','oversized parcel','large sack','large box'],['surgical mask','hat','cap','sunglasses','scarf','wig'])
}


@lru_cache(1)
def model():
    import torch
    from transformers import AutoProcessor,AutoModelForZeroShotObjectDetection
    path=PATH/'model.safetensors'
    if not path.exists() or hashlib.sha256(path.read_bytes()).hexdigest()!='1a2412ef99bd74bcd3c2a246fa1e48581f8889a1300c9051974741314fc042f3':
        raise ValueError('物品模型未就绪，请核对 Grounding DINO 本地权重')
    torch.set_num_threads(4)
    proc=AutoProcessor.from_pretrained(PATH,local_files_only=True)
    device='cuda' if torch.cuda.is_available() else 'cpu'
    net=AutoModelForZeroShotObjectDetection.from_pretrained(PATH,local_files_only=True).to(device).eval()
    return proc,net


def detect(rgb,mode):
    import torch
    proc,net=model()
    positive,negative=WORDS[mode]
    labels=positive+negative
    prompt=' . '.join(labels)+' .'
    batch=proc(images=rgb,text=prompt,size={'shortest_edge':448,'longest_edge':704},return_tensors='pt').to(net.device)
    with torch.inference_mode():
        output=net(**batch)
    probs=output.logits[0].sigmoid()
    tokens=batch.input_ids[0].tolist()
    stop=proc.tokenizer.convert_tokens_to_ids('.')
    start=1
    scores=[]
    for i,token in enumerate(tokens):
        if token==stop:
            scores.append(probs[:,start:i].max(1).values)
            start=i+1
    if len(scores)!=len(labels):
        raise ValueError('物品模型词表不匹配')
    scores=torch.stack(scores,dim=1)
    score,idx=scores[:,:len(positive)].max(dim=1)
    neg=scores[:,len(positive):].max(dim=1).values
    boxes=output.pred_boxes[0]
    xy=boxes[:,:2]
    half=boxes[:,2:]*.5
    rects=torch.cat([xy-half,xy+half],dim=1).clip(0,1).tolist()
    rivals=[b for b,s in zip(rects,neg.tolist()) if s>=.27]
    found=[]
    from vision import overlap
    for i in score.argsort(descending=True).tolist():
        if score[i]<(.32 if mode=='06' else .38) or score[i]-neg[i]<.08:
            continue
        box=rects[i]
        if any(overlap(b,box)>.4 for b in rivals+[d['box'] for d in found]):
            continue
        kind='blade' if mode=='06' else 'cover' if idx[i]<2 else 'parcel'
        found.append(dict(kind=kind,box=box,score=round(float(score[i]),4)))
    return found


def attached(d,p):
    x,y,r,b=d['box']
    l,t,u,v=p['box']
    cx,cy=(x+r)/2,(y+b)/2
    if d['kind']=='cover':
        return l<cx<u and t<=cy<t+.35*(v-t)
    if not d.get('from') or not p.get('from'):
        return False
    # Compare displacement vectors: equal scalar speed includes opposite directions.
    item = (cx-d['from'][0], b-d['from'][1])
    person = ((u+l)/2-p['from'][0], v-p['from'][1])
    return (b-y >= .5*(v-t) and r-x >= .55*(u-l) and
            math.dist((cx,cy),((u+l)/2,(v+t)/2)) < .65*(v-t) and
            min(d['speed'],p['speed']) > .01 and
            math.dist(item, person) <= .55*math.hypot(*person))
