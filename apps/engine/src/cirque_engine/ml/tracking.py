"""Experiment tracking, dataset manifests, and Markdown leaderboard generator."""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import secrets
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

_RECORD_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")


def atomic_write_text(path: Path | str, text: str) -> Path:
    """Write ``text`` to ``path`` via a same-directory temp file and ``os.replace``.

    A crash or a concurrent reader never observes a truncated JSON artifact, and a failed
    write leaves any existing file untouched. The temp file is created with ordinary
    ``open`` so the result keeps umask-default permissions.
    """
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    try:
        with tmp.open("x", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, target)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return target


def _json_default(value: Any) -> Any:
    """Convert numpy scalars/arrays and paths that ``json`` cannot serialize natively."""
    if isinstance(value, np.generic):
        return value.item()
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, Path):
        return str(value)
    raise TypeError(
        f"Object of type {type(value).__name__} is not JSON serializable in a tracking record"
    )


def _dump_record(payload: dict[str, Any], label: str) -> str:
    try:
        return json.dumps(payload, indent=2, allow_nan=False, default=_json_default) + "\n"
    except ValueError as exc:
        if "JSON compliant" not in str(exc):
            raise
        # Keep json's "not JSON compliant" wording, but say which record carried the NaN/inf.
        raise ValueError(f"{label} contains a non-finite number: {exc}") from exc


def _record_path(out_dir: Path, record_id: Any, label: str) -> Path:
    """Build ``out_dir/<record_id>.json``, refusing ids that could escape ``out_dir``."""
    if not isinstance(record_id, str) or not _RECORD_ID_RE.fullmatch(record_id):
        raise ValueError(
            f"{label} {record_id!r} is not a safe file stem; use letters, digits, '.', '_' "
            "and '-' only (no path separators, must start with a letter or digit)"
        )
    return out_dir / f"{record_id}.json"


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
    """Atomically write a DatasetManifest JSON file into ``datasets_dir/<dataset_id>.json``.

    Re-saving the same ``dataset_id`` replaces the manifest (datasets are rebuilt in place).
    """
    out_dir = Path(datasets_dir)
    out_path = _record_path(out_dir, manifest.dataset_id, "dataset_id")
    text = _dump_record(manifest.to_dict(), f"DatasetManifest {manifest.dataset_id!r}")
    return atomic_write_text(out_path, text)


def save_experiment_run(
    run: ExperimentRun,
    runs_dir: Path | str,
    *,
    overwrite: bool = False,
) -> Path:
    """Atomically write an ExperimentRun JSON file into ``runs_dir/<run_id>.json``.

    Run records are append-only history: saving a *different* record under an existing
    ``run_id`` raises ``FileExistsError`` unless ``overwrite=True``. Re-saving an identical
    record is a no-op.
    """
    out_dir = Path(runs_dir)
    out_path = _record_path(out_dir, run.run_id, "run_id")
    text = _dump_record(run.to_dict(), f"ExperimentRun {run.run_id!r}")
    if out_path.exists() and not overwrite:
        if out_path.read_text(encoding="utf-8") == text:
            return out_path
        raise FileExistsError(
            f"Experiment run record {out_path} already exists with different content; "
            "choose a unique run_id or pass overwrite=True"
        )
    return atomic_write_text(out_path, text)


def _metric(block: Any, key: str, default: float) -> float:
    """Read a numeric metric from a model block, tolerating missing/null/non-numeric values."""
    value = block.get(key) if isinstance(block, dict) else None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    return float(value)


_MISSING_CELL = "n/a"


def _metric_cell(block: Any, key: str, *, percent: bool = False) -> str:
    """Format one leaderboard cell; a missing or non-finite metric renders as ``n/a``.

    Missing values must not be shown as a number: "0.0%" coverage or "nan cm" reads as a
    measured result.
    """
    value = _metric(block, key, float("nan"))
    if not math.isfinite(value):
        return _MISSING_CELL
    return f"{value * 100:.1f}%" if percent else f"{value:.2f} cm"


def render_leaderboard_markdown(runs_dir: Path | str, output_path: Path | str) -> Path:
    """Render ``experiments/leaderboard.md`` from all tracked JSON run records."""
    runs_path = Path(runs_dir)
    records: list[dict[str, Any]] = []
    if runs_path.exists():
        for file_path in sorted(runs_path.glob("*.json")):
            try:
                record = json.loads(file_path.read_text(encoding="utf-8"))
            except ValueError as exc:
                raise ValueError(f"Run record {file_path} is not valid JSON: {exc}") from exc
            if not isinstance(record, dict):
                raise ValueError(
                    f"Run record {file_path} must be a JSON object, got {type(record).__name__}"
                )
            records.append(record)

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
        models = rec.get("models")
        if not isinstance(models, dict):
            models = {}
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
            f"| {_metric_cell(edge, 'mae_cm')} "
            f"| {_metric_cell(edge, 'crps_cm')} "
            f"| {_metric_cell(edge, 'coverage_80pct', percent=True)} "
            f"| {_metric_cell(era5, 'mae_cm')} |"
        )

    return atomic_write_text(output_path, "\n".join(lines) + "\n")
