#!/usr/bin/env python3
"""Audit live D1 Canadian resort coverage and offline CA holdout (Global vs CONUS)."""

from __future__ import annotations

import json
import math
import sys
import urllib.request
from collections import defaultdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

REPO_ROOT = Path(__file__).resolve().parents[3]
SRC_DIR = Path(__file__).resolve().parents[1] / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from cirque_engine.eval.records import (  # noqa: E402
    ensure_writable,
    overwrite_requested,
    write_record,
)
from cirque_engine.ml import scientific_eval as se  # noqa: E402

API_BASE = "https://api.cirque.ski/v1/accuracy"
EXPERIMENTS_DIR = REPO_ROOT / "apps/engine/experiments"
CA_SLUGS = ("whistler-blackcomb", "revelstoke", "banff-sunshine", "rogers-pass")


def _fetch_json(url: str) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "cirque-ca-audit/1.0"})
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


def _mean_or_none(values: list[float], digits: int) -> float | None:
    return round(sum(values) / len(values), digits) if values else None


def _summarize_live_scores(
    rows: list[dict[str, Any]],
    entry_by_id: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """Aggregate live ledger scores; each metric averages only rows that report it.

    Missing fields are never imputed as 0 (a missing error is not a perfect forecast, a
    missing observation is not a zero-snow day, and an unscored row is not a miss).
    """
    rows = [r for r in rows if isinstance(r, dict)]
    signed = [v for v in (_finite_or_none(r.get("cirqueErrorCm")) for r in rows) if v is not None]
    crps = [v for v in (_finite_or_none(r.get("crpsCm")) for r in rows) if v is not None]
    scored = [r for r in rows if isinstance(r.get("withinP10P90"), bool)]
    cov = [1.0 if r["withinP10P90"] else 0.0 for r in scored]

    zero_obs = 0
    zero_obs_misses = 0
    under_misses = 0
    over_misses = 0
    for r in scored:
        obs = _finite_or_none(r.get("observedSnowCm"))
        hit = r["withinP10P90"]
        entry = entry_by_id.get(str(r.get("ledgerId", "")))
        if obs == 0.0:
            zero_obs += 1
        if hit:
            continue
        if obs == 0.0:
            zero_obs_misses += 1
        p10 = _finite_or_none(entry.get("cirqueP10Cm")) if entry is not None else None
        p90 = _finite_or_none(entry.get("cirqueP90Cm")) if entry is not None else None
        err = _finite_or_none(r.get("cirqueErrorCm"))
        if obs is not None and p90 is not None and obs > p90:
            under_misses += 1
        elif obs is not None and p10 is not None and obs < p10:
            over_misses += 1
        elif err is not None and err < 0.0:
            under_misses += 1
        elif err is not None and err > 0.0:
            over_misses += 1

    return {
        "n": len(rows),
        "n_coverage_scored": len(scored),
        "mae_cm": _mean_or_none([abs(v) for v in signed], 3),
        "crps_cm": _mean_or_none(crps, 3),
        "coverage_80pct": _mean_or_none(cov, 4),
        "bias_cm": _mean_or_none(signed, 3),
        "zero_obs_count": zero_obs,
        "zero_obs_misses": zero_obs_misses,
        "underprediction_misses": under_misses,
        "overprediction_misses": over_misses,
    }


def _eval_offline_ca() -> dict[str, Any]:
    cache_root = Path.home() / ".cache/cirque"
    v6_path = cache_root / "cirque31/global_mountain_arco_era5_v6_10yr.parquet"
    g30_path = cache_root / "cirque30/cirque-3.0-global.json"
    c30_path = cache_root / "cirque30/cirque-3.0-conus.json"
    if not (v6_path.exists() and g30_path.exists() and c30_path.exists()):
        return {"available": False}

    v6 = pd.read_parquet(v6_path)
    ca_ev = v6[(v6["season"] == 2025) & (v6["country"] == "CA")].reset_index(drop=True)
    if len(ca_ev) == 0:
        return {"available": False, "reason": "no season=2025 CA rows"}

    x = se.extract_14_feature_matrix(ca_ev)
    y = np.maximum(0.0, ca_ev["obs_snow_cm"].to_numpy(dtype=np.float64))

    g30 = json.loads(g30_path.read_text(encoding="utf-8"))
    c30 = json.loads(c30_path.read_text(encoding="utf-8"))

    g_preds = se.evaluate_exported_mlp(x, g30["mlp"], apply_conformal=True)
    c_preds = se.evaluate_exported_mlp(x, c30["mlp"], apply_conformal=True)

    g_summary = se.compute_skill_summary(y, g_preds)
    c_summary = se.compute_skill_summary(y, c_preds)

    heavy_mask = y >= 15.0
    g_heavy = (
        se.compute_skill_summary(y[heavy_mask], g_preds[heavy_mask])
        if int(heavy_mask.sum()) > 0
        else None
    )
    c_heavy = (
        se.compute_skill_summary(y[heavy_mask], c_preds[heavy_mask])
        if int(heavy_mask.sum()) > 0
        else None
    )

    return {
        "available": True,
        "n": int(len(ca_ev)),
        "stations": int(ca_ev["station_id"].nunique()),
        "cirque_3_0_global": g_summary,
        "cirque_3_0_conus": c_summary,
        "heavy_ge_15cm": {
            "n": int(heavy_mask.sum()),
            "cirque_3_0_global": g_heavy,
            "cirque_3_0_conus": c_heavy,
        },
    }


def main() -> None:
    overwrite = overwrite_requested()
    json_path = EXPERIMENTS_DIR / "canada_coverage_audit.json"
    md_path = EXPERIMENTS_DIR / "canada_coverage_audit.md"
    ensure_writable([json_path, md_path], overwrite=overwrite)

    summary = _fetch_json(f"{API_BASE}/live-summary")
    ca_region = next((r for r in summary.get("regions", []) if r.get("key") == "ca"), None)

    all_scores: list[dict[str, Any]] = []
    entry_by_id: dict[str, dict[str, Any]] = {}
    by_resort: dict[str, dict[str, Any]] = {}
    by_model: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for slug in CA_SLUGS:
        data = _fetch_json(f"{API_BASE}/ledger?resort={slug}&limit=100")
        entries = data.get("entries", [])
        scores = data.get("scores", [])
        for e in entries:
            entry_by_id[str(e.get("id", ""))] = e
        by_resort[slug] = _summarize_live_scores(scores, entry_by_id)
        for s in scores:
            all_scores.append(s)
            e = entry_by_id.get(str(s.get("ledgerId", "")))
            ver = str(e.get("edgeModelVersion", "unknown")) if e else "unknown"
            by_model[ver].append(s)

    model_breakdown = {
        ver: _summarize_live_scores(rows, entry_by_id) for ver, rows in sorted(by_model.items())
    }
    offline_ca = _eval_offline_ca()

    route_ca_to_conus = False
    if offline_ca.get("available"):
        g_crps = float(offline_ca["cirque_3_0_global"]["crps_cm"])
        c_crps = float(offline_ca["cirque_3_0_conus"]["crps_cm"])
        c_cov = float(offline_ca["cirque_3_0_conus"]["coverage_80pct"])
        c30_live = model_breakdown.get("cirque-3.0-global", {})
        c30_live_cov = c30_live.get("coverage_80pct")
        if (
            c_crps < g_crps
            and 0.78 <= c_cov <= 0.83
            and (c30_live_cov is None or c30_live_cov < 0.65)
        ):
            route_ca_to_conus = True

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "live_summary_ca": ca_region,
        "live_ca_recent_scores": len(all_scores),
        "live_ca_overall": _summarize_live_scores(all_scores, entry_by_id),
        "live_ca_by_resort": by_resort,
        "live_ca_by_edge_model": model_breakdown,
        "offline_ca_holdout_2025": offline_ca,
        "route_ca_to_conus": route_ca_to_conus,
    }

    write_record(json_path, report, overwrite=overwrite)

    def _pct(value: float | None) -> str:
        return "—" if value is None else f"{value * 100:.1f}%"

    md = [
        "# Canada & Coastal Mountain Live D1 Coverage Audit",
        "",
        f"- **Audited At:** `{report['generated_at']}`",
        f"- **Live Summary CA Region:** `{json.dumps(ca_region)}`",
        f"- **Route CA to CONUS:** `{route_ca_to_conus}`",
        "",
        "## Live D1 by Resort",
        "",
        "| Resort | N | MAE (cm) | CRPS (cm) | 80% Cov | Zero-Obs Misses | Under | Over |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        *(
            f"| `{slug}` | {s['n']} | {s['mae_cm']} | {s['crps_cm']} | "
            f"{_pct(s['coverage_80pct'])} | "
            f"{s['zero_obs_misses']}/{s['zero_obs_count']} | "
            f"{s['underprediction_misses']} | {s['overprediction_misses']} |"
            for slug, s in by_resort.items()
        ),
        "",
        "## Live D1 by Edge Model Version",
        "",
        "| Edge Model | N | MAE (cm) | CRPS (cm) | 80% Cov | Under | Over |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        *(
            f"| `{ver}` | {s['n']} | {s['mae_cm']} | {s['crps_cm']} | "
            f"{_pct(s['coverage_80pct'])} | "
            f"{s['underprediction_misses']} | {s['overprediction_misses']} |"
            for ver, s in model_breakdown.items()
        ),
        "",
    ]

    if offline_ca.get("available"):
        g_s = offline_ca["cirque_3_0_global"]
        c_s = offline_ca["cirque_3_0_conus"]
        md.extend(
            [
                f"## Offline 2024–25 Canadian Holdout (`n={offline_ca['n']}`, "
                f"`{offline_ca['stations']}` stations)",
                "",
                "| Model | CRPS (cm) | MAE (cm) | 80% Cov | Bias (cm) |",
                "| --- | ---: | ---: | ---: | ---: |",
                f"| `Cirque-3.0-Edge-Global` | {g_s['crps_cm']:.4f} | {g_s['mae_cm']:.4f} | "
                f"{g_s['coverage_80pct'] * 100:.1f}% | {g_s['bias_cm']:.3f} |",
                f"| `Cirque-3.0-Edge-CONUS` | {c_s['crps_cm']:.4f} | {c_s['mae_cm']:.4f} | "
                f"{c_s['coverage_80pct'] * 100:.1f}% | {c_s['bias_cm']:.3f} |",
                "",
            ]
        )

    write_record(md_path, "\n".join(md), overwrite=overwrite)
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
