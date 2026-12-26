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
SPEC = Path(__file__).resolve().parent / "screenshots.json"  # live headlines
# Headlines the committed framed files were drawn with. Update it (and the framed files) in the
# same commit when you deliberately redraw; see docs/app-store/macos-1440-redraw.md.
SNAPSHOT = REPO / "docs/app-store/screenshots/macos-1440/headlines-snapshot.json"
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
    @unittest.skipUnless(HAS_MAC_FONT, "SKIPPED (not a pass): byte-identical redraw check needs the macOS "
                         "system font /System/Library/Fonts/SFNS.ttf; run it on a Mac before merging")
    def test_redraw_is_byte_identical_to_committed_framed_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(redraw(Path(tmp), SNAPSHOT), 0)
            for committed in sorted(FRAMED.glob("*.png")):
                drawn = Path(tmp) / committed.name
                self.assertTrue(drawn.is_file(), committed.name)
                self.assertEqual(drawn.read_bytes(), committed.read_bytes(), committed.name)

    def test_live_headlines_redraw_keeps_window_pixels_and_passes_quality(self):
        with tempfile.TemporaryDirectory() as tmp:
            snap_out, live_out = Path(tmp) / "snap", Path(tmp) / "live"
            self.assertEqual(redraw(snap_out, SNAPSHOT), 0)
            self.assertEqual(redraw(live_out, SPEC), 0)
            for png in sorted(snap_out.glob("*.png")):
                with Image.open(png) as a, Image.open(live_out / png.name) as b:
                    a, b = a.convert("RGB"), b.convert("RGB")
                    self.assertEqual(b.size, (1440, 900))
                    below = (0, TEXT_BAND, 1440, 900)
                    self.assertIsNone(ImageChops.difference(a.crop(below), b.crop(below)).getbbox(), png.name)
            with Image.open(live_out / "03-map.png") as img:
                blank, reason, _ = quality.is_blank_map(img, quality.PRESETS[quality.auto_preset(img.size)])
            self.assertFalse(blank, reason)

    def test_other_headlines_change_headline_pixels_only(self):
        spec = json.loads(SNAPSHOT.read_text())
        spec["target_overrides"] = {"macos": {"map": {
            "headline": "Wasatch Powder Map", "subtitle": "Alta, Snowbird and Brighton at a glance."}}}
        with tempfile.TemporaryDirectory() as tmp:
            alt = Path(tmp) / "alt.json"
            alt.write_text(json.dumps(spec))
            base_out, alt_out = Path(tmp) / "base", Path(tmp) / "alt"
            self.assertEqual(redraw(base_out, SNAPSHOT, "map"), 0)
            self.assertEqual(redraw(alt_out, alt, "map"), 0)
            with Image.open(base_out / "03-map.png") as ia, Image.open(alt_out / "03-map.png") as ib:
                a, b = ia.convert("RGB"), ib.convert("RGB")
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
            self.assertEqual(redraw(Path(tmp), SNAPSHOT), 0)
            for png in sorted(Path(tmp).glob("*.png")):
                with Image.open(png) as img:
                    self.assertEqual(img.size, (1440, 900))
                    self.assertEqual(quality.auto_preset(img.size), "framed-macos")
            with Image.open(Path(tmp) / "03-map.png") as img:
                blank, reason, _ = quality.is_blank_map(img, quality.PRESETS["framed-macos"])
            self.assertFalse(blank, reason)

    def test_numbered_names_resolve_by_slide_id(self):
        slide = {"id": "map", "filename": "04-map.png"}
        self.assertEqual(frame.resolve_raw_screenshot(PLAIN, "macos", slide, numbered=True).name, "03-map.png")
        # Without --flat the numbered fallback is off, so existing callers still report 'missing'.
        self.assertIsNone(frame.resolve_raw_screenshot(PLAIN, "macos", slide))


if __name__ == "__main__":
    unittest.main()
