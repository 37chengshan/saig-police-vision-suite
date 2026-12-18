"""Automated item crops. Pose is used to discard head pixels before embedding."""
from pathlib import Path
import hashlib
import cv2 as cv
import numpy as np
import onnxruntime as ort
from PIL import Image
from detect import Detector, image, MODEL
from engine import jpeg

class Regions:
    def __init__(self):
        self.detector=Detector()
        path=MODEL.with_name("pose.onnx")
        if hashlib.sha256(path.read_bytes()).hexdigest()!="9aeb635b83f86aea45cf45d85798f7eba1a162de8e0d721c44e54fe5eebaf47d":
            raise RuntimeError("请检查肩线模型")
        opts=ort.SessionOptions()
        opts.intra_op_num_threads=2
        self.pose=ort.InferenceSession(str(path),opts,providers=["CPUExecutionProvider"])

    def below_shoulders(self,rgb,rect):
        x,y,r,b=rect
        if b-y<75 or r-x<28:return None
        scale=max((r-x)/192,(b-y)/256)*1.25
        left=(x+r)/2-96*scale
        top=(y+b)/2-128*scale
        transform=np.float32([[scale,0,left],[0,scale,top]])
        tile=cv.warpAffine(rgb,transform,(192,256),flags=cv.INTER_LINEAR|cv.WARP_INVERSE_MAP)
        z=(tile-np.float32([123.675,116.28,103.53]))/np.float32([58.395,57.12,57.375])
        xs,ys=self.pose.run(None,{"input":z.transpose(2,0,1)[None]})
        # Only the shoulder line and hips are used. Skip uncertain or bent torsos.
        y_coords=ys[0].argmax(1)*scale/2+top
        confidence=np.minimum(xs[0].max(1),ys[0].max(1))
        if min(confidence[5:7])<.45 or min(confidence[11:13])<.35:return None
        shoulder=max(y_coords[5:7])
        hip=min(y_coords[11:13])
        if hip-shoulder<.12*(b-y) or shoulder<y:return None
        start=int(max(shoulder+.06*(b-y), y+.26*(b-y)))
        return start if start+24<b else None

    def extract(self,data):
        rgb=image(data)
        h,w=rgb.shape[:2]
        dets=self.detector.detect(rgb,.32)
        boxes=[(d["kind"],tuple(np.rint(np.array(d["box"])*[w,h,w,h]).astype(int))) for d in dets]
        exclusions=[]
        valid=[]
        for kind,(x,y,r,b) in boxes:
            if kind=="person":
                line=self.below_shoulders(rgb,(x,y,r,b))
                exclusions.append((x,y,r,line or b))
                if line:valid.append(("衣着",(x,line,r,b)))
            elif kind in ("backpack","umbrella","suitcase","bicycle","motorcycle"):
                valid.append(("物件",(x,y,r,b)))
        output=[]
        clean=rgb.copy()
        for x,y,r,b in exclusions:clean[y:b,x:r]=0
        for kind,(x,y,r,b) in valid:
            tile=clean[y:b,x:r]
            if min(tile.shape[:2])<24 or np.mean(np.max(tile,axis=2)>0)<.8:continue
            output.append((kind,jpeg(Image.fromarray(tile))))
        return output
