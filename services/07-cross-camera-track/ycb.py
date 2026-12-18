"""YCB CC BY 4.0 holdout. No tuning on this collection."""
import io,tarfile,time,json,sys
from pathlib import Path
from PIL import Image,ImageEnhance
from engine import Index,Encoder,ROOT,jpeg,row

def views(path):
    with tarfile.open(path,mode="r|gz") as archive:
        for item in archive:
            if not item.name.lower().endswith(".jpg"):continue
            with Image.open(io.BytesIO(archive.extractfile(item).read())) as im:
                w,h=im.size
                yield item.name,im.crop((int(.31*w),int(.21*h),int(.72*w),int(.83*h)))

def run():
    idx=Index(Encoder())
    queries=[]
    rows=[]
    expected={}
    keys={}
    source=Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/"models/ycb"
    for p in sorted(source.glob("*.tgz")):
        images=views(p)
        ref,im=next(images)
        queries.append((p.stem,jpeg(im),ref))
        for i,(cam,exposure) in enumerate(zip(["C3","C1","C4","C2"],[.65,1.15,.85,1.35])):
            filename,im=next(images)
            data=jpeg(ImageEnhance.Brightness(im).enhance(exposure))
            r=row(data,cam,f"2026-12-18T1{3+i}:00:00")
            keys[r["id"]]=filename
            expected[r["id"]]=p.stem
            rows.append(r)
    assert len(rows)==32
    idx.insert(rows)
    results=[]
    for name,pic,reference in queries:
        start=time.perf_counter()
        hits=idx.query(picture=pic)["hits"]
        elapsed=time.perf_counter()-start
        found=sum(expected[h["id"]]==name for h in hits)
        results.append(dict(ref=reference,found=found,returned=len(hits),sec=elapsed,
                            hits=[keys[h["id"]] for h in hits]))
    print(sum(r["found"] for r in results),"/ 32, returned",sum(r["returned"] for r in results),max(r["sec"] for r in results))
    (ROOT/"docs"/("ycb-holdout.json" if len(sys.argv)>1 else "ycb.json")).write_text(json.dumps(dict(gallery=keys,queries=results),indent=2)+"\n")

if __name__=="__main__":run()
