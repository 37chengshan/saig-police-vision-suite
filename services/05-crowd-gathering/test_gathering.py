import io
import unittest
from datetime import datetime, timezone, timedelta
import cv2 as cv
import numpy as np
from engine import FULL, GatheringTracker, in_window
from app import create, find_clusters


def make_people(coords):
    return [{"kind": "person", "score": 0.9, "box": [x - 0.02, y - 0.12, x + 0.02, y]} for x, y in coords]


class TestOrder05(unittest.TestCase):
    def setUp(self):
        self.base = datetime(2026, 12, 18, 14, 0, 0, tzinfo=timezone(timedelta(hours=8))).timestamp()

    def test_surge_detected(self):
        t = GatheringTracker()
        counts = [1, 1, 6, 6]
        events = []
        for i, n in enumerate(counts):
            coords = [(0.1 + 0.08 * k, 0.5) for k in range(n)]
            res = t.update(make_people(coords), zone=FULL, stamp=self.base + i * 2.0, frame=f"s{i}")
            events.extend(res["events"])
        self.assertIn("人数突增", events)

    def test_loitering_detected(self):
        t = GatheringTracker()
        coords = [(0.40 + (k % 3) * 0.03, 0.50 + (k // 3) * 0.04) for k in range(6)]
        events = []
        for i in range(64):
            res = t.update(make_people(coords), zone=FULL, stamp=self.base + i * 2.0, frame=f"l{i}")
            events.extend(res["events"])
        self.assertIn("持续围聚", events)

    def test_whitelist_polygon_and_quiet_window(self):
        t = GatheringTracker()
        exclude = [[0.5, 0.0], [1.0, 0.0], [1.0, 1.0], [0.5, 1.0]]
        coords = [(0.65 + (k % 3) * 0.05, 0.5) for k in range(8)]
        for i in range(5):
            res = t.update(make_people(coords), zone=FULL, exclude=exclude, stamp=self.base + i * 2.0, frame=f"w{i}")
            self.assertEqual(res["effective"], 0)
            self.assertEqual(res["events"], [])
        self.assertTrue(in_window("23:45", "23:30", "01:30"))
        self.assertTrue(in_window("00:30", "23:30", "01:30"))
        self.assertFalse(in_window("02:00", "23:30", "01:30"))

    def test_cluster_requires_both_people_and_dwell_duration(self):
        # 6 people tightly clustered together
        boxes = [[0.40 + (i % 3) * 0.04, 0.40, 0.44 + (i % 3) * 0.04, 0.62] for i in range(6)]
        # Only 2.4s dwell -> observing only, NOT confirmed gathering
        c1, conf1, obs1 = find_clusters(boxes, dwells=[2.4] * 6, min_pts=5, min_dwell_sec=5.0)
        self.assertEqual(len(c1), 1)
        self.assertFalse(c1[0]["confirmed"])
        self.assertEqual(len(conf1), 0)
        self.assertEqual(len(obs1), 6)

        # 5 of 6 people stayed >= 5.2s -> confirmed gathering
        c2, conf2, obs2 = find_clusters(boxes, dwells=[5.6, 5.4, 5.3, 5.2, 5.1, 1.5], min_pts=5, min_dwell_sec=5.0)
        self.assertEqual(len(c2), 1)
        self.assertTrue(c2[0]["confirmed"])
        self.assertEqual(c2[0]["stillCount"], 5)
        self.assertEqual(len(conf2), 6)
        self.assertEqual(len(obs2), 0)

    def test_walking_group_passing_through_never_triggers_alert(self):
        class MockWalkDet:
            model_path = type("P", (), {"name": "mock.onnx"})()
            size_mb = 1.0
            def __init__(self):
                self.step = 0
            def detect(self, rgb, threshold=0.22, nms=0.62):
                # 6 pedestrians walking steadily left-to-right across the frame over 8 seconds
                cx = 0.12 + self.step * 0.045
                self.step += 1
                return [
                    {"kind": "person", "score": 0.9, "box": [cx + (i % 3) * 0.03, 0.45, cx + (i % 3) * 0.03 + 0.04, 0.65]}
                    for i in range(6)
                ]

        app = create(detector=MockWalkDet())
        cli = app.test_client()
        hdr = {"Origin": "http://127.0.0.1", "X-Desk": "1"}
        img = np.full((180, 320, 3), 140, dtype=np.uint8)
        _, buf = cv.imencode(".jpg", img)
        for i in range(16):
            r = cli.post("/api/detect-frame", base_url="http://127.0.0.1", headers=hdr, data={
                "frame": (io.BytesIO(buf.tobytes()), "f.jpg"),
                "minPeople": "5",
                "minDwellSec": "5",
                "videoTime": f"{i * 0.5:.2f}",
                "reset": "1" if i == 0 else "0",
            })
            self.assertEqual(r.status_code, 200)
            self.assertFalse(r.get_json()["alert"])


if __name__ == "__main__":
    unittest.main()
