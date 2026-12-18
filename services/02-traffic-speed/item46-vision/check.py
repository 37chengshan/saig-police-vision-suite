"""Check the archived predictions against COCO labels, never invoking inference."""
import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parent.parent
from evaluate import measure
from vision import AUX_MODEL, MODEL, PROFILE

data = json.loads((root / 'metrics' / 'report.json').read_bytes())
rows = data['rows']
summary = data['summary']
assert len({r['id'] for r in rows}) == len(rows) == 47
total_bytes = MODEL.stat().st_size + (AUX_MODEL.stat().st_size if AUX_MODEL.is_file() else 0)
assert total_bytes == summary['bytes'] <= 20 * 1024 * 1024
assert hashlib.sha256(MODEL.read_bytes()).hexdigest() == PROFILE['sha256'] == summary['sha256']
if PROFILE.get('aux_sha256') and AUX_MODEL.is_file():
    assert hashlib.sha256(AUX_MODEL.read_bytes()).hexdigest() == PROFILE['aux_sha256'] == summary['aux_sha256']
assert PROFILE['threshold'] == summary['threshold']
# Per-class calibrated predictions are already thresholded in archived rows (min threshold <= class min)
actual = measure(rows, summary.get('measure_threshold', summary['threshold']))
assert actual['overall'] == summary['overall'] and actual['overall']['gt'] == 371
assert actual['by_class'] == summary['by_class']
print(json.dumps(dict(**actual['overall'], total_mib=round(total_bytes / 1048576, 2), max_ms=max(r['ms'] for r in rows))))
