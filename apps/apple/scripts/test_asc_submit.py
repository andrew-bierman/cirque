"""Unit tests for asc_submit build selection. Stdlib only, no network.

Run: python3 -m unittest discover -s apps/apple/scripts -p 'test_*.py'
"""

from __future__ import annotations

import sys
import unittest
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


if __name__ == "__main__":
    unittest.main()
