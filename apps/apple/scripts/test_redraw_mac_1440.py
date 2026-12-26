"""Redrawing the Mac 1440x900 framed set from the committed plain captures (no app launch)."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

try:
    from PIL import Image, ImageChops
except ImportError:  # pragma: no cover
    Image = None

import check_screenshot_quality as quality
import frame_asc_screenshots as frame

REPO = Path(__file__).resolve().parents[3]
PLAIN = REPO / "docs/app-store/screenshots/macos-1440/plain"
FRAMED = REPO / "docs/app-store/screenshots/macos-1440/framed"
SPEC = Path(__file__).resolve().parent / "screenshots.json"
SLIDES = "forecast,charts,map,compare"
HAS_MAC_FONT = Path("/System/Library/Fonts/SFNS.ttf").exists()
TEXT_BAND = 150  # rows above this hold the headline and subtitle; the window starts below


def redraw(out: Path, headlines: Path | None = None, slides: str = SLIDES) -> int:
    argv = ["--canvas-size", "1440x900", "--targets", "macos", "--slides", slides, "--flat",
            "--input", str(PLAIN), "--output", str(out)]
    if headlines:
        argv += ["--headlines", str(headlines)]
    return frame.main(argv)


@unittest.skipIf(Image is None, "Pillow not installed")
class RedrawTests(unittest.TestCase):
    @unittest.skipUnless(HAS_MAC_FONT, "framed set was drawn with the macOS system font")
    def test_redraw_is_byte_identical_to_committed_framed_files(self):
        # Only holds while the committed pictures carry the headlines in screenshots.json of the
        # day; after #508 changes them, redraw and commit the framed set (see the redraw doc).
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(redraw(Path(tmp), SPEC), 0)
            for committed in sorted(FRAMED.glob("*.png")):
                drawn = Path(tmp) / committed.name
                self.assertTrue(drawn.is_file(), committed.name)
                self.assertEqual(drawn.read_bytes(), committed.read_bytes(), committed.name)

    def test_other_headlines_change_headline_pixels_only(self):
        spec = json.loads(SPEC.read_text())
        spec["target_overrides"] = {"macos": {"map": {
            "headline": "Wasatch Powder Map", "subtitle": "Alta, Snowbird and Brighton at a glance."}}}
        with tempfile.TemporaryDirectory() as tmp:
            alt = Path(tmp) / "alt.json"
            alt.write_text(json.dumps(spec))
            base_out, alt_out = Path(tmp) / "base", Path(tmp) / "alt"
            self.assertEqual(redraw(base_out, SPEC, "map"), 0)
            self.assertEqual(redraw(alt_out, alt, "map"), 0)
            a = Image.open(base_out / "03-map.png").convert("RGB")
            b = Image.open(alt_out / "03-map.png").convert("RGB")
            self.assertEqual(a.size, (1440, 900))
            top = (0, 0, 1440, TEXT_BAND)
            below = (0, TEXT_BAND, 1440, 900)
            self.assertIsNotNone(ImageChops.difference(a.crop(top), b.crop(top)).getbbox())
            self.assertIsNone(ImageChops.difference(a.crop(below), b.crop(below)).getbbox())

    def test_default_slide_is_untouched_and_override_applies_per_target(self):
        slide = {"id": "map", "title": "T", "subtitle": "S"}
        self.assertIs(frame.slide_for_target(slide, {}, "macos"), slide)
        spec = {"target_overrides": {"macos": {"map": {"subtitle": "Wasatch"}}}}
        self.assertEqual(frame.slide_for_target(slide, spec, "macos"),
                         {"id": "map", "title": "T", "subtitle": "Wasatch"})
        self.assertIs(frame.slide_for_target(slide, spec, "iphone-6-9"), slide)
        both = {"target_overrides": {"macos": {"map": {"headline": "H", "subtitle": "X"}}}}
        self.assertEqual(frame.slide_for_target(slide, both, "macos")["title"], "H")

    def test_redrawn_outputs_pass_the_map_quality_check(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(redraw(Path(tmp), SPEC), 0)
            for png in sorted(Path(tmp).glob("*.png")):
                img = Image.open(png)
                self.assertEqual(img.size, (1440, 900))
                self.assertEqual(quality.auto_preset(img.size), "framed-macos")
            blank, reason, _ = quality.is_blank_map(
                Image.open(Path(tmp) / "03-map.png"), quality.PRESETS["framed-macos"])
            self.assertFalse(blank, reason)

    def test_numbered_names_resolve_by_slide_id(self):
        found = frame.resolve_raw_screenshot(PLAIN, "macos", {"id": "map", "filename": "04-map.png"})
        self.assertEqual(found.name, "03-map.png")


if __name__ == "__main__":
    unittest.main()
