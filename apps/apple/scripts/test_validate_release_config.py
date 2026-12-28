"""Unit tests for apps/apple/scripts/validate-release-config.py."""
from __future__ import annotations

import importlib.util
import json
import plistlib
import struct
import tempfile
import unittest
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "apps/apple/scripts/validate-release-config.py"

spec = importlib.util.spec_from_file_location("validate_release_config", SCRIPT)
assert spec and spec.loader
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)


def make_png(width: int, height: int, color_type: int) -> bytes:
    ihdr = struct.pack(">IIBBBBB", width, height, 8, color_type, 0, 0, 0)
    ihdr_chunk = (
        struct.pack(">I", len(ihdr))
        + b"IHDR"
        + ihdr
        + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr) & 0xFFFFFFFF)
    )
    iend_chunk = struct.pack(">I", 0) + b"IEND" + struct.pack(">I", zlib.crc32(b"IEND") & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + ihdr_chunk + iend_chunk


class ValidateReleaseConfigTests(unittest.TestCase):
    def test_repo_passes_validation(self) -> None:
        self.assertEqual(validator.validate_all(ROOT), [])

    def test_ios_alpha_icon_and_orphan_caught(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            iconset = root / validator.ICONSET_REL
            iconset.mkdir(parents=True)
            (iconset / "Icon.png").write_bytes(make_png(512, 512, color_type=6))
            (iconset / "Orphan.png").write_bytes(make_png(1024, 1024, color_type=2))
            contents = {
                "images": [
                    {"filename": "Icon.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"}
                ],
                "info": {"author": "xcode", "version": 1},
            }
            (iconset / "Contents.json").write_text(json.dumps(contents), encoding="utf-8")
            problems = validator.validate_app_icons(root)
            self.assertTrue(any("dimensions (512, 512)" in p for p in problems), problems)
            self.assertTrue(any("must be opaque" in p for p in problems), problems)
            self.assertTrue(any("unreferenced PNG file: Orphan.png" in p for p in problems), problems)

    def test_bad_export_plist_caught(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "apps/apple").mkdir(parents=True)
            (root / "apps/apple/ExportOptions-AppStore.plist").write_bytes(plistlib.dumps({"method": "development"}))
            problems = validator.validate_export_options(root)
            self.assertTrue(any("app-store-connect" in p for p in problems), problems)


if __name__ == "__main__":
    unittest.main()
