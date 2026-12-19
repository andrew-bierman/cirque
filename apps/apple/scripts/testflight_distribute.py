#!/usr/bin/env python3
"""Ensure Cirque has an Internal TestFlight group with automatic build distribution."""

from __future__ import annotations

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


def make_token(key_id: str, issuer_id: str, key_path: Path) -> str:
    now = int(time.time())
    private_key = key_path.read_text(encoding="utf-8")
    return jwt.encode(
        {
            "iss": issuer_id,
            "iat": now,
            "exp": now + 900,
            "aud": "appstoreconnect-v1",
        },
        private_key,
        algorithm="ES256",
        headers={"kid": key_id},
    )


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


def _numeric_parts(value: str | None) -> tuple[int, ...]:
    """Parse a dotted version like "1.0.15" into (1, 0, 15); non-numeric parts become 0."""
    if not value:
        return ()
    parts: list[int] = []
    for piece in str(value).split("."):
        digits = "".join(ch for ch in piece if ch.isdigit())
        parts.append(int(digits) if digits else 0)
    return tuple(parts)


def sort_latest_builds(builds_resp: dict[str, Any], limit: int = 5) -> list[dict[str, Any]]:
    """Return the newest builds ranked by numeric marketing version, build number, and upload date.

    ASC sorts `version` (the build number) lexicographically, so `sort=-version`
    ranks "9" above "10". Fetch by upload date and rank numerically here instead.
    """
    builds = builds_resp.get("data", [])
    if not builds:
        return []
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

    return sorted(builds, key=sort_key, reverse=True)[:limit]


def main() -> int:
    key_id = os.environ["APP_STORE_CONNECT_API_KEY_ID"]
    issuer_id = os.environ["APP_STORE_CONNECT_ISSUER_ID"]
    key_path = Path(os.environ["ASC_KEY_PATH"])

    client = ASCClient(make_token(key_id, issuer_id, key_path))

    apps = client.request("GET", f"/apps?filter[bundleId]={urllib.parse.quote(BUNDLE_ID)}")
    if not apps.get("data"):
        print(f"App {BUNDLE_ID} not found in App Store Connect.", file=sys.stderr)
        return 1
    app_id = apps["data"][0]["id"]
    print(f"App {BUNDLE_ID}: {app_id}")

    # 1. Inspect latest builds (iOS + macOS) and clear export compliance if unset
    for platform in ("IOS", "MAC_OS"):
        builds_resp = client.request(
            "GET",
            f"/builds?filter[app]={app_id}&filter[preReleaseVersion.platform]={platform}&include=preReleaseVersion&sort=-uploadedDate&limit=25",
        )
        builds = sort_latest_builds(builds_resp, limit=5)
        print(f"--- {platform} builds ({len(builds)}) ---")
        for b in builds:
            attrs = b.get("attributes", {})
            print(
                f"  id={b['id']} version={attrs.get('version')} "
                f"state={attrs.get('processingState')} "
                f"usesNonExemptEncryption={attrs.get('usesNonExemptEncryption')}"
            )
            if (
                attrs.get("processingState") == "VALID"
                and attrs.get("usesNonExemptEncryption") is None
            ):
                try:
                    client.request(
                        "PATCH",
                        f"/builds/{b['id']}",
                        {
                            "data": {
                                "type": "builds",
                                "id": b["id"],
                                "attributes": {"usesNonExemptEncryption": False},
                            }
                        },
                    )
                    print(f"  -> Set usesNonExemptEncryption=False on build {attrs.get('version')}")
                except Exception as exc:
                    print(f"  -> Note setting usesNonExemptEncryption: {exc}")

    # 2. Ensure Internal Beta Group exists with hasAccessToAllBuilds=True
    groups = client.request("GET", f"/apps/{app_id}/betaGroups").get("data", [])
    internal_group = next(
        (g for g in groups if g.get("attributes", {}).get("isInternalGroup") is True),
        None,
    )
    if not internal_group:
        created = client.request(
            "POST",
            "/betaGroups",
            {
                "data": {
                    "type": "betaGroups",
                    "attributes": {
                        "name": "Internal",
                        "isInternalGroup": True,
                        "hasAccessToAllBuilds": True,
                    },
                    "relationships": {
                        "app": {"data": {"type": "apps", "id": app_id}},
                    },
                }
            },
        )
        internal_group = created["data"]
        print(f"Created Internal beta group: {internal_group['id']}")
    else:
        attrs = internal_group.get("attributes", {})
        print(
            f"Existing Internal beta group: {internal_group['id']} "
            f"name={attrs.get('name')!r} hasAccessToAllBuilds={attrs.get('hasAccessToAllBuilds')}"
        )
        if not attrs.get("hasAccessToAllBuilds"):
            client.request(
                "PATCH",
                f"/betaGroups/{internal_group['id']}",
                {
                    "data": {
                        "type": "betaGroups",
                        "id": internal_group["id"],
                        "attributes": {"hasAccessToAllBuilds": True},
                    }
                },
            )
            print("Enabled hasAccessToAllBuilds=True on Internal beta group")

    group_id = internal_group["id"]

    # 3. Ensure internal ASC users (ADMIN / ACCOUNT_HOLDER) are in the internal group
    existing_testers = client.request("GET", f"/betaGroups/{group_id}/betaTesters").get("data", [])
    existing_emails = {
        (t.get("attributes", {}).get("email") or "").lower()
        for t in existing_testers
    }
    print(f"Current testers in Internal group ({len(existing_testers)}): {sorted(existing_emails)}")

    users = client.request("GET", "/users?limit=50").get("data", [])
    for user in users:
        uattrs = user.get("attributes", {})
        email = (uattrs.get("username") or "").strip()
        roles = uattrs.get("roles") or []
        if not email or email.lower() in existing_emails:
            continue
        if not any(r in ("ADMIN", "ACCOUNT_HOLDER", "APP_MANAGER", "DEVELOPER") for r in roles):
            continue
        try:
            tester_resp = client.request(
                "GET",
                f"/betaTesters?filter[email]={urllib.parse.quote(email)}",
            ).get("data", [])
            if tester_resp:
                tester_id = tester_resp[0]["id"]
            else:
                created_t = client.request(
                    "POST",
                    "/betaTesters",
                    {
                        "data": {
                            "type": "betaTesters",
                            "attributes": {
                                "email": email,
                                "firstName": uattrs.get("firstName") or "Andrew",
                                "lastName": uattrs.get("lastName") or "Bierman",
                            },
                            "relationships": {
                                "betaGroups": {
                                    "data": [{"type": "betaGroups", "id": group_id}]
                                }
                            },
                        }
                    },
                )
                tester_id = created_t["data"]["id"]
                print(f"Created & added internal tester {email} ({tester_id})")
                continue

            client.request(
                "POST",
                f"/betaGroups/{group_id}/relationships/betaTesters",
                {"data": [{"type": "betaTesters", "id": tester_id}]},
            )
            print(f"Added existing tester {email} ({tester_id}) to Internal group")
        except Exception as exc:
            print(f"Note adding tester {email}: {exc}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
