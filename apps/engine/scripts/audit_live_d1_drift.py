#!/usr/bin/env python3
"""Audit live D1 verification drift against offline holdout benchmarks."""

from __future__ import annotations

import json
import math
import sys
import urllib.request
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[3]
SRC_DIR = Path(__file__).resolve().parents[1] / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from cirque_engine.eval.records import (  # noqa: E402
    ensure_writable,
    overwrite_requested,
    write_record,
)

API_BASE = "https://api.cirque.ski/v1/accuracy"
EXPERIMENTS_DIR = REPO_ROOT / "apps/engine/experiments"
LOW_COVERAGE_THRESHOLD = 0.65
MIN_REGION_SAMPLES_FOR_ACI = 200


def _fetch_json(url: str) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "cirque-drift-audit/1.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _finite_or_none(value: Any) -> float | None:
    """Parse a ledger number; missing, null, boolean, or non-finite values are ``None``."""
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def summarize_ledger(scores: list[dict[str, Any]]) -> dict[str, Any]:
    """Count misses in scored ledger rows without treating missing fields as zeros.

    Rows lacking ``withinP10P90`` are unscored for coverage (excluded from hit/miss counts),
    and a missing ``observedSnowCm`` is not a zero-snow observation.
    """
    rows = [s for s in scores if isinstance(s, dict)]
    scored = [s for s in rows if isinstance(s.get("withinP10P90"), bool)]
    misses = [s for s in scored if not s["withinP10P90"]]

    def _is_zero_obs(row: dict[str, Any]) -> bool:
        return _finite_or_none(row.get("observedSnowCm")) == 0.0

    zero_obs = [s for s in scored if _is_zero_obs(s)]
    zero_obs_misses = [s for s in misses if _is_zero_obs(s)]
    over_misses = [s for s in misses if (_finite_or_none(s.get("cirqueErrorCm")) or 0.0) > 0.0]
    return {
        "total_scores": len(rows),
        "coverage_scored_count": len(scored),
        "miss_count": len(misses),
        "zero_obs_count": len(zero_obs),
        "zero_obs_miss_count": len(zero_obs_misses),
        "overprediction_miss_count": len(over_misses),
        "zero_obs_share_of_misses": (
            round(len(zero_obs_misses) / len(misses), 4) if misses else None
        ),
    }


def build_recommendations(ledger_stats: dict[str, Any], regions: list[dict[str, Any]]) -> list[str]:
    """Recommendations whose quoted figures come from the fetched data, never hard-coded."""
    low_cov = []
    for r in regions:
        cov = _finite_or_none(r.get("coverage80pct")) if isinstance(r, dict) else None
        if cov is not None and cov < LOW_COVERAGE_THRESHOLD:
            low_cov.append(f"{r.get('label', r.get('key', '?'))} ({cov * 100:.1f}% live cov)")
    recs = [
        (
            "Clamp p10 to 0.0 cm on low-precip/trace windows (nwp_p50_swe_mm < 5 mm or "
            "q10 < 2.0 cm) so dry/trace live windows (observedSnowCm == 0) do not fail "
            f"the lower bound (currently {ledger_stats['zero_obs_miss_count']}/"
            f"{ledger_stats['miss_count']} misses in the latest "
            f"{ledger_stats['coverage_scored_count']} scored rows)."
        ),
        (
            "Report both all-windows and storm-only (obs >= 0.5 cm or p50 >= 1.0 cm) "
            "coverage in /v1/accuracy/live-summary for apples-to-apples comparison against "
            "storm-filtered offline holdouts."
        ),
    ]
    if low_cov:
        recs.append(
            f"Apply regional online conformal widening for {', '.join(low_cov)} once "
            f">= {MIN_REGION_SAMPLES_FOR_ACI} scored windows accumulate per region."
        )
    return recs


def main() -> None:
    overwrite = overwrite_requested()
    json_path = EXPERIMENTS_DIR / "live_d1_drift_audit.json"
    md_path = EXPERIMENTS_DIR / "live_d1_drift_audit.md"
    ensure_writable([json_path, md_path], overwrite=overwrite)

    summary = _fetch_json(f"{API_BASE}/live-summary")
    ledger = _fetch_json(f"{API_BASE}/ledger?limit=100")

    raw_scores = ledger.get("scores")
    scores: list[dict[str, Any]] = raw_scores if isinstance(raw_scores, list) else []
    ledger_stats = summarize_ledger(scores)
    raw_regions = summary.get("regions")
    live_regions: list[dict[str, Any]] = [
        r for r in (raw_regions if isinstance(raw_regions, list) else []) if isinstance(r, dict)
    ]

    offline_refs = {
        "cirque_3_0_conus_holdout": {"crps_cm": 2.6967, "mae_cm": 4.2903, "coverage_80pct": 0.8038},
        "cirque_3_0_global_v5_holdout": {
            "crps_cm": 3.1465,
            "mae_cm": 4.7508,
            "coverage_80pct": 0.8155,
        },
    }

    recommendations = build_recommendations(ledger_stats, live_regions)

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "live_summary_last_verified_at": summary.get("lastVerifiedAt"),
        "live_sample_count": summary.get("sampleCount"),
        "live_cirque_overall": next(
            (m for m in summary.get("models", []) if m.get("modelId") == "cirque"), None
        ),
        "live_regions": live_regions,
        "live_edge_models": summary.get("edgeModels", []),
        "ledger_recent_100": ledger_stats,
        "offline_holdout_refs": offline_refs,
        "recommendations": recommendations,
    }

    write_record(json_path, report, overwrite=overwrite)

    cirque_overall = report["live_cirque_overall"] or {}
    zero_share = ledger_stats["zero_obs_share_of_misses"]
    zero_share_str = "n/a" if zero_share is None else f"{zero_share * 100:.1f}%"

    def _f(value: Any, spec: str, scale: float = 1.0, suffix: str = "") -> str:
        num = _finite_or_none(value)
        return "—" if num is None else f"{num * scale:{spec}}{suffix}"

    md_lines = [
        "# Live D1 Verification Drift Audit",
        "",
        f"- **Audited At**: `{report['generated_at']}`",
        f"- **Live Last Verified**: `{report['live_summary_last_verified_at']}`",
        (
            f"- **Live Cirque Overall (n={report['live_sample_count']})**: "
            f"CRPS `{cirque_overall.get('crpsCm')} cm`, MAE `{cirque_overall.get('maeCm')} cm`, "
            f"80% Cov `{_f(cirque_overall.get('coverage80pct'), '.1f', 100.0, '%')}`"
        ),
        (
            f"- **Recent Scored Windows**: `{ledger_stats['miss_count']}/"
            f"{ledger_stats['coverage_scored_count']}` misses, "
            f"`{ledger_stats['zero_obs_miss_count']}/{ledger_stats['miss_count']}` "
            f"(`{zero_share_str}`) occurred when `observedSnowCm == 0.0`."
        ),
        "",
        "## Regional Live Coverage vs Offline Holdout (~80%)",
        "",
        "| Region | Samples | CRPS (cm) | MAE (cm) | Live 80% Cov |",
        "| --- | ---: | ---: | ---: | ---: |",
        *(
            f"| {r.get('label', r.get('key', '?'))} | {r.get('sampleCount', '—')} | "
            f"{_f(r.get('crpsCm'), '.3f')} | {_f(r.get('maeCm'), '.2f')} | "
            f"{_f(r.get('coverage80pct'), '.1f', 100.0, '%')} |"
            for r in report["live_regions"]
        ),
        "",
        "## Root Cause & Recommendations",
        "",
        *(f"- {rec}" for rec in recommendations),
        "",
    ]
    write_record(md_path, "\n".join(md_lines), overwrite=overwrite)
    print(f"Wrote {json_path} and {md_path}", flush=True)


if __name__ == "__main__":
    main()
