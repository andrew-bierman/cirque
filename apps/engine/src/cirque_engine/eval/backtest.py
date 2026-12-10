"""Chronological backtester comparing Cirque ML against ECMWF IFS, NOAA HRRR, NBM, and GFS."""

from __future__ import annotations

from pathlib import Path

from cirque_engine.eval.powderbench import PowderBenchRecord, build_powderbench_scorecard
from cirque_engine.ml.bias_blend import (
    BiasBlendConfig,
    blend_model_precip,
    calibrate_snow_quantiles,
)
from cirque_engine.ml.features import StormFeatureInput
from cirque_engine.ml.slr_model import SlrEnsembleModel
from cirque_engine.ml.train import StormRecord, train_pipeline
from cirque_engine.schemas import AccuracyScorecard


def evaluate_holdout_records(
    test_records: list[StormRecord],
    slr_model: SlrEnsembleModel,
    bias_config: BiasBlendConfig,
    evaluation_period: str = "2023-2025 Cool Seasons (Chronological Holdout)",
    reference_station: str = "Alta-Collins & Wasatch SNOTEL (1308, 766, 366)",
) -> AccuracyScorecard:
    """Evaluate trained Cirque ML models vs raw NWP baselines on chronological holdout."""
    bench_records: list[PowderBenchRecord] = []

    for rec in test_records:
        p10_mm, p50_mm, p90_mm, _ = blend_model_precip(
            rec.model_precips_mm,
            bias_config,
            horizon_hours=float(rec.horizon_hours),
        )
        adj_feat = StormFeatureInput(
            temp_c=rec.features.temp_c,
            rh_pct=rec.features.rh_pct,
            wind_kph=rec.features.wind_kph,
            precip_mm=p50_mm,
            lapse_rate=rec.features.lapse_rate,
            elevation_m=rec.features.elevation_m,
            aspect_deg=rec.features.aspect_deg,
            slope_deg=rec.features.slope_deg,
            temp_500hpa_proxy=rec.features.temp_500hpa_proxy,
        )
        cirque_slr = slr_model.predict_sample(adj_feat)
        snow_p10, snow_p50, snow_p90 = calibrate_snow_quantiles(
            p10_mm=p10_mm,
            p50_mm=p50_mm,
            p90_mm=p90_mm,
            slr=cirque_slr,
        )

        model_snow: dict[str, float] = {"cirque_ml_v1": snow_p50}
        model_slr: dict[str, float] = {"cirque_ml_v1": cirque_slr}
        for mid in ("ecmwf_ifs", "noaa_hrrr", "noaa_nbm", "noaa_gfs"):
            if mid in rec.model_precips_mm:
                raw_slr = rec.model_slrs.get(mid, 11.5)
                model_snow[mid] = round((rec.model_precips_mm[mid] * raw_slr) / 10.0, 2)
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
    )


def run_chronological_backtest(
    data_csv: Path | str | None = None,
    weights_out: Path | str | None = None,
    csv_path: Path | str | None = None,
    output_path: Path | str | None = None,
) -> AccuracyScorecard:
    """Train chronologically on earlier seasons and backtest strictly on holdout seasons."""
    source_csv = csv_path if csv_path is not None else data_csv
    train_res = train_pipeline(data_csv=source_csv, weights_out=weights_out)

    if source_csv is not None and train_res.split.test:
        start_yr = min(r.timestamp.year for r in train_res.split.test)
        end_yr = max(r.timestamp.year for r in train_res.split.test)
        eval_period = f"{start_yr}-{end_yr} Real SNOTEL Cool-Season Holdout"
        ref_station = "Wasatch SNOTEL (1308, 766, 366, 814, 689) + ERA5"
    else:
        eval_period = "2023-2025 Cool Seasons (Chronological Holdout)"
        ref_station = "Alta-Collins & Wasatch SNOTEL (1308, 766, 366)"

    scorecard = evaluate_holdout_records(
        test_records=train_res.split.test,
        slr_model=train_res.slr_model,
        bias_config=train_res.bias_config,
        evaluation_period=eval_period,
        reference_station=ref_station,
    )
    if output_path is not None:
        out = Path(output_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(scorecard.model_dump_json(by_alias=True, indent=2), encoding="utf-8")
    return scorecard
