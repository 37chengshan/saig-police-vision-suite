"""Unit tests for Order #08 (YOLOX-S INT8 + MobileNetV3-Large + dynamic person-height scale, default-OFF & time window)."""
from __future__ import annotations

import base64
import tempfile
import unittest
from pathlib import Path

import cv2 as cv

from app import BoardStore
from camera_health import analyze_sequence_health
from order08_mask_parcel import MODEL_DIR, analyze_frame_08, analyze_sequence_08, is_time_in_window


class Order08MaskParcelTests(unittest.TestCase):
    def test_total_model_size_under_100mb(self):
        files = list(MODEL_DIR.glob("*.safetensors")) + list(MODEL_DIR.glob("*.onnx"))
        self.assertGreaterEqual(len(files), 2)
        total_mb = sum(f.stat().st_size for f in files) / 1e6
        self.assertLessEqual(total_mb, 100.0, f"Total weight {total_mb:.2f} MB exceeds 100 MB budget")

    def test_default_off_and_window_rules(self):
        img = cv.imread(str(Path(__file__).resolve().parent / "public" / "scenes" / "s08.jpg"))
        rgb = cv.cvtColor(img, cv.COLOR_BGR2RGB)
        r_off = analyze_sequence_08([rgb], enabled=False, start_hhmm="07:00", end_hhmm="23:00", check_hhmm="14:00", model_dir=MODEL_DIR)
        self.assertTrue(r_off["quiet"])
        self.assertFalse(r_off["prompt"])
        r_out = analyze_sequence_08([rgb], enabled=True, start_hhmm="18:00", end_hhmm="22:00", check_hhmm="14:00", model_dir=MODEL_DIR)
        self.assertTrue(r_out["quiet"])
        self.assertFalse(r_out["prompt"])
        self.assertTrue(is_time_in_window("23:30", "22:00", "06:00"))
        self.assertTrue(is_time_in_window("02:15", "22:00", "06:00"))
        self.assertFalse(is_time_in_window("14:00", "22:00", "06:00"))

    def test_oversized_parcel_and_normal_separation(self):
        base = Path(__file__).resolve().parent
        s08 = cv.cvtColor(cv.imread(str(base / "public" / "scenes" / "s08.jpg")), cv.COLOR_BGR2RGB)
        r_pos = analyze_frame_08(s08, enabled=True, in_window=True, model_dir=MODEL_DIR)
        self.assertFalse(r_pos["quiet"])
        self.assertTrue(r_pos["parcel_prompt"])
        self.assertTrue(any(b["kind"] == "parcel" and "占人高" in b["label"] for b in r_pos["boxes"]))
        self.assertLessEqual(r_pos["ms"], 1500.0)

        s01 = cv.cvtColor(cv.imread(str(base / "public" / "scenes" / "s01.jpg")), cv.COLOR_BGR2RGB)
        r_neg = analyze_frame_08(s01, enabled=True, in_window=True, model_dir=MODEL_DIR)
        self.assertFalse(r_neg["parcel_prompt"])
        self.assertFalse(r_neg["cover_prompt"])

    def test_lens_blur_demo_triggers_camera_health(self):
        cap = cv.VideoCapture(str(Path(__file__).resolve().parent / "demos" / "lens_blur_demo.mp4"))
        frames = []
        while len(frames) < 12:
            ok, bgr = cap.read()
            if not ok:
                break
            frames.append(cv.cvtColor(bgr, cv.COLOR_BGR2RGB))
        cap.release()
        self.assertGreaterEqual(len(frames), 4)
        res = analyze_sequence_health(frames, fps=4.0, persist_sec=1.0)
        self.assertFalse(res["healthy"])
        self.assertTrue(res["should_alert"])
        self.assertEqual(res["primary_issue"], "blur")

    def test_review_workflow(self):
        with tempfile.TemporaryDirectory() as td:
            store = BoardStore(Path(td) / "test.sqlite")
            jpg = (Path(__file__).resolve().parent / "public" / "scenes" / "s08.jpg").read_bytes()
            store.ingest({
                "eventId": "L08-UNIT-001", "cameraId": "C3", "capturedAt": "2026-12-18T14:00:00.000+08:00",
                "jpeg": base64.b64encode(jpg).decode("ascii"), "events": ["大件包裹随行"],
            })
            store.review("L08-UNIT-001", {"action": "confirm", "expectedVersion": 0, "requestId": "req-08-unit-01", "reason": "人工复核确认超大件箱体"})
            self.assertEqual(store.detail("L08-UNIT-001")["state"], "confirmed")


if __name__ == "__main__":
    unittest.main()
