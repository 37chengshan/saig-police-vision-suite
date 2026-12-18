"""Score raw metrics from the latest lightweight benchmark (<20MB models)."""
import json, sys
from pathlib import Path

root = Path(__file__).parent / "docs"
order = sys.argv[1]
data = json.loads((root / "ycb-holdout-lite.json").read_text())
rows = data["queries"]
assert len(rows) == 8
passed = sum(r["found"] for r in rows) / 32 >= 0.8
elapsed = max(r["sec"] for r in rows)
print(order, passed, elapsed)
sys.exit(0 if (elapsed <= 60 if "time" in sys.argv else passed) else 1)
