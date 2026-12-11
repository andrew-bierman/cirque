#!/usr/bin/env python3
"""Automate App Store Connect metadata, screenshot upload, build attachment, and submission."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import jwt

BASE_URL = "https://api.appstoreconnect.apple.com/v1"
BUNDLE_ID = "com.biermancollective.cirque.app"

SUBTITLE = "Alpine Ski & Snow Forecast"
PRIVACY_URL = "https://cirque.ski/privacy"
MARKETING_URL = "https://cirque.ski/about"
SUPPORT_URL = "https://github.com/andrew-bierman/cirque/issues"
PROMOTIONAL_TEXT = (
    "Multi-model ski weather across Base, Mid, and Summit elevations. "
    "Track powder scores, snow-level freezing lines, and resort accuracy in real time."
)
KEYWORDS = (
    "ski,snow,powder,weather,forecast,mountain,resort,avalanche,snowfall,alpine,backcountry,conditions"
)
DESCRIPTION = """Cirque is a precision mountain weather and snow forecasting app built for skiers, riders, and backcountry travelers. Instead of a single valley-floor number, Cirque models snowfall, temperature, wind, and snow quality separately across Base, Mid, and Summit elevation bands.

ELEVATION-BAND FORECASTS
• Inspect 24h and 48h snowfall totals with P10–P90 spread ranges across Base, Mid, and Summit elevations.
• See powder scores, snow quality classifications, snow-to-liquid ratios (SLR), and freezing levels at a glance.
• Switch seamlessly between Imperial (°F, in, ft) and Metric (°C, cm, m) units.

MULTI-MODEL CONSENSUS & ACCURACY
• Compare forecasts across weather models and inspect historical verification scorecards against real mountain telemetry (SNOTEL, MesoWest, SLF, and GHCN stations).
• Track storm rankings across curated resorts and backcountry peaks worldwide (including Mt. Superior, Tuckerman Ravine, and Rogers Pass)—from North America to Europe, Japan, and the Southern Hemisphere—or search any custom mountain coordinate.

INTERACTIVE SNOW MAP & RESORT COMPARE
• Browse ski regions on an interactive snow map and compare side-by-side 24h/48h snowfall and powder scores across resorts.

POWDER ALERTS & WIDGETS
• Set custom local powder alert thresholds by resort, elevation band, minimum snowfall, and powder score.
• Add Cirque Snow Widgets to your iPhone, iPad, or Mac for live 24h and 48h consensus snowfall and powder scores.

PRIVATE BY DESIGN
• No accounts, no tracking, and no third-party analytics. Preferences stay on your device."""

REVIEW_NOTES = """Thank you for reviewing Cirque!

- No login or account is required. All forecast, map, compare, accuracy, and alert views are immediately accessible upon launch.
- Forecast data is fetched anonymously over HTTPS from the Cirque API (https://api.cirque.ski). Bundled offline forecast fixtures are included in the app so all screens and widgets render reliably even if the device is offline.
- Location access (NSLocationWhenInUseUsageDescription) is optional and used strictly on-device on the Snow Map to highlight nearby ski resorts; no location data is transmitted to external servers.
- The app includes a WidgetKit extension ("Cirque Snow Widgets") supporting Small, Medium, and Lock Screen Rectangular (iOS) widgets."""


def make_token(key_id: str, issuer_id: str, key_path: Path) -> str:
    now = int(time.time())
    private_key = key_path.read_text(encoding="utf-8")
    payload = {
        "iss": issuer_id,
        "iat": now,
        "exp": now + 900,
        "aud": "appstoreconnect-v1",
    }
    return jwt.encode(payload, private_key, algorithm="ES256", headers={"kid": key_id})


class ASCClient:
    def __init__(self, token: str) -> None:
        self.token = token

    def request(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        url = path if path.startswith("http") else f"{BASE_URL}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {
            "Authorization": f"Bearer {self.token}",
            "Accept": "application/json",
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"ASC {method} {url} -> HTTP {err.code}: {detail}") from err


def upload_screenshots(
    client: ASCClient,
    localization_id: str,
    screenshot_dir: Path,
    display_type: str = "APP_IPHONE_67",
) -> None:
    pngs = sorted(screenshot_dir.glob("*.png"))
    if not pngs:
        print(f"No PNGs found in {screenshot_dir}, skipping screenshot upload.")
        return

    sets_resp = client.request(
        "GET",
        f"/appStoreVersionLocalizations/{localization_id}/appScreenshotSets",
    )
    set_id = None
    for item in sets_resp.get("data", []):
        if item.get("attributes", {}).get("screenshotDisplayType") == display_type:
            set_id = item["id"]
            break

    if not set_id:
        created = client.request(
            "POST",
            "/appScreenshotSets",
            {
                "data": {
                    "type": "appScreenshotSets",
                    "attributes": {"screenshotDisplayType": display_type},
                    "relationships": {
                        "appStoreVersionLocalization": {
                            "data": {
                                "type": "appStoreVersionLocalizations",
                                "id": localization_id,
                            }
                        }
                    },
                }
            },
        )
        set_id = created["data"]["id"]
        print(f"Created {display_type} screenshot set: {set_id}")
    else:
        existing = client.request("GET", f"/appScreenshotSets/{set_id}/appScreenshots")
        for shot in existing.get("data", []):
            client.request("DELETE", f"/appScreenshots/{shot['id']}")
        print(f"Cleared {len(existing.get('data', []))} existing screenshots in {set_id}")

    for png in pngs:
        payload_bytes = png.read_bytes()
        md5_hex = hashlib.md5(payload_bytes).hexdigest()
        reserve = client.request(
            "POST",
            "/appScreenshots",
            {
                "data": {
                    "type": "appScreenshots",
                    "attributes": {
                        "fileName": png.name,
                        "fileSize": len(payload_bytes),
                    },
                    "relationships": {
                        "appScreenshotSet": {
                            "data": {"type": "appScreenshotSets", "id": set_id}
                        }
                    },
                }
            },
        )
        shot_id = reserve["data"]["id"]
        for op in reserve["data"]["attributes"]["uploadOperations"]:
            offset = op["offset"]
            length = op["length"]
            chunk = payload_bytes[offset : offset + length]
            headers = {h["name"]: h["value"] for h in op["requestHeaders"]}
            req = urllib.request.Request(
                op["url"], data=chunk, headers=headers, method=op["method"]
            )
            with urllib.request.urlopen(req, timeout=60) as resp:
                if resp.status >= 400:
                    raise RuntimeError(f"Chunk upload failed for {png.name}: {resp.status}")

        client.request(
            "PATCH",
            f"/appScreenshots/{shot_id}",
            {
                "data": {
                    "type": "appScreenshots",
                    "id": shot_id,
                    "attributes": {
                        "sourceFileChecksum": md5_hex,
                        "uploaded": True,
                    },
                }
            },
        )
        print(f"Uploaded screenshot: {png.name} ({len(payload_bytes)} bytes)")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--submit", action="store_true", help="Submit version for App Review")
    parser.add_argument(
        "--screenshots-dir",
        type=Path,
        default=Path("docs/app-store/screenshots/iphone-6-9"),
    )
    args = parser.parse_args()

    key_id = os.environ["APP_STORE_CONNECT_API_KEY_ID"]
    issuer_id = os.environ["APP_STORE_CONNECT_ISSUER_ID"]
    key_path = Path(os.environ["ASC_KEY_PATH"])

    token = make_token(key_id, issuer_id, key_path)
    client = ASCClient(token)

    apps = client.request("GET", f"/apps?filter[bundleId]={urllib.parse.quote(BUNDLE_ID)}")
    if not apps.get("data"):
        print(f"App {BUNDLE_ID} not found in App Store Connect.", file=sys.stderr)
        return 1
    app_id = apps["data"][0]["id"]
    print(f"Found app {BUNDLE_ID}: {app_id}")

    # 1. Update AppInfo (primary category + en-US subtitle & privacy policy URL)
    app_infos = client.request("GET", f"/apps/{app_id}/appInfos").get("data", [])
    if app_infos:
        app_info_id = app_infos[0]["id"]
        try:
            client.request(
                "PATCH",
                f"/appInfos/{app_info_id}",
                {
                    "data": {
                        "type": "appInfos",
                        "id": app_info_id,
                        "relationships": {
                            "primaryCategory": {
                                "data": {"type": "appCategories", "id": "WEATHER"}
                            }
                        },
                    }
                },
            )
            print("Set primaryCategory = WEATHER")
        except Exception as exc:
            print(f"Warning setting primaryCategory: {exc}")

        locs = client.request("GET", f"/appInfos/{app_info_id}/appInfoLocalizations").get(
            "data", []
        )
        en_loc = next(
            (l for l in locs if l.get("attributes", {}).get("locale") == "en-US"),
            locs[0] if locs else None,
        )
        if en_loc:
            client.request(
                "PATCH",
                f"/appInfoLocalizations/{en_loc['id']}",
                {
                    "data": {
                        "type": "appInfoLocalizations",
                        "id": en_loc["id"],
                        "attributes": {
                            "subtitle": SUBTITLE,
                            "privacyPolicyUrl": PRIVACY_URL,
                        },
                    }
                },
            )
            print("Updated AppInfo localization (subtitle + privacyPolicyUrl)")

    # 2. Find editable iOS appStoreVersion
    versions = client.request(
        "GET",
        f"/apps/{app_id}/appStoreVersions?filter[platform]=IOS",
    ).get("data", [])
    editable_states = {"PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED"}
    version = next(
        (v for v in versions if v.get("attributes", {}).get("appStoreState") in editable_states),
        versions[0] if versions else None,
    )
    if not version:
        print("No editable iOS appStoreVersion found.", file=sys.stderr)
        return 1

    version_id = version["id"]
    print(
        f"Using iOS version {version['attributes'].get('versionString')} "
        f"({version_id}, state={version['attributes'].get('appStoreState')})"
    )

    client.request(
        "PATCH",
        f"/appStoreVersions/{version_id}",
        {
            "data": {
                "type": "appStoreVersions",
                "id": version_id,
                "attributes": {"copyright": "© 2026 Andrew Bierman"},
            }
        },
    )

    v_locs = client.request(
        "GET", f"/appStoreVersions/{version_id}/appStoreVersionLocalizations"
    ).get("data", [])
    en_vloc = next(
        (l for l in v_locs if l.get("attributes", {}).get("locale") == "en-US"),
        v_locs[0] if v_locs else None,
    )
    if not en_vloc:
        print("No appStoreVersionLocalization found.", file=sys.stderr)
        return 1

    client.request(
        "PATCH",
        f"/appStoreVersionLocalizations/{en_vloc['id']}",
        {
            "data": {
                "type": "appStoreVersionLocalizations",
                "id": en_vloc["id"],
                "attributes": {
                    "description": DESCRIPTION,
                    "keywords": KEYWORDS,
                    "promotionalText": PROMOTIONAL_TEXT,
                    "marketingUrl": MARKETING_URL,
                    "supportUrl": SUPPORT_URL,
                },
            }
        },
    )
    print("Updated appStoreVersionLocalization metadata")

    # 3. Review notes
    try:
        review_detail = client.request(
            "GET", f"/appStoreVersions/{version_id}/appStoreReviewDetail"
        ).get("data")
        if review_detail:
            client.request(
                "PATCH",
                f"/appStoreReviewDetails/{review_detail['id']}",
                {
                    "data": {
                        "type": "appStoreReviewDetails",
                        "id": review_detail["id"],
                        "attributes": {"notes": REVIEW_NOTES},
                    }
                },
            )
            print("Updated appStoreReviewDetail notes")
    except Exception as exc:
        print(f"Warning updating review detail: {exc}")

    # 4. Upload 6.7"/6.9" iPhone screenshots
    if args.screenshots_dir.exists():
        upload_screenshots(client, en_vloc["id"], args.screenshots_dir)

    # 5. Attach latest VALID iOS build
    builds = client.request(
        "GET",
        f"/builds?filter[app]={app_id}&filter[processingState]=VALID&filter[preReleaseVersion.platform]=IOS&sort=-version&limit=5",
    ).get("data", [])
    if builds:
        build = builds[0]
        build_id = build["id"]
        if build.get("attributes", {}).get("usesNonExemptEncryption") is None:
            try:
                client.request(
                    "PATCH",
                    f"/builds/{build_id}",
                    {
                        "data": {
                            "type": "builds",
                            "id": build_id,
                            "attributes": {"usesNonExemptEncryption": False},
                        }
                    },
                )
            except Exception as exc:
                print(f"Note setting usesNonExemptEncryption: {exc}")
        client.request(
            "PATCH",
            f"/appStoreVersions/{version_id}/relationships/build",
            {"data": {"type": "builds", "id": build_id}},
        )
        print(f"Attached build {build['attributes'].get('version')} ({build_id})")
    else:
        print("Warning: no VALID TestFlight builds found yet to attach.")

    # 6. Submit for Review
    if args.submit:
        try:
            sub = client.request(
                "POST",
                "/reviewSubmissions",
                {
                    "data": {
                        "type": "reviewSubmissions",
                        "attributes": {"platform": "IOS"},
                        "relationships": {
                            "app": {"data": {"type": "apps", "id": app_id}}
                        },
                    }
                },
            )
            sub_id = sub["data"]["id"]
            client.request(
                "POST",
                "/reviewSubmissionItems",
                {
                    "data": {
                        "type": "reviewSubmissionItems",
                        "relationships": {
                            "reviewSubmission": {
                                "data": {"type": "reviewSubmissions", "id": sub_id}
                            },
                            "appStoreVersion": {
                                "data": {"type": "appStoreVersions", "id": version_id}
                            },
                        },
                    }
                },
            )
            client.request(
                "PATCH",
                f"/reviewSubmissions/{sub_id}",
                {
                    "data": {
                        "type": "reviewSubmissions",
                        "id": sub_id,
                        "attributes": {"submitted": True},
                    }
                },
            )
            print(f"Submitted iOS version {version_id} for App Store Review (submission {sub_id})!")
        except RuntimeError as exc:
            print(f"App Store Connect review submission blocked: {exc}")
            raise

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
