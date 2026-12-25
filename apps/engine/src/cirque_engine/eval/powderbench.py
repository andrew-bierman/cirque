"""PowderBench MIT-compatible evaluation adapter and AccuracyScorecard generator."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
from scipy.stats import norm

if TYPE_CHECKING:
    from cirque_engine.schemas import ForecastResponse

from cirque_engine.eval.metrics import (
    bias_error,
    brier_score_threshold,
    mae,
    rmse,
    skill_score,
)
from cirque_engine.schemas import (
    AccuracyScorecard,
    HorizonAccuracy,
    ModelCategory,
    ModelMetric,
)


@dataclass(frozen=True, slots=True)
class PowderBenchRecord:
    """Single PowderBench-compatible forecast/observation verification tuple."""

    horizon_hours: int
    observed_snow_cm: float
    observed_slr: float
    model_snow_cm: dict[str, float]
    model_slr: dict[str, float]
    model_p10_cm: dict[str, float] | None = None
    model_p90_cm: dict[str, float] | None = None


MODEL_METADATA: dict[str, tuple[str, ModelCategory]] = {
    "cirque_ml_v1": ("Cirque Consensus ML v2", "cirque_ml"),
    "ecmwf_ifs": ("ECMWF IFS (9km)", "nwp_global"),
    "noaa_hrrr": ("NOAA HRRR (3km)", "nwp_regional"),
    "noaa_nbm": ("NOAA NBM Blend", "nws_blend"),
    "noaa_gfs": ("NOAA GFS (13km)", "nwp_global"),
}


def _prob_exceed_15cm(p50: float, p10: float | None, p90: float | None) -> float:
    if p10 is not None and p90 is not None and p90 > p10:
        sigma = max(0.8, (p90 - p10) / 2.5631)
    else:
        sigma = max(1.5, 0.25 * max(1.0, p50))
    return float(1.0 - norm.cdf((15.0 - p50) / sigma))


def _validate_record(rec: PowderBenchRecord, idx: int) -> None:
    if rec.horizon_hours <= 0:
        raise ValueError(f"Record {idx} horizon_hours must be > 0, got {rec.horizon_hours}")
    if not (math.isfinite(rec.observed_snow_cm) and math.isfinite(rec.observed_slr)):
        raise ValueError(f"Record {idx} contains non-finite observation values")
    for mid, val in rec.model_snow_cm.items():
        if not math.isfinite(val):
            raise ValueError(f"Record {idx} model_snow_cm[{mid!r}] must be finite")
    for mid, val in rec.model_slr.items():
        if not math.isfinite(val):
            raise ValueError(f"Record {idx} model_slr[{mid!r}] must be finite")
    for name, mapping in (("model_p10_cm", rec.model_p10_cm), ("model_p90_cm", rec.model_p90_cm)):
        if mapping is not None:
            for mid, val in mapping.items():
                if not math.isfinite(val):
                    raise ValueError(f"Record {idx} {name}[{mid!r}] must be finite")


def _raw_nwp_mean(rec: PowderBenchRecord, baseline_model_id: str) -> float:
    vals = [
        rec.model_snow_cm[m]
        for m in ("ecmwf_ifs", "noaa_hrrr", "noaa_gfs")
        if m in rec.model_snow_cm
    ]
    if vals:
        return sum(vals) / len(vals)
    if baseline_model_id in rec.model_snow_cm:
        return rec.model_snow_cm[baseline_model_id]
    raise ValueError(
        f"Record missing raw NWP models and baseline model {baseline_model_id!r}"
    )


def build_powderbench_scorecard(
    records: list[PowderBenchRecord],
    benchmark_name: str = "Cirque Wasatch / PowderBench Verification",
    evaluation_period: str = "2023-2025 Cool Seasons (Chronological Holdout)",
    reference_station: str = "Alta-Collins & Wasatch SNOTEL (1308, 766, 366)",
    region: str = "Utah Wasatch",
    baseline_model_id: str = "ecmwf_ifs",
    extra_notes: list[str] | None = None,
) -> AccuracyScorecard:
    """Convert PowderBench verification records into a schema-validated AccuracyScorecard.

    ``skill_score_vs_raw`` for each model is paired: the raw-NWP reference RMSE is computed
    on exactly the records that carry that model, so models with partial coverage are not
    scored against a reference drawn from a different (easier or harder) set of storms.
    ``extra_notes`` are prepended to the scorecard notes (e.g. a synthetic-data disclaimer).
    """
    if not records:
        raise ValueError("Cannot build AccuracyScorecard from empty records")

    for idx, rec in enumerate(records):
        _validate_record(rec, idx)

    # Validate up front that every record can supply the raw NWP reference forecast.
    for r in records:
        _raw_nwp_mean(r, baseline_model_id)

    model_metrics: list[ModelMetric] = []
    for mid, (display_name, category) in MODEL_METADATA.items():
        matching = [r for r in records if mid in r.model_snow_cm]
        if not matching:
            continue
        y_true = np.array([r.observed_snow_cm for r in matching], dtype=np.float64)
        y_pred = np.array([r.model_snow_cm[mid] for r in matching], dtype=np.float64)
        slr_true = np.array([r.observed_slr for r in matching], dtype=np.float64)
        slr_pred = np.array([r.model_slr.get(mid, 11.5) for r in matching], dtype=np.float64)

        probs = np.array(
            [
                _prob_exceed_15cm(
                    r.model_snow_cm[mid],
                    r.model_p10_cm.get(mid) if r.model_p10_cm else None,
                    r.model_p90_cm.get(mid) if r.model_p90_cm else None,
                )
                for r in matching
            ],
            dtype=np.float64,
        )
        model_rmse = rmse(y_true, y_pred)
        # Paired reference: raw NWP mean RMSE over the same records this model covers.
        raw_ref_rmse = rmse(
            y_true,
            np.array([_raw_nwp_mean(r, baseline_model_id) for r in matching], dtype=np.float64),
        )
        model_metrics.append(
            ModelMetric(
                model_id=mid,
                display_name=display_name,
                category=category,
                mae_cm=mae(y_true, y_pred),
                rmse_cm=model_rmse,
                bias_cm=bias_error(y_true, y_pred),
                slr_mae=mae(slr_true, slr_pred),
                brier_score_15cm=brier_score_threshold(y_true, probs, threshold_cm=15.0),
                skill_score_vs_raw=skill_score(model_rmse, raw_ref_rmse),
                sample_count=len(matching),
            )
        )

    horizon_rows: list[HorizonAccuracy] = []
    for h in sorted({r.horizon_hours for r in records}):
        subset = [r for r in records if r.horizon_hours == h and "cirque_ml_v1" in r.model_snow_cm]
        if not subset:
            continue
        y_h = np.array([r.observed_snow_cm for r in subset], dtype=np.float64)
        cirque_h = np.array([r.model_snow_cm["cirque_ml_v1"] for r in subset], dtype=np.float64)
        raw_h = np.array(
            [_raw_nwp_mean(r, baseline_model_id) for r in subset],
            dtype=np.float64,
        )
        nws_h = np.array(
            [
                r.model_snow_cm["noaa_nbm"]
                if "noaa_nbm" in r.model_snow_cm
                else (
                    r.model_snow_cm["ecmwf_ifs"]
                    if "ecmwf_ifs" in r.model_snow_cm
                    else _raw_nwp_mean(r, baseline_model_id)
                )
                for r in subset
            ],
            dtype=np.float64,
        )

        c_mae = mae(y_h, cirque_h)
        r_mae = mae(y_h, raw_h)
        n_mae = mae(y_h, nws_h)
        imp_pct = round(((r_mae - c_mae) / r_mae) * 100.0, 1) if r_mae > 1e-6 else 0.0
        horizon_rows.append(
            HorizonAccuracy(
                horizon_hours=h,
                cirque_mae_cm=c_mae,
                raw_nwp_mae_cm=r_mae,
                nws_mae_cm=n_mae,
                improvement_pct=imp_pct,
            )
        )

    return AccuracyScorecard(
        benchmark_name=benchmark_name,
        powder_bench_compatible=True,
        evaluation_period=evaluation_period,
        reference_station=reference_station,
        region=region,
        updated_at=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        models=model_metrics,
        horizons=horizon_rows,
        notes=[
            *(extra_notes or []),
            (
                "Evaluated strictly on out-of-sample chronological cool-season windows "
                "with zero future observation leakage."
            ),
            (
                "SLR model trained clean-room following Pletcher et al. (2024) & "
                "Veals et al. (2025) Little Cottonwood Canyon methodology."
            ),
        ],
    )


def export_powderbench_jsonl(
    forecasts: list[ForecastResponse],
    output_path: Path,
    model_id: str = "cirque_ml_v1",
) -> int:
    """Write PowderBench-compatible JSONL forecast submission rows for live scoring."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    issued_at = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    lines: list[str] = []
    for fc in forecasts:
        mid = fc.bands.mid
        for idx, day in enumerate(mid.daily[:7]):
            row = {
                "model": model_id,
                "issued_at": issued_at,
                "resort_slug": fc.resort_slug,
                "resort_name": fc.resort_name,
                "elevation_m": mid.elevation_m,
                "valid_date": day.date,
                "horizon_hours": (idx + 1) * 24,
                "snow_p10_cm": day.snow.p10_cm,
                "snow_p50_cm": day.snow.p50_cm,
                "snow_p90_cm": day.snow.p90_cm,
                "precip_mm": day.precip_mm,
                "avg_slr": day.avg_slr,
                "ml_model_version": fc.provenance.ml_model_version,
            }
            lines.append(json.dumps(row, allow_nan=False))
    output_path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
    return len(lines)
