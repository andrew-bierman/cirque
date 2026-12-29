import random
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    Image = None

import check_screenshot_quality as c

REPO = Path(__file__).resolve().parents[3]
LIVE_MACOS = REPO / "docs/app-store/screenshots/macos/03-map.png"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
# Permanent assertions use fixtures: the live docs PNG will be replaced by a
# good capture, and downscaled copies of the 1.0 blank / a good map stay valid.
MACOS = FIXTURES / "blank-map-macos-1.0.png"
IPHONE = FIXTURES / "good-map-iphone.png"


@unittest.skipIf(Image is None, "Pillow not installed")
class CheckerTests(unittest.TestCase):
    def blank_for(self, path, preset):
        img = Image.open(path)
        return c.is_blank_map(img, c.PRESETS[preset])

    def test_real_blank_macos_map_rejected(self):
        blank, reason, m = self.blank_for(MACOS, "framed-macos")
        print(f"macos/03-map.png: {m} -> {reason}")
        self.assertTrue(blank)

    def test_real_iphone_map_accepted(self):
        blank, reason, m = self.blank_for(IPHONE, "framed-ios")
        print(f"iphone-6-9/03-map.png: {m} -> {reason}")
        self.assertFalse(blank)

    def test_live_macos_map_status_report_only(self):
        """Reports (never asserts) whether the committed macOS map is blank."""
        if not LIVE_MACOS.is_file():
            self.skipTest("live macOS map missing")
        blank, reason, m = c.is_blank_map(Image.open(LIVE_MACOS), c.PRESETS["framed-macos"])
        print(f"LIVE docs macos/03-map.png: {'BLANK' if blank else 'ok'} {m} ({reason})")

    def test_auto_preset_picks_macos_for_framed_size(self):
        self.assertEqual(c.auto_preset((2880, 1800)), "framed-macos")
        self.assertEqual(c.auto_preset((1440, 900)), "framed-macos")
        self.assertEqual(c.auto_preset((1320, 2868)), "raw-ios")

    def test_cli_exit_codes(self):
        self.assertEqual(c.main(["--preset", "framed-macos", str(MACOS)]), 1)
        self.assertEqual(c.main(["--preset", "framed-ios", str(IPHONE)]), 0)

    def test_solid_color_rejected(self):
        img = Image.new("RGB", (1000, 1000), (80, 80, 80))
        self.assertTrue(c.is_blank_map(img, c.PRESETS["raw-ios"])[0])

    def test_noisy_image_accepted(self):
        rnd = random.Random(1)
        img = Image.new("RGB", (400, 400))
        img.putdata([tuple(rnd.randrange(256) for _ in range(3)) for _ in range(400 * 400)])
        self.assertFalse(c.is_blank_map(img, c.PRESETS["raw-ios"])[0])

    def test_mostly_flat_with_small_pins_rejected(self):
        img = Image.new("RGB", (1000, 1000), (80, 80, 80))
        for x in range(100, 160):
            for y in range(500, 540):
                img.putpixel((x, y), (255, 255, 255))
        self.assertTrue(c.is_blank_map(img, c.PRESETS["raw-ios"])[0])

    def test_smooth_gradient_accepted(self):
        img = Image.new("RGB", (1000, 1000))
        img.putdata([((x * 255) // 999, (y * 255) // 999, 128) for y in range(1000) for x in range(1000)])
        self.assertFalse(c.is_blank_map(img, c.PRESETS["raw-ios"])[0])

    def _dark_textured(self, noise):
        rnd = random.Random(3)
        img = Image.new("RGB", (400, 400))
        data = []
        for y in range(400):
            for x in range(400):
                base = 20 + (x + y) // 20  # dark gradient, 20..60
                n = rnd.randrange(-noise, noise + 1) if noise else 0
                v = max(0, base + n)
                data.append((v, v + 6, v + 2))
        img.putdata(data)
        return img

    def _ipad(self, map_pixel):
        img = Image.new("RGB", (516, 688), (242, 242, 247))
        for x in range(161, 516):
            for y in range(41, 688):
                img.putpixel((x, y), map_pixel(x, y))
        return img

    def test_blank_ipad_map_beside_a_sidebar_rejected(self):
        blank, reason, m = c.is_blank_map(self._ipad(lambda x, y: (80, 80, 80)), c.PRESETS["raw-ipad"])
        self.assertTrue(blank, f"{reason} {m}")

    def test_rendered_ipad_map_beside_a_sidebar_accepted(self):
        rnd = random.Random(4)
        img = self._ipad(lambda x, y: (rnd.randrange(120), rnd.randrange(140), rnd.randrange(100)))
        blank, reason, m = c.is_blank_map(img, c.PRESETS["raw-ipad"])
        self.assertFalse(blank, f"{reason} {m}")

    def test_dark_textured_map_accepted(self):
        img = self._dark_textured(noise=12)
        blank, reason, m = c.is_blank_map(img, c.PRESETS["raw-ios"])
        self.assertFalse(blank, f"{reason} {m}")

    def test_flat_dark_map_rejected(self):
        img = Image.new("RGB", (400, 400), (30, 36, 32))
        self.assertTrue(c.is_blank_map(img, c.PRESETS["raw-ios"])[0])

    def test_stable_compare_cli(self):
        with tempfile.TemporaryDirectory() as d:
            a, b, blank = Path(d, "a.png"), Path(d, "b.png"), Path(d, "blank.png")
            rnd = random.Random(2)
            data = [tuple(rnd.randrange(256) for _ in range(3)) for _ in range(200 * 200)]
            img = Image.new("RGB", (200, 200))
            img.putdata(data)
            img.save(a)
            img.save(b)
            Image.new("RGB", (200, 200), (10, 10, 10)).save(blank)
            args = ["--preset", "raw-ios", "--stable"]
            self.assertEqual(c.main([*args, str(a), str(b)]), 0)
            self.assertEqual(c.main([*args, str(a), str(blank)]), 1)
            other = Image.new("RGB", (200, 200))
            other.putdata(data[::-1])
            other.save(b)
            self.assertEqual(c.main([*args, str(a), str(b)]), 1)


class CanvasSizeTests(unittest.TestCase):
    """--canvas-size option of frame_asc_screenshots.py (Mac 1440x900 store pictures)."""

    def test_parse_canvas_size(self):
        import frame_asc_screenshots as f

        self.assertEqual(f.parse_canvas_size("1440x900"), (1440, 900))
        with self.assertRaises(Exception):
            f.parse_canvas_size("1440")

    def test_target_scales_with_canvas_and_default_is_unchanged(self):
        import frame_asc_screenshots as f

        target = {"width": 2880, "height": 1800, "corner_radius": 32, "bezel_width": 12}
        self.assertIs(f.with_canvas_size(target, None), target)
        small = f.with_canvas_size(target, (1440, 900))
        self.assertEqual((small["width"], small["height"]), (1440, 900))
        self.assertEqual((small["corner_radius"], small["bezel_width"]), (16, 6))
        self.assertEqual(target["width"], 2880)


if __name__ == "__main__":
    unittest.main()
