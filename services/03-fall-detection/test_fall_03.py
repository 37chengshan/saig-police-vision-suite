"""Unit tests for Order #03 (<=20 MB offline fall detection, body-only skeleton, duration gate & #10 board schema)."""
from __future__ import annotations

import base64
import tempfile
import unittest
from pathlib import Path

import cv2 as cv
import numpy as np

from app import BoardStore, Order03Server
from order03_fall import MODEL_DIR, analyze_sequence_full, extract_observation


class Order03FallTests(unittest.TestCase):
    def test_total_model_size_under_20mb(self):
        files = list(MODEL_DIR.glob("*.onnx")) + list(MODEL_DIR.glob("*.safetensors"))
        self.assertGreaterEqual(len(files), 2, "Need detector + pose ONNX models")
        total_mb = sum(f.stat().st_size for f in files) / 1e6
        self.assertLessEqual(total_mb, 20.0, f"Total weight {total_mb:.2f} MB exceeds 20 MB limit")

    def test_offline_inference_and_body_only_joints(self):
        img = cv.imread(str(Path(__file__).resolve().parent / "public" / "scenes" / "s03.jpg"))
        rgb = cv.cvtColor(img, cv.COLOR_BGR2RGB)
        obs, _, ms = extract_observation(rgb, None, MODEL_DIR)
        self.assertLessEqual(ms, 2000.0)
        if obs is not None:
            self.assertEqual(len(obs["joints"]), 12, "Must expose ONLY 12 body joints (COCO 5..16), zero face keypoints")

    def test_alert_carries_screenshot_time_location_and_review(self):
        with tempfile.TemporaryDirectory() as td:
            store = BoardStore(Path(td) / "test.sqlite")
            jpg = (Path(__file__).resolve().parent / "public" / "scenes" / "s03.jpg").read_bytes()
            store.ingest({
                "eventId": "L03-UNIT-001", "cameraId": "C3", "capturedAt": "2026-12-18T08:15:12.000+08:00",
                "jpeg": base64.b64encode(jpg).decode("ascii"), "score": 0.92, "durationSec": 11.0,
            })
            det = store.detail("L03-UNIT-001")
            self.assertEqual(det["cameraId"], "C3")
            self.assertTrue(det["capturedAt"].startswith("2026-12-18"))
            self.assertEqual(len(det["evidence"]), 1)
            store.review("L03-UNIT-001", {"action": "confirm", "expectedVersion": 0, "requestId": "req-03-unit-01", "reason": "人工复核确认倒地"})
            self.assertEqual(store.detail("L03-UNIT-001")["state"], "confirmed")

    def test_gps_exif_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            store = BoardStore(Path(td) / "gps.sqlite")
            bad = (Path(__file__).resolve().parent / "public" / "scenes" / "s03.jpg").read_bytes() + b"GPSLatitude=30.5"
            with self.assertRaises(ValueError):
                store.ingest({"eventId": "L03-GPS-1", "cameraId": "C1", "capturedAt": "2026-12-18T08:15:12.000+08:00", "jpeg": base64.b64encode(bad).decode("ascii")})


if __name__ == "__main__":
    unittest.main()
