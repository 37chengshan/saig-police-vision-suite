import io
import unittest
import numpy as np
from PIL import Image
from engine import FULL, CrowdMonitor, decode_image, decode_image_with_meta, fuse_photo_count
from app import create


def _make_gps_exif_jpeg(width: int = 320, height: int = 240) -> bytes:
    im = Image.fromarray(np.full((height, width, 3), 128, dtype=np.uint8))
    exif = Image.Exif()
    exif[0x8825] = {1: "N", 2: (30.0, 35.0, 22.0)}
    buf = io.BytesIO()
    im.save(buf, format="JPEG", exif=exif.tobytes(), quality=85)
    raw = buf.getvalue()
    # Ensure raw bytes also carry literal GPSLatitude marker for belt-and-suspenders coverage
    if b"GPSLatitude" not in raw:
        com_payload = b"ExifGPSLatitudeTest"
        com_seg = b"\xff\xfe" + (len(com_payload) + 2).to_bytes(2, "big") + com_payload
        raw = raw[:2] + com_seg + raw[2:]
    return raw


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

    def test_dual_segment_adaptive_photo_fusion(self):
        # < 75: exact D-FINE-XL ROI box count
        c_low, raw_low, mode_low = fuse_photo_count(det_count=18, est_raw=31.4, is_dfine=True)
        self.assertEqual(c_low, 18)
        self.assertEqual(raw_low, 18.0)
        self.assertEqual(mode_low, "dfine-xl-roi")

        # >= 95: LiteCrowdFPN density integral
        c_high, raw_high, mode_high = fuse_photo_count(det_count=72, est_raw=142.6, is_dfine=True)
        self.assertEqual(c_high, 143)
        self.assertAlmostEqual(raw_high, 142.6, places=2)
        self.assertEqual(mode_high, "lite-crowd-fpn")

        # 75..95 midpoint (85.0 -> alpha=0.5): smooth linear blend
        c_mid, raw_mid, mode_mid = fuse_photo_count(det_count=65, est_raw=85.0, is_dfine=True)
        self.assertEqual(mode_mid, "adaptive-blend")
        self.assertAlmostEqual(raw_mid, 75.0, places=2)
        self.assertEqual(c_mid, 75)

    def test_gps_exif_silent_strip_and_analyze_photo_api(self):
        gps_jpg = _make_gps_exif_jpeg()
        rgb, stripped = decode_image_with_meta(gps_jpg)
        self.assertTrue(stripped)
        self.assertEqual(rgb.shape, (240, 320, 3))
        self.assertEqual(decode_image(gps_jpg).shape, (240, 320, 3))

        app = create()
        client = app.test_client()
        resp = client.post(
            "/api/analyze-photo",
            base_url="http://127.0.0.1:3171",
            headers={"Origin": "http://127.0.0.1:3171", "X-Desk": "1"},
            data={"file": (io.BytesIO(gps_jpg), "gps_test.jpg")},
            content_type="multipart/form-data",
        )
        self.assertEqual(resp.status_code, 200, resp.get_data(as_text=True))
        body = resp.get_json()
        self.assertTrue(body["exifStripped"])
        self.assertIn(body["fusionMode"], ("dfine-xl-roi", "detector-roi", "adaptive-blend", "lite-crowd-fpn"))
        self.assertIsInstance(body["boxes"], list)
        self.assertLessEqual(body["ms"], 1000.0)


if __name__ == "__main__":
    unittest.main()
