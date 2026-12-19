"""#06 部署能力单元测试：多后端接口、多视频源分类、camera_health 画面健康检测。"""
from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from engine.backends import SUPPORTED_BACKENDS, decode_dfine_outputs, preprocess_detector_input, preprocess_verifier_crop
from engine.camera_health import analyze_frame_health, analyze_sequence_health
from engine.video_source import UnifiedVideoSource, classify_source


class TestDeploymentModules(unittest.TestCase):
    def test_supported_backends_complete(self):
        for name in ("onnx", "openvino", "tensorrt", "coreml", "rknn", "ascend", "tflite", "pytorch"):
            self.assertIn(name, SUPPORTED_BACKENDS)

    def test_preprocess_and_decode(self):
        img = Image.fromarray(np.full((480, 640, 3), 120, dtype=np.uint8))
        x = preprocess_detector_input(img, size=640)
        self.assertEqual(x.shape, (1, 3, 640, 640))
        c = preprocess_verifier_crop(img, [0.2, 0.2, 0.5, 0.5], input_size=224)
        self.assertEqual(c.shape, (1, 3, 224, 224))
        logits = np.full((1, 5, 80), -8.0, dtype=np.float32)
        logits[0, 0, 43] = 2.0  # sigmoid(2.0) ~= 0.8808
        boxes = np.array([[[0.5, 0.5, 0.2, 0.2]] * 5], dtype=np.float32)
        out = decode_dfine_outputs(logits, boxes, min_score=0.5)
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["class_id"], 43)
        self.assertGreater(out[0]["score"], 0.85)

    def test_camera_health_normal_dark_frozen(self):
        rng = np.random.default_rng(7)
        sharp = rng.integers(30, 225, size=(240, 320, 3), dtype=np.uint8)
        m_ok, _ = analyze_frame_health(sharp)
        self.assertEqual(m_ok["issues"], [])

        covered = np.full((240, 320, 3), 8, dtype=np.uint8)
        m_cov, _ = analyze_frame_health(covered)
        self.assertIn("occlusion", m_cov["issues"])

        dark = rng.integers(0, 34, size=(240, 320, 3), dtype=np.uint8)
        m_dark, _ = analyze_frame_health(dark)
        self.assertIn("dark", m_dark["issues"])

        frozen_seq = analyze_sequence_health([sharp.copy() for _ in range(6)], fps=2.0, persist_sec=1.5)
        self.assertFalse(frozen_seq["healthy"])
        self.assertEqual(frozen_seq["primary_issue"], "frozen")

    def test_usb_tcp_port_no_conflict_with_service_02(self):
        from server.app import USB_TCP_PORT
        self.assertNotEqual(USB_TCP_PORT, 3048)
        self.assertEqual(USB_TCP_PORT, 3049)

    def test_video_source_classification_and_image_dir(self):
        self.assertEqual(classify_source("0"), "usb")
        self.assertEqual(classify_source("/dev/video0"), "usb")
        self.assertEqual(classify_source("rtsp://admin:pass@192.168.1.64:554/Streaming/Channels/101"), "stream")
        self.assertEqual(classify_source("rtmp://127.0.0.1/live/cam1"), "stream")
        self.assertEqual(classify_source("http://192.168.1.64/live/index.m3u8"), "stream")
        self.assertEqual(classify_source("http://192.168.1.64/ISAPI/Streaming/channels/101/picture"), "http_snapshot")

        with tempfile.TemporaryDirectory() as td:
            p1 = Path(td) / "a.jpg"
            p2 = Path(td) / "b.jpg"
            Image.fromarray(np.full((64, 64, 3), 90, dtype=np.uint8)).save(p1)
            Image.fromarray(np.full((64, 64, 3), 140, dtype=np.uint8)).save(p2)
            self.assertEqual(classify_source(td), "image_dir")
            self.assertEqual(classify_source(str(p1)), "image_file")
            pkts = list(UnifiedVideoSource(td, source_id="TEST-DIR", fps=5.0))
            self.assertEqual(len(pkts), 2)
            self.assertEqual([p.label for p in pkts], ["a.jpg", "b.jpg"])


if __name__ == "__main__":
    unittest.main()
