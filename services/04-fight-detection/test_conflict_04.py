"""Unit tests for Order #04 (15.91 MB offline S3D conflict model, blank workspace, 11-frame chain & CSV/ZIP export)."""
from __future__ import annotations

import base64
import io
import tempfile
import unittest
import zipfile
from pathlib import Path

import cv2 as cv
import numpy as np

from app import BoardStore, Order04Server, encode_preview_jpeg
from order04_conflict import MODEL_DIR, analyze_sequence_full, score_clip


def make_test_jpeg(seed: int) -> bytes:
    rng = np.random.default_rng(seed)
    rgb = rng.integers(30, 220, (240, 320, 3), dtype=np.uint8)
    return encode_preview_jpeg(rgb, max_w=320, quality=85)


class Order04ConflictTests(unittest.TestCase):
    def test_clean_blank_startup_no_fake_records(self):
        with tempfile.TemporaryDirectory() as td:
            store = BoardStore(Path(td) / "clean.sqlite")
            rep = store.daily("2026-12-18", "local")
            self.assertEqual(len(rep["list"]), 0)
            self.assertEqual(rep["actions"], 0)

    def test_model_weight_under_20mb(self):
        wf = MODEL_DIR / "conflict04_model.safetensors"
        cf = MODEL_DIR / "conflict04_config.json"
        self.assertTrue(wf.is_file())
        self.assertTrue(cf.is_file())
        size_mb = wf.stat().st_size / 1e6
        self.assertLessEqual(size_mb, 20.0)

    def test_local_cpu_inference_under_1s(self):
        rng = np.random.default_rng(4)
        frames = [rng.integers(0, 255, (180, 240, 3), dtype=np.uint8) for _ in range(16)]
        score_clip(frames, MODEL_DIR, tta=False)
        res = score_clip(frames, MODEL_DIR, tta=False)
        self.assertLessEqual(res["ms"], 1000.0)

    def test_analyze_sequence_full_outputs_boxes_heatmap_and_11_frames(self):
        jpgs = [make_test_jpeg(100 + r) for r in range(-5, 6)]
        rgbs = [cv.cvtColor(cv.imdecode(np.frombuffer(b, np.uint8), cv.IMREAD_COLOR), cv.COLOR_BGR2RGB) for b in jpgs]
        out = analyze_sequence_full(rgbs, MODEL_DIR)
        self.assertEqual(len(out["frame_scores"]), 11)
        self.assertEqual(len(out["boxes"]), 11)
        self.assertEqual(len(out["heats"]), 11)
        self.assertEqual([e["role"] for e in out["evidence_window"]], list(range(-5, 6)))

    def test_before5_trigger_after5_evidence_chain_review_and_exports(self):
        with tempfile.TemporaryDirectory() as td:
            store = BoardStore(Path(td) / "test.sqlite")
            ev_id = "L04-UNIT-001"
            trig_jpg = make_test_jpeg(200)
            store.ingest({
                "eventId": ev_id,
                "cameraId": "C3",
                "capturedAt": "2026-12-18T08:15:05+08:00",
                "jpeg": base64.b64encode(trig_jpg).decode("ascii"),
                "events": ["疑似肢体冲突"],
                "score": 0.97,
            })
            for role in [-5, -4, -3, -2, -1, 1, 2, 3, 4, 5]:
                ts = f"2026-12-18T08:15:{5 + role:02d}+08:00"
                store.append_evidence(ev_id, {
                    "role": role,
                    "capturedAt": ts,
                    "jpeg": base64.b64encode(make_test_jpeg(210 + role)).decode("ascii"),
                })
            det = store.detail(ev_id)
            self.assertEqual([e["role"] for e in det["evidence"]], list(range(-5, 6)))
            store.review(ev_id, {"action": "confirm", "expectedVersion": 0, "requestId": "req-unit-confirm-01", "reason": "人工复核确认"})
            self.assertEqual(store.detail(ev_id)["state"], "confirmed")

            csv_raw = store.export_csv("2026-12-18", "local")
            self.assertTrue(csv_raw.startswith(b"\xef\xbb\xbf"))
            self.assertIn(ev_id.encode("utf-8"), csv_raw)

            zip_raw = store.export_zip(ev_id)
            self.assertIsNotNone(zip_raw)
            with zipfile.ZipFile(io.BytesIO(zip_raw)) as zf:
                names = zf.namelist()
                self.assertIn("summary.json", names)
                self.assertEqual(len([n for n in names if n.startswith("frames/")]), 11)

    def test_gps_exif_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            store = BoardStore(Path(td) / "gps.sqlite")
            bad = make_test_jpeg(300) + b"GPSLatitude=30.5"
            with self.assertRaises(ValueError):
                store.ingest({
                    "eventId": "L04-GPS-001",
                    "cameraId": "C1",
                    "capturedAt": "2026-12-18T08:15:05+08:00",
                    "jpeg": base64.b64encode(bad).decode("ascii"),
                })

    def test_real_video_decode_and_inference(self):
        with tempfile.TemporaryDirectory() as td:
            mp4 = Path(td) / "clip.mp4"
            vw = cv.VideoWriter(str(mp4), cv.VideoWriter_fourcc(*"mp4v"), 4.0, (320, 180))
            for r in range(-5, 7):
                bgr = cv.imdecode(np.frombuffer(make_test_jpeg(400 + r), np.uint8), cv.IMREAD_COLOR)
                vw.write(cv.resize(bgr, (320, 180)))
            vw.release()
            srv = Order04Server(Path(td) / "srv.sqlite", MODEL_DIR)
            out = srv.analyze_video_request({
                "videoBase64": base64.b64encode(mp4.read_bytes()).decode("ascii"),
                "cameraId": "C3",
                "filename": "clip.mp4",
            })
            self.assertEqual(out["frame_count"], 12)
            self.assertEqual(len(out["frames"]), 12)
            self.assertLessEqual(out["ms"], 1500.0)


if __name__ == "__main__":
    unittest.main()
