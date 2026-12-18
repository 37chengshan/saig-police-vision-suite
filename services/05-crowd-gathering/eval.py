"""Reproduce #05 unit tests & live demo video detection latency benchmark."""
import time, unittest
from pathlib import Path
import cv2 as cv
import numpy as np
from engine import PersonDetector

def main():
    suite = unittest.defaultTestLoader.discover(".", pattern="test_*.py")
    res = unittest.TextTestRunner(verbosity=2).run(suite)
    assert res.wasSuccessful(), "Unit tests failed"

    det = PersonDetector()
    for name in ("crowd_gathering.mp4", "normal_walk.mp4"):
        p = Path("demos") / name
        if not p.is_file():
            continue
        cap = cv.VideoCapture(str(p))
        times, counts = [], []
        for idx in range(0, 120, 12):
            cap.set(cv.CAP_PROP_POS_FRAMES, idx)
            ok, bgr = cap.read()
            if not ok:
                break
            t0 = time.perf_counter()
            boxes = det.detect(cv.cvtColor(bgr, cv.COLOR_BGR2RGB), threshold=0.32)
            times.append((time.perf_counter() - t0) * 1000)
            counts.append(len(boxes))
        cap.release()
        print(f"{name}: sampled {len(counts)} frames, counts={counts}, avg={np.mean(times):.1f} ms")

if __name__ == "__main__":
    main()
