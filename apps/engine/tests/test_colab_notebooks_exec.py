"""Execute the Colab notebooks' code cells offline against small real-shaped fixtures.

The fixtures below are test inputs only: they are shaped like the real Alta-Collins/SNOTEL CSV
and the aligned SNOTEL + HRRR/ERA5 storm corpus, and reach the notebooks through the same
``CIRQUE_ALTA_COLLINS_CSV`` / ``CIRQUE_CORPUS_PARQUET`` inputs a real run uses. Nothing touches
the network, a GPU, pip or git; pandas, pyarrow and catboost (absent from the engine's own
environment) are replaced by the stand-ins in ``_notebook_utils``.
"""

from __future__ import annotations

import csv
import dataclasses
import json
import math
import os
import random
import subprocess
import sys
import types
import urllib.request
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pytest

import cirque_engine.ml.joint_quantile as joint_quantile
import cirque_engine.ml.train as train_module
from _notebook_utils import (
    COLAB_DIR,
    CodeCell,
    FakeCatBoostRegressor,
    code_cells,
    colab_stub_modules,
    exec_cell,
    write_fake_parquet,
)
from cirque_engine.eval.backtest import (
    SYNTHETIC_EVALUATION_PERIOD,
    SYNTHETIC_NOTE,
    SYNTHETIC_REFERENCE_STATION,
)
from cirque_engine.ml.joint_quantile import (
    EdgeModelV3,
    JointQuantileFeatures,
    validate_edge_model_payload,
)
from cirque_engine.ml.train import REAL_TEST_START, REAL_VAL_START, load_weights_artifact

ENGINE_DIR = COLAB_DIR.parent
ALTA_NB = COLAB_DIR / "alta_collins_deep_train.ipynb"
MULTI_NB = COLAB_DIR / "multi_station_joint_quantile_train.ipynb"
SHIPPED_WEIGHTS = ENGINE_DIR / "artifacts" / "model_weights.json"
LIVE_WEIGHTS_BUDGET_BYTES = 300 * 1024
SHUTDOWN_COMMAND = "colab stop --all && colab sessions"

# Keys `CirqueEdgeModelWeightsSchema` in packages/weather-core/src/edge-ml.ts requires.
EDGE_READER_REQUIRED_KEYS = (
    "version",
    "sweBiasSlope",
    "sweSpreadScale",
    "slrBase",
    "slrDgzBoost",
    "slrWindPenalty",
    "slrLakeEffectBoost",
    "windwardOrographicGain",
)


@pytest.fixture
def nb_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Isolated cwd/env/RNG, no subprocesses, no network, no real torch."""
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("CIRQUE_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setenv("CIRQUE_ENGINE_DIR", str(ENGINE_DIR))
    monkeypatch.setenv("CIRQUE_ARTIFACTS_DIR", str(tmp_path / "artifacts"))
    monkeypatch.setenv("TMPDIR", str(tmp_path / "caller-tmp"))
    monkeypatch.setenv("UV_CACHE_DIR", str(tmp_path / "caller-uv"))
    for var in (
        "CIRQUE_ALTA_COLLINS_CSV",
        "CIRQUE_CORPUS_PARQUET",
        "CIRQUE_MAX_CORPUS_ROWS",
        "CIRQUE_AUTO_SHUTDOWN",
        "CIRQUE_OVERWRITE_WEIGHTS",
    ):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setattr(sys, "path", list(sys.path))

    def no_subprocess(cmd: list[str], **kwargs: Any) -> Any:
        return subprocess.CompletedProcess(cmd, 0, "", "")

    def no_network(*args: Any, **kwargs: Any) -> Any:
        raise AssertionError("notebook cell tried to open a URL during an offline test")

    monkeypatch.setattr(subprocess, "run", no_subprocess)
    monkeypatch.setattr(urllib.request, "urlopen", no_network)

    fake_torch = types.ModuleType("torch")
    fake_torch.manual_seed = lambda seed: None  # type: ignore[attr-defined]
    fake_torch.cuda = types.SimpleNamespace(is_available=lambda: False)  # type: ignore[attr-defined]
    fake_nn = types.ModuleType("torch.nn")
    fake_torch.nn = fake_nn  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    monkeypatch.setitem(sys.modules, "torch.nn", fake_nn)

    py_state, np_state = random.getstate(), np.random.get_state()
    yield tmp_path
    random.setstate(py_state)
    np.random.set_state(np_state)


# --------------------------------------------------------------------------------------
# Failure handler installed by the first cell of both notebooks
# --------------------------------------------------------------------------------------


class _FakeShell:
    def __init__(self) -> None:
        self.custom_exc: tuple[tuple[type, ...], Any] | None = None
        self.tracebacks: list[tuple[Any, ...]] = []

    def set_custom_exc(self, exc_tuple: tuple[type, ...], handler: Any) -> None:
        self.custom_exc = (exc_tuple, handler)

    def showtraceback(self, exc_info: tuple[Any, ...], tb_offset: Any = None) -> None:
        self.tracebacks.append(exc_info)


@pytest.mark.parametrize("nb_path", [ALTA_NB, MULTI_NB], ids=lambda p: p.stem)
def test_failed_cells_repeat_the_shutdown_reminder_and_honour_auto_shutdown(
    nb_path: Path,
    nb_env: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    for name, module in colab_stub_modules().items():
        monkeypatch.setitem(sys.modules, name, module)
    unassigned: list[bool] = []
    colab = types.ModuleType("google.colab")
    colab.runtime = types.SimpleNamespace(unassign=lambda: unassigned.append(True))  # type: ignore[attr-defined]
    google = types.ModuleType("google")
    google.colab = colab  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "google", google)
    monkeypatch.setitem(sys.modules, "google.colab", colab)

    shell = _FakeShell()
    exec_cell(code_cells(nb_path)[0], {"get_ipython": lambda: shell})
    assert shell.custom_exc is not None, "first cell does not hook cell failures"
    exc_types, handler = shell.custom_exc
    assert exc_types == (Exception,)  # KeyboardInterrupt must stay a plain interrupt
    capsys.readouterr()

    error = RuntimeError("CatBoost produced non-finite holdout predictions")
    handler(shell, RuntimeError, error, None, tb_offset=None)
    assert shell.tracebacks == [(RuntimeError, error, None)]  # the traceback is still shown
    assert SHUTDOWN_COMMAND in capsys.readouterr().out
    assert unassigned == [], "runtime released without CIRQUE_AUTO_SHUTDOWN=1"

    monkeypatch.setenv("CIRQUE_AUTO_SHUTDOWN", "1")
    handler(shell, RuntimeError, error, None)
    assert unassigned == [True]


def test_alta_shutdown_cell_still_reminds_when_training_never_finished(
    nb_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # After a failed training cell there is no `train_res`; that is exactly when the reminder
    # matters most.
    exec_cell(code_cells(ALTA_NB)[-1], {"os": os})
    assert SHUTDOWN_COMMAND in capsys.readouterr().out


# --------------------------------------------------------------------------------------
# alta_collins_deep_train.ipynb
# --------------------------------------------------------------------------------------

ALTA_CSV_COLUMNS = (
    "date",
    "resort_slug",
    "horizon_hours",
    "temp_c",
    "rh_pct",
    "wind_kph",
    "precip_mm",
    "observed_slr",
    "observed_snow_cm",
    "ecmwf_ifs_precip_mm",
    "noaa_hrrr_precip_mm",
    "noaa_nbm_precip_mm",
    "noaa_gfs_precip_mm",
)


def _alta_rows(
    storms_per_season: int = 60,
    seed: int = 5,
    seasons: tuple[int, ...] = (2022, 2023, 2024, 2025),
) -> list[dict[str, Any]]:
    """Daily storm rows for cool seasons 2021-22 .. 2024-25 at two Wasatch study plots."""
    rng = np.random.default_rng(seed)
    rows: list[dict[str, Any]] = []
    for season in seasons:
        start = datetime(season - 1, 11, 1, 12, tzinfo=UTC)
        for k in range(storms_per_season):
            temp_c = float(rng.uniform(-15.0, -1.0))
            precip = float(rng.uniform(4.0, 30.0))
            slr = float(np.clip(9.0 - 0.6 * temp_c + rng.normal(0.0, 1.0), 4.0, 24.0))
            rows.append(
                {
                    "date": (start + timedelta(days=2 * k)).isoformat(),
                    "resort_slug": ("alta", "snowbird")[k % 2],
                    "horizon_hours": (24, 48)[k % 2],
                    "temp_c": round(temp_c, 2),
                    "rh_pct": round(float(rng.uniform(75.0, 98.0)), 1),
                    "wind_kph": round(float(rng.uniform(5.0, 50.0)), 1),
                    "precip_mm": round(precip, 2),
                    "observed_slr": round(slr, 2),
                    "observed_snow_cm": round(precip * slr / 10.0, 2),
                    "ecmwf_ifs_precip_mm": round(max(0.0, precip * 0.9 + rng.normal(0, 2)), 2),
                    "noaa_hrrr_precip_mm": round(max(0.0, precip * 0.95 + rng.normal(0, 2)), 2),
                    "noaa_nbm_precip_mm": round(max(0.0, precip * 0.93 + rng.normal(0, 2)), 2),
                    "noaa_gfs_precip_mm": round(max(0.0, precip * 0.85 + rng.normal(0, 3)), 2),
                }
            )
    return rows


def _write_alta_csv(path: Path, rows: list[dict[str, Any]]) -> Path:
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=ALTA_CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(rows)
    return path


def _alta_cells() -> tuple[CodeCell, CodeCell]:
    cells = code_cells(ALTA_NB)
    train = next(c for c in cells if "train_pipeline(" in c.source)
    scorecard = next(c for c in cells if "evaluate_holdout_records(" in c.source and c is not train)
    return train, scorecard


def _run_alta(csv_path: Path | None, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    if csv_path is not None:
        monkeypatch.setenv("CIRQUE_ALTA_COLLINS_CSV", str(csv_path))
    namespace: dict[str, Any] = {"os": os, "Path": Path}
    exec_cell(_alta_cells()[0], namespace)
    return namespace


def test_alta_real_csv_trains_on_seasonal_split_and_labels_the_scorecard_honestly(
    nb_env: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    shipped_before = SHIPPED_WEIGHTS.read_bytes()
    rows = _alta_rows()
    csv_path = _write_alta_csv(nb_env / "alta_collins_2021_2025.csv", rows)
    ns = _run_alta(csv_path, monkeypatch)

    assert ns["IS_SYNTHETIC_RUN"] is False
    split = ns["train_res"].split
    # Strict season boundaries, every fixture row used exactly once, no row in two splits.
    assert all(r.timestamp < REAL_VAL_START for r in split.train)
    assert all(REAL_VAL_START <= r.timestamp < REAL_TEST_START for r in split.val)
    assert all(r.timestamp >= REAL_TEST_START for r in split.test)
    assert (len(split.train), len(split.val), len(split.test)) == (120, 60, 60)
    stamps = [r.timestamp for part in (split.train, split.val, split.test) for r in part]
    assert stamps == sorted(stamps) and len(set(stamps)) == len(rows)

    weights = nb_env / "artifacts" / "model_weights.json"
    assert ns["train_res"].weights_path == weights
    assert not (nb_env / "artifacts" / "model_weights.synthetic.json").exists()
    assert weights.stat().st_size < LIVE_WEIGHTS_BUDGET_BYTES
    exported = json.loads(weights.read_text(encoding="utf-8"))
    assert exported["dataSource"] == f"csv:{csv_path.name}"
    assert exported["randomState"] == ns["SEED"]
    assert exported["trainingRange"]["trainCount"] == 120
    assert exported["trainingRange"]["testStart"] >= REAL_TEST_START.isoformat()
    slr_model, _ = load_weights_artifact(weights)  # the loader forecast.py uses
    assert slr_model.is_trained
    out = capsys.readouterr().out
    assert "SYNTHETIC" not in out and "fallback split" not in out
    assert "test: 60 storms, 2024-11-01 -> 2025-02-27" in out

    exec_cell(_alta_cells()[1], ns)
    scorecard = ns["scorecard"]
    assert scorecard.evaluation_period.startswith("2024-11-01 to 2025-02-27 chronological holdout")
    assert csv_path.name in scorecard.evaluation_period
    assert scorecard.reference_station == "alta, snowbird"
    assert not any("SYNTHETIC" in note for note in scorecard.notes)
    assert SHIPPED_WEIGHTS.read_bytes() == shipped_before


def test_alta_archive_without_holdout_season_reports_the_fallback_split(
    nb_env: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # An archive that stops before the 2024-10-01 holdout boundary (the notebook's own example
    # is a "2000-2024" file) cannot be split by season; train_pipeline quietly uses fractions.
    rows = _alta_rows(seasons=(2020, 2021, 2022, 2023))
    ns = _run_alta(_write_alta_csv(nb_env / "alta_2019_2023.csv", rows), monkeypatch)
    split = ns["train_res"].split
    assert split.test[0].timestamp < REAL_TEST_START
    assert split.train[-1].timestamp < split.val[0].timestamp <= split.val[-1].timestamp
    assert split.val[-1].timestamp < split.test[0].timestamp
    out = capsys.readouterr().out
    assert "NOTE: the archive does not span the 2023-10-01 / 2024-10-01 season boundaries" in out
    assert "60/15/25 chronological fallback split" in out

    exec_cell(_alta_cells()[1], ns)
    period = ns["scorecard"].evaluation_period
    assert period.startswith(f"{split.test[0].timestamp:%Y-%m-%d} to 2023-02-27")
    assert "2023-2025" not in period


def test_alta_synthetic_smoke_scorecard_is_not_labelled_as_snotel_verification(
    nb_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ns = _run_alta(None, monkeypatch)
    assert ns["IS_SYNTHETIC_RUN"] is True
    exec_cell(_alta_cells()[1], ns)
    scorecard = ns["scorecard"]
    assert scorecard.evaluation_period == SYNTHETIC_EVALUATION_PERIOD
    assert scorecard.reference_station == SYNTHETIC_REFERENCE_STATION
    assert SYNTHETIC_NOTE in scorecard.notes
    assert "SNOTEL (" not in scorecard.reference_station


@pytest.mark.parametrize(
    ("column", "value"),
    [
        ("temp_c", -99.9),
        ("observed_slr", -99.9),
        ("precip_mm", -9999.0),
        ("noaa_hrrr_precip_mm", -99.9),
    ],
)
def test_alta_real_csv_with_sentinel_values_is_rejected_before_training(
    column: str, value: float, nb_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = _alta_rows()
    rows[37][column] = value
    csv_path = _write_alta_csv(nb_env / "alta.csv", rows)
    monkeypatch.setattr(
        train_module, "train_pipeline", lambda **kw: pytest.fail("trained on a sentinel row")
    )
    # The cell pre-loads the archive, so the loader's bounds check stops the run before
    # train_pipeline is reached; fixture row 37 is CSV line 39 (header + 1-based).
    with pytest.raises(ValueError, match="sentinel") as excinfo:
        _run_alta(csv_path, monkeypatch)
    assert f"line 39: '{column}'" in str(excinfo.value)
    assert not (nb_env / "artifacts").exists()


def test_alta_real_csv_too_short_is_rejected_before_training(
    nb_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 60 rows clear train_pipeline's own 20-row minimum, so without the notebook's guard this
    # would export "real" weights fitted to a few dozen storms.
    csv_path = _write_alta_csv(nb_env / "alta.csv", _alta_rows(storms_per_season=15))
    with pytest.raises(ValueError, match="need at least 200"):
        _run_alta(csv_path, monkeypatch)
    assert not (nb_env / "artifacts").exists()


def test_alta_real_run_refuses_to_overwrite_existing_weights_without_opt_in(
    nb_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    csv_path = _write_alta_csv(nb_env / "alta.csv", _alta_rows())
    existing = nb_env / "artifacts" / "model_weights.json"
    existing.parent.mkdir()
    existing.write_bytes(SHIPPED_WEIGHTS.read_bytes())
    with pytest.raises(FileExistsError, match="CIRQUE_OVERWRITE_WEIGHTS"):
        _run_alta(csv_path, monkeypatch)
    assert existing.read_bytes() == SHIPPED_WEIGHTS.read_bytes()

    monkeypatch.setenv("CIRQUE_OVERWRITE_WEIGHTS", "1")
    _run_alta(csv_path, monkeypatch)
    assert json.loads(existing.read_text(encoding="utf-8"))["dataSource"] == "csv:alta.csv"


def test_alta_training_cell_passes_its_seed_and_rechecks_the_written_file_size(
    nb_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_pipeline = train_module.train_pipeline
    seen: list[dict[str, Any]] = []
    pad_bytes = 0

    def recording_pipeline(**kwargs: Any) -> Any:
        seen.append(kwargs)
        result = real_pipeline(**kwargs)
        if pad_bytes:  # stands in for a pipeline that writes more than it sized
            artifact = json.loads(result.weights_path.read_text(encoding="utf-8"))
            artifact["padding"] = "x" * pad_bytes
            result.weights_path.write_text(json.dumps(artifact), encoding="utf-8")
        return result

    monkeypatch.setattr(train_module, "train_pipeline", recording_pipeline)
    ns = _run_alta(None, monkeypatch)
    assert seen[0]["random_state"] == ns["SEED"]
    assert ns["train_res"].weights_path.stat().st_size < LIVE_WEIGHTS_BUDGET_BYTES

    pad_bytes = LIVE_WEIGHTS_BUDGET_BYTES
    with pytest.raises(ValueError, match="above the 307200 byte weights budget"):
        _run_alta(None, monkeypatch)


# --------------------------------------------------------------------------------------
# multi_station_joint_quantile_train.ipynb
# --------------------------------------------------------------------------------------

FEATURE_COLUMNS = tuple(f.name for f in dataclasses.fields(JointQuantileFeatures))
STATIONS = ("1308:UT:SNTL", "366:UT:SNTL", "628:UT:SNTL", "766:UT:SNTL", "814:UT:SNTL", "ALTA")


def _corpus_rows(
    seasons: tuple[int, ...] = (2022, 2023, 2024, 2025),
    storms_per_season: int = 14,
    seed: int = 11,
) -> list[dict[str, Any]]:
    """Aligned storm rows: every station reports each storm, so timestamps tie across stations."""
    rng = np.random.default_rng(seed)
    terrain = {
        sid: (float(rng.normal(150, 200)), float(rng.uniform(5, 35)), float(rng.uniform(0, 360)))
        for sid in STATIONS
    }
    rows: list[dict[str, Any]] = []
    for season in seasons:
        start = datetime(season - 1, 11, 15, 12, tzinfo=UTC)
        for k in range(storms_per_season):
            stamp = (start + timedelta(days=9 * k)).isoformat()
            for sid in STATIONS:
                elev_anom, slope, aspect = terrain[sid]
                nwp = np.sort(rng.gamma(2.0, 6.0, size=4))
                temp_c = float(rng.uniform(-16.0, -1.0))
                swe = float(max(0.0, nwp[1] * 1.1 + rng.normal(0.0, 1.5)))
                slr = float(np.clip(9.0 - 0.5 * temp_c + rng.normal(0.0, 1.0), 3.0, 25.0))
                rows.append(
                    {
                        "timestamp": stamp,
                        "season": season,
                        "station_id": sid,
                        "nwp_p10_swe_mm": float(np.quantile(nwp, 0.1)),
                        "nwp_p50_swe_mm": float(np.quantile(nwp, 0.5)),
                        "nwp_p90_swe_mm": float(np.quantile(nwp, 0.9)),
                        "nwp_model_spread_mm": float(np.std(nwp)),
                        "temp_c": temp_c,
                        "temp_700mb_c": temp_c - 4.0,
                        "dgz_fraction": float(rng.uniform(0.0, 1.0)),
                        "ridge_wind_kph": float(rng.uniform(5.0, 70.0)),
                        "windward_alignment": float(rng.uniform(-1.0, 1.0)),
                        "elevation_anomaly_m": elev_anom,
                        "slope_deg": slope,
                        "aspect_deg": aspect,
                        "lake_effect_signal": float(rng.uniform(0.0, 0.5)),
                        "obs_swe_mm": swe,
                        "obs_slr": slr,
                        "obs_snow_cm": swe * slr / 10.0,
                        "raw_hrrr_snow_cm": float(nwp[1] * 1.10),
                        "raw_ecmwf_snow_cm": float(nwp[1] * 1.05),
                        "raw_gfs_snow_cm": float(nwp[1] * 0.95),
                        "raw_nbm_snow_cm": float(nwp[1] * 1.08),
                    }
                )
    return rows


def _run_multi(
    rows: list[dict[str, Any]],
    nb_env: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    through_cell: int,
    corpus_path: Path | None = None,
) -> dict[str, Any]:
    """Run notebook Cells 1..through_cell (as numbered in the notebook) on a real-shaped corpus."""
    for name, module in colab_stub_modules().items():
        monkeypatch.setitem(sys.modules, name, module)
    path = corpus_path or write_fake_parquet(nb_env / "storm_corpus.parquet", rows)
    monkeypatch.setenv("CIRQUE_CORPUS_PARQUET", str(path))
    namespace: dict[str, Any] = {}
    for cell in code_cells(MULTI_NB)[:through_cell]:
        exec_cell(cell, namespace)
    return namespace


def _keys(frame: Any) -> set[tuple[str, Any]]:
    return set(zip(frame["station_id"], frame["timestamp"], strict=True))


def test_multi_station_real_corpus_runs_end_to_end_without_leakage(
    nb_env: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    rows = _corpus_rows()
    ns = _run_multi(rows, nb_env, monkeypatch, through_cell=7)
    out = capsys.readouterr().out

    # Real corpus in, never the synthetic generator.
    assert ns["CORPUS_IS_SYNTHETIC"] is False
    assert len(ns["corpus_df"]) == len(rows) == 336
    assert ns["USE_LIVE_NETWORK"] is False

    # Chronological seasonal splits: disjoint, ordered, >= 72 h apart, nothing dropped.
    train_df, val_df, holdout_df = ns["train_df"], ns["val_df"], ns["holdout_df"]
    assert set(train_df["season"]) == {2022, 2023}
    assert set(val_df["season"]) == {2024}
    assert set(holdout_df["season"]) == {2025}
    assert len(train_df) + len(val_df) + len(holdout_df) == len(rows)
    assert not (_keys(train_df) & _keys(val_df) or _keys(val_df) & _keys(holdout_df))
    gap = timedelta(hours=ns["STORM_GAP_HOURS"])
    assert val_df["timestamp"].min() - train_df["timestamp"].max() >= gap
    assert holdout_df["timestamp"].min() - val_df["timestamp"].max() >= gap

    # The edge model sees training rows only; CatBoost is fitted on train and early-stopped on
    # val. The holdout season reaches neither.
    assert ns["edge_v3"].metadata["nTrainSamples"] == len(train_df) == 168
    cb_swe, cb_slr = FakeCatBoostRegressor.instances
    for model, target in ((cb_swe, "obs_swe_mm"), (cb_slr, "obs_slr")):
        assert model.params["random_seed"] == ns["SEED"]
        np.testing.assert_array_equal(model.fit_y, train_df[target].to_numpy())
        assert model.eval_set is not None
        np.testing.assert_array_equal(model.eval_set[1], val_df[target].to_numpy())
        assert len(model.fit_X) == len(train_df) and len(model.eval_set[0]) == len(val_df)
    assert len(ns["edge_records"]) == len(ns["cb_records"]) == len(holdout_df)
    np.testing.assert_allclose(
        [r["observed_snow_cm"] for r in ns["edge_records"]], holdout_df["obs_snow_cm"].to_numpy()
    )
    assert set(ns["benchmark"]) == {
        "Cirque EdgeModelV3 (LGBM)",
        "Cirque CatBoost MultiQuantile",
        "NOAA HRRR (raw)",
        "ECMWF IFS (raw)",
        "NOAA NBM (raw)",
        "NOAA GFS (raw)",
    }
    for report in ns["benchmark"].values():
        assert all(math.isfinite(v) for v in report.values())

    # Exported weights: shippable name, within budget, accepted by the Python loader and by the
    # structural checks the TypeScript edge reader applies.
    out_path = nb_env / "artifacts" / "edge_model_v3.json"
    assert ns["out_path"] == out_path
    assert not (nb_env / "artifacts" / "edge_model_v3.synthetic.json").exists()
    assert out_path.stat().st_size < ns["EDGE_BUDGET_BYTES"] < LIVE_WEIGHTS_BUDGET_BYTES
    payload = json.loads(out_path.read_text(encoding="utf-8"))
    validate_edge_model_payload(payload)
    for key in EDGE_READER_REQUIRED_KEYS:
        assert key in payload, key
    assert payload["metadata"]["syntheticOnly"] is False
    assert payload["metadata"]["trainingData"] == "real-corpus"
    assert payload["metadata"]["stationCount"] == len(STATIONS)
    assert payload["metadata"]["nTrainSamples"] == len(train_df)
    assert EdgeModelV3.from_json_file(out_path).is_trained
    assert "SYNTHETIC" not in out
    assert "wrangler r2 object put cirque-forecasts/models/edge_model_v3.json" in out
    assert SHUTDOWN_COMMAND in out


def test_multi_station_run_is_reproducible_and_independent_of_file_row_order(
    nb_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = _corpus_rows()
    first = _run_multi(rows, nb_env, monkeypatch, through_cell=5)
    shuffled = list(rows)
    random.Random(3).shuffle(shuffled)
    second = _run_multi(
        shuffled,
        nb_env,
        monkeypatch,
        through_cell=5,
        corpus_path=write_fake_parquet(nb_env / "shuffled.parquet", shuffled),
    )
    # Stations share timestamps, so a timestamp-only sort leaves row order (and the fit) at the
    # mercy of how the Parquet file was written.
    assert list(first["corpus_df"]["station_id"]) == list(second["corpus_df"]["station_id"])
    assert first["edge_v3"].to_dict() == second["edge_v3"].to_dict()


@pytest.mark.parametrize(
    ("column", "value", "message"),
    [
        ("obs_swe_mm", -99.9, "obs_swe_mm: 1 row(s) outside"),
        ("obs_slr", -9999.0, "obs_slr: 1 row(s) outside"),
        ("temp_c", -99.9, "temp_c: 1 row(s) outside"),
        ("nwp_p50_swe_mm", -0.5, "nwp_p50_swe_mm: 1 row(s) outside"),
        ("dgz_fraction", 1.7, "dgz_fraction: 1 row(s) outside"),
        ("raw_hrrr_snow_cm", -99.9, "raw_hrrr_snow_cm: 1 row(s) outside"),
    ],
)
def test_multi_station_corpus_with_sentinels_is_rejected(
    column: str, value: float, message: str, nb_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = _corpus_rows()
    rows[200][column] = value
    with pytest.raises(ValueError, match="sentinel or physically impossible") as excinfo:
        _run_multi(rows, nb_env, monkeypatch, through_cell=3)
    assert message in str(excinfo.value)


def test_multi_station_corpus_loading_fails_loudly_instead_of_degrading(
    nb_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = _corpus_rows()

    with pytest.raises(ValueError, match=r"1 duplicate \(station_id, timestamp\)"):
        _run_multi([*rows, dict(rows[5])], nb_env, monkeypatch, through_cell=3)

    nan_rows = [dict(r) for r in rows]
    nan_rows[9]["obs_slr"] = float("nan")
    with pytest.raises(ValueError, match=r"NaN/inf values in columns: \['obs_slr'\]"):
        _run_multi(nan_rows, nb_env, monkeypatch, through_cell=3)

    without_nbm = [{k: v for k, v in r.items() if k != "raw_nbm_snow_cm"} for r in rows]
    with pytest.raises(ValueError, match=r"missing required corpus columns: \['raw_nbm_snow_cm'\]"):
        _run_multi(without_nbm, nb_env, monkeypatch, through_cell=3)

    monkeypatch.setenv("CIRQUE_MAX_CORPUS_ROWS", "100")
    with pytest.raises(ValueError, match="never silently truncated"):
        _run_multi(rows, nb_env, monkeypatch, through_cell=3)
    monkeypatch.delenv("CIRQUE_MAX_CORPUS_ROWS")

    # A configured corpus that is missing is an error, never a quiet switch to synthetic data.
    with pytest.raises(FileNotFoundError, match="Real storm corpus Parquet not found"):
        _run_multi(
            rows, nb_env, monkeypatch, through_cell=3, corpus_path=nb_env / "missing.parquet"
        )


def test_multi_station_split_cell_rejects_leaky_or_tiny_splits_and_reports_unused_seasons(
    nb_env: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    rows = _corpus_rows()

    # A storm stamped inside the 2023-24 season but labelled as the 2024-25 holdout.
    mislabelled = [dict(r) for r in rows]
    victim = next(r for r in mislabelled if r["season"] == 2024)
    victim["season"] = 2025
    with pytest.raises(ValueError, match="Val/Holdout storm-window leakage"):
        _run_multi(mislabelled, nb_env, monkeypatch, through_cell=4)

    # A holdout season with a handful of rows cannot support the benchmark or the export.
    holdout_rows = [r for r in rows if r["season"] == 2025]
    tiny = [r for r in rows if r["season"] != 2025] + holdout_rows[:5]
    with pytest.raises(ValueError, match=r"holdout \(season == 2025\) split has 5 rows"):
        _run_multi(tiny, nb_env, monkeypatch, through_cell=4)

    no_val = [r for r in rows if r["season"] != 2024]
    with pytest.raises(ValueError, match=r"val \(season == 2024\) split has 0 rows"):
        _run_multi(no_val, nb_env, monkeypatch, through_cell=4)

    capsys.readouterr()
    ns = _run_multi(
        _corpus_rows(seasons=(2022, 2023, 2024, 2025, 2026)),
        nb_env,
        monkeypatch,
        through_cell=4,
    )
    out = capsys.readouterr().out
    assert "WARNING: 84 rows from seasons [2026]" in out and "NOT used" in out
    assert set(ns["holdout_df"]["season"]) == {2025}


def test_multi_station_features_are_bound_by_name_not_position(
    nb_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Same fields as JointQuantileFeatures, declared in reverse: positional construction would
    # put aspect_deg into nwp_p10_swe_mm and so on without any error.
    reordered = dataclasses.make_dataclass(
        "JointQuantileFeatures",
        [(name, float) for name in reversed(FEATURE_COLUMNS)],
        frozen=True,
    )
    monkeypatch.setattr(joint_quantile, "JointQuantileFeatures", reordered)
    rows = _corpus_rows()
    ns = _run_multi(rows, nb_env, monkeypatch, through_cell=5)

    first_train = ns["train_df"].head(1)
    feat = ns["train_feats"][0]
    for name in FEATURE_COLUMNS:
        assert getattr(feat, name) == first_train[name].to_numpy()[0], name
