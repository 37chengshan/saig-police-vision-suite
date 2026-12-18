import unittest
from engine import FULL, CrowdMonitor


class TestOrder01(unittest.TestCase):
    def test_four_tier_thresholds_and_crossing_flow(self):
        m = CrowdMonitor()
        limits = (40, 70, 90)
        # Blue -> Yellow -> Orange -> Red
        for idx, (cnt, expected_lvl) in enumerate([(20, 0), (50, 1), (80, 2), (105, 3)]):
            out = m.update([], zone=FULL, limits=limits, capacity=100, use_percent=True, stamp=1000.0 + idx, density={"count": cnt, "grid": [[0]], "method": "lite"})
            self.assertEqual(out["level"], expected_lvl)

        # Crossing flow in/out
        m2 = CrowdMonitor()
        zone = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]]
        outside = [{"kind": "person", "score": 0.9, "box": [0.10, 0.4, 0.22, 0.6]}]
        inside = [{"kind": "person", "score": 0.9, "box": [0.16, 0.4, 0.28, 0.6]}]
        m2.update(outside, zone=zone, stamp=10.0)
        out2 = m2.update(inside, zone=zone, stamp=11.0)
        self.assertEqual(out2["flow"]["in"], 1)

    def test_ten_minute_forecast(self):
        m = CrowdMonitor()
        out = None
        for i in range(6):
            out = m.update([], zone=FULL, limits=(40, 70, 90), capacity=100, use_percent=True, stamp=1000.0 + i * 2.0, density={"count": 30 + i * 3, "grid": [[0]], "method": "lite"})
        self.assertEqual(len(out["forecast10m"]), 10)
        self.assertGreaterEqual(out["forecast10m"][-1], out["people"])


if __name__ == "__main__":
    unittest.main()
