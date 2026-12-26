"""Unit tests for asc_submit build selection. Stdlib only, no network.

Run: python3 -m unittest discover -s apps/apple/scripts -p 'test_*.py'
"""

from __future__ import annotations

import json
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

    def test_build_number_pin_overrides_newer_build_of_same_version(self) -> None:
        resp = builds_resp(
            ("release", "215", "1.5.60", "2026-12-26T00:00:00Z"),
            ("main-later", "230", "1.5.60", "2026-12-27T00:00:00Z"),
        )
        self.assertEqual(asc_submit.select_build_for_version(resp, "1.5.60")[0]["id"], "main-later")
        build, _ = asc_submit.select_build_for_version(resp, "1.5.60", "215")
        self.assertEqual(build["id"], "release")

    def test_build_number_pin_missing_or_wrong_version_returns_none(self) -> None:
        resp = builds_resp(
            ("a", "215", "1.5.60", "2026-12-26T00:00:00Z"),
            ("b", "300", "1.5.61", "2026-12-27T00:00:00Z"),
        )
        self.assertIsNone(asc_submit.select_build_for_version(resp, "1.5.60", "300"))
        self.assertIsNone(asc_submit.select_build_for_version(resp, "1.5.60", "999"))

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


class ListingCopyTest(unittest.TestCase):
    def test_whats_new_within_limit_and_platform_neutral(self) -> None:
        self.assertLessEqual(len(asc_submit.WHATS_NEW), 4000)
        lowered = asc_submit.WHATS_NEW.lower()
        for banned in ("radar", "watch", "widget", "live activit", "push"):
            self.assertNotIn(banned, lowered)

    def test_listing_character_limits(self) -> None:
        self.assertLessEqual(len(asc_submit.PROMOTIONAL_TEXT), 170)
        self.assertLessEqual(len(asc_submit.KEYWORDS), 100)
        self.assertLessEqual(len(asc_submit.SUBTITLE), 30)
        self.assertLessEqual(len(asc_submit.DESCRIPTION), 4000)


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
    def test_cli_version_used(self) -> None:
        self.assertEqual(asc_submit.resolve_target_version("1.0.3"), ("1.0.3", "--version"))

    def test_env_var_never_overrides(self) -> None:
        import os
        from unittest import mock

        with mock.patch.dict(os.environ, {"ASC_TARGET_VERSION": "9.9.9"}):
            version, source = asc_submit.resolve_target_version(None)
        self.assertEqual(source, "project.yml")
        self.assertNotEqual(version, "9.9.9")

    def test_falls_back_to_project_yml(self) -> None:
        version, source = asc_submit.resolve_target_version(None)
        self.assertEqual(source, "project.yml")
        self.assertEqual(version, asc_submit.read_marketing_version())

    def test_rejects_malformed(self) -> None:
        for bad in ("v1.0.3", "1", "1.0.3-beta", "1.0.x", "01.02", "1.0.03", "1.0.3.4", "\u0661.\u0660.\u0663", ""):
            with self.assertRaises(ValueError, msg=bad):
                asc_submit.validate_version_string(bad)

    def test_accepts_valid(self) -> None:
        for good in ("1.0", "1.0.3", "10.20.30", "0.1.0"):
            self.assertEqual(asc_submit.validate_version_string(good), good)


class ScreenshotValidationTest(unittest.TestCase):
    def test_png_dimensions(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "a.png"
            write_png(p, 7, 3)
            self.assertEqual(asc_submit.png_dimensions(p), (7, 3))
            bad = Path(d) / "b.png"
            bad.write_bytes(b"nope")
            with self.assertRaises(ValueError):
                asc_submit.png_dimensions(bad)

    def test_flags_wrong_size_missing_dir_and_blank_map(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / "macos"
            root.mkdir()
            write_png(root / "01-forecast.png", 10, 10)
            write_png(root / "02-wrong.png", 11, 10)
            write_png(root / "03-map.png", 10, 10)
            problems = asc_submit.validate_screenshot_dir(
                root, (10, 10), "framed-macos", quality_check=lambda png, preset: "blank map: flat" if "map" in png.name else None
            )
            self.assertEqual(len(problems), 2)
            self.assertTrue(any("02-wrong.png" in p and "11x10" in p for p in problems))
            self.assertTrue(any("03-map.png" in p and "blank map" in p for p in problems))
            self.assertEqual(
                asc_submit.validate_screenshot_dir(root / "missing", (10, 10), "framed-macos"),
                [f"{root / 'missing'}: directory not found"],
            )

    def test_passes_clean_dir_and_enforces_set_limit(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            for i in range(11):
                write_png(root / f"{i:02d}-x.png", 4, 4)
            problems = asc_submit.validate_screenshot_dir(root, (4, 4), "framed-macos", quality_check=lambda p, q: None)
            self.assertEqual(len(problems), 1)
            self.assertIn("exceeds", problems[0])

    def test_screenshots_json_has_mac_size(self) -> None:
        self.assertEqual(asc_submit.expected_screenshot_sizes()["macos"], (2880, 1800))


class AllowedSizesTest(unittest.TestCase):
    def check(self, sizes, subdir="macos"):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / subdir
            root.mkdir()
            for i, (w, h) in enumerate(sizes):
                write_png(root / f"{i:02d}-shot.png", w, h)
            allowed = asc_submit.allowed_screenshot_sizes()[subdir]
            return asc_submit.validate_screenshot_dir(root, allowed, "framed-macos", quality_check=lambda p, q: None)

    def test_mac_allowed_sizes_data(self) -> None:
        self.assertEqual(asc_submit.allowed_screenshot_sizes()["macos"], ((2880, 1800), (1440, 900)))
        self.assertEqual(asc_submit.allowed_screenshot_sizes()["iphone-6-9"], ((1320, 2868),))

    def test_five_1440_pass(self) -> None:
        self.assertEqual(self.check([(1440, 900)] * 5), [])

    def test_five_2880_pass(self) -> None:
        self.assertEqual(self.check([(2880, 1800)] * 5), [])

    def test_mixed_sizes_refused_naming_files(self) -> None:
        problems = self.check([(1440, 900)] * 3 + [(2880, 1800)] * 2)
        self.assertEqual(len(problems), 1)
        self.assertIn("mixed sizes", problems[0])
        self.assertIn("00-shot.png", problems[0])
        self.assertIn("04-shot.png", problems[0])

    def test_1280x800_refused(self) -> None:
        problems = self.check([(1280, 800)] * 2)
        self.assertEqual(len(problems), 2)
        self.assertIn("expected 2880x1800 or 1440x900", problems[0])

    def test_wrong_size_for_ios_refused(self) -> None:
        self.assertTrue(self.check([(1440, 900)], subdir="iphone-6-9"))
        self.assertEqual(self.check([(1320, 2868)], subdir="iphone-6-9"), [])

    def test_ipad_keeps_single_size(self) -> None:
        self.assertEqual(asc_submit.allowed_screenshot_sizes()["ipad-13"], ((2064, 2752),))


class MacCaptionOverrideTest(unittest.TestCase):
    def test_mac_map_subtitle_override_is_honest_and_not_longer_than_existing(self) -> None:
        spec = json.loads(asc_submit.SCREENSHOT_SETTINGS_PATH.read_text(encoding="utf-8"))
        subtitle = spec["target_overrides"]["macos"]["map"]["subtitle"]
        self.assertIn("Alta, Snowbird, Brighton", subtitle)
        for banned in ("real-time", "radar", "world"):
            self.assertNotIn(banned, subtitle.lower())
        self.assertLessEqual(len(subtitle), max(len(s["subtitle"]) for s in spec["slides"]) + 5)  # wraps to two lines like the others
        self.assertTrue(any(s["id"] == "map" for s in spec["slides"]))
        for slide in spec["slides"]:
            self.assertNotIn("real-time", slide["subtitle"].lower())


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
        with tempfile.TemporaryDirectory() as d:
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


class UploadSafetyTest(unittest.TestCase):
    class Recorder:
        def __init__(self, old: int, fail_upload: bool = False) -> None:
            self.old, self.fail_upload, self.calls = old, fail_upload, []

        def request(self, method, path, body=None):
            self.calls.append(method + " " + path.split("/")[1])
            if path.endswith("/appScreenshotSets") and method == "GET":
                return {"data": [{"id": "set1", "attributes": {"screenshotDisplayType": "APP_DESKTOP"}}]}
            if path.endswith("/appScreenshots") and method == "GET":
                return {"data": [{"id": f"o{i}"} for i in range(self.old)]}
            return {}

    def run_upload(self, old, n_new, fail=False, preflight=None):
        with tempfile.TemporaryDirectory() as d:
            for i in range(n_new):
                write_png(Path(d) / f"{i:02d}.png", 2, 2)
            client = self.Recorder(old)
            orig = asc_submit._upload_files

            def fake(c, set_id, files):
                c.calls.append("UPLOAD")
                if fail:
                    raise RuntimeError("boom")

            asc_submit._upload_files = fake
            try:
                err = None
                try:
                    asc_submit.upload_screenshots(client, "loc", Path(d), "APP_DESKTOP", preflight=preflight)
                except Exception as exc:  # noqa: BLE001
                    err = exc
            finally:
                asc_submit._upload_files = orig
            return client.calls, err

    def test_refuses_read_only_client(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            write_png(Path(d) / "a.png", 2, 2)
            with self.assertRaises(RuntimeError):
                asc_submit.upload_screenshots(asc_submit.ReadOnlyClient(self.Recorder(0)), "loc", Path(d), "APP_DESKTOP")

    def test_upload_first_then_delete_when_room(self) -> None:
        calls, err = self.run_upload(old=3, n_new=5)
        self.assertIsNone(err)
        ops = [c for c in calls if c.startswith(("UPLOAD", "DELETE"))]
        self.assertEqual(ops, ["UPLOAD"] + ["DELETE appScreenshots"] * 3)

    def test_delete_first_when_set_would_overflow(self) -> None:
        calls, err = self.run_upload(old=5, n_new=6)
        ops = [c for c in calls if c.startswith(("UPLOAD", "DELETE"))]
        self.assertEqual(ops, ["DELETE appScreenshots"] * 5 + ["UPLOAD"])

    def test_upload_failure_keeps_old_when_upload_first(self) -> None:
        calls, err = self.run_upload(old=2, n_new=2, fail=True)
        self.assertIsNotNone(err)
        self.assertFalse(any(c.startswith("DELETE") for c in calls))

    def test_upload_failure_raises_after_delete_first(self) -> None:
        calls, err = self.run_upload(old=9, n_new=2, fail=True)
        self.assertIsNotNone(err)

    def test_preflight_failure_happens_before_any_call(self) -> None:
        calls, err = self.run_upload(old=3, n_new=2, preflight=lambda: ["bad file"])
        self.assertIsNotNone(err)
        self.assertEqual(calls, [])


class EveryImageGateTest(unittest.TestCase):
    def test_gate_runs_on_non_map_files_and_rejects_other_extensions(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            write_png(root / "01-forecast.png", 4, 4)
            (root / "notes.gif").write_bytes(b"GIF89a")
            seen = []

            def gate(png, preset):
                seen.append((png.name, preset))
                return "blank image: flat"

            problems = asc_submit.validate_screenshot_dir(root, (4, 4), "framed-macos", quality_check=gate)
            self.assertEqual(seen, [("01-forecast.png", None)])
            self.assertTrue(any("blank image" in p for p in problems))
            self.assertTrue(any("notes.gif" in p and "unsupported" in p for p in problems))


if __name__ == "__main__":
    unittest.main()
