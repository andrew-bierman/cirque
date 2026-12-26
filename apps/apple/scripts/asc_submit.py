#!/usr/bin/env python3
"""Automate App Store Connect metadata, screenshot upload, build attachment, and submission."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Sequence

BASE_URL = "https://api.appstoreconnect.apple.com/v1"
BUNDLE_ID = "com.biermancollective.cirque.app"
WHATS_NEW = (
    "Hourly charts now show the correct hours. If one data request fails, the rest of your "
    "forecast data stays on screen instead of the whole app dropping to offline. "
    "The map plots only resorts that have snow data, says when totals are unavailable, "
    "keeps the selected pin's name visible, and its region follows your pan and zoom."
)


def read_marketing_version() -> str:
    """Resolve the release version from apps/apple/project.yml, falling back to root package.json."""
    script_path = Path(__file__).resolve()
    project_yml = script_path.parents[1] / "project.yml"
    if project_yml.exists():
        try:
            match = re.search(
                r"""^\s*MARKETING_VERSION:\s*["']?([^"'\s#]+)["']?""",
                project_yml.read_text(encoding="utf-8"),
                flags=re.MULTILINE,
            )
            if match:
                return match.group(1).strip()
        except OSError:
            pass

    root_package_json = script_path.parents[3] / "package.json"
    if root_package_json.exists():
        try:
            payload = json.loads(root_package_json.read_text(encoding="utf-8"))
            raw_version = payload.get("version") if isinstance(payload, dict) else None
            if isinstance(raw_version, str) and raw_version.strip():
                return raw_version.strip()
        except (OSError, json.JSONDecodeError):
            pass

    env_version = os.environ.get("ASC_MARKETING_VERSION", "").strip()
    if env_version:
        return env_version

    raise RuntimeError(
        "Unable to determine MARKETING_VERSION from apps/apple/project.yml, "
        "root package.json, or ASC_MARKETING_VERSION."
    )

CONTENT_RIGHTS_DECLARATION = "DOES_NOT_USE_THIRD_PARTY_CONTENT"
FREE_PRICE_TERRITORY = "USA"

AGE_RATING_NONE_ENUMS = (
    "alcoholTobaccoOrDrugUseOrReferences",
    "contests",
    "gamblingSimulated",
    "gunsOrOtherWeapons",
    "horrorOrFearThemes",
    "matureOrSuggestiveThemes",
    "medicalOrTreatmentInformation",
    "profanityOrCrudeHumor",
    "sexualContentGraphicAndNudity",
    "sexualContentOrNudity",
    "violenceCartoonOrFantasy",
    "violenceRealistic",
    "violenceRealisticProlongedGraphicOrSadistic",
)

AGE_RATING_FALSE_BOOLEANS = (
    "advertising",
    "ageAssurance",
    "gambling",
    "healthOrWellnessTopics",
    "lootBox",
    "messagingAndChat",
    "parentalControls",
    "socialMedia",
    "unrestrictedWebAccess",
    "userGeneratedContent",
)

REVIEW_CONTACT: dict[str, Any] = {
    "contactFirstName": "Andrew",
    "contactLastName": "Bierman",
    "contactEmail": "andrew@cirque.ski",
    "demoAccountRequired": False,
}
if os.environ.get("ASC_REVIEW_PHONE", "").strip():
    REVIEW_CONTACT["contactPhone"] = os.environ["ASC_REVIEW_PHONE"].strip()

PLATFORM_CONFIG: dict[str, dict[str, Any]] = {
    "ios": {
        "asc_platform": "IOS",
        "label": "iOS",
        "screenshot_targets": (
            ("iphone-6-9", "APP_IPHONE_67"),
            ("ipad-13", "APP_IPAD_PRO_3GEN_129"),
        ),
    },
    "macos": {
        "asc_platform": "MAC_OS",
        "label": "macOS",
        "screenshot_targets": (
            ("macos", "APP_DESKTOP"),
        ),
    },
}

SUBTITLE = "Mountain Snow Forecasts"
PRIVACY_URL = "https://cirque.ski/privacy"
MARKETING_URL = "https://cirque.ski/about"
SUPPORT_URL = "https://github.com/andrew-bierman/cirque/issues"
PROMOTIONAL_TEXT = (
    "Elevation-calibrated snow forecasts for Base, Mid & Summit. "
    "7-day hourly snow, SNOTEL observations and accuracy results. Free, and loaded forecasts stay readable offline."
)
KEYWORDS = (
    "ski,snow,powder,weather,forecast,mountain,resort,snowfall,snotel,backcountry,alpine,skiing,snowboard"
)
DESCRIPTION = """Cirque is a free, open-source mountain weather and snowfall forecasting app for skiers, snowboarders, and backcountry travelers. Instead of a single valley forecast and a generic 10:1 snow ratio, Cirque calibrates multi-model ensembles to Base, Mid, and Summit elevations and verifies accuracy against SNOTEL and global station observations.

STORM DASHBOARD & GLOBAL RANKINGS
• Track active storms and 7-day snowfall leaders across resorts and backcountry peaks in North America, Europe, Japan, and the Southern Hemisphere.
• Save favorite mountains and search any resort or custom mountain coordinate.

ELEVATION-BAND FORECASTS & LIVE SNOTEL
• Switch between Base, Mid, and Summit for 24h, 48h, and 7-day snowfall totals with calibrated P10–P90 spread ranges.
• See live USDA SNOTEL 24h observed snowfall and base depth alongside expected totals, snow density (SLR), snow line, wind-hold risk, and Powder Score (1–10).

7-DAY HOURLY EXPLORER & MULTI-MODEL CONSENSUS
• Inspect hour-by-hour snowfall, temperature, wind gusts, and snow line across 24h, 48h, 72h, and 7-day horizons.
• Compare ECMWF IFS, NOAA HRRR, NOAA NBM, and NOAA GFS side by side, backed by Cirque's open-source ML ensemble verified across 792 mountain stations (506 US SNOTEL and 286 global) and 197,350 storms (dataset rows, including 26,728 holdout storms).

INTERACTIVE MAP, COMPARE, WIDGETS & CACHED FORECASTS
• Browse snow totals and powder scores for resorts worldwide on an interactive MapKit map, and rank resorts side by side.
• Cached forecasts keep your saved mountains readable when mountain cell service drops.
• Add a Snow Widget (Home Screen and Lock Screen on iPhone and iPad, desktop on Mac) and set Powder Alert rules that flag mountains meeting your snowfall and powder-score thresholds inside the app.

PRIVATE & OPEN SOURCE
• Completely free with no accounts, no ads, no subscriptions, and no tracking. Saved mountains, units (°F/in/ft or °C/cm/m), and alert rules stay on your device."""

REVIEW_NOTES = """Thank you for reviewing Cirque.

- Physical device testing & video note: Cirque is built and tested natively on physical iPhone, iPad, and Mac hardware with no simulator-only behavior. If App Review needs a screen recording captured on a physical device showing forecast loading, elevation-band switching, map browsing, or local alerts, please reply in Resolution Center and we will upload one.
- Purpose & audience: Cirque is a free, open-source mountain weather and snow forecasting app for skiers, snowboarders, and backcountry travelers. It shows Base, Mid, and Summit elevation-band forecasts, 7-day hourly snow and wind telemetry, freezing levels, wind hold risk, resort comparisons, and historical forecast verification.
- No login required: No account, sign-in, or demo credentials are needed. Launch the app to access Dashboard, Forecast, Map, Compare, Accuracy, and Alerts immediately, select any resort or backcountry peak, or search any mountain coordinate.
- External services & data sources: Forecast and verification data is fetched anonymously over HTTPS from Cirque's API (https://api.cirque.ski), which aggregates public numerical weather prediction and station observations from NOAA (HRRR, GFS, NBM), USDA NRCS SNOTEL, and Open-Meteo (ECMWF IFS, ICON, GEM). A bundled sample forecast and local caching keep previously loaded screens readable offline.
- Regional NWP coverage differences: Core app features work consistently worldwide across North America, Europe, Japan, and the Southern Hemisphere. High-resolution USDA SNOTEL ground-station overlays and NWS alerts appear specifically for US mountain stations where those public networks operate.
- Content rights & safety scope: Cirque contains no third-party copyrighted media, licensed broadcast streams, or regulated material. All forecast data comes from public meteorological feeds and open weather APIs, and all app code, graphics, and bundled data belong to Bierman Collective LLC. Cirque provides weather information only and is not an official avalanche bulletin.
- Monetization (zero IAP): Cirque is completely free with zero in-app purchases, zero subscriptions, zero ads, and no paid or locked features.
- Location: the app declares NSLocationWhenInUseUsageDescription but does not currently read device location, and no location data is sent to any server.
- Widgets: Includes the "Cirque Snow Widgets" WidgetKit extension supporting Small and Medium widgets on iOS and macOS, plus Lock Screen families on iOS (iOS and macOS families differ)."""


def make_token(key_id: str, issuer_id: str, key_path: Path) -> str:
    import jwt  # Imported lazily so the pure helpers stay testable with the stdlib only.

    now = int(time.time())
    private_key = key_path.read_text(encoding="utf-8")
    payload = {
        "iss": issuer_id,
        "iat": now,
        "exp": now + 900,
        "aud": "appstoreconnect-v1",
    }
    return jwt.encode(payload, private_key, algorithm="ES256", headers={"kid": key_id})


class ASCHttpError(RuntimeError):
    def __init__(self, status: int, method: str, url: str, detail: str) -> None:
        super().__init__(f"ASC {method} {url} -> HTTP {status}: {detail}")
        self.status = status
        self.method = method
        self.url = url
        self.detail = detail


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
            raise ASCHttpError(err.code, method, url, detail) from err


def upload_screenshots(
    client: ASCClient,
    localization_id: str,
    screenshot_dir: Path,
    display_type: str = "APP_IPHONE_67",
    preflight: Any = None,
) -> None:
    if getattr(client, "read_only", False):
        raise RuntimeError("upload_screenshots refuses to run with a read-only/dry-run client")
    pngs = list_screenshot_files(screenshot_dir)
    if not pngs:
        print(f"No screenshots found in {screenshot_dir}, skipping screenshot upload.")
        return
    if preflight is not None:
        # Re-validate immediately before any ASC mutation (files may have changed since the first check).
        problems = preflight()
        if problems:
            raise RuntimeError(
                "Screenshot re-validation failed before upload; nothing was changed:\n  - "
                + "\n  - ".join(problems)
            )

    sets_resp = client.request(
        "GET",
        f"/appStoreVersionLocalizations/{localization_id}/appScreenshotSets",
    )
    set_id = None
    for item in sets_resp.get("data", []):
        if item.get("attributes", {}).get("screenshotDisplayType") == display_type:
            set_id = item["id"]
            break

    old_ids: list[str] = []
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
        old_ids = [shot["id"] for shot in existing.get("data", [])]

    # Upload-first when the set has room for old + new; otherwise delete-first (ASC caps a set at 10).
    upload_first = len(old_ids) + len(pngs) <= MAX_SCREENSHOTS_PER_SET

    def incomplete_banner(reason: str) -> None:
        print(
            "\n".join(
                [
                    "!" * 72,
                    f"!! screenshot set {set_id} ({display_type}) is now incomplete on the editable version.",
                    f"!! Reason: {reason}",
                    "!! Rerun the same command to finish. Nothing was submitted.",
                    "!" * 72,
                ]
            ),
            file=sys.stderr,
        )

    def delete_old() -> None:
        for shot_id in old_ids:
            client.request("DELETE", f"/appScreenshots/{shot_id}")
        print(f"Cleared {len(old_ids)} previous screenshots in {set_id}")

    if not upload_first and old_ids:
        try:
            delete_old()
        except Exception as exc:
            incomplete_banner(f"delete failed: {exc}")
            raise

    try:
        _upload_files(client, set_id, pngs)
    except Exception as exc:
        if upload_first:
            print(
                f"Upload failed; previous screenshots in {set_id} were kept. Rerun to finish: {exc}",
                file=sys.stderr,
            )
        else:
            incomplete_banner(f"upload failed: {exc}")
        raise

    if upload_first and old_ids:
        try:
            delete_old()
        except Exception as exc:
            incomplete_banner(f"new screenshots uploaded but old ones were not removed: {exc}")
            raise


def _upload_files(client: ASCClient, set_id: str, pngs: list[Path]) -> None:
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


def ensure_content_rights(client: ASCClient, app_resource: dict[str, Any]) -> None:
    """Set contentRightsDeclaration idempotently on the app resource."""
    app_id = app_resource["id"]
    current = (app_resource.get("attributes") or {}).get("contentRightsDeclaration")
    if current == CONTENT_RIGHTS_DECLARATION:
        print(f"contentRightsDeclaration already set to {CONTENT_RIGHTS_DECLARATION}")
        return
    client.request(
        "PATCH",
        f"/apps/{app_id}",
        {
            "data": {
                "type": "apps",
                "id": app_id,
                "attributes": {"contentRightsDeclaration": CONTENT_RIGHTS_DECLARATION},
            }
        },
    )
    print(f"Set contentRightsDeclaration = {CONTENT_RIGHTS_DECLARATION}")


def _is_free_price_point(item: dict[str, Any]) -> bool:
    raw_price = (item.get("attributes") or {}).get("customerPrice")
    if raw_price is None:
        return False
    try:
        return float(raw_price) == 0.0
    except (TypeError, ValueError):
        return False


def ensure_free_pricing(client: ASCClient, app_id: str) -> None:
    """Ensure a $0 USA base-territory appPriceSchedule exists."""
    existing: dict[str, Any] | None = None
    try:
        existing = client.request("GET", f"/apps/{app_id}/appPriceSchedule").get("data")
    except ASCHttpError as err:
        if err.status != 404:
            raise

    if existing:
        schedule_id = existing.get("id") or app_id
        manual_prices: list[dict[str, Any]] = []
        try:
            manual_prices = client.request(
                "GET", f"/appPriceSchedules/{schedule_id}/manualPrices"
            ).get("data", [])
        except ASCHttpError as err:
            if err.status != 404:
                raise
        if manual_prices:
            print(
                f"App price schedule already has {len(manual_prices)} manual price(s) ({schedule_id})"
            )
            return
        print(
            f"App price schedule {schedule_id} has no manual prices; setting Free ($0 {FREE_PRICE_TERRITORY})..."
        )

    next_path: str | None = (
        f"/apps/{app_id}/appPricePoints?filter[territory]={FREE_PRICE_TERRITORY}&limit=20"
    )
    free_point: dict[str, Any] | None = None
    while next_path and not free_point:
        resp = client.request("GET", next_path)
        free_point = next(
            (item for item in resp.get("data", []) if _is_free_price_point(item)),
            None,
        )
        next_path = (resp.get("links") or {}).get("next")

    if not free_point:
        raise RuntimeError(
            f"Unable to locate $0 {FREE_PRICE_TERRITORY} appPricePoint for app {app_id}"
        )

    created = client.request(
        "POST",
        "/appPriceSchedules",
        {
            "data": {
                "type": "appPriceSchedules",
                "relationships": {
                    "app": {"data": {"type": "apps", "id": app_id}},
                    "baseTerritory": {
                        "data": {"type": "territories", "id": FREE_PRICE_TERRITORY}
                    },
                    "manualPrices": {
                        "data": [{"type": "appPrices", "id": "${price-free}"}]
                    },
                },
            },
            "included": [
                {
                    "type": "appPrices",
                    "id": "${price-free}",
                    "attributes": {"startDate": None, "endDate": None},
                    "relationships": {
                        "appPricePoint": {
                            "data": {"type": "appPricePoints", "id": free_point["id"]}
                        }
                    },
                }
            ],
        },
    )
    schedule_id = (created.get("data") or {}).get("id", "unknown")
    print(f"Created Free ($0 {FREE_PRICE_TERRITORY}) appPriceSchedule ({schedule_id})")


def ensure_age_rating_4_plus(client: ASCClient, app_info_id: str) -> None:
    """Set all App Store Connect ageRatingDeclaration fields to 4+ (NONE / False)."""
    decl = client.request("GET", f"/appInfos/{app_info_id}/ageRatingDeclaration").get(
        "data"
    )
    if not decl:
        raise RuntimeError(f"No ageRatingDeclaration returned for appInfo {app_info_id}")

    decl_id = decl["id"]
    current_attrs = decl.get("attributes") or {}
    print(
        f"Inspecting ageRatingDeclaration {decl_id} attributes: {sorted(current_attrs.keys())}"
    )

    desired_attrs: dict[str, Any] = {field: "NONE" for field in AGE_RATING_NONE_ENUMS}
    for field in AGE_RATING_FALSE_BOOLEANS:
        desired_attrs[field] = False

    if all(current_attrs.get(k) == v for k, v in desired_attrs.items()):
        print(f"ageRatingDeclaration already set to 4+ ({decl_id})")
        return

    client.request(
        "PATCH",
        f"/ageRatingDeclarations/{decl_id}",
        {
            "data": {
                "type": "ageRatingDeclarations",
                "id": decl_id,
                "attributes": desired_attrs,
            }
        },
    )
    print(f"Updated ageRatingDeclaration {decl_id} to 4+")


def ensure_review_detail(client: ASCClient, version_id: str) -> None:
    """Create or update App Store Review contact details and review notes."""
    review_attrs = {
        "notes": REVIEW_NOTES,
        **REVIEW_CONTACT,
    }
    review_detail: dict[str, Any] | None = None
    try:
        review_detail = client.request(
            "GET", f"/appStoreVersions/{version_id}/appStoreReviewDetail"
        ).get("data")
    except ASCHttpError as err:
        if err.status != 404:
            raise

    if review_detail:
        current_attrs = review_detail.get("attributes") or {}
        if all(current_attrs.get(k) == v for k, v in review_attrs.items()):
            print(f"appStoreReviewDetail already up to date ({review_detail['id']})")
            return
        client.request(
            "PATCH",
            f"/appStoreReviewDetails/{review_detail['id']}",
            {
                "data": {
                    "type": "appStoreReviewDetails",
                    "id": review_detail["id"],
                    "attributes": review_attrs,
                }
            },
        )
        print(f"Updated appStoreReviewDetail ({review_detail['id']})")
    else:
        created = client.request(
            "POST",
            "/appStoreReviewDetails",
            {
                "data": {
                    "type": "appStoreReviewDetails",
                    "attributes": review_attrs,
                    "relationships": {
                        "appStoreVersion": {
                            "data": {"type": "appStoreVersions", "id": version_id}
                        }
                    },
                }
            },
        )
        created_id = (created.get("data") or {}).get("id", "unknown")
        print(f"Created appStoreReviewDetail ({created_id})")


def upload_all_screenshots(
    client: ASCClient,
    localization_id: str,
    screenshots_root: Path,
    screenshot_targets: tuple[tuple[str, str], ...],
    preflight: Any = None,
) -> None:
    """Upload framed screenshots for the configured display sets.

    `preflight(subdir, target_dir) -> list[str]` (optional) re-validates files right before each upload.
    """
    for subdir, display_type in screenshot_targets:
        target_dir = (
            screenshots_root
            if screenshots_root.name == subdir
            else screenshots_root / subdir
        )
        if not target_dir.is_dir():
            print(f"Screenshot directory {target_dir} not found, skipping {display_type}.")
            continue
        upload_screenshots(
            client,
            localization_id,
            target_dir,
            display_type=display_type,
            preflight=(lambda sd=subdir, td=target_dir: preflight(sd, td)) if preflight else None,
        )


def print_status(client: ASCClient, app_id: str) -> None:
    versions = client.request("GET", f"/apps/{app_id}/appStoreVersions").get("data", [])
    print(f"=== appStoreVersions ({len(versions)}) ===")
    for v in versions:
        a = v.get("attributes", {})
        print(f"  {a.get('platform')} {a.get('versionString')} state={a.get('appStoreState')} id={v['id']}")
    drift = version_string_drift(versions)
    if drift:
        print(
            "WARNING: platform versionStrings differ ("
            + ", ".join(f"{platform}={vs}" for platform, vs in sorted(drift.items()))
            + "); the next release should ship one MARKETING_VERSION via testflight.yml platform=both."
        )

    subs = client.request("GET", f"/apps/{app_id}/reviewSubmissions?include=items").get("data", [])
    print(f"=== reviewSubmissions ({len(subs)}) ===")
    for s in subs:
        a = s.get("attributes", {})
        print(f"  {a.get('platform')} state={a.get('state')} submitted={a.get('submittedDate')} id={s['id']}")
        try:
            items = client.request("GET", f"/reviewSubmissions/{s['id']}/items").get("data", [])
            for item in items:
                ia = item.get("attributes", {})
                print(f"    item={item['id']} state={ia.get('state')}")
        except Exception as exc:
            print(f"    items err: {exc}")

    for platform in ("IOS", "MAC_OS"):
        builds = client.request(
            "GET",
            f"/builds?filter[app]={app_id}&filter[preReleaseVersion.platform]={platform}&sort=-uploadedDate&limit=5",
        ).get("data", [])
        print(f"=== builds {platform} ({len(builds)}) ===")
        for b in builds:
            ba = b.get("attributes", {})
            print(f"  build={ba.get('version')} state={ba.get('processingState')} enc={ba.get('usesNonExemptEncryption')} id={b['id']}")

    groups = client.request("GET", f"/apps/{app_id}/betaGroups").get("data", [])
    print(f"=== betaGroups ({len(groups)}) ===")
    for g in groups:
        ga = g.get("attributes", {})
        testers = client.request("GET", f"/betaGroups/{g['id']}/betaTesters").get("data", [])
        print(f"  {ga.get('name')} internal={ga.get('isInternalGroup')} allBuilds={ga.get('hasAccessToAllBuilds')} testers={len(testers)}")


def _numeric_parts(value: str | None) -> tuple[int, ...]:
    """Parse a dotted version like "1.0.15" into (1, 0, 15); non-numeric parts become 0."""
    if not value:
        return ()
    parts: list[int] = []
    for piece in str(value).split("."):
        digits = "".join(ch for ch in piece if ch.isdigit())
        parts.append(int(digits) if digits else 0)
    return tuple(parts)


def select_latest_build(
    builds_resp: dict[str, Any],
) -> tuple[dict[str, Any], str | None] | None:
    """Return (build, marketing_version) for the newest build in a /builds response.

    Ranks by numeric marketing version (preReleaseVersion), then numeric build
    number, then uploadedDate, so build "16" of 1.0.15 beats stale build "211" of 1.0.0.
    """
    builds = builds_resp.get("data", [])
    if not builds:
        return None
    pre_release_versions = {
        item["id"]: item.get("attributes", {}).get("version")
        for item in builds_resp.get("included", [])
        if item.get("type") == "preReleaseVersions"
    }

    def marketing_version(build: dict[str, Any]) -> str | None:
        rel = (build.get("relationships", {}).get("preReleaseVersion", {}) or {}).get("data") or {}
        return pre_release_versions.get(rel.get("id"))

    def sort_key(build: dict[str, Any]) -> tuple[tuple[int, ...], tuple[int, ...], str]:
        attrs = build.get("attributes", {})
        return (
            _numeric_parts(marketing_version(build)),
            _numeric_parts(attrs.get("version")),
            attrs.get("uploadedDate") or "",
        )

    best = max(builds, key=sort_key)
    return best, marketing_version(best)


def select_build_for_version(
    builds_resp: dict[str, Any],
    target_version: str,
    build_number: str | None = None,
) -> tuple[dict[str, Any], str] | None:
    """Return (build, target_version) for the newest build whose marketing version is the target.

    With build_number set, only the build with exactly that CFBundleVersion at
    the target version qualifies (None if absent), so a later build of the same
    marketing version (e.g. a main push) can never be picked instead.

    Builds of any other marketing version are ignored, so a platform that has not
    been uploaded at the canonical version yields None instead of an older build.
    """
    pre_release_versions = {
        item["id"]: item.get("attributes", {}).get("version")
        for item in builds_resp.get("included", [])
        if item.get("type") == "preReleaseVersions"
    }
    matching = [
        build
        for build in builds_resp.get("data", [])
        if pre_release_versions.get(
            ((build.get("relationships", {}).get("preReleaseVersion", {}) or {}).get("data") or {}).get("id")
        )
        == target_version
        and (build_number is None or str(build.get("attributes", {}).get("version")) == str(build_number))
    ]
    selected = select_latest_build({"data": matching, "included": builds_resp.get("included", [])})
    if not selected:
        return None
    return selected[0], target_version


def next_build_number(builds_resp: dict[str, Any], min_build: int = 1) -> str:
    """Return the next monotonic integer CFBundleVersion above all existing builds."""
    highest = 0
    for build in builds_resp.get("data", []):
        version = build.get("attributes", {}).get("version")
        parts = _numeric_parts(version)
        if parts:
            highest = max(highest, parts[0])
    return str(max(highest + 1, min_build))


def fetch_all_builds(client: ASCClient, app_id: str) -> dict[str, Any]:
    """Fetch all builds for an app, following ASC pagination links."""
    data: list[dict[str, Any]] = []
    next_path: str | None = f"/builds?filter[app]={app_id}&limit=200"
    while next_path:
        resp = client.request("GET", next_path)
        data.extend(resp.get("data", []))
        next_path = (resp.get("links") or {}).get("next")
    return {"data": data}


def version_string_drift(versions: list[dict[str, Any]]) -> dict[str, str] | None:
    """Return {platform: versionString} of each platform's newest appStoreVersion when they differ."""
    latest: dict[str, str] = {}
    for v in versions:
        attrs = v.get("attributes", {})
        platform = attrs.get("platform")
        version_string = attrs.get("versionString")
        if not platform or not version_string:
            continue
        if platform not in latest or _numeric_parts(version_string) > _numeric_parts(latest[platform]):
            latest[platform] = version_string
    if len(set(latest.values())) > 1:
        return latest
    return None


def process_platform(
    client: ASCClient,
    app_id: str,
    platform_key: str,
    args: argparse.Namespace,
    target_version: str,
) -> int:
    cfg = PLATFORM_CONFIG[platform_key]
    asc_platform: str = cfg["asc_platform"]
    label: str = cfg["label"]
    screenshot_targets: tuple[tuple[str, str], ...] = cfg["screenshot_targets"]

    # Find or create editable appStoreVersion for this platform
    versions = client.request(
        "GET",
        f"/apps/{app_id}/appStoreVersions?filter[platform]={asc_platform}",
    ).get("data", [])
    editable_states = {"PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED"}
    in_flight_states = {
        "IN_REVIEW",
        "WAITING_FOR_REVIEW",
        "PENDING_DEVELOPER_RELEASE",
        "PROCESSING_FOR_APP_STORE",
    }
    version = next(
        (v for v in versions if v.get("attributes", {}).get("appStoreState") in editable_states),
        None,
    )
    if not version:
        in_flight = next(
            (v for v in versions if v.get("attributes", {}).get("appStoreState") in in_flight_states),
            None,
        )
        if in_flight:
            attrs = in_flight.get("attributes", {})
            print(
                f"Skipping {label}: version {attrs.get('versionString')} is already "
                f"{attrs.get('appStoreState')}."
            )
            return 0

    # Both platforms ship one canonical marketing version. Require a VALID build
    # of this platform at that version before mutating anything; never fall back
    # to an older build, which is how iOS and macOS version strings drifted.
    # ASC sorts `version` (the build number) as a string, so `sort=-version`
    # ranks "211" above "16". Fetch by upload date and rank numerically locally.
    builds_resp = client.request(
        "GET",
        f"/builds?filter[app]={app_id}&filter[processingState]=VALID&filter[preReleaseVersion.platform]={asc_platform}&include=preReleaseVersion&sort=-uploadedDate&limit=25",
    )
    pinned = getattr(args, "build_number", None)
    selected = select_build_for_version(builds_resp, target_version, pinned)
    if not selected and pinned:
        print(
            f"Error: no VALID {label} build {pinned} of {target_version} found (pinned via --build-number).",
            file=sys.stderr,
        )
        return 1
    if not selected:
        print(
            f"Error: no VALID {label} build of {target_version} found. Upload a {label} build "
            f"of {target_version} via testflight.yml platform=both, then rerun.",
            file=sys.stderr,
        )
        return 1

    if not version:
        created = client.request(
            "POST",
            "/appStoreVersions",
            {
                "data": {
                    "type": "appStoreVersions",
                    "attributes": {
                        "platform": asc_platform,
                        "versionString": target_version,
                    },
                    "relationships": {
                        "app": {"data": {"type": "apps", "id": app_id}},
                    },
                }
            },
        )
        version = created.get("data")
        print(f"Created {label} appStoreVersion {target_version} ({version['id']})")
    if not version:
        print(f"No editable {label} appStoreVersion found.", file=sys.stderr)
        return 1

    version_id = version["id"]
    print(
        f"Using {label} version {version['attributes'].get('versionString')} "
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
        print(f"No {label} appStoreVersionLocalization found.", file=sys.stderr)
        return 1

    has_live_version = any(
        v.get("attributes", {}).get("appStoreState") == "READY_FOR_SALE" for v in versions
    )
    loc_attrs: dict[str, Any] = {
        "description": DESCRIPTION,
        "keywords": KEYWORDS,
        "promotionalText": PROMOTIONAL_TEXT,
        "marketingUrl": MARKETING_URL,
        "supportUrl": SUPPORT_URL,
    }
    if has_live_version:
        loc_attrs["whatsNew"] = WHATS_NEW

    client.request(
        "PATCH",
        f"/appStoreVersionLocalizations/{en_vloc['id']}",
        {
            "data": {
                "type": "appStoreVersionLocalizations",
                "id": en_vloc["id"],
                "attributes": loc_attrs,
            }
        },
    )
    print(f"Updated {label} appStoreVersionLocalization metadata")

    # App Store Review contact details & notes
    ensure_review_detail(client, version_id)

    # Opt-in screenshot uploads
    if args.upload_screenshots:
        upload_all_screenshots(client, en_vloc["id"], args.screenshots_dir, screenshot_targets)
    else:
        print(f"Skipping {label} screenshot upload (pass --upload-screenshots to enable).")

    # Attach the VALID build of the canonical version selected above.
    if selected:
        build, build_marketing_version = selected
        build_id = build["id"]
        print(
            f"Selected {label} build {build_marketing_version} "
            f"({build.get('attributes', {}).get('version')}) id={build_id}"
        )
        if version.get("attributes", {}).get("versionString") != target_version:
            try:
                client.request(
                    "PATCH",
                    f"/appStoreVersions/{version_id}",
                    {
                        "data": {
                            "type": "appStoreVersions",
                            "id": version_id,
                            "attributes": {"versionString": target_version},
                        }
                    },
                )
                print(f"Synced {label} versionString -> {target_version}")
            except ASCHttpError as exc:
                print(f"Note syncing {label} versionString to {target_version}: {exc}")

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

        current_build_id: str | None = None
        try:
            current_build = client.request("GET", f"/appStoreVersions/{version_id}/build").get("data")
            if current_build:
                current_build_id = current_build.get("id")
        except ASCHttpError as exc:
            if exc.status != 404:
                raise

        if current_build_id == build_id:
            print(f"{label} build {build['attributes'].get('version')} ({build_id}) already attached")
        else:
            client.request(
                "PATCH",
                f"/appStoreVersions/{version_id}/relationships/build",
                {"data": {"type": "builds", "id": build_id}},
            )
            print(f"Attached {label} build {build['attributes'].get('version')} ({build_id})")

    # Submit for Review
    if args.submit:
        try:
            existing_subs = client.request(
                "GET",
                f"/apps/{app_id}/reviewSubmissions?filter[platform]={asc_platform}",
            ).get("data", [])
            for old_sub in existing_subs:
                old_state = old_sub.get("attributes", {}).get("state")
                if old_state in {"READY_FOR_REVIEW", "UNRESOLVED_ISSUES"}:
                    try:
                        client.request(
                            "PATCH",
                            f"/reviewSubmissions/{old_sub['id']}",
                            {
                                "data": {
                                    "type": "reviewSubmissions",
                                    "id": old_sub["id"],
                                    "attributes": {"canceled": True},
                                }
                            },
                        )
                        print(f"Cleared stale {label} reviewSubmission draft {old_sub['id']} ({old_state})")
                    except ASCHttpError as exc:
                        if exc.status not in (409, 422):
                            raise
                        print(f"Note clearing stale {label} reviewSubmission {old_sub['id']}: {exc}")

            sub = client.request(
                "POST",
                "/reviewSubmissions",
                {
                    "data": {
                        "type": "reviewSubmissions",
                        "attributes": {"platform": asc_platform},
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
            print(f"Submitted {label} version {version_id} for App Store Review (submission {sub_id})!")
        except RuntimeError as exc:
            print(f"App Store Connect {label} review submission blocked: {exc}")
            raise

    return 0


VERSION_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)(\.(0|[1-9]\d*))?$", re.ASCII)
SCREENSHOT_SETTINGS_PATH = Path(__file__).resolve().parent / "screenshots.json"
MAX_SCREENSHOTS_PER_SET = 10
SCREENSHOT_EXTENSIONS = {".png", ".jpg", ".jpeg"}
EDITABLE_VERSION_STATES = {"PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED"}


def validate_version_string(value: str) -> str:
    """Return a stripped X.Y or X.Y.Z marketing version or raise ValueError."""
    cleaned = (value or "").strip()
    if not VERSION_RE.match(cleaned):
        raise ValueError(f"Invalid marketing version {value!r}; expected X.Y.Z")
    return cleaned


def resolve_target_version(cli_version: str | None) -> tuple[str, str]:
    """Return (version, source). Only an explicit --version overrides project.yml (no env var)."""
    explicit = (cli_version or "").strip()
    if explicit:
        return validate_version_string(explicit), "--version"
    return read_marketing_version(), "project.yml"


def list_screenshot_files(directory: Path) -> list[Path]:
    return sorted(p for p in directory.iterdir() if p.is_file() and p.suffix.lower() in SCREENSHOT_EXTENSIONS)


def image_dimensions(path: Path) -> tuple[int, int]:
    """PNG via header; JPEG via Pillow (fails closed if unavailable)."""
    if path.suffix.lower() == ".png":
        return png_dimensions(path)
    try:
        from PIL import Image
    except ImportError as exc:
        raise ValueError(f"{path}: cannot read JPEG size without Pillow ({exc})") from exc
    try:
        with Image.open(path) as img:
            return img.size
    except OSError as exc:
        raise ValueError(f"{path} is not a valid image: {exc}") from exc


def png_dimensions(path: Path) -> tuple[int, int]:
    """Read (width, height) from a PNG IHDR chunk without Pillow."""
    with path.open("rb") as handle:
        header = handle.read(24)
    if len(header) < 24 or header[:8] != b"\x89PNG\r\n\x1a\n" or header[12:16] != b"IHDR":
        raise ValueError(f"{path} is not a valid PNG")
    return int.from_bytes(header[16:20], "big"), int.from_bytes(header[20:24], "big")


def expected_screenshot_sizes(settings_path: Path = SCREENSHOT_SETTINGS_PATH) -> dict[str, tuple[int, int]]:
    targets = json.loads(settings_path.read_text(encoding="utf-8")).get("targets", {})
    return {name: (int(t["width"]), int(t["height"])) for name, t in targets.items()}


def allowed_screenshot_sizes(settings_path: Path = SCREENSHOT_SETTINGS_PATH) -> dict[str, tuple[tuple[int, int], ...]]:
    """Per-target accepted upload sizes: ``allowed_sizes`` if present, else the single width x height."""
    targets = json.loads(settings_path.read_text(encoding="utf-8")).get("targets", {})
    return {
        name: tuple((int(w), int(h)) for w, h in t["allowed_sizes"])
        if t.get("allowed_sizes")
        else ((int(t["width"]), int(t["height"])),)
        for name, t in targets.items()
    }


def _screenshot_dir(root: Path, subdir: str) -> Path:
    return root if root.name == subdir else root / subdir


def validate_screenshot_dir(
    directory: Path,
    expected_size: tuple[int, int] | Sequence[tuple[int, int]],
    quality_preset: str,
    quality_check: Any = None,
) -> list[str]:
    """Return a list of problems (empty = ok) for one display-type directory.

    Checks file count, exact pixel size, and (for map slides) the blank-map quality gate.
    ``expected_size`` is one (w, h) or several allowed sizes; every file in the set must share
    one size and it must be an allowed one (ASC rejects mixed sizes in a set).
    """
    allowed = (expected_size,) if len(expected_size) == 2 and isinstance(expected_size[0], int) else tuple(expected_size)
    allowed_text = " or ".join(f"{w}x{h}" for w, h in allowed)
    if not directory.is_dir():
        return [f"{directory}: directory not found"]
    problems: list[str] = []
    files = list_screenshot_files(directory)
    for other in sorted(p for p in directory.iterdir() if p.is_file() and p.suffix.lower() not in SCREENSHOT_EXTENSIONS):
        if other.name.startswith("."):
            continue
        problems.append(f"{other}: unsupported extension {other.suffix or '(none)'}; use .png/.jpg/.jpeg")
    if not files:
        return problems + [f"{directory}: no PNG/JPG files"]
    if len(files) > MAX_SCREENSHOTS_PER_SET:
        problems.append(f"{directory}: {len(files)} images exceeds the {MAX_SCREENSHOTS_PER_SET}-per-set limit")
    sizes: dict[Path, tuple[int, int]] = {}
    for image in files:
        try:
            sizes[image] = image_dimensions(image)
        except (OSError, ValueError) as exc:
            problems.append(str(exc))
    # Wrong sizes are reported per file below; "mixed" is only for several *allowed* sizes in one set.
    if len({s for s in sizes.values() if s in allowed}) > 1:
        by_size: dict[tuple[int, int], list[str]] = {}
        for image, size in sizes.items():
            if size not in allowed:
                continue
            by_size.setdefault(size, []).append(image.name)
        detail = "; ".join(f"{w}x{h}: {', '.join(names)}" for (w, h), names in sorted(by_size.items()))
        problems.append(f"{directory}: mixed sizes in one set ({detail}); use one size per set ({allowed_text})")
    for image in files:
        size = sizes.get(image)
        if size is None:
            continue
        if size not in allowed:
            problems.append(f"{image}: {size[0]}x{size[1]}, expected {allowed_text}")
            continue
        # Blank-image gate on EVERY image: map slides use the map region, others the whole image.
        preset = quality_preset if "map" in image.stem.lower() else None
        failure = (quality_check or map_quality_failure)(image, preset)
        if failure:
            problems.append(f"{image}: {failure}")
    return problems


def map_quality_failure(png: Path, preset: str | None) -> str | None:
    """Run the blank-image gate from check_screenshot_quality.py; preset None = whole image.

    Fails closed if Pillow is missing.
    """
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import check_screenshot_quality as quality
        from PIL import Image
    except ImportError as exc:
        return f"cannot run quality check ({exc}); run with `uv run --with pillow`"
    with Image.open(png) as img:
        blank, reason, _ = quality.is_blank_map(
            img,
            quality.PRESETS[preset] if preset else (0.0, 0.0, 1.0, 1.0),
            quality.MAX_DOMINANT_FRACTION, quality.MIN_LUMA_STDDEV
        )
    return f"blank image: {reason}" if blank else None


class ReadOnlyClient:
    """Wraps an ASC client and refuses every non-GET request (used by --dry-run)."""

    read_only = True

    def __init__(self, inner: Any) -> None:
        self.inner = inner
        self.writes_blocked = 0

    def request(self, method: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        if method.upper() != "GET":
            self.writes_blocked += 1
            raise RuntimeError(f"dry-run: refusing {method} {path}")
        return self.inner.request(method, path, body)


def validate_platform_screenshots(platform_key: str, root: Path) -> list[str]:
    sizes = allowed_screenshot_sizes()
    problems: list[str] = []
    for subdir, _display_type in PLATFORM_CONFIG[platform_key]["screenshot_targets"]:
        if subdir not in sizes:
            problems.append(f"{subdir}: no expected size in screenshots.json")
            continue
        framed = "framed-macos" if platform_key == "macos" else "framed-ios"
        problems += validate_screenshot_dir(_screenshot_dir(root, subdir), sizes[subdir], framed)
    return problems


def plan_screenshot_replacement(
    client: Any,
    localization_id: str,
    root: Path,
    targets: tuple[tuple[str, str], ...],
) -> list[str]:
    """Read-only: print and return the ASC operations an upload would perform."""
    lines: list[str] = []
    sets = client.request("GET", f"/appStoreVersionLocalizations/{localization_id}/appScreenshotSets").get("data", [])
    for subdir, display_type in targets:
        pngs = list_screenshot_files(_screenshot_dir(root, subdir))
        existing = next(
            (s for s in sets if s.get("attributes", {}).get("screenshotDisplayType") == display_type), None
        )
        if existing:
            shots = client.request("GET", f"/appScreenshotSets/{existing['id']}/appScreenshots").get("data", [])
            lines.append(f"{display_type}: DELETE {len(shots)} existing screenshot(s) in set {existing['id']}")
        else:
            lines.append(f"{display_type}: POST new appScreenshotSet")
        for png in pngs:
            lines.append(f"{display_type}: UPLOAD {png.name} ({png.stat().st_size} bytes)")
    for line in lines:
        print(f"  plan: {line}")
    return lines


def run_screenshots_only(
    client: Any,
    app_id: str,
    platform_key: str,
    screenshots_dir: Path,
    expected_version: str | None,
    dry_run: bool,
) -> int:
    """Replace only this platform's screenshot sets on an existing editable appStoreVersion.

    Never creates versions, patches metadata, attaches builds, or submits.
    """
    cfg = PLATFORM_CONFIG[platform_key]
    label = cfg["label"]
    safe_client = ReadOnlyClient(client) if dry_run else client
    versions = safe_client.request(
        "GET", f"/apps/{app_id}/appStoreVersions?filter[platform]={cfg['asc_platform']}"
    ).get("data", [])
    editable = [v for v in versions if v.get("attributes", {}).get("appStoreState") in EDITABLE_VERSION_STATES]
    if expected_version:
        editable = [v for v in editable if v.get("attributes", {}).get("versionString") == expected_version]
    if len(editable) != 1:
        want = f" at {expected_version}" if expected_version else ""
        print(
            f"Error: expected exactly one editable {label} appStoreVersion{want}, found {len(editable)}. "
            "--screenshots-only never creates a version; create it first in App Store Connect.",
            file=sys.stderr,
        )
        return 1
    version = editable[0]
    attrs = version.get("attributes", {})
    print(f"{label} version {attrs.get('versionString')} ({version['id']}, state={attrs.get('appStoreState')})")
    locs = safe_client.request("GET", f"/appStoreVersions/{version['id']}/appStoreVersionLocalizations").get("data", [])
    en_loc = next((l for l in locs if l.get("attributes", {}).get("locale") == "en-US"), None)
    if not en_loc:
        print(f"Error: no en-US {label} localization found.", file=sys.stderr)
        return 1
    plan_screenshot_replacement(safe_client, en_loc["id"], screenshots_dir, cfg["screenshot_targets"])
    if dry_run:
        print("Dry run: no App Store Connect writes were made.")
        return 0
    sizes = allowed_screenshot_sizes()
    framed = "framed-macos" if platform_key == "macos" else "framed-ios"
    upload_all_screenshots(
        client,
        en_loc["id"],
        screenshots_dir,
        cfg["screenshot_targets"],
        preflight=lambda subdir, target_dir: validate_screenshot_dir(target_dir, sizes[subdir], framed),
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--platforms",
        choices=["ios", "macos", "both"],
        default=None,
        help="Target App Store Connect platform(s): ios, macos, or both (default: ios)",
    )
    parser.add_argument("--status-only", action="store_true", help="Inspect ASC state without mutating")
    parser.add_argument(
        "--next-build-number",
        action="store_true",
        help="Print the next monotonic CFBundleVersion above all uploaded ASC builds and exit",
    )
    parser.add_argument(
        "--min-build-number",
        type=int,
        default=1,
        help="Minimum build number floor when computing --next-build-number",
    )
    parser.add_argument("--submit", action="store_true", help="Submit version for App Review")
    parser.add_argument(
        "--upload-screenshots",
        action="store_true",
        help="Upload framed screenshots for the selected platform(s)",
    )
    parser.add_argument(
        "--screenshots-dir",
        type=Path,
        default=Path("docs/app-store/screenshots"),
    )
    parser.add_argument(
        "--version",
        help="Explicit marketing version (X.Y.Z) overriding apps/apple/project.yml",
    )
    parser.add_argument(
        "--screenshots-only",
        action="store_true",
        help="Replace only the chosen single platform's screenshot sets on an existing editable version",
    )
    parser.add_argument(
        "--build-number",
        help="Pin the attached build to this exact CFBundleVersion (must exist VALID at the target version)",
    )
    parser.add_argument("--dry-run", action="store_true", help="With --screenshots-only: print plan, make no writes")
    args = parser.parse_args()
    explicit_platform = args.platforms is not None
    args.platforms = args.platforms or "ios"

    if args.dry_run and not args.screenshots_only:
        parser.error("--dry-run is only supported with --screenshots-only")
    if args.screenshots_only:
        if not explicit_platform or args.platforms == "both":
            parser.error("--screenshots-only needs --platforms ios or --platforms macos")
        if args.submit or args.status_only or args.next_build_number:
            parser.error("--screenshots-only cannot be combined with --submit/--status-only/--next-build-number")
    try:
        explicit_version = None
        if args.version:
            explicit_version, _ = resolve_target_version(args.version)
    except ValueError as exc:
        parser.error(str(exc))

    if args.screenshots_only:
        problems = validate_platform_screenshots(args.platforms, args.screenshots_dir)
        if problems:
            print("Screenshot validation failed; nothing was sent to App Store Connect:", file=sys.stderr)
            for problem in problems:
                print(f"  - {problem}", file=sys.stderr)
            return 1
        print(f"Screenshot validation passed for {args.platforms} (sizes + map quality).")

    key_id = os.environ["APP_STORE_CONNECT_API_KEY_ID"]
    issuer_id = os.environ["APP_STORE_CONNECT_ISSUER_ID"]
    key_path = Path(os.environ["ASC_KEY_PATH"])

    token = make_token(key_id, issuer_id, key_path)
    client = ASCClient(token)

    apps = client.request("GET", f"/apps?filter[bundleId]={urllib.parse.quote(BUNDLE_ID)}")
    if not apps.get("data"):
        print(f"App {BUNDLE_ID} not found in App Store Connect.", file=sys.stderr)
        return 1
    app_resource = apps["data"][0]
    app_id = app_resource["id"]

    if args.screenshots_only:
        return run_screenshots_only(
            client, app_id, args.platforms, args.screenshots_dir, explicit_version, args.dry_run
        )

    if args.next_build_number:
        print(next_build_number(fetch_all_builds(client, app_id), min_build=args.min_build_number))
        return 0

    print(f"Found app {BUNDLE_ID}: {app_id}")

    if args.status_only:
        print_status(client, app_id)
        return 0

    # 1. App-level Content Rights & Free ($0) Pricing
    ensure_content_rights(client, app_resource)
    ensure_free_pricing(client, app_id)

    # 2. Update AppInfo (primary category + en-US subtitle & privacy policy URL + 4+ Age Rating)
    app_infos = client.request("GET", f"/apps/{app_id}/appInfos").get("data", [])
    editable_app_info_states = {
        "PREPARE_FOR_SUBMISSION",
        "DEVELOPER_REJECTED",
        "REJECTED",
        "METADATA_REJECTED",
    }
    editable_app_info = next(
        (
            info
            for info in app_infos
            if info.get("attributes", {}).get("appStoreState") in editable_app_info_states
        ),
        None,
    )
    if editable_app_info:
        app_info_id = editable_app_info["id"]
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
            try:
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
            except ASCHttpError as exc:
                if exc.status != 409:
                    raise
                print(f"Skipping AppInfo localization update (locked in current state): {exc}")

        ensure_age_rating_4_plus(client, app_info_id)
    elif app_infos:
        print(
            "Skipping AppInfo update (no editable appInfo; current states: "
            + ", ".join(
                str(info.get("attributes", {}).get("appStoreState")) for info in app_infos
            )
            + ")"
        )

    # 3. Process selected platform(s)
    # One canonical marketing version for every platform (MARKETING_VERSION in project.yml).
    target_version, version_source = resolve_target_version(args.version)
    print(f"Target marketing version for all platforms: {target_version} (from {version_source})")
    selected_platforms = ("ios", "macos") if args.platforms == "both" else (args.platforms,)
    for platform_key in selected_platforms:
        rc = process_platform(client, app_id, platform_key, args, target_version)
        if rc != 0:
            return rc

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
