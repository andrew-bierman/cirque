"""Chronological seasonal trainer with strict zero-future-leakage guarantees."""

from __future__ import annotations

import csv
import json
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np

from cirque_engine.eval.metrics import bias_error, mae, rmse
from cirque_engine.ml.bias_blend import (
    BiasBlendConfig,
    apply_precip_bias_correction,
    blend_model_precip,
    calibrate_snow_on_validation,
    calibrate_snow_quantiles,
    fit_bias_blend_config,
)
from cirque_engine.ml.features import StormFeatureInput, extract_feature_matrix
from cirque_engine.ml.slr_model import SlrEnsembleModel
from cirque_engine.physics.snow_quality import kuchera_slr


@dataclass(frozen=True, slots=True)
class StormRecord:
    """Single chronological storm observation + multi-model NWP forecast record."""

    timestamp: datetime
    season: int
    resort_slug: str
    horizon_hours: int
    features: StormFeatureInput
    observed_slr: float
    observed_precip_mm: float
    observed_snow_cm: float
    model_precips_mm: dict[str, float]
    model_slrs: dict[str, float]
    nws_snow_cm: float


@dataclass(frozen=True, slots=True)
class ChronologicalSplit:
    train: list[StormRecord]
    val: list[StormRecord]
    test: list[StormRecord]


@dataclass(frozen=True, slots=True)
class TrainResult:
    weights_path: Path | None
    slr_model: SlrEnsembleModel
    bias_config: BiasBlendConfig
    split: ChronologicalSplit
    val_slr_mae: float
    test_slr_mae: float
    test_snow_mae_cm: float
    test_snow_rmse_cm: float
    test_snow_bias_cm: float


REAL_VAL_START = datetime(2023, 10, 1, tzinfo=UTC)
REAL_TEST_START = datetime(2024, 10, 1, tzinfo=UTC)


def default_weights_path() -> Path:
    return Path(__file__).resolve().parents[3] / "artifacts" / "model_weights.json"


def chronological_split(
    records: list[StormRecord],
    train_frac: float = 0.60,
    val_frac: float = 0.15,
    val_start: datetime | None = None,
    test_start: datetime | None = None,
) -> ChronologicalSplit:
    """Split records strictly by chronological timestamp with zero future leakage.

    When ``val_start`` and ``test_start`` are provided and yield non-empty seasonal
    partitions (with at least 10 training samples), split strictly at those boundaries;
    otherwise fall back to the ``train_frac`` / ``val_frac`` chronological split.
    """
    if len(records) < 20:
        raise ValueError("Need at least 20 storm records for chronological splitting")

    ordered = sorted(records, key=lambda r: r.timestamp)

    if val_start is not None and test_start is not None:
        train_s = [r for r in ordered if r.timestamp < val_start]
        val_s = [r for r in ordered if val_start <= r.timestamp < test_start]
        test_s = [r for r in ordered if r.timestamp >= test_start]
        if len(train_s) >= 10 and val_s and test_s:
            assert train_s[-1].timestamp < val_s[0].timestamp, "Train/val temporal leakage detected"
            assert val_s[-1].timestamp < test_s[0].timestamp, "Val/test temporal leakage detected"
            return ChronologicalSplit(train=train_s, val=val_s, test=test_s)

    n = len(ordered)
    i_train = max(1, int(n * train_frac))
    i_val = max(i_train + 1, int(n * (train_frac + val_frac)))
    if i_val >= n:
        i_val = n - 1

    train = ordered[:i_train]
    val = ordered[i_train:i_val]
    test = ordered[i_val:]

    # Boundary adjustment if identical timestamps straddle split points
    while val and train and val[0].timestamp <= train[-1].timestamp:
        train.append(val.pop(0))
    while test and val and test[0].timestamp <= val[-1].timestamp:
        val.append(test.pop(0))

    if not train or not val or not test:
        raise ValueError("Chronological split produced an empty partition")

    assert train[-1].timestamp < val[0].timestamp, "Train/val temporal leakage detected"
    assert val[-1].timestamp < test[0].timestamp, "Val/test temporal leakage detected"
    return ChronologicalSplit(train=train, val=val, test=test)


def generate_wasatch_benchmark_dataset(
    seasons: tuple[int, ...] = (2019, 2020, 2021, 2022, 2023, 2024, 2025),
    events_per_season: int = 180,
    seed: int = 2026,
) -> list[StormRecord]:
    """Generate realistic multi-season Wasatch/mountain storm benchmark data.

    Simulates 7 cool seasons (Nov-Apr) across Alta/Snowbird/Brighton elevation bands,
    capturing cold-smoke dendritic events, atmospheric river wet storms, wind-scoured
    ridge events, and realistic model biases for IFS, HRRR, NBM, AIFS, GFS, and ICON.
    """
    rng = np.random.default_rng(seed)
    stations = [
        ("alta", 2945.0, 340.0, 24.0),
        ("alta", 2600.0, 330.0, 18.0),
        ("snowbird", 2880.0, 335.0, 25.0),
        ("brighton", 2925.0, 325.0, 22.0),
    ]
    horizons = (24, 48, 72, 120)

    records: list[StormRecord] = []
    for season in seasons:
        season_start = datetime(season - 1, 11, 1, 6, 0, tzinfo=UTC)
        for idx in range(events_per_season):
            # Strictly increasing unique timestamp per event
            ts = season_start + timedelta(hours=int(idx * 22 + rng.integers(1, 5)))
            resort_slug, elev_m, aspect_deg, slope_deg = stations[idx % len(stations)]
            horizon_h = horizons[idx % len(horizons)]

            # Synoptic regime: cold-smoke continental vs warm Pacific AR vs mixed trough
            regime = rng.choice(["cold_smoke", "standard_trough", "warm_ar"], p=[0.35, 0.45, 0.20])
            dz_500_km = (5570.0 - elev_m) / 1000.0
            if regime == "cold_smoke":
                temp_c = float(rng.uniform(-16.5, -7.0))
                rh_pct = float(rng.uniform(78.0, 96.0))
                wind_kph = float(rng.uniform(8.0, 28.0))
                precip_mm = float(rng.uniform(6.0, 22.0))
                lapse_rate = float(rng.uniform(5.8, 6.7))
                t500 = float(temp_c - lapse_rate * dz_500_km - rng.uniform(1.0, 4.5))
            elif regime == "standard_trough":
                temp_c = float(rng.uniform(-8.5, -2.0))
                rh_pct = float(rng.uniform(76.0, 95.0))
                wind_kph = float(rng.uniform(14.0, 42.0))
                precip_mm = float(rng.uniform(8.0, 28.0))
                lapse_rate = float(rng.uniform(5.6, 6.4))
                t500 = float(temp_c - lapse_rate * dz_500_km - rng.uniform(0.0, 2.5))
            else:
                temp_c = float(rng.uniform(-2.5, 2.2))
                rh_pct = float(rng.uniform(86.0, 99.0))
                wind_kph = float(rng.uniform(22.0, 58.0))
                precip_mm = float(rng.uniform(12.0, 36.0))
                lapse_rate = float(rng.uniform(5.2, 5.9))
                t500 = float(temp_c - lapse_rate * dz_500_km + rng.uniform(-1.0, 1.5))

            feat = StormFeatureInput(
                temp_c=round(temp_c, 2),
                rh_pct=round(rh_pct, 1),
                wind_kph=round(wind_kph, 1),
                precip_mm=round(precip_mm, 2),
                lapse_rate=round(lapse_rate, 3),
                elevation_m=elev_m,
                aspect_deg=aspect_deg,
                slope_deg=slope_deg,
                temp_500hpa_proxy=round(t500, 2),
            )

            # Ground-truth Wasatch SLR has non-linear dendritic, wind-scour, and orographic terms
            base_slr = kuchera_slr(temp_c, rh_pct, wind_kph, t500)
            dendritic_bonus = (
                1.6 * np.exp(-((temp_c + 13.0) ** 2) / 18.0) if wind_kph < 32.0 else 0.0
            )
            orographic_lift_bonus = 0.8 if (aspect_deg >= 320 and rh_pct > 85.0) else 0.0
            scour_penalty = max(0.0, (wind_kph - 34.0) * 0.11)
            raw_obs_slr = (
                base_slr
                + dendritic_bonus
                + orographic_lift_bonus
                - scour_penalty
                + rng.normal(0.0, 0.9)
            )
            obs_slr = float(np.clip(raw_obs_slr, 0.0, 24.0))
            if base_slr <= 0.0:
                obs_slr = 0.0
            obs_snow_cm = float(max(0.0, (precip_mm * obs_slr) / 10.0))

            # Realistic raw NWP precipitation forecasts (under-predicts Wasatch orographic precip)
            h_scale = 1.0 + 0.25 * (horizon_h / 24.0 - 1.0)
            model_precips = {
                "ecmwf_ifs": float(max(0.0, precip_mm * 0.91 + rng.normal(0.0, 1.8 * h_scale))),
                "noaa_hrrr": float(max(0.0, precip_mm * 0.95 + rng.normal(0.0, 1.6 * h_scale))),
                "noaa_nbm": float(max(0.0, precip_mm * 0.94 + rng.normal(0.0, 1.7 * h_scale))),
                "ecmwf_aifs": float(max(0.0, precip_mm * 0.90 + rng.normal(0.0, 2.0 * h_scale))),
                "noaa_gfs": float(max(0.0, precip_mm * 0.85 + rng.normal(0.0, 2.5 * h_scale))),
                "dwd_icon": float(max(0.0, precip_mm * 0.92 + rng.normal(0.0, 2.1 * h_scale))),
            }
            # Raw NWP tends to use simpler/flatter ~10:1 - 12:1 SLR assumptions
            def _nwp_slr(
                base: float,
                slope: float,
                noise_std: float,
                cap: float,
                t_c: float = temp_c,
            ) -> float:
                val = base + slope * (-t_c) + rng.normal(0.0, noise_std)
                return float(np.clip(val, 0.0, cap))

            model_slrs = {
                "ecmwf_ifs": _nwp_slr(10.5, 0.25, 1.2, 16.0),
                "noaa_hrrr": _nwp_slr(11.0, 0.30, 1.1, 17.5),
                "noaa_nbm": _nwp_slr(11.2, 0.28, 1.0, 17.0),
                "ecmwf_aifs": _nwp_slr(10.5, 0.22, 1.3, 16.0),
                "noaa_gfs": _nwp_slr(10.0, 0.15, 1.4, 15.0),
                "dwd_icon": _nwp_slr(10.6, 0.22, 1.3, 16.0),
            }
            if obs_slr <= 0.0:
                model_slrs = {k: 0.0 for k in model_slrs}

            nbm_snow = (model_precips["noaa_nbm"] * model_slrs["noaa_nbm"]) / 10.0
            nws_snow_cm = float(max(0.0, nbm_snow))

            records.append(
                StormRecord(
                    timestamp=ts,
                    season=season,
                    resort_slug=resort_slug,
                    horizon_hours=horizon_h,
                    features=feat,
                    observed_slr=round(obs_slr, 2),
                    observed_precip_mm=round(precip_mm, 2),
                    observed_snow_cm=round(obs_snow_cm, 2),
                    model_precips_mm=model_precips,
                    model_slrs=model_slrs,
                    nws_snow_cm=round(nws_snow_cm, 2),
                )
            )
    return records


def load_storm_csv(csv_path: Path | str) -> list[StormRecord]:
    """Load historical Alta-Collins / SNOTEL CSV observations into StormRecord items."""
    records: list[StormRecord] = []
    with Path(csv_path).open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            ts_raw = row["date"]
            ts = datetime.fromisoformat(ts_raw.replace("Z", "+00:00"))
            if ts.tzinfo is None:
                ts = ts.replace(tzinfo=UTC)
            precip = float(row["precip_mm"])
            obs_precip = (
                float(row["observed_precip_mm"]) if row.get("observed_precip_mm") else precip
            )
            obs_slr = float(row["observed_slr"])
            obs_snow = (
                float(row["observed_snow_cm"])
                if row.get("observed_snow_cm")
                else (obs_precip * obs_slr) / 10.0
            )
            feat = StormFeatureInput(
                temp_c=float(row["temp_c"]),
                rh_pct=float(row["rh_pct"]) if row.get("rh_pct") else 85.0,
                wind_kph=float(row["wind_kph"]) if row.get("wind_kph") else 20.0,
                precip_mm=precip,
                lapse_rate=float(row["lapse_rate"]) if row.get("lapse_rate") else 6.1,
                elevation_m=float(row["elevation_m"]) if row.get("elevation_m") else 2945.0,
                aspect_deg=float(row["aspect_deg"]) if row.get("aspect_deg") else 340.0,
                slope_deg=float(row["slope_deg"]) if row.get("slope_deg") else 24.0,
                temp_500hpa_proxy=(
                    float(row["temp_500hpa_proxy"]) if row.get("temp_500hpa_proxy") else None
                ),
            )
            model_precips: dict[str, float] = {
                "ecmwf_ifs": (
                    float(row["ecmwf_ifs_precip_mm"])
                    if row.get("ecmwf_ifs_precip_mm")
                    else precip * 0.92
                ),
                "noaa_hrrr": (
                    float(row["noaa_hrrr_precip_mm"])
                    if row.get("noaa_hrrr_precip_mm")
                    else precip * 0.96
                ),
                "noaa_nbm": (
                    float(row["noaa_nbm_precip_mm"])
                    if row.get("noaa_nbm_precip_mm")
                    else precip * 0.94
                ),
                "noaa_gfs": (
                    float(row["noaa_gfs_precip_mm"])
                    if row.get("noaa_gfs_precip_mm")
                    else precip * 0.86
                ),
            }
            for extra_mid in ("ecmwf_aifs", "dwd_icon"):
                col = f"{extra_mid}_precip_mm"
                raw_extra = row.get(col)
                if raw_extra is not None and raw_extra.strip() != "":
                    model_precips[extra_mid] = float(raw_extra)
            model_slrs = {
                mid: float(row[f"{mid}_slr"]) if row.get(f"{mid}_slr") else 11.5
                for mid in model_precips
            }
            default_season = ts.year + 1 if ts.month >= 11 else ts.year
            records.append(
                StormRecord(
                    timestamp=ts,
                    season=int(row["season"]) if row.get("season") else default_season,
                    resort_slug=row.get("resort_slug") or "alta",
                    horizon_hours=int(row["horizon_hours"]) if row.get("horizon_hours") else 24,
                    features=feat,
                    observed_slr=obs_slr,
                    observed_precip_mm=obs_precip,
                    observed_snow_cm=obs_snow,
                    model_precips_mm=model_precips,
                    model_slrs=model_slrs,
                    nws_snow_cm=(
                        float(row["nws_snow_cm"]) if row.get("nws_snow_cm") else obs_snow * 0.9
                    ),
                )
            )
    return records


def adjusted_feature_input(features: StormFeatureInput, precip_mm: float) -> StormFeatureInput:
    """Return a StormFeatureInput with consensus bias-corrected precipitation."""
    return StormFeatureInput(
        temp_c=features.temp_c,
        rh_pct=features.rh_pct,
        wind_kph=features.wind_kph,
        precip_mm=precip_mm,
        lapse_rate=features.lapse_rate,
        elevation_m=features.elevation_m,
        aspect_deg=features.aspect_deg,
        slope_deg=features.slope_deg,
        temp_500hpa_proxy=features.temp_500hpa_proxy,
    )


def train_pipeline(
    data_csv: Path | str | None = None,
    weights_out: Path | str | None = None,
    real_csv: Path | str | None = None,
) -> TrainResult:
    """Run chronological train/val/test pipeline and export lightweight JSON weights."""
    real_path = Path(real_csv) if real_csv is not None else None
    if real_path is not None and real_path.exists():
        csv_source: Path | str | None = real_path
    else:
        csv_source = data_csv

    if csv_source is not None:
        records = load_storm_csv(csv_source)
        split = chronological_split(
            records,
            train_frac=0.60,
            val_frac=0.15,
            val_start=REAL_VAL_START,
            test_start=REAL_TEST_START,
        )
    else:
        records = generate_wasatch_benchmark_dataset()
        split = chronological_split(records, train_frac=0.60, val_frac=0.15)

    X_train = extract_feature_matrix([r.features for r in split.train])
    y_train_slr = np.array([r.observed_slr for r in split.train], dtype=np.float64)

    slr_model = SlrEnsembleModel().fit(X_train, y_train_slr)

    # Tune SLR blend weights strictly on chronological validation split (never test!)
    val_features = [r.features for r in split.val]
    val_slr_true = np.array([r.observed_slr for r in split.val], dtype=np.float64)
    slr_model.tune_blend_weights(val_features, val_slr_true)

    # Fit precip bias & horizon stacking on train, then calibrate snow & uncertainty on val
    model_ids = sorted({mid for r in split.train for mid in r.model_precips_mm})
    train_model_precips = {
        mid: np.array(
            [r.model_precips_mm.get(mid, np.nan) for r in split.train],
            dtype=np.float64,
        )
        for mid in model_ids
    }
    train_obs_precip = np.array([r.observed_precip_mm for r in split.train], dtype=np.float64)
    train_horizons = np.array([r.horizon_hours for r in split.train], dtype=np.float64)
    bias_config = fit_bias_blend_config(
        model_precips=train_model_precips,
        observed_precip_mm=train_obs_precip,
        horizons=train_horizons,
    )

    val_p50_list: list[float] = []
    val_std_list: list[float] = []
    val_slr_list: list[float] = []
    for rec in split.val:
        _, p50_mm, _, weights = blend_model_precip(
            rec.model_precips_mm,
            bias_config,
            horizon_hours=float(rec.horizon_hours),
        )
        corr_vals = {
            mid: apply_precip_bias_correction(mid, raw_p, bias_config)
            for mid, raw_p in rec.model_precips_mm.items()
        }
        var = sum(weights[mid] * (corr_vals[mid] - p50_mm) ** 2 for mid in weights)
        val_p50_list.append(p50_mm)
        val_std_list.append(float(np.sqrt(max(0.0, var))))
        val_slr_list.append(slr_model.predict_sample(adjusted_feature_input(rec.features, p50_mm)))

    bias_config = calibrate_snow_on_validation(
        config=bias_config,
        val_p50_mm=np.array(val_p50_list, dtype=np.float64),
        val_inter_model_std_mm=np.array(val_std_list, dtype=np.float64),
        val_slr=np.array(val_slr_list, dtype=np.float64),
        val_horizons_h=np.array([r.horizon_hours for r in split.val], dtype=np.float64),
        obs_snow_cm=np.array([r.observed_snow_cm for r in split.val], dtype=np.float64),
        val_obs_slr=val_slr_true,
    )

    val_slr_pred = slr_model.predict_batch(val_features)
    val_slr_mae = mae(val_slr_true, val_slr_pred)

    test_slr_pred = slr_model.predict_batch([r.features for r in split.test])
    test_slr_true = np.array([r.observed_slr for r in split.test], dtype=np.float64)
    test_slr_mae = mae(test_slr_true, test_slr_pred)

    test_snow_preds: list[float] = []
    test_snow_true: list[float] = []
    for rec, pred_slr in zip(split.test, test_slr_pred, strict=True):
        p10_mm, p50_mm, p90_mm, _ = blend_model_precip(
            rec.model_precips_mm,
            bias_config,
            horizon_hours=float(rec.horizon_hours),
        )
        refined_slr = (
            slr_model.predict_sample(adjusted_feature_input(rec.features, p50_mm))
            if p50_mm > 0
            else float(pred_slr)
        )
        _, snow_p50, _ = calibrate_snow_quantiles(
            p10_mm=p10_mm,
            p50_mm=p50_mm,
            p90_mm=p90_mm,
            slr=refined_slr,
            config=bias_config,
        )
        test_snow_preds.append(snow_p50)
        test_snow_true.append(rec.observed_snow_cm)

    y_true_arr = np.array(test_snow_true, dtype=np.float64)
    y_pred_arr = np.array(test_snow_preds, dtype=np.float64)

    out_path: Path | None = Path(weights_out) if weights_out is not None else None
    if out_path is not None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        artifact: dict[str, Any] = {
            "schemaVersion": 1,
            "generatedAt": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
            "trainingRange": {
                "trainStart": split.train[0].timestamp.isoformat(),
                "trainEnd": split.train[-1].timestamp.isoformat(),
                "valStart": split.val[0].timestamp.isoformat(),
                "valEnd": split.val[-1].timestamp.isoformat(),
                "testStart": split.test[0].timestamp.isoformat(),
                "testEnd": split.test[-1].timestamp.isoformat(),
                "trainCount": len(split.train),
                "valCount": len(split.val),
                "testCount": len(split.test),
            },
            "slrModel": slr_model.to_dict(),
            "biasBlend": bias_config.to_dict(),
        }
        out_path.write_text(json.dumps(artifact, indent=2, allow_nan=False), encoding="utf-8")

    # Sanity reference check on helper import
    _ = apply_precip_bias_correction("ecmwf_ifs", 10.0, bias_config)

    return TrainResult(
        weights_path=out_path,
        slr_model=slr_model,
        bias_config=bias_config,
        split=split,
        val_slr_mae=val_slr_mae,
        test_slr_mae=test_slr_mae,
        test_snow_mae_cm=mae(y_true_arr, y_pred_arr),
        test_snow_rmse_cm=rmse(y_true_arr, y_pred_arr),
        test_snow_bias_cm=bias_error(y_true_arr, y_pred_arr),
    )


def train_and_export(
    data_csv: Path | str | None = None,
    weights_out: Path | str | None = None,
    real_csv: Path | str | None = None,
) -> TrainResult:
    """Train SLR and bias-blend models chronologically and export model_weights.json."""
    target_out = weights_out if weights_out is not None else default_weights_path()
    return train_pipeline(data_csv=data_csv, weights_out=target_out, real_csv=real_csv)
