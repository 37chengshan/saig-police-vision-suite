"""Count by integrated density in the selected region, not the number of visible bodies."""
from functools import lru_cache
from pathlib import Path
import hashlib
import cv2 as cv
import numpy as np

WEIGHT=Path(__file__).parent/'models/dmcount.onnx'


@lru_cache(1)
def model():
    if not WEIGHT.is_file() or hashlib.sha256(WEIGHT.read_bytes()).hexdigest()!='3e5a6c65a35f68f3115b23483f07cd7f0c1e7ad3c87db39638f1184852d96197':
        raise ValueError('未找到校验通过的密集计数模型')
    return cv.dnn.readNetFromONNX(str(WEIGHT))


def dm_grid(rgb):
    net=model()
    crop=cv.resize(rgb,(512,512)).astype(np.float32)/255
    norm=(crop-np.array([.485,.456,.406],np.float32))/np.array([.229,.224,.225],np.float32)
    net.setInput(cv.dnn.blobFromImage(norm))
    return net.forward().reshape(64,64).clip(0)


def regional(grid,zone):
    h,w=grid.shape
    mask=np.zeros((h,w),np.uint8)
    cv.fillPoly(mask,[np.rint(np.array(zone)*[w-1,h-1]).astype(np.int32)],1)
    grid=grid*mask
    count=float(grid.sum())
    if (h,w)!=(64,64):
        grid=cv.resize(grid,(64,64),interpolation=cv.INTER_AREA)
        if count:
            grid*=count/max(float(grid.sum()),1e-9)
    return round(count),grid.round(4).tolist()


def estimate(rgb,zone,force=True):
    grid=dm_grid(rgb)
    # A distant crowd can have zero visible full bodies. Route on density, not box count.
    if not force and grid.sum()<10:
        return None
    count,heat=regional(grid,zone)
    return {'count':count,'grid':heat,'method':'dmcount'}
