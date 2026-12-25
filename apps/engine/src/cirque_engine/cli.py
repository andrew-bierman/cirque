"""Typer CLI entrypoint for cirque-engine (`forecast`, `fetch-history`, `train`, `evaluate`)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import typer

from cirque_engine.eval.backtest import run_chronological_backtest
from cirque_engine.eval.powderbench import export_powderbench_jsonl
from cirque_engine.forecast import WeightsLoadError, generate_resort_forecast
from cirque_engine.ingest.historical import (
    default_real_csv_path,
    fetch_and_write_historical_storms,
)
from cirque_engine.ml.train import default_weights_path, train_pipeline
from cirque_engine.resorts import get_resort, list_resorts
from cirque_engine.schemas import ForecastResponse, Resort

app = typer.Typer(
    name="cirque-engine",
    help="Cirque ML & physics mountain snow forecasting engine.",
    no_args_is_help=True,
)


def _resolve_training_csv(real: bool, csv_path: Path | None) -> Path | None:
    if csv_path is not None:
        if not csv_path.exists():
            raise typer.BadParameter(f"CSV file not found: {csv_path}")
        return csv_path
    if real:
        real_path = default_real_csv_path()
        if not real_path.exists():
            raise typer.BadParameter(
                f"Real historical CSV not found at {real_path}. "
                "Run 'cirque-engine fetch-history' first or pass --csv <path>."
            )
        return real_path
    return None


def _fail(message: str) -> typer.Exit:
    """Print a one-line error to stderr and return a non-zero exit (no traceback)."""
    typer.echo(f"Error: {message}", err=True)
    return typer.Exit(code=1)


def _resolve_resort(resort_slug: str) -> Resort:
    try:
        return get_resort(resort_slug)
    except KeyError:
        known = ", ".join(sorted(r.slug for r in list_resorts())[:8])
        raise _fail(
            f"Unknown resort slug {resort_slug!r}. Known slugs include: {known}, ..."
        ) from None
    except (FileNotFoundError, ValueError) as exc:
        raise _fail(f"Could not load the resort catalog: {exc}") from exc


def _run_forecasts(
    resorts: list[Resort],
    offline: bool,
    weights: Path | None,
) -> list[ForecastResponse]:
    """Generate forecasts, turning weights-artifact problems into a clean CLI error."""

    async def _run() -> list[ForecastResponse]:
        return [
            await generate_resort_forecast(r, offline=offline, weights_path=weights)
            for r in resorts
        ]

    try:
        return asyncio.run(_run())
    except (FileNotFoundError, WeightsLoadError) as exc:
        raise _fail(str(exc)) from exc


def _synthetic_fallback_slugs(forecasts: list[ForecastResponse]) -> list[str]:
    return [fc.resort_slug for fc in forecasts if fc.provenance.cache_status == "fallback"]


@app.command()
def forecast(
    resort_slug: str = typer.Argument(..., help="Resort slug from resorts.json (e.g. alta)."),
    offline: bool = typer.Option(
        False, "--offline", help="Use deterministic offline NWP fallback."
    ),
    weights: Path | None = typer.Option(None, "--weights", help="Path to model_weights.json."),
    output: Path | None = typer.Option(None, "--output", "-o", help="Write JSON to file."),
) -> None:
    """Generate a mountain ForecastResponse JSON for a resort.

    If Open-Meteo is unreachable the engine substitutes a synthetic waveform and marks the
    result with provenance.cacheStatus == "fallback"; a warning is printed to stderr.
    """
    resort = _resolve_resort(resort_slug)
    result = _run_forecasts([resort], offline=offline, weights=weights)[0]
    if not offline and result.provenance.cache_status == "fallback":
        typer.echo(
            "Warning: live NWP ingest failed; output is the synthetic offline fallback "
            '(provenance.cacheStatus="fallback"), not a real forecast.',
            err=True,
        )
    payload = result.model_dump_json(by_alias=True, indent=2)
    if output is not None:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(payload, encoding="utf-8")
        typer.echo(f"Wrote forecast for {resort.slug} -> {output}")
    else:
        typer.echo(payload)


@app.command("fetch-history")
def fetch_history(
    output: Path | None = typer.Option(
        None,
        "--output",
        "-o",
        help="Destination CSV path (defaults to ~/.cache/cirque/data/wasatch_real_storms.csv).",
    ),
    start_season: int = typer.Option(
        2020,
        "--start-season",
        help="First cool-season end-year (2020 = Nov 2019 - Apr 2020).",
    ),
    end_season: int = typer.Option(
        2025,
        "--end-season",
        help="Last cool-season end-year (2025 = Nov 2024 - Apr 2025).",
    ),
) -> None:
    """Fetch multi-season Wasatch SNOTEL + Open-Meteo ERA5 archive storm history to CSV."""
    if start_season > end_season:
        raise typer.BadParameter("--start-season must be <= --end-season")
    target_path = output or default_real_csv_path()
    try:
        written_path, count = asyncio.run(
            fetch_and_write_historical_storms(
                output_path=target_path,
                start_season=start_season,
                end_season=end_season,
            )
        )
    except (httpx.HTTPError, ValueError) as exc:
        raise _fail(f"fetch-history failed: {exc}") from exc
    typer.echo(
        json.dumps(
            {
                "outputPath": str(written_path),
                "stormRows": count,
                "startSeason": start_season,
                "endSeason": end_season,
            },
            indent=2,
            allow_nan=False,
        )
    )


@app.command()
def train(
    csv_path: Path | None = typer.Option(
        None,
        "--csv",
        "--data-csv",
        help="Optional Alta-Collins/SNOTEL CSV for chronological training.",
    ),
    real: bool = typer.Option(
        False,
        "--real",
        help="Train on cached real Wasatch SNOTEL + ERA5 storm CSV.",
    ),
    weights_out: Path | None = typer.Option(
        None, "--weights-out", "-o", help="Destination path for exported model_weights.json."
    ),
) -> None:
    """Train SLR & bias-blend models with strict chronological splits and export JSON weights."""
    resolved_csv = _resolve_training_csv(real=real, csv_path=csv_path)
    res = train_pipeline(
        data_csv=resolved_csv,
        real_csv=resolved_csv if real else None,
        weights_out=weights_out if weights_out is not None else default_weights_path(),
    )
    typer.echo(
        json.dumps(
            {
                "weightsPath": str(res.weights_path),
                "trainSamples": len(res.split.train),
                "valSamples": len(res.split.val),
                "testSamples": len(res.split.test),
                "valSlrMae": res.val_slr_mae,
                "testSlrMae": res.test_slr_mae,
                "testSnowMaeCm": res.test_snow_mae_cm,
                "testSnowRmseCm": res.test_snow_rmse_cm,
                "testSnowBiasCm": res.test_snow_bias_cm,
            },
            indent=2,
            allow_nan=False,
        )
    )


@app.command()
def evaluate(
    csv_path: Path | None = typer.Option(
        None,
        "--csv",
        "--data-csv",
        help="Optional historical storm CSV for backtest.",
    ),
    real: bool = typer.Option(
        False,
        "--real",
        help="Evaluate on cached real Wasatch SNOTEL + ERA5 storm CSV.",
    ),
    weights_out: Path | None = typer.Option(
        None, "--weights-out", help="Path to export/update model_weights.json during backtest."
    ),
    output: Path | None = typer.Option(
        None, "--output", "-o", help="Write AccuracyScorecard JSON to file."
    ),
) -> None:
    """Run chronological backtest & PowderBench verification and output AccuracyScorecard JSON."""
    resolved_csv = _resolve_training_csv(real=real, csv_path=csv_path)
    scorecard = run_chronological_backtest(
        csv_path=resolved_csv,
        weights_out=weights_out,
        output_path=output,
    )
    if output is not None:
        typer.echo(f"Wrote AccuracyScorecard -> {output}")
    else:
        typer.echo(scorecard.model_dump_json(by_alias=True, indent=2))


@app.command()
def publish(
    out_dir: Path = typer.Option(
        Path("artifacts/publish"), "--out-dir", help="Output directory for published JSON bundle."
    ),
    resort_slug: str | None = typer.Option(
        None, "--resort", help="Optional single resort slug (defaults to all resorts)."
    ),
    offline: bool = typer.Option(False, "--offline", help="Use offline NWP fallback."),
    weights: Path | None = typer.Option(None, "--weights", help="Path to model_weights.json."),
    endpoint: str | None = typer.Option(
        None, "--endpoint", help="Optional Cirque Worker ingestion endpoint URL to POST JSON."
    ),
) -> None:
    """Generate and optionally push resort forecasts + accuracy scorecard for edge publishing.

    Forecasts that fell back to the synthetic offline waveform because live ingest failed are
    never POSTed to --endpoint (exit code 1); pass --offline to push fallback data on purpose.
    The bundled accuracy-scorecard.json is a synthetic pipeline smoke test and is labelled so.
    """
    resorts = [_resolve_resort(resort_slug)] if resort_slug else list_resorts()
    out_dir.mkdir(parents=True, exist_ok=True)

    forecasts = _run_forecasts(resorts, offline=offline, weights=weights)
    for fc in forecasts:
        (out_dir / f"forecast-{fc.resort_slug}.json").write_text(
            fc.model_dump_json(by_alias=True, indent=2),
            encoding="utf-8",
        )
    degraded = [] if offline else _synthetic_fallback_slugs(forecasts)
    if degraded and endpoint:
        raise _fail(
            f"Live NWP ingest failed for {len(degraded)} resort(s) ({', '.join(degraded[:5])}"
            f"{', ...' if len(degraded) > 5 else ''}); refusing to POST synthetic fallback "
            f"forecasts to {endpoint}. Retry later, or pass --offline to push them deliberately."
        )
    if degraded:
        typer.echo(
            f"Warning: {len(degraded)} forecast(s) are synthetic offline fallbacks "
            '(provenance.cacheStatus="fallback").',
            err=True,
        )

    scorecard = run_chronological_backtest(weights_out=None)
    (out_dir / "accuracy-scorecard.json").write_text(
        scorecard.model_dump_json(by_alias=True, indent=2),
        encoding="utf-8",
    )

    if endpoint:
        try:
            with httpx.Client(timeout=20.0) as client:
                for fc in forecasts:
                    client.post(
                        f"{endpoint.rstrip('/')}/forecasts/{fc.resort_slug}",
                        content=fc.model_dump_json(by_alias=True),
                        headers={"Content-Type": "application/json"},
                    ).raise_for_status()
        except httpx.HTTPError as exc:
            raise _fail(f"Publishing to {endpoint} failed: {exc}") from exc

    typer.echo(
        f"Published {len(forecasts)} resort forecasts and accuracy-scorecard.json to {out_dir}"
    )


@app.command("export-powderbench")
def export_powderbench(
    output: Path = typer.Option(
        Path("artifacts/powderbench-submission.jsonl"),
        "--output",
        "-o",
        help="Output JSONL path for PowderBench live forecast submission.",
    ),
    offline: bool = typer.Option(False, "--offline", help="Use offline NWP fallback."),
    weights: Path | None = typer.Option(None, "--weights", help="Path to model_weights.json."),
) -> None:
    """Export live multi-day resort forecasts in PowderBench-compatible JSONL format.

    Refuses to write a submission when live ingest failed and forecasts are synthetic
    fallbacks, unless --offline was requested explicitly.
    """
    forecasts = _run_forecasts(list_resorts(), offline=offline, weights=weights)
    degraded = [] if offline else _synthetic_fallback_slugs(forecasts)
    if degraded:
        raise _fail(
            f"Live NWP ingest failed for {len(degraded)} resort(s); refusing to export synthetic "
            "fallback forecasts as a PowderBench submission (pass --offline to override)."
        )
    count = export_powderbench_jsonl(forecasts, output_path=output)
    typer.echo(f"Exported {count} PowderBench forecast rows -> {output}")


if __name__ == "__main__":
    app()
