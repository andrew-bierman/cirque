"""Tests for ML dataset manifests, experiment run tracking, and leaderboard rendering."""

from __future__ import annotations

import json
from pathlib import Path

from cirque_engine.ml.tracking import (
    DatasetManifest,
    ExperimentRun,
    render_leaderboard_markdown,
    save_dataset_manifest,
    save_experiment_run,
    sha256_file,
)


def test_tracking_roundtrip_and_leaderboard(tmp_path: Path) -> None:
    sample_file = tmp_path / "weights.json"
    sample_file.write_text('{"ok":true}', encoding="utf-8")
    digest = sha256_file(sample_file)
    assert len(digest) == 64

    manifest = DatasetManifest(
        dataset_id="snotel_arco_era5_v1",
        created_at_utc="2026-12-12T00:00:00Z",
        source="usda-snotel+arco-era5-zarr",
        seasons=[2020, 2021, 2022, 2023, 2024, 2025],
        states=["UT", "CO", "WY"],
        station_count=90,
        row_count=18000,
        r2_key="datasets/snotel_arco_era5_v1.parquet",
        size_bytes=123456,
        sha256=digest,
        columns=["station_id", "obs_snow_cm"],
    )
    manifest_path = save_dataset_manifest(manifest, tmp_path / "datasets")
    assert json.loads(manifest_path.read_text(encoding="utf-8"))["station_count"] == 90

    run = ExperimentRun(
        run_id="run-20261212-v3",
        created_at_utc="2026-12-12T00:05:00Z",
        git_sha="abc1234",
        hardware="Colab L4 GPU",
        dataset_id="snotel_arco_era5_v1",
        dataset_sha256=digest,
        split={"train_max_season": 2023, "val_season": 2024, "holdout_season": 2025},
        hyperparameters={"n_estimators": 32, "max_depth": 3},
        models={
            "Cirque EdgeModelV3 (LGBM+Conformal)": {
                "mae_cm": 3.85,
                "crps_cm": 2.71,
                "coverage_80pct": 0.802,
            },
            "ERA5 3D + Kuchera (raw)": {"mae_cm": 5.42, "crps_cm": 4.10, "coverage_80pct": 0.31},
        },
        leave_region_out={"UT": {"mae_cm": 4.02, "crps_cm": 2.90, "coverage_80pct": 0.79}},
        artifact_r2_key="models/edge_model_v3.json",
        artifact_size_bytes=68000,
        artifact_sha256=digest,
    )
    run_path = save_experiment_run(run, tmp_path / "runs")
    assert run_path.exists()

    board = render_leaderboard_markdown(tmp_path / "runs", tmp_path / "leaderboard.md")
    text = board.read_text(encoding="utf-8")
    assert "run-20261212-v3" in text
    assert "3.85 cm" in text
    assert "80.2%" in text
    assert "5.42 cm" in text
