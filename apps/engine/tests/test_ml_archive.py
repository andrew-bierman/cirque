"""Tests for Cirque ML run archival staging and R2 upload helpers."""

from __future__ import annotations

import json
import math
import os
from pathlib import Path

import pytest

from cirque_engine.ml.archive import (
    load_cloudflare_env,
    r2_credentials_available,
    stage_run_archive,
    upload_staged_dir_to_r2,
)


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


@pytest.mark.parametrize("bad_run_id", ["", "../escape", "a/b", ".hidden"])
def test_stage_run_archive_rejects_unsafe_run_id(tmp_path: Path, bad_run_id: str) -> None:
    with pytest.raises(ValueError, match="run_id"):
        stage_run_archive(
            staging_root=tmp_path,
            run_id=bad_run_id,
            created_at_utc="2026-12-29T05:30:00Z",
            track="conus",
            dataset_id="ds",
            git_sha="abc1234",
            hyperparameters={},
            metrics={},
        )


def test_stage_run_archive_rejects_non_finite_metrics(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="non-finite"):
        stage_run_archive(
            staging_root=tmp_path,
            run_id="run-nan",
            created_at_utc="2026-12-29T05:30:00Z",
            track="conus",
            dataset_id="ds",
            git_sha="abc1234",
            hyperparameters={"lr": 0.05},
            metrics={"crps_cm": math.nan},
        )


def test_stage_run_archive_without_optional_files(tmp_path: Path) -> None:
    run_dir, record = stage_run_archive(
        staging_root=tmp_path,
        run_id="run-minimal",
        created_at_utc="2026-12-29T05:30:00Z",
        track="global",
        dataset_id="ds",
        git_sha="abc1234",
        hyperparameters={},
        metrics={},
        model_path=tmp_path / "missing-model.json",
        prefix="/",
    )
    assert record.files == ["manifest.json"]
    assert record.r2_prefix == "runs/run-minimal"
    assert (run_dir / "manifest.json").is_file()


def test_cloudflare_env_and_credentials(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for key in (
        "CLOUDFLARE_API_TOKEN",
        "CLOUDFLARE_ACCOUNT_ID",
        "R2_ACCOUNT_ID",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
    ):
        monkeypatch.delenv(key, raising=False)

    assert not r2_credentials_available()
    with pytest.raises(RuntimeError, match="Missing CLOUDFLARE_API_TOKEN"):
        upload_staged_dir_to_r2(tmp_path, bucket="b", r2_prefix="p", dry_run=False)

    env_file = tmp_path / ".cloudflare-env"
    env_file.write_text(
        "# comment\n"
        "export CLOUDFLARE_API_TOKEN='tok-123'\n"
        'CLOUDFLARE_ACCOUNT_ID="acct-456"\n'
        "UNRELATED_KEY=ignored\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "preset-acct")
    load_cloudflare_env(env_file)
    assert r2_credentials_available()
    assert (tmp_path / ".cloudflare-env").exists()
    assert os.environ["CLOUDFLARE_API_TOKEN"] == "tok-123"
    assert os.environ["CLOUDFLARE_ACCOUNT_ID"] == "preset-acct"
