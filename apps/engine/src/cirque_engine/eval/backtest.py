"""Chronological backtester comparing Cirque ML against ECMWF IFS, NOAA HRRR, NBM, and GFS."""

from __future__ import annotations

import math
from pathlib import Path

from cirque_engine.eval.powderbench import PowderBenchRecord, build_powderbench_scorecard
from cirque_engine.ml.bias_blend import (
    BiasBlendConfig,
    blend_model_precip,
    calibrate_snow_quantiles,
)
from cirque_engine.ml.slr_model import SlrEnsembleModel
from cirque_engine.ml.tracking import atomic_write_text
from cirque_engine.ml.train import StormRecord, adjusted_feature_input, train_pipeline
from cirque_engine.schemas import AccuracyScorecard


def evaluate_holdout_records(
    test_records: list[StormRecord],
    slr_model: SlrEnsembleModel,
    bias_config: BiasBlendConfig,
    evaluation_period: str = "2023-2025 Cool Seasons (Chronological Holdout)",
    reference_station: str = "Alta-Collins & Wasatch SNOTEL (1308, 766, 366)",
    extra_notes: list[str] | None = None,
) -> AccuracyScorecard:
    """Evaluate trained Cirque ML models vs raw NWP baselines on chronological holdout."""
    if not test_records:
        raise ValueError(
            "Cannot evaluate holdout: the chronological test split is empty "
            "(check the CSV date range against the train/val/test season boundaries)."
        )
    bench_records: list[PowderBenchRecord] = []

    for rec in test_records:
        p10_mm, p50_mm, p90_mm, _ = blend_model_precip(
            rec.model_precips_mm,
            bias_config,
            horizon_hours=float(rec.horizon_hours),
        )
        cirque_slr = slr_model.predict_sample(adjusted_feature_input(rec.features, p50_mm))
        snow_p10, snow_p50, snow_p90 = calibrate_snow_quantiles(
            p10_mm=p10_mm,
            p50_mm=p50_mm,
            p90_mm=p90_mm,
            slr=cirque_slr,
            config=bias_config,
        )

        model_snow: dict[str, float] = {"cirque_ml_v1": snow_p50}
        model_slr: dict[str, float] = {"cirque_ml_v1": cirque_slr}
        for mid in ("ecmwf_ifs", "noaa_hrrr", "noaa_nbm", "noaa_gfs"):
            raw_precip = rec.model_precips_mm.get(mid)
            raw_slr = rec.model_slrs.get(mid, 11.5)
            # A model with no (or a non-finite) forecast for this storm is absent from the
            # record, exactly as blend_model_precip treats it; the scorecard pairs each
            # baseline with the records that carry it.
            if raw_precip is None or not math.isfinite(raw_precip):
                continue
            if raw_slr is None or not math.isfinite(raw_slr):
                continue
            model_snow[mid] = round((raw_precip * raw_slr) / 10.0, 2)
            model_slr[mid] = raw_slr

        bench_records.append(
            PowderBenchRecord(
                horizon_hours=rec.horizon_hours,
                observed_snow_cm=rec.observed_snow_cm,
                observed_slr=rec.observed_slr,
                model_snow_cm=model_snow,
                model_slr=model_slr,
                model_p10_cm={"cirque_ml_v1": snow_p10},
                model_p90_cm={"cirque_ml_v1": snow_p90},
            )
        )

    return build_powderbench_scorecard(
        bench_records,
        evaluation_period=evaluation_period,
        reference_station=reference_station,
        extra_notes=extra_notes,
    )


SYNTHETIC_EVALUATION_PERIOD = "Synthetic Wasatch benchmark storms (simulated, not observed)"
SYNTHETIC_REFERENCE_STATION = "None (simulated storms; no real station observations)"
SYNTHETIC_NOTE = (
    "SYNTHETIC DATA: this scorecard was computed on simulated storms from "
    "generate_wasatch_benchmark_dataset(), not on SNOTEL observations or real NWP forecasts. "
    "It is a pipeline smoke test and must not be published as verification. "
    "Pass a real storm CSV (--csv / --real) for an observational backtest."
)


def run_chronological_backtest(
    data_csv: Path | str | None = None,
    weights_out: Path | str | None = None,
    csv_path: Path | str | None = None,
    output_path: Path | str | None = None,
) -> AccuracyScorecard:
    """Train chronologically on earlier seasons and backtest strictly on holdout seasons.

    Without a CSV the pipeline trains and scores on the built-in synthetic storm generator;
    the resulting scorecard is labelled as synthetic so it cannot be mistaken for (or
    published as) real SNOTEL verification.
    """
    source_csv = csv_path if csv_path is not None else data_csv
    train_res = train_pipeline(data_csv=source_csv, weights_out=weights_out)

    if source_csv is not None and train_res.split.test:
        start_yr = min(r.timestamp.year for r in train_res.split.test)
        end_yr = max(r.timestamp.year for r in train_res.split.test)
        eval_period = f"{start_yr}-{end_yr} Real SNOTEL Cool-Season Holdout"
        ref_station = "Wasatch SNOTEL (1308, 766, 366, 814, 689) + ERA5"
        extra_notes: list[str] | None = None
    elif source_csv is not None:
        raise ValueError(
            f"Backtest CSV {source_csv} produced an empty chronological test split; "
            "it needs storms on/after the holdout season start."
        )
    else:
        eval_period = SYNTHETIC_EVALUATION_PERIOD
        ref_station = SYNTHETIC_REFERENCE_STATION
        extra_notes = [SYNTHETIC_NOTE]

    scorecard = evaluate_holdout_records(
        test_records=train_res.split.test,
        slr_model=train_res.slr_model,
        bias_config=train_res.bias_config,
        evaluation_period=eval_period,
        reference_station=ref_station,
        extra_notes=extra_notes,
    )
    if output_path is not None:
        atomic_write_text(Path(output_path), scorecard.model_dump_json(by_alias=True, indent=2))
    return scorecard
