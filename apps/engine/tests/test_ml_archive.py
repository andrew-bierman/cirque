"""Tests for Cirque ML run archival staging and R2 upload helpers."""

from __future__ import annotations

import json
from pathlib import Path

from cirque_engine.ml.archive import stage_run_archive, upload_staged_dir_to_r2


def test_stage_run_archive_and_dry_run(tmp_path: Path) -> None:
    model_file = tmp_path / "model.json"
    model_file.write_text('{"version":"cirque-3.8-conus"}', encoding="utf-8")
    bench_file = tmp_path / "bench.json"
    bench_file.write_text('{"crps_cm":2.6905}', encoding="utf-8")

    run_dir, record = stage_run_archive(
        staging_root=tmp_path / "stage",
        run_id="run-test-c38",
        created_at_utc="2026-12-29T05:30:00Z",
        track="conus",
        dataset_id="snotel_hrrr_3km_v3",
        git_sha="abc1234",
        hyperparameters={"tw": 0.08, "wd": 5e-4},
        metrics={"crps_cm": 2.6905},
        model_path=model_file,
        benchmark_path=bench_file,
    )

    assert (run_dir / "model.json").exists()
    assert (run_dir / "benchmark.json").exists()
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["run_id"] == "run-test-c38"
    assert manifest["model_size_bytes"] == model_file.stat().st_size
    assert len(manifest["model_sha256"]) == 64

    keys = upload_staged_dir_to_r2(
        run_dir, bucket=record.r2_bucket, r2_prefix=record.r2_prefix, dry_run=True
    )
    assert keys == [
        "ml-archive/runs/run-test-c38/benchmark.json",
        "ml-archive/runs/run-test-c38/manifest.json",
        "ml-archive/runs/run-test-c38/model.json",
    ]
