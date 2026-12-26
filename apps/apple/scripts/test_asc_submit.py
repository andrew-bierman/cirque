"""Unit tests for asc_submit build selection. Stdlib only, no network.

Run: python3 -m unittest discover -s apps/apple/scripts -p 'test_*.py'
"""

from __future__ import annotations

import struct
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import asc_submit  # noqa: E402


def builds_resp(*builds: tuple[str, str, str, str]) -> dict:
    """Build a fake /builds?include=preReleaseVersion response.

    Each build is (build_id, build_number, marketing_version, uploaded_date).
    """
    data = []
    included = {}
    for build_id, number, marketing, uploaded in builds:
        prv_id = f"prv-{marketing}"
        included[prv_id] = {"type": "preReleaseVersions", "id": prv_id, "attributes": {"version": marketing}}
        data.append(
            {
                "type": "builds",
                "id": build_id,
                "attributes": {"version": number, "uploadedDate": uploaded},
                "relationships": {"preReleaseVersion": {"data": {"type": "preReleaseVersions", "id": prv_id}}},
            }
        )
    return {"data": data, "included": list(included.values())}


class SelectBuildForVersionTest(unittest.TestCase):
    def test_picks_newest_build_at_target_even_when_newer_marketing_version_exists(self) -> None:
        resp = builds_resp(
            ("old", "211", "1.5.20", "2026-12-01T00:00:00Z"),
            ("target-low", "3", "1.5.21", "2026-12-02T00:00:00Z"),
            ("target-high", "12", "1.5.21", "2026-12-03T00:00:00Z"),
            ("newer", "1", "1.5.22", "2026-12-04T00:00:00Z"),
        )
        build, version = asc_submit.select_build_for_version(resp, "1.5.21")
        self.assertEqual(build["id"], "target-high")
        self.assertEqual(version, "1.5.21")

    def test_returns_none_instead_of_falling_back_to_older_build(self) -> None:
        resp = builds_resp(
            ("old-a", "40", "1.0.2", "2026-11-01T00:00:00Z"),
            ("old-b", "41", "1.5.20", "2026-12-01T00:00:00Z"),
        )
        self.assertIsNone(asc_submit.select_build_for_version(resp, "1.5.21"))

    def test_returns_none_for_empty_response(self) -> None:
        self.assertIsNone(asc_submit.select_build_for_version({"data": [], "included": []}, "1.5.21"))

    def test_ignores_builds_without_pre_release_version(self) -> None:
        resp = builds_resp(("ok", "2", "1.5.21", "2026-12-02T00:00:00Z"))
        resp["data"].append({"type": "builds", "id": "orphan", "attributes": {"version": "99"}, "relationships": {}})
        build, _ = asc_submit.select_build_for_version(resp, "1.5.21")
        self.assertEqual(build["id"], "ok")


class VersionStringDriftTest(unittest.TestCase):
    @staticmethod
    def version(platform: str, version_string: str) -> dict:
        return {"attributes": {"platform": platform, "versionString": version_string}}

    def test_reports_drift_between_latest_versions(self) -> None:
        versions = [
            self.version("IOS", "1.0.33"),
            self.version("IOS", "1.0.34"),
            self.version("MAC_OS", "1.0.2"),
        ]
        self.assertEqual(asc_submit.version_string_drift(versions), {"IOS": "1.0.34", "MAC_OS": "1.0.2"})

    def test_no_drift_when_latest_versions_match(self) -> None:
        versions = [
            self.version("IOS", "1.0.34"),
            self.version("IOS", "1.5.21"),
            self.version("MAC_OS", "1.5.21"),
        ]
        self.assertIsNone(asc_submit.version_string_drift(versions))


class NextBuildNumberTest(unittest.TestCase):
    def test_increments_above_highest_existing_build(self) -> None:
        resp = builds_resp(
            ("b1", "24", "1.5.44", "2026-12-25T00:00:00Z"),
            ("b2", "211", "1.5.20", "2026-12-01T00:00:00Z"),
            ("b3", "105.2", "1.5.30", "2026-12-10T00:00:00Z"),
        )
        self.assertEqual(asc_submit.next_build_number(resp, min_build=24), "212")

    def test_respects_min_build_floor(self) -> None:
        resp = builds_resp(("b1", "10", "1.5.44", "2026-12-25T00:00:00Z"))
        self.assertEqual(asc_submit.next_build_number(resp, min_build=25), "25")

    def test_handles_empty_builds(self) -> None:
        self.assertEqual(asc_submit.next_build_number({"data": []}, min_build=24), "24")


def write_png(path: Path, width: int, height: int) -> None:
    def chunk(tag: bytes, data: bytes) -> bytes:
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + b"\x00\x00\x00" * width for _ in range(height))
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


class ResolveTargetVersionTest(unittest.TestCase):
    def test_cli_beats_env_and_project(self) -> None:
        self.assertEqual(asc_submit.resolve_target_version("1.0.3", {"ASC_TARGET_VERSION": "9.9.9"}), ("1.0.3", "--version"))

    def test_env_beats_project(self) -> None:
        self.assertEqual(asc_submit.resolve_target_version(None, {"ASC_TARGET_VERSION": "1.1.0"}), ("1.1.0", "ASC_TARGET_VERSION"))

    def test_falls_back_to_project_yml(self) -> None:
        version, source = asc_submit.resolve_target_version(None, {})
        self.assertEqual(source, "project.yml")
        self.assertEqual(version, asc_submit.read_marketing_version())

    def test_rejects_malformed(self) -> None:
        for bad in ("v1.0.3", "1", "1.0.3-beta", "1.0.x"):
            with self.assertRaises(ValueError):
                asc_submit.resolve_target_version(bad, {})


class ScreenshotValidationTest(unittest.TestCase):
    def test_png_dimensions(self) -> None:
        with tempfile.TemporaryDirectory(dir=Path.home() / ".cache" / "cirque" / "tmp") as d:
            p = Path(d) / "a.png"
            write_png(p, 7, 3)
            self.assertEqual(asc_submit.png_dimensions(p), (7, 3))
            bad = Path(d) / "b.png"
            bad.write_bytes(b"nope")
            with self.assertRaises(ValueError):
                asc_submit.png_dimensions(bad)

    def test_flags_wrong_size_missing_dir_and_blank_map(self) -> None:
        with tempfile.TemporaryDirectory(dir=Path.home() / ".cache" / "cirque" / "tmp") as d:
            root = Path(d) / "macos"
            root.mkdir()
            write_png(root / "01-forecast.png", 10, 10)
            write_png(root / "02-wrong.png", 11, 10)
            write_png(root / "03-map.png", 10, 10)
            problems = asc_submit.validate_screenshot_dir(
                root, (10, 10), "framed-macos", quality_check=lambda png, preset: "blank map: flat"
            )
            self.assertEqual(len(problems), 2)
            self.assertTrue(any("02-wrong.png" in p and "11x10" in p for p in problems))
            self.assertTrue(any("03-map.png" in p and "blank map" in p for p in problems))
            self.assertEqual(
                asc_submit.validate_screenshot_dir(root / "missing", (10, 10), "framed-macos"),
                [f"{root / 'missing'}: directory not found"],
            )

    def test_passes_clean_dir_and_enforces_set_limit(self) -> None:
        with tempfile.TemporaryDirectory(dir=Path.home() / ".cache" / "cirque" / "tmp") as d:
            root = Path(d)
            for i in range(11):
                write_png(root / f"{i:02d}-x.png", 4, 4)
            problems = asc_submit.validate_screenshot_dir(root, (4, 4), "framed-macos")
            self.assertEqual(len(problems), 1)
            self.assertIn("exceeds", problems[0])

    def test_screenshots_json_has_mac_size(self) -> None:
        self.assertEqual(asc_submit.expected_screenshot_sizes()["macos"], (2880, 1800))


class FakeClient:
    def __init__(self, versions: list[dict]) -> None:
        self.versions = versions
        self.calls: list[tuple[str, str]] = []

    def request(self, method: str, path: str, body=None) -> dict:
        self.calls.append((method, path))
        if path.startswith("/apps/app1/appStoreVersions"):
            return {"data": self.versions}
        if path.endswith("/appStoreVersionLocalizations") and "/appStoreVersions/" in path:
            return {"data": [{"id": "loc1", "attributes": {"locale": "en-US"}}]}
        if path.endswith("/appScreenshotSets"):
            return {"data": [{"id": "set1", "attributes": {"screenshotDisplayType": "APP_DESKTOP"}}]}
        if path.endswith("/appScreenshots"):
            return {"data": [{"id": "s1"}, {"id": "s2"}]}
        raise AssertionError(f"unexpected {method} {path}")


def mac_version(state: str, version: str = "1.0.3") -> dict:
    return {"id": f"v-{version}", "attributes": {"appStoreState": state, "versionString": version}}


class ScreenshotsOnlyTest(unittest.TestCase):
    def run_mode(self, versions, expected=None, dry_run=True):
        with tempfile.TemporaryDirectory(dir=Path.home() / ".cache" / "cirque" / "tmp") as d:
            root = Path(d) / "macos"
            root.mkdir()
            write_png(root / "01-forecast.png", 4, 4)
            client = FakeClient(versions)
            uploaded = []
            original = asc_submit.upload_all_screenshots
            asc_submit.upload_all_screenshots = lambda *a, **k: uploaded.append(a)
            try:
                rc = asc_submit.run_screenshots_only(client, "app1", "macos", Path(d), expected, dry_run)
            finally:
                asc_submit.upload_all_screenshots = original
            return rc, client, uploaded

    def test_dry_run_only_issues_gets_and_never_uploads(self) -> None:
        rc, client, uploaded = self.run_mode([mac_version("PREPARE_FOR_SUBMISSION")])
        self.assertEqual(rc, 0)
        self.assertEqual({m for m, _ in client.calls}, {"GET"})
        self.assertEqual(uploaded, [])

    def test_real_run_delegates_upload_and_makes_no_version_or_submit_calls(self) -> None:
        rc, client, uploaded = self.run_mode([mac_version("PREPARE_FOR_SUBMISSION")], "1.0.3", dry_run=False)
        self.assertEqual(rc, 0)
        self.assertEqual(len(uploaded), 1)
        self.assertEqual({m for m, _ in client.calls}, {"GET"})

    def test_refuses_without_editable_version(self) -> None:
        rc, client, uploaded = self.run_mode([mac_version("READY_FOR_SALE", "1.0.2")], dry_run=False)
        self.assertEqual(rc, 1)
        self.assertEqual(uploaded, [])
        self.assertFalse(any(m != "GET" for m, _ in client.calls))

    def test_refuses_version_mismatch(self) -> None:
        rc, _, uploaded = self.run_mode([mac_version("PREPARE_FOR_SUBMISSION", "1.5.49")], "1.0.3", dry_run=False)
        self.assertEqual(rc, 1)
        self.assertEqual(uploaded, [])

    def test_read_only_client_blocks_writes(self) -> None:
        ro = asc_submit.ReadOnlyClient(FakeClient([]))
        with self.assertRaises(RuntimeError):
            ro.request("DELETE", "/appScreenshots/x")
        self.assertEqual(ro.writes_blocked, 1)


if __name__ == "__main__":
    unittest.main()
