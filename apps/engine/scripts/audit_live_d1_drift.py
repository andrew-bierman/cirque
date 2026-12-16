#!/usr/bin/env python3
"""Audit live D1 verification drift against offline holdout benchmarks."""

from __future__ import annotations

import json
import urllib.request
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

API_BASE = "https://api.cirque.ski/v1/accuracy"
REPO_ROOT = Path(__file__).resolve().parents[3]
EXPERIMENTS_DIR = REPO_ROOT / "apps/engine/experiments"


def _fetch_json(url: str) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "cirque-drift-audit/1.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> None:
    summary = _fetch_json(f"{API_BASE}/live-summary")
    ledger = _fetch_json(f"{API_BASE}/ledger?limit=100")

    scores: list[dict[str, Any]] = ledger.get("scores", [])
    total_scores = len(scores)
    misses = [s for s in scores if not s.get("withinP10P90", False)]
    zero_obs = [s for s in scores if float(s.get("observedSnowCm", 0.0)) == 0.0]
    zero_obs_misses = [s for s in misses if float(s.get("observedSnowCm", 0.0)) == 0.0]
    positive_misses = [s for s in misses if float(s.get("cirqueErrorCm", 0.0)) > 0.0]

    offline_refs = {
        "cirque_3_0_conus_holdout": {"crps_cm": 2.6967, "mae_cm": 4.2903, "coverage_80pct": 0.8038},
        "cirque_3_0_global_v5_holdout": {
            "crps_cm": 3.1465,
            "mae_cm": 4.7508,
            "coverage_80pct": 0.8155,
        },
    }

    recommendations = [
        (
            "Clamp p10 to 0.0 cm on low-precip/trace windows (nwp_p50_swe_mm < 5 mm or "
            "q10 < 2.0 cm) so dry/trace live windows (observedSnowCm == 0) do not fail "
            "the lower bound (currently 25/45 misses in the latest 100 scored rows)."
        ),
        (
            "Report both all-windows and storm-only (obs >= 0.5 cm or p50 >= 1.0 cm) "
            "coverage in /v1/accuracy/live-summary for apples-to-apples comparison against "
            "storm-filtered offline holdouts."
        ),
        (
            "Apply regional online conformal widening for US (28.9% live cov) and CA "
            "(21.2% live cov) once >= 200 Cirque-3.0 scored windows accumulate."
        ),
    ]

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "live_summary_last_verified_at": summary.get("lastVerifiedAt"),
        "live_sample_count": summary.get("sampleCount"),
        "live_cirque_overall": next(
            (m for m in summary.get("models", []) if m.get("modelId") == "cirque"), None
        ),
        "live_regions": summary.get("regions", []),
        "live_edge_models": summary.get("edgeModels", []),
        "ledger_recent_100": {
            "total_scores": total_scores,
            "miss_count": len(misses),
            "zero_obs_count": len(zero_obs),
            "zero_obs_miss_count": len(zero_obs_misses),
            "overprediction_miss_count": len(positive_misses),
            "zero_obs_share_of_misses": round(len(zero_obs_misses) / max(1, len(misses)), 4),
        },
        "offline_holdout_refs": offline_refs,
        "recommendations": recommendations,
    }

    json_path = EXPERIMENTS_DIR / "live_d1_drift_audit.json"
    md_path = EXPERIMENTS_DIR / "live_d1_drift_audit.md"
    json_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    cirque_overall = report["live_cirque_overall"] or {}
    zero_share_pct = len(zero_obs_misses) / max(1, len(misses)) * 100.0
    md_lines = [
        "# Live D1 Verification Drift Audit",
        "",
        f"- **Audited At**: `{report['generated_at']}`",
        f"- **Live Last Verified**: `{report['live_summary_last_verified_at']}`",
        (
            f"- **Live Cirque Overall (n={report['live_sample_count']})**: "
            f"CRPS `{cirque_overall.get('crpsCm')} cm`, MAE `{cirque_overall.get('maeCm')} cm`, "
            f"80% Cov `{(cirque_overall.get('coverage80pct') or 0) * 100:.1f}%`"
        ),
        (
            f"- **Recent 100 Scored Windows**: `{len(misses)}/{total_scores}` misses, "
            f"`{len(zero_obs_misses)}/{len(misses)}` (`{zero_share_pct:.1f}%`) "
            "occurred when `observedSnowCm == 0.0`."
        ),
        "",
        "## Regional Live Coverage vs Offline Holdout (~80%)",
        "",
        "| Region | Samples | CRPS (cm) | MAE (cm) | Live 80% Cov |",
        "| --- | ---: | ---: | ---: | ---: |",
        *(
            f"| {r['label']} | {r['sampleCount']} | {r['crpsCm']:.3f} | "
            f"{r['maeCm']:.2f} | {r['coverage80pct'] * 100:.1f}% |"
            for r in report["live_regions"]
        ),
        "",
        "## Root Cause & Recommendations",
        "",
        *(f"- {rec}" for rec in recommendations),
        "",
    ]
    md_path.write_text("\n".join(md_lines), encoding="utf-8")
    print(f"Wrote {json_path} and {md_path}", flush=True)


if __name__ == "__main__":
    main()
