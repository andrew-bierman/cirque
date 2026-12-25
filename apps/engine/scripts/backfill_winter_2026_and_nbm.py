#!/usr/bin/env python3
"""Backfill unseen Winter 2025-26 (season=2026) SNOTEL+HRRR and compare against NOAA NBM 2.5km."""

from __future__ import annotations

import asyncio
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import eccodes
import httpx
import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
import colab_train_hrrr_phase6 as phase6  # noqa: E402
from calibrate_cirque2_mondrian import _storm_breakdown  # noqa: E402
from run_scientific_benchmark import _col_to_quantiles  # noqa: E402

from cirque_engine.ml.scientific_eval import (  # noqa: E402
    block_bootstrap_ci,
    compute_skill_summary,
    diebold_mariano_clustered,
    evaluate_exported_mlp,
    extract_14_feature_matrix,
    fit_predict_emos,
    fit_predict_lqr,
    per_sample_crps_quantiles,
)

CACHE_DIR = Path.home() / ".cache/cirque/cirque2"
BACKFILL_DIR = CACHE_DIR / "backfill_2026"
BACKFILL_PARQUET = CACHE_DIR / "snotel_hrrr_3km_2026_backfill.parquet"
CONUS_V3_PARQUET = Path.home() / ".cache/cirque/phase6/artifacts/snotel_hrrr_3km_v3.parquet"
EDGE_V4_PATH = Path.home() / ".cache/cirque/phase6/edge_model_v4.json"
EDGE_V5_PATH = CACHE_DIR / "edge_model_v5.json"

REPO_ROOT = Path(__file__).resolve().parents[3]
OUT_JSON = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_v2.json"
OUT_MD = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_v2.md"
OUT_DATASET = REPO_ROOT / "apps/engine/experiments/datasets/snotel_hrrr_3km_2026_backfill.json"

NBM_BASE = "https://noaa-nbm-grib2-pds.s3.amazonaws.com"


def _fetch_nbm_asnow_quantiles(ymd: str, station_latlon: np.ndarray) -> np.ndarray | None:
    """Fetch 24h NBM ASNOW (p10, p50, p90) in cm at station_latlon via 4x 6h .idx byte-ranges."""
    fhrs = ("006", "012", "018", "024")
    levels = ("10% level", "50% level", "90% level")
    totals = np.zeros((len(station_latlon), 3), dtype=np.float64)
    tree: cKDTree | None = None

    with httpx.Client(timeout=20.0) as client:
        for fhr in fhrs:
            grib_url = f"{NBM_BASE}/blend.{ymd}/00/core/blend.t00z.core.f{fhr}.co.grib2"
            idx_resp = client.get(f"{grib_url}.idx")
            if idx_resp.status_code != 200:
                return None
            lines = idx_resp.text.splitlines()
            parsed: list[tuple[int, str]] = []
            for ln in lines:
                parts = ln.split(":", 2)
                if len(parts) >= 3:
                    parsed.append((int(parts[1]), parts[2]))

            for q_idx, lvl in enumerate(levels):
                byte_range: tuple[int, int] | None = None
                for i, (offset, desc) in enumerate(parsed):
                    if "ASNOW:" in desc and "dt=6 hour" in desc and lvl in desc:
                        end = parsed[i + 1][0] - 1 if i + 1 < len(parsed) else offset + 2_000_000
                        byte_range = (offset, end)
                        break
                if byte_range is None:
                    return None

                msg_resp = client.get(
                    grib_url, headers={"Range": f"bytes={byte_range[0]}-{byte_range[1]}"}
                )
                if msg_resp.status_code not in (200, 206):
                    return None
                gid = eccodes.codes_new_from_message(msg_resp.content)
                try:
                    if tree is None:
                        lats = eccodes.codes_get_array(gid, "latitudes")
                        lons = eccodes.codes_get_array(gid, "longitudes")
                        lons = np.where(lons > 180.0, lons - 360.0, lons)
                        tree = cKDTree(np.column_stack([lats, lons]))
                        _, nn_idx = tree.query(station_latlon)
                    vals = eccodes.codes_get_array(gid, "values")
                    missing = eccodes.codes_get(gid, "missingValue")
                    sampled = vals[nn_idx]
                    sampled = np.where(sampled == missing, 0.0, np.maximum(0.0, sampled))
                    # NBM ASNOW is in meters -> convert to cm (* 100.0)
                    totals[:, q_idx] += sampled * 100.0
                finally:
                    eccodes.codes_release(gid)

    return np.sort(totals, axis=1)


def _known_station_coords(
    station_ids: list[Any], coord_map: dict[str, tuple[float, float]]
) -> tuple[np.ndarray, np.ndarray]:
    """Boolean keep-mask plus ``(n_kept, 2)`` lat/lon for stations with known coordinates.

    Stations missing from ``coord_map`` are excluded rather than scored against NBM at a
    placeholder location.
    """
    keep = np.array([sid in coord_map for sid in station_ids], dtype=bool)
    coords = np.array(
        [coord_map[sid] for sid, ok in zip(station_ids, keep, strict=True) if ok],
        dtype=np.float64,
    ).reshape(-1, 2)
    return keep, coords


async def _fetch_snotel_2026(max_stations: int = 520) -> tuple[list[Any], list[dict[str, Any]]]:
    from datetime import date

    headers = {
        "User-Agent": "cirque-engine/1.0 (+https://cirque.ski)",
        "Accept": "application/json",
    }
    snotel_begin = date(2025, 10, 31)
    end_dt = date(2026, 4, 30)
    async with httpx.AsyncClient(timeout=60.0, headers=headers) as client:
        resp = await client.get(
            phase6.AWDB_STATIONS_URL, params={"networkCds": "SNTL", "activeOnly": "true"}
        )
        resp.raise_for_status()
        stations = phase6._select_stations(resp.json(), max_stations=max_stations)
        print(f"Selected {len(stations)} :SNTL stations for 2025-26 backfill", flush=True)
        fetcher = phase6.HistoricalDataClient(client=client, timeout_s=60.0)
        payload: list[dict[str, Any]] = []
        for i in range(0, len(stations), 15):
            payload.extend(
                await fetcher.fetch_snotel_daily(stations[i : i + 15], snotel_begin, end_dt)
            )
        print(f"Fetched USDA SNOTEL records for {len(payload)} stations", flush=True)
    return stations, payload


async def _fetch_station_coords(max_stations: int = 520) -> dict[str, tuple[float, float]]:
    headers = {
        "User-Agent": "cirque-engine/1.0 (+https://cirque.ski)",
        "Accept": "application/json",
    }
    async with httpx.AsyncClient(timeout=60.0, headers=headers) as client:
        resp = await client.get(
            phase6.AWDB_STATIONS_URL, params={"networkCds": "SNTL", "activeOnly": "true"}
        )
        resp.raise_for_status()
        stations = phase6._select_stations(resp.json(), max_stations=max_stations)
        return {st.station_id: (st.latitude, st.longitude) for st in stations}


def main() -> None:
    BACKFILL_DIR.mkdir(parents=True, exist_ok=True)
    if BACKFILL_PARQUET.exists():
        df_2026 = pd.read_parquet(BACKFILL_PARQUET)
        station_latlon_map = asyncio.run(_fetch_station_coords(max_stations=520))
    else:
        stations, snotel_payload = asyncio.run(_fetch_snotel_2026(max_stations=520))
        station_latlon_map = {st.station_id: (st.latitude, st.longitude) for st in stations}
        df_2026 = phase6._build_hrrr_dataset(
            stations,
            snotel_payload,
            start_season=2026,
            end_season=2026,
            out_dir=BACKFILL_DIR,
            workers=6,
        )
        df_2026.to_parquet(BACKFILL_PARQUET, index=False)

    print(f"Winter 2025-26 backfill rows: {len(df_2026)}", flush=True)
    df_hist = pd.read_parquet(CONUS_V3_PARQUET)
    df_train = df_hist[df_hist["season"] <= 2024].reset_index(drop=True)

    obs = np.maximum(0.0, df_2026["obs_snow_cm"].to_numpy(dtype=np.float64))
    dates = df_2026["date"].astype(str).to_numpy()

    x_train = extract_14_feature_matrix(df_train)
    y_train = np.maximum(0.0, df_train["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_2026 = extract_14_feature_matrix(df_2026)

    v4_model = json.loads(EDGE_V4_PATH.read_text(encoding="utf-8"))
    v5_model = json.loads(EDGE_V5_PATH.read_text(encoding="utf-8"))

    q_clim = np.tile(np.percentile(y_train, [10, 50, 90]), (len(obs), 1))
    preds: dict[str, np.ndarray] = {
        "raw_hrrr_10to1": _col_to_quantiles(df_2026, "hrrr_10to1_cm", spread=0.25),
        "hrrr_kuchera": _col_to_quantiles(df_2026, "hrrr_kuchera_cm", spread=0.25),
        "hrrr_asnow": _col_to_quantiles(df_2026, "hrrr_asnow_cm", spread=0.25),
        "climatology": q_clim,
        "emos_censored_normal": fit_predict_emos(df_train, df_2026),
        "linear_quantile_reg": fit_predict_lqr(x_train, y_train, x_2026),
        "cirque_1_4_edge_v4": evaluate_exported_mlp(x_2026, v4_model["mlp"], apply_conformal=True),
        "cirque_2_0_edge_v5_mondrian": evaluate_exported_mlp(
            x_2026, v5_model["mlp"], apply_conformal=True
        ),
    }

    ref_q = preds["cirque_2_0_edge_v5_mondrian"]
    ref_crps = per_sample_crps_quantiles(obs, ref_q[:, 0], ref_q[:, 1], ref_q[:, 2])

    models_out: dict[str, Any] = {}
    for name, q_arr in preds.items():
        q_crps = per_sample_crps_quantiles(obs, q_arr[:, 0], q_arr[:, 1], q_arr[:, 2])
        models_out[name] = {
            "summary": compute_skill_summary(obs, q_arr),
            "ci95": block_bootstrap_ci(obs, q_arr, dates, n_boot=600, seed=42),
            "by_storm_size": _storm_breakdown(obs, q_arr),
            "dm_vs_cirque_2_0": (
                None
                if name == "cirque_2_0_edge_v5_mondrian"
                else diebold_mariano_clustered(ref_crps, q_crps, dates)
            ),
        }

    # Operational NOAA NBM 2.5km comparison on top 15 storm days of 2025-26
    top_days = df_2026["date"].astype(str).value_counts().head(15).index.tolist()
    nbm_indices: list[int] = []
    nbm_preds_list: list[np.ndarray] = []
    n_unknown_coords = 0
    for d_str in sorted(top_days):
        day_mask = df_2026["date"].astype(str) == d_str
        sub = df_2026[day_mask]
        keep, coords = _known_station_coords(sub["station_id"].tolist(), station_latlon_map)
        if not keep.all():
            n_unknown_coords += int((~keep).sum())
            sub = sub[keep]
        if len(sub) == 0:
            continue
        nbm_q = _fetch_nbm_asnow_quantiles(d_str.replace("-", ""), coords)
        if nbm_q is not None:
            nbm_indices.extend(sub.index.tolist())
            nbm_preds_list.append(nbm_q)

    if n_unknown_coords:
        print(
            f"Excluded {n_unknown_coords} rows with unknown station coordinates from NBM scoring",
            flush=True,
        )
    nbm_eval: dict[str, Any] = {"status": "unavailable"}
    if nbm_preds_list:
        idx_arr = np.array(nbm_indices, dtype=int)
        nbm_q_all = np.vstack(nbm_preds_list)
        obs_nbm = obs[idx_arr]
        dates_nbm = dates[idx_arr]
        c2_nbm = ref_q[idx_arr]
        hrrr_nbm = preds["raw_hrrr_10to1"][idx_arr]
        nbm_loss = per_sample_crps_quantiles(
            obs_nbm, nbm_q_all[:, 0], nbm_q_all[:, 1], nbm_q_all[:, 2]
        )
        c2_loss = per_sample_crps_quantiles(obs_nbm, c2_nbm[:, 0], c2_nbm[:, 1], c2_nbm[:, 2])
        nbm_eval = {
            "status": "ok",
            "n_events": int(len(idx_arr)),
            "n_days": int(len(np.unique(dates_nbm))),
            "noaa_nbm_2_5km": compute_skill_summary(obs_nbm, nbm_q_all),
            "raw_hrrr_10to1": compute_skill_summary(obs_nbm, hrrr_nbm),
            "cirque_2_0_edge_v5_mondrian": compute_skill_summary(obs_nbm, c2_nbm),
            "dm_cirque_vs_nbm": diebold_mariano_clustered(c2_loss, nbm_loss, dates_nbm),
        }

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "winter_2025_2026": {
            "n_storms": int(len(df_2026)),
            "n_stations": int(df_2026["station_id"].nunique()),
            "n_days": int(df_2026["date"].nunique()),
            "date_min": str(df_2026["date"].min()),
            "date_max": str(df_2026["date"].max()),
            "models": models_out,
        },
        "noaa_nbm_comparison_top15_storm_days": nbm_eval,
    }
    OUT_JSON.write_text(json.dumps(report, indent=2), encoding="utf-8")

    md_lines = [
        "# Cirque Scientific Benchmark v2 (Unseen Winter 2025-26 Backfill & NOAA NBM)",
        "",
        f"Generated: `{report['generated_at']}`",
        "",
        f"## 1. Unseen Winter 2025-26 Holdout ({report['winter_2025_2026']['n_storms']} storms, "
        f"{report['winter_2025_2026']['n_stations']} SNOTEL stations, "
        f"{report['winter_2025_2026']['n_days']} days)",
        "",
        "| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Cirque-2.0 |",
        "|---|---|---|---|---|---|",
    ]
    for name, info in models_out.items():
        s = info["summary"]
        ci = info["ci95"]["crps_cm"]
        heavy_cov = info["by_storm_size"].get("heavy_ge30cm", {}).get("coverage_80pct", 0.0)
        dm = info["dm_vs_cirque_2_0"]
        dm_str = "—" if dm is None else f"`DM={dm['dm_stat']}, p={dm['p_value']:.2e}`"
        md_lines.append(
            f"| `{name}` | {s['crps_cm']:.2f} [{ci['ci_low']:.2f}, {ci['ci_high']:.2f}] | "
            f"{s['mae_cm']:.2f} | {s['coverage_80pct'] * 100:.1f}% | "
            f"{heavy_cov * 100:.1f}% | {dm_str} |"
        )

    if nbm_eval.get("status") == "ok":
        md_lines += [
            "",
            f"## 2. Operational NOAA NBM 2.5km Comparison ({nbm_eval['n_events']} storms "
            f"across {nbm_eval['n_days']} major 2025-26 storm days)",
            "",
            "| Model | CRPS (cm) | MAE (cm) | 80% Cov |",
            "|---|---|---|---|",
        ]
        for k in ("raw_hrrr_10to1", "noaa_nbm_2_5km", "cirque_2_0_edge_v5_mondrian"):
            s = nbm_eval[k]
            cov_pct = s["coverage_80pct"] * 100
            md_lines.append(
                f"| `{k}` | {s['crps_cm']:.2f} | {s['mae_cm']:.2f} | {cov_pct:.1f}% |"
            )
        dm = nbm_eval["dm_cirque_vs_nbm"]
        md_lines.append(
            f"\nClustered DM (`Cirque-2.0` vs `NOAA NBM 2.5km`): "
            f"`DM={dm['dm_stat']}, p={dm['p_value']:.2e}`"
        )

    OUT_MD.write_text("\n".join(md_lines) + "\n", encoding="utf-8")
    OUT_DATASET.write_text(
        json.dumps(
            {
                "dataset_id": "snotel_hrrr_3km_2026_backfill",
                "season": 2026,
                "n_storms": int(len(df_2026)),
                "n_stations": int(df_2026["station_id"].nunique()),
                "date_min": str(df_2026["date"].min()),
                "date_max": str(df_2026["date"].max()),
                "source": "usda-nrcs-snotel+noaa-hrrr-3km-00z-fcst-zarr+noaa-nbm-2.5km",
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"Wrote {OUT_JSON}, {OUT_MD}, {OUT_DATASET}", flush=True)


if __name__ == "__main__":
    main()
