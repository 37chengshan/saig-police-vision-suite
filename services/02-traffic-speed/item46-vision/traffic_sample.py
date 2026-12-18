"""Deterministic pre-inference sampling. Keep local copies private."""
import hashlib
import json
from collections import defaultdict
from pathlib import Path
from zipfile import ZipFile

import os
BASE=Path(os.environ.get('COCO_VAL_DIR','./datasets/coco2017'))
GROUP={1:'person',2:'bike',3:'motor',4:'motor',6:'motor',8:'motor'}


def source(base):
    labels=base/'annotations/instances_val2017.json'
    if labels.exists():
        doc=json.loads(labels.read_bytes())
    else:
        with ZipFile(base/'raw/annotations_trainval2017.zip') as f:
            doc=json.loads(f.read('annotations/instances_val2017.json'))
    info={i['id']:i for i in doc['images'] if i['license']==4 and i.get('flickr_url')}
    anns=defaultdict(list)
    for a in doc['annotations']:
        if a['image_id'] in info and a['category_id'] in GROUP:
            anns[a['image_id']].append(a)
    # Predeclare eligibility: Flickr CC BY 2.0, non-crowd annotations only;
    # include all sizes, sample distinct image ids by stratum before seeing predictions.
    keys=sorted([k for k in anns if not any(a['iscrowd'] for a in anns[k])],
                key=lambda k: hashlib.sha256(f'T01-02-{k}'.encode()).digest())
    chosen=[]
    for group in ('bike','motor','person'):
        chosen.extend([k for k in keys if k not in chosen and any(
            GROUP[a['category_id']]==group for a in anns[k])][:24])
    return [(info[k],anns[k]) for k in chosen]


def pictures(base):
    folder=base/'val2017'
    path=base/'raw/val2017.zip'
    with ZipFile(path) if path.exists() else __import__('contextlib').nullcontext() as z:
        for i,(info,anns) in enumerate(source(base)):
            name=info['file_name']
            data=z.read('val2017/'+name) if z else (folder/name).read_bytes()
            yield i,info,anns,data


if __name__=='__main__':
    target=Path('runs/review')
    target.mkdir(parents=True,exist_ok=True)
    for i,meta,_,data in pictures(BASE):
        (target/f'{i:02}-{meta["file_name"]}').write_bytes(data)
        print(i,meta['id'])
