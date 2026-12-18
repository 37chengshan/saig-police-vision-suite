"""Reproduce #01 JHU-CROWD++ 30-image holdout & local CPU latency benchmark."""
import argparse, hashlib, json, time
from pathlib import Path
import cv2 as cv
import numpy as np
from engine import DensityEstimator

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", type=Path, required=True, help="Path to local JHU-CROWD++ dataset containing manifest.json")
    args = ap.parse_args()
    manifest = json.loads((args.data_dir / "manifest.json").read_text(encoding="utf-8"))
    calibration = {Path(m["file"]).name for m in manifest["calibration_60"]}
    holdout = set(manifest["counts"]) - calibration
    chosen = []
    for lo, hi in [(10, 40), (40, 200), (200, float("inf"))]:
        grp = [n for n in holdout if lo <= manifest["counts"][n] < hi]
        chosen.extend(sorted(grp, key=lambda n: hashlib.sha256(("T01-blind-" + n).encode()).digest())[:10])
    disk = {p.name: p for p in args.data_dir.rglob("*.jpg")}
    est = DensityEstimator()
    errs, dense_errs, mss = [], [], []
    for n in chosen:
        rgb = cv.cvtColor(cv.imread(str(disk[n])), cv.COLOR_BGR2RGB)
        truth = manifest["counts"][n]
        t0 = time.perf_counter()
        pred = est.estimate_region(rgb)["count"]
        mss.append((time.perf_counter() - t0) * 1000)
        err = abs(pred - truth) / max(truth, 1)
        errs.append(err)
        if truth >= 200:
            dense_errs.append(err)
    print(f"All 30 holdout: median={np.median(errs)*100:.1f}%, MAPE={np.mean(errs)*100:.1f}%, <=10%: {sum(e<=0.10 for e in errs)}/30")
    print(f"Dense >=200 (10 imgs): median={np.median(dense_errs)*100:.1f}%, MAPE={np.mean(dense_errs)*100:.1f}%, <=10%: {sum(e<=0.10 for e in dense_errs)}/10")
    print(f"Local CPU latency: avg={np.mean(mss):.1f} ms, max={np.max(mss):.1f} ms")

if __name__ == "__main__":
    main()
