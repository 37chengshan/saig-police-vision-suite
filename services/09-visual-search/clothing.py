"""COCO val2017. No source image, text caption or label is passed to SigLIP2."""
import io,json,sys,time,csv
from pathlib import Path
from engine import Image,Index,Encoder,ROOT,row
from regions import Regions

def select(folder):
    ann=json.loads((folder/"annotations/instances_val2017.json").read_text())
    people={}
    # Recreational photography, public Flickr CC BY 2.0 only.
    sports={a["image_id"] for a in ann["annotations"] if a["category_id"] in [31,32,33,34,35,36,37,38,39,40,41,42,43]}
    for a in ann["annotations"]:
        if a["category_id"]==1:people.setdefault(a["image_id"],[]).append(a)
    return [m for m in ann["images"] if m["license"]==4 and m["id"] in sports and
            len(people.get(m["id"],[]))==1 and people[m["id"]][0]["bbox"][3]>110]

def extract(folder):
    reg=Regions()
    meta=select(folder)
    print("photos",len(meta),flush=True)
    rows=[]
    for m in meta:
        parts=reg.extract((folder/"val2017"/m["file_name"]).read_bytes())
        for k,data in parts:
            if k=="衣着":
                rows.append((m["id"],data))
                break
    return rows

if __name__=="__main__":
    folder=Path(sys.argv[1])
    rows=extract(folder)
    print("encoded crops",len(rows),flush=True)
    sheet=Image.new("RGB",(1000,140*((len(rows)+9)//10)),"#eef1f0")
    for i,(key,data) in enumerate(rows):
        im=Image.open(io.BytesIO(data));im.thumbnail((98,138))
        sheet.paste(im,(i%10*100,i//10*140))
    sheet.save("/tmp/ab-clothing.jpg")
    print([i for i,_ in rows])
    if len(sys.argv)>2:
        spec=json.loads((ROOT/"docs/clothes-key.json").read_text())
        idx=Index(Encoder())
        sample=[(row(data,"C1","2026-12-18T14:30:00"),key) for key,data in rows if key in spec["approved"]]
        labels={r["id"]:key for r,key in sample}
        idx.insert([r for r,key in sample])
        results=[]
        for q,expected in spec["queries"].items():
            start=time.perf_counter()
            top=[labels[h["id"]] for h in idx.query(q)["hits"]]
            results.append(dict(q=q,expected=expected,top=top,hit=bool(set(top)&set(expected)),sec=time.perf_counter()-start))
        print(sum(r["hit"] for r in results),max(r["sec"] for r in results))
        (ROOT/"docs/clothing.json").write_text(json.dumps(results,indent=2,ensure_ascii=False)+"\n")
        with (ROOT/"docs/ATTRIBUTION.csv").open("w") as f:
            out=csv.writer(f,lineterminator="\n")
            out.writerow(["COCO val2017","Flickr source","license","change"])
            for m in select(folder):
                if m["id"] in spec["approved"]:
                    out.writerow([m["id"],m["flickr_url"],"https://creativecommons.org/licenses/by/2.0/","clothing crop, local test only"])
