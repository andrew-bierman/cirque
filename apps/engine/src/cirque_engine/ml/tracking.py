"""Experiment tracking, dataset manifests, and Markdown leaderboard generator."""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any


def sha256_file(path: Path | str) -> str:
    """Compute SHA-256 hex digest of a file without loading it all into memory."""
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


@dataclass(frozen=True, slots=True)
class DatasetManifest:
    """Immutable metadata record for a versioned Cirque training dataset."""

    dataset_id: str
    created_at_utc: str
    source: str
    seasons: list[int]
    states: list[str]
    station_count: int
    row_count: int
    r2_key: str
    size_bytes: int
    sha256: str
    columns: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True, slots=True)
class ExperimentRun:
    """Reproducible experiment record linking code SHA, dataset SHA, metrics, and R2 artifact."""

    run_id: str
    created_at_utc: str
    git_sha: str
    hardware: str
    dataset_id: str
    dataset_sha256: str
    split: dict[str, Any]
    hyperparameters: dict[str, Any]
    models: dict[str, dict[str, float]]
    leave_region_out: dict[str, dict[str, float]] = field(default_factory=dict)
    artifact_r2_key: str = "models/edge_model_v3.json"
    artifact_size_bytes: int = 0
    artifact_sha256: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def save_dataset_manifest(manifest: DatasetManifest, datasets_dir: Path | str) -> Path:
    """Write a DatasetManifest JSON file into ``datasets_dir/<dataset_id>.json``."""
    out_dir = Path(datasets_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"{manifest.dataset_id}.json"
    out_path.write_text(
        json.dumps(manifest.to_dict(), indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )
    return out_path


def save_experiment_run(run: ExperimentRun, runs_dir: Path | str) -> Path:
    """Write an ExperimentRun JSON file into ``runs_dir/<run_id>.json``."""
    out_dir = Path(runs_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"{run.run_id}.json"
    out_path.write_text(
        json.dumps(run.to_dict(), indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )
    return out_path


def render_leaderboard_markdown(runs_dir: Path | str, output_path: Path | str) -> Path:
    """Render ``experiments/leaderboard.md`` from all tracked JSON run records."""
    runs_path = Path(runs_dir)
    records: list[dict[str, Any]] = []
    if runs_path.exists():
        for file_path in sorted(runs_path.glob("*.json")):
            records.append(json.loads(file_path.read_text(encoding="utf-8")))

    records.sort(key=lambda r: str(r.get("created_at_utc", "")), reverse=True)

    lines = [
        "# Cirque ML Experiment Leaderboard",
        "",
        "Chronological holdout benchmarks (`2024-25` winter, zero future leakage).",
        "",
        "| Run ID | Date (UTC) | Dataset | Hardware | EdgeV3 MAE | EdgeV3 CRPS | "
        "80% Cov | Raw NWP MAE |",
        "| --- | --- | --- | --- | ---: | ---: | ---: | ---: |",
    ]

    for rec in records:
        models = rec.get("models") or {}
        edge = (
            models.get("Cirque Distilled Quantile MLP (CUDA)")
            or models.get("Cirque EdgeModelV3 (LGBM+Conformal)")
            or next(iter(models.values()), {})
        )
        era5 = (
            models.get("ERA5-Land Snowfall (raw)")
            or models.get("ERA5 3D + Kuchera (raw)")
            or models.get("ERA5 Reanalysis (raw)")
            or models.get("NOAA HRRR 3km + Kuchera (raw)")
            or models.get("NOAA HRRR 3km ASNOW (raw)")
            or {}
        )
        lines.append(
            f"| `{rec.get('run_id', '-')}` "
            f"| {str(rec.get('created_at_utc', '-'))[:10]} "
            f"| `{rec.get('dataset_id', '-')}` "
            f"| {rec.get('hardware', '-')} "
            f"| {edge.get('mae_cm', float('nan')):.2f} cm "
            f"| {edge.get('crps_cm', float('nan')):.2f} cm "
            f"| {edge.get('coverage_80pct', 0.0) * 100:.1f}% "
            f"| {era5.get('mae_cm', float('nan')):.2f} cm |"
        )

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return out
