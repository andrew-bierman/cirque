"""Typer CLI entrypoint for cirque-engine (`forecast`, `train`, `evaluate`, `publish`)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import typer

from cirque_engine.eval.backtest import run_chronological_backtest
from cirque_engine.forecast import generate_resort_forecast
from cirque_engine.ml.train import default_weights_path, train_pipeline
from cirque_engine.resorts import get_resort, list_resorts
from cirque_engine.schemas import ForecastResponse

app = typer.Typer(
    name="cirque-engine",
    help="Cirque ML & physics mountain snow forecasting engine.",
    no_args_is_help=True,
)


@app.command()
def forecast(
    resort_slug: str = typer.Argument(..., help="Resort slug from resorts.json (e.g. alta)."),
    offline: bool = typer.Option(
        False, "--offline", help="Use deterministic offline NWP fallback."
    ),
    weights: Path | None = typer.Option(None, "--weights", help="Path to model_weights.json."),
    output: Path | None = typer.Option(None, "--output", "-o", help="Write JSON to file."),
) -> None:
    """Generate a mountain ForecastResponse JSON for a resort."""
    resort = get_resort(resort_slug)
    result = asyncio.run(generate_resort_forecast(resort, offline=offline, weights_path=weights))
    payload = result.model_dump_json(by_alias=True, indent=2)
    if output is not None:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(payload, encoding="utf-8")
        typer.echo(f"Wrote forecast for {resort.slug} -> {output}")
    else:
        typer.echo(payload)


@app.command()
def train(
    data_csv: Path | None = typer.Option(
        None, "--data-csv", help="Optional Alta-Collins/SNOTEL CSV for chronological training."
    ),
    weights_out: Path | None = typer.Option(
        None, "--weights-out", "-o", help="Destination path for exported model_weights.json."
    ),
) -> None:
    """Train SLR & bias-blend models with strict chronological splits and export JSON weights."""
    res = train_pipeline(data_csv=data_csv, weights_out=weights_out or default_weights_path())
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
        )
    )


@app.command()
def evaluate(
    data_csv: Path | None = typer.Option(
        None, "--data-csv", help="Optional historical storm CSV for backtest."
    ),
    weights_out: Path | None = typer.Option(
        None, "--weights-out", help="Path to export/update model_weights.json during backtest."
    ),
    output: Path | None = typer.Option(
        None, "--output", "-o", help="Write AccuracyScorecard JSON to file."
    ),
) -> None:
    """Run chronological backtest & PowderBench verification and output AccuracyScorecard JSON."""
    scorecard = run_chronological_backtest(data_csv=data_csv, weights_out=weights_out)
    payload = scorecard.model_dump_json(by_alias=True, indent=2)
    if output is not None:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(payload, encoding="utf-8")
        typer.echo(f"Wrote AccuracyScorecard -> {output}")
    else:
        typer.echo(payload)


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
    """Generate and optionally push resort forecasts + accuracy scorecard for edge publishing."""
    out_dir.mkdir(parents=True, exist_ok=True)
    resorts = [get_resort(resort_slug)] if resort_slug else list_resorts()

    async def _run() -> list[ForecastResponse]:
        forecasts: list[ForecastResponse] = []
        for r in resorts:
            fc = await generate_resort_forecast(r, offline=offline, weights_path=weights)
            forecasts.append(fc)
            (out_dir / f"forecast-{r.slug}.json").write_text(
                fc.model_dump_json(by_alias=True, indent=2),
                encoding="utf-8",
            )
        return forecasts

    forecasts = asyncio.run(_run())
    scorecard = run_chronological_backtest(weights_out=weights or default_weights_path())
    (out_dir / "accuracy-scorecard.json").write_text(
        scorecard.model_dump_json(by_alias=True, indent=2),
        encoding="utf-8",
    )

    if endpoint:
        with httpx.Client(timeout=20.0) as client:
            for fc in forecasts:
                client.post(
                    f"{endpoint.rstrip('/')}/forecasts/{fc.resort_slug}",
                    content=fc.model_dump_json(by_alias=True),
                    headers={"Content-Type": "application/json"},
                ).raise_for_status()

    typer.echo(
        f"Published {len(forecasts)} resort forecasts and accuracy-scorecard.json to {out_dir}"
    )


if __name__ == "__main__":
    app()
