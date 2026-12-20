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
MACOS = REPO / "docs/app-store/screenshots/macos/03-map.png"
IPHONE = REPO / "docs/app-store/screenshots/iphone-6-9/03-map.png"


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

    def test_auto_preset_picks_macos_for_framed_size(self):
        self.assertEqual(c.auto_preset((2880, 1800)), "framed-macos")
        self.assertEqual(c.auto_preset((1320, 2868)), "raw-ios")

    def test_cli_exit_codes(self):
        self.assertEqual(c.main([str(MACOS)]), 1)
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


if __name__ == "__main__":
    unittest.main()
