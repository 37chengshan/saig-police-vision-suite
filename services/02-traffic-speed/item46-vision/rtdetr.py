"""Optional local alternative backbone. Never downloads assets."""
from pathlib import Path
import hashlib
from vision import TYPES, overlap


def merge_views(full,extra,threshold,tiles):
    # One vote per view. Motor subclasses can disagree; riders and bikes must not merge.
    groups={'person':'person','bicycle':'bike','motorcycle':'motor','car':'motor','truck':'motor','bus':'motor'}
    clusters=[]
    for source,items in enumerate((full,extra)):
        for d in sorted(items,key=lambda o:-o['score']):
            label=groups.get(d['kind'])
            if not label:
                continue
            iou,i=max(((overlap(d['box'],c[0]['box']),i) for i,c in enumerate(clusters)
                       if groups[c[0]['kind']]==label),default=(0,-1))
            if iou<.4:
                clusters.append([d,source,None])
            elif source!=clusters[i][1] and clusters[i][2] is None:
                clusters[i][2]=d
    results=[]
    for a,source,b in clusters:
        score=a['score']
        box=a['box']
        if b:
            total=score+b['score']
            box=[(x*score+y*b['score'])/total for x,y in zip(box,b['box'])]
            score=min(1.,total/2+.05)
        elif source:
            score-=.15 if tiles else .05
        if score>=threshold:
            results.append(dict(kind=a['kind'],score=round(score,4),box=box))
    return results

class RTDetector:
    def __init__(self,name='rtdetr',view='single'):
        import torch
        from transformers import AutoModelForObjectDetection, RTDetrImageProcessor

        self.view=view
        digests={
            'rtdetr':'5263d5521eff3e356f6cd8a371fd5dfb891725beda5f713674f79669115cdc64',
            'dfine':'19246b6d70c175d552752c8b7fac9b37516d8b14df2476a2cfd174837fc4df37',
            'dfine-traffic':'ba3a0d727e79255550e5a8dba6e06af7b33697047bce28935c2c1ef6c88a3f4d',
        }
        path=Path(__file__).parent/'models'/name
        with (path/'model.safetensors').open('rb') as weights:
            if hashlib.file_digest(weights,'sha256').hexdigest()!=digests[name]:
                raise ValueError(f'请检查 {name} 权重')
        torch.set_num_threads(4)
        self.device='cuda' if torch.cuda.is_available() else 'mps' if torch.backends.mps.is_available() else 'cpu'
        self.proc=RTDetrImageProcessor.from_pretrained(path,local_files_only=True)
        self.model=AutoModelForObjectDetection.from_pretrained(path,local_files_only=True).eval().to(self.device)

    def _predict(self,images,side,threshold):
        inp=self.proc(images=images,size={'width':side,'height':side},return_tensors='pt').to(self.device)
        import torch
        with torch.inference_mode():
            raw=self.model(**inp)
        preds=self.proc.post_process_object_detection(raw,threshold=threshold)
        return [[dict(kind=TYPES[c],score=round(s,4),box=box) for c,s,box in zip(
            pred['labels'].tolist(),pred['scores'].tolist(),pred['boxes'].clip(0,1).tolist()) if c in TYPES]
            for pred in preds]

    def detect(self,rgb,threshold=.35):
        if self.view=='single':
            return self._predict([rgb],640,threshold)[0]
        floor=min(threshold,.25)
        full=self._predict([rgb],640,floor)[0]
        if self.view=='multi':
            extra=self._predict([rgb],832,floor)[0]
        else:
            h,w=rgb.shape[:2]
            cw,ch=round(.6*w),round(.6*h)
            origins=[(x,y) for x in (0,w-cw) for y in (0,h-ch)]
            crops=[rgb[y:y+ch,x:x+cw] for x,y in origins]
            extra=[]
            for (x,y),items in zip(origins,self._predict(crops,448,floor)):
                for d in items:
                    l,t,r,b=d['box']
                    if ((x and l<.02) or (y and t<.02) or (x+cw<w and r>.98) or (y+ch<h and b>.98)):
                        continue
                    if (r-l)*(b-t)*cw*ch<=.05*w*h:
                        d['box']=[(x+l*cw)/w,(y+t*ch)/h,(x+r*cw)/w,(y+b*ch)/h]
                        extra.append(d)
        return merge_views(full,extra,threshold,self.view=='tiles')
