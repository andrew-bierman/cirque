"""Typer CLI entrypoint for cirque-engine (`forecast`, `fetch-history`, `train`, `evaluate`).

Every command fails with a one-line ``Error: ...`` on stderr and a non-zero exit code; no
command prints a success payload after a failed step.
"""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path

import httpx
import typer

from cirque_engine.eval.backtest import run_chronological_backtest
from cirque_engine.eval.powderbench import export_powderbench_jsonl
from cirque_engine.forecast import (
    WeightsLoadError,
    generate_resort_forecast,
    weights_data_source,
)
from cirque_engine.ingest.historical import (
    default_real_csv_path,
    fetch_and_write_historical_storms,
)
from cirque_engine.ml.tracking import atomic_write_text, sha256_file
from cirque_engine.ml.train import SYNTHETIC_DATA_SOURCE, default_weights_path, train_pipeline
from cirque_engine.resorts import get_resort, list_resorts
from cirque_engine.schemas import ForecastResponse, Resort

app = typer.Typer(
    name="cirque-engine",
    help="Cirque ML & physics mountain snow forecasting engine.",
    no_args_is_help=True,
)


def _resolve_training_csv(real: bool, csv_path: Path | None) -> Path | None:
    if csv_path is not None:
        if not csv_path.is_file():
            raise typer.BadParameter(f"CSV file not found: {csv_path}")
        return csv_path
    if real:
        real_path = default_real_csv_path()
        if not real_path.is_file():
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


def protected_weights_paths() -> tuple[Path, ...]:
    """Weights files that live forecasts load: the in-repo artifact and the configured default.

    ``train`` / ``evaluate`` never replace these implicitly, and never with weights trained on
    the synthetic benchmark.
    """
    packaged = Path(__file__).resolve().parents[2] / "artifacts" / "model_weights.json"
    return (packaged, default_weights_path())


def _is_protected_weights(target: Path) -> bool:
    resolved = target.expanduser().resolve()
    return any(resolved == p.expanduser().resolve() for p in protected_weights_paths())


def _check_weights_target(target: Path, *, synthetic: bool, overwrite: bool, command: str) -> None:
    """Refuse to clobber the shipped weights by accident, or with synthetic weights at all."""
    if not _is_protected_weights(target):
        return
    if synthetic:
        raise _fail(
            f"Refusing to write synthetic-benchmark weights to the shipped model weights path "
            f"{target}: without --csv/--real, {command} uses simulated storms. Pass --csv "
            "<path> or --real to train on observations, or send the smoke-test output "
            "elsewhere with --weights-out <scratch path>."
        )
    if target.exists() and not overwrite:
        hint = (
            "re-run with --overwrite to replace it"
            if command == "train"
            else "use 'cirque-engine train --overwrite' to replace it"
        )
        raise _fail(
            f"Refusing to overwrite the shipped model weights at {target}; {hint}, or pass "
            "--weights-out <other path>."
        )


def _require_writable(target: Path, what: str) -> None:
    """Fail before any expensive work when ``target`` could not be created or replaced."""
    if target.is_dir():
        raise _fail(f"Cannot write {what} to {target}: it is a directory")
    ancestor = target.parent
    while not ancestor.exists() and ancestor != ancestor.parent:
        ancestor = ancestor.parent
    if not ancestor.is_dir():
        raise _fail(f"Cannot write {what} to {target}: {ancestor} is not a directory")
    if not os.access(ancestor, os.W_OK | os.X_OK):
        raise _fail(f"Cannot write {what} to {target}: {ancestor} is not writable")


def _refuse_synthetic_weights(weights: Path | None, action: str) -> None:
    """Weights trained on simulated storms may be used locally but never published."""
    if weights_data_source(weights) == SYNTHETIC_DATA_SOURCE:
        shown = weights if weights is not None else default_weights_path()
        raise _fail(
            f"{shown} holds synthetic-benchmark weights (dataSource="
            f"{SYNTHETIC_DATA_SOURCE!r}); refusing to {action}. Train on real observations "
            "(cirque-engine train --csv/--real) first."
        )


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
    if output is not None:
        _require_writable(output, "the forecast")
    result = _run_forecasts([resort], offline=offline, weights=weights)[0]
    if not offline and result.provenance.cache_status == "fallback":
        typer.echo(
            "Warning: live NWP ingest failed; output is the synthetic offline fallback "
            '(provenance.cacheStatus="fallback"), not a real forecast.',
            err=True,
        )
    payload = result.model_dump_json(by_alias=True, indent=2)
    if output is not None:
        try:
            atomic_write_text(output, payload)
        except OSError as exc:
            raise _fail(f"Cannot write the forecast to {output}: {exc}") from exc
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
    _require_writable(target_path, "the storm CSV")
    try:
        written_path, count = asyncio.run(
            fetch_and_write_historical_storms(
                output_path=target_path,
                start_season=start_season,
                end_season=end_season,
            )
        )
    except (httpx.HTTPError, ValueError, OSError) as exc:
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
    overwrite: bool = typer.Option(
        False,
        "--overwrite",
        help="Allow replacing the shipped model_weights.json (real-data training only).",
    ),
) -> None:
    """Train SLR & bias-blend models with strict chronological splits and export JSON weights.

    Without --csv/--real the trainer runs on the built-in synthetic benchmark (a pipeline
    smoke test); that output is labelled dataSource="synthetic-wasatch-benchmark" and is
    never written to the shipped weights path. Replacing the shipped weights with a
    real-data model needs --overwrite.
    """
    resolved_csv = _resolve_training_csv(real=real, csv_path=csv_path)
    target = weights_out if weights_out is not None else default_weights_path()
    _check_weights_target(
        target, synthetic=resolved_csv is None, overwrite=overwrite, command="train"
    )
    _require_writable(target, "model weights")
    try:
        res = train_pipeline(
            data_csv=resolved_csv,
            real_csv=resolved_csv if real else None,
            weights_out=target,
        )
        summary_provenance = {
            "dataSource": weights_data_source(target),
            "datasetSha256": sha256_file(resolved_csv) if resolved_csv is not None else None,
            "weightsSha256": sha256_file(target),
        }
    except (ValueError, OSError) as exc:
        raise _fail(f"train failed: {exc}") from exc
    typer.echo(
        json.dumps(
            {
                "weightsPath": str(res.weights_path),
                **summary_provenance,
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
    if weights_out is not None:
        _check_weights_target(
            weights_out, synthetic=resolved_csv is None, overwrite=False, command="evaluate"
        )
        _require_writable(weights_out, "model weights")
    if output is not None:
        _require_writable(output, "the scorecard")
    try:
        scorecard = run_chronological_backtest(
            csv_path=resolved_csv,
            weights_out=weights_out,
            output_path=output,
        )
    except (ValueError, OSError) as exc:
        raise _fail(f"evaluate failed: {exc}") from exc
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
    Forecasts built from synthetic-benchmark weights are never POSTed at all.
    The bundled accuracy-scorecard.json is a synthetic pipeline smoke test and is labelled so.
    """
    resorts = [_resolve_resort(resort_slug)] if resort_slug else list_resorts()
    if endpoint:
        _refuse_synthetic_weights(weights, f"POST forecasts built from them to {endpoint}")
    _require_writable(out_dir / "accuracy-scorecard.json", "the publish bundle")

    forecasts = _run_forecasts(resorts, offline=offline, weights=weights)
    try:
        for fc in forecasts:
            atomic_write_text(
                out_dir / f"forecast-{fc.resort_slug}.json",
                fc.model_dump_json(by_alias=True, indent=2),
            )
    except OSError as exc:
        raise _fail(f"Cannot write the publish bundle to {out_dir}: {exc}") from exc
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

    try:
        scorecard = run_chronological_backtest(weights_out=None)
        atomic_write_text(
            out_dir / "accuracy-scorecard.json",
            scorecard.model_dump_json(by_alias=True, indent=2),
        )
    except (ValueError, OSError) as exc:
        raise _fail(f"Building the accuracy scorecard failed: {exc}") from exc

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
    fallbacks, unless --offline was requested explicitly, and always refuses weights trained
    on the synthetic benchmark.
    """
    _refuse_synthetic_weights(weights, "export a PowderBench submission built from them")
    _require_writable(output, "the PowderBench submission")
    forecasts = _run_forecasts(list_resorts(), offline=offline, weights=weights)
    degraded = [] if offline else _synthetic_fallback_slugs(forecasts)
    if degraded:
        raise _fail(
            f"Live NWP ingest failed for {len(degraded)} resort(s); refusing to export synthetic "
            "fallback forecasts as a PowderBench submission (pass --offline to override)."
        )
    try:
        count = export_powderbench_jsonl(forecasts, output_path=output)
    except (ValueError, OSError) as exc:
        raise _fail(f"Cannot write the PowderBench submission to {output}: {exc}") from exc
    typer.echo(f"Exported {count} PowderBench forecast rows -> {output}")


if __name__ == "__main__":
    app()
