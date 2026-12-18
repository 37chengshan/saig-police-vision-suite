"""Reproduce #07 48-photo real multi-camera appearance recall & query latency."""
import json, time
from pathlib import Path
from engine import Encoder, Index, fixtures

def main():
    repo = Path(__file__).resolve().parent
    manifest = json.loads((repo / "fixtures/real_manifest.json").read_text(encoding="utf-8"))
    idx = Index(Encoder())
    fx = fixtures()
    idx.insert([r for r, _ in fx])
    expected = {r["id"]: lbl for r, lbl in fx}
    found, returned, max_ms = 0, 0, 0.0
    for m in manifest:
        t0 = time.perf_counter()
        res = idx.query(picture=(repo / "fixtures/real_queries" / m["query"]).read_bytes(), minimum=0.38)
        ms = (time.perf_counter() - t0) * 1000
        max_ms = max(max_ms, ms)
        f = sum(1 for h in res["hits"] if expected[h["id"]] == m["id"])
        found += f
        returned += len(res["hits"])
        print(f"  {m['id']:22s}: {f}/4 found (returned {len(res['hits'])}, {ms:.1f} ms)")
    print(f"REAL 48-PHOTO RECALL: {found}/{len(fx)} = {found/len(fx)*100:.1f}% | max={max_ms:.1f} ms")
    assert found / len(fx) >= 0.80, "Recall below 80%"

if __name__ == "__main__":
    main()
