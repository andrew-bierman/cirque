"""Offline end-to-end pipeline tests driven through the real ``cirque-engine`` entry points.

One module-scoped run builds the dataset the way production does (``fetch-history`` against
stubbed AWDB SNOTEL + Open-Meteo archive HTTP), trains through the CLI, and every test then
works on those on-disk artifacts: export validation, reload, forecast with stubbed live
ingest, backtest / PowderBench export, and the run record. Nothing here mocks engine code;
only the network (``httpx`` transports) and, for one crash test, ``os.replace`` are replaced.

Every test points ``CIRQUE_WEIGHTS_PATH`` at a throw-away copy of the shipped artifact, so no
code path (fixed or regressed) can touch ``apps/engine/artifacts/model_weights.json``.
"""

from __future__ import annotations

import csv
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import numpy as np
import pytest
from typer.testing import CliRunner

import cirque_engine.cli as cli_module
import cirque_engine.forecast as forecast_module
from cirque_engine.cli import app
from cirque_engine.forecast import generate_resort_forecast, load_ml_artifacts
from cirque_engine.ingest import _http as ingest_http
from cirque_engine.ingest.historical import CSV_COLUMNS, WASATCH_STATIONS, HistoricalStation
from cirque_engine.ingest.open_meteo import HOURLY_VARIABLES
from cirque_engine.ml.bias_blend import default_bias_blend_config
from cirque_engine.ml.features import FEATURE_NAMES, extract_feature_matrix
from cirque_engine.ml.slr_model import SlrEnsembleModel
from cirque_engine.ml.tracking import ExperimentRun, save_experiment_run, sha256_file
from cirque_engine.ml.train import (
    REAL_TEST_START,
    REAL_VAL_START,
    SYNTHETIC_DATA_SOURCE,
    load_storm_csv,
    load_weights_artifact,
    train_pipeline,
)
from cirque_engine.resorts import get_resort
from cirque_engine.schemas import AccuracyScorecard, ForecastResponse, Resort

ENGINE_DIR = Path(__file__).resolve().parents[1]
SHIPPED_WEIGHTS = ENGINE_DIR / "artifacts" / "model_weights.json"
MAX_LIVE_WEIGHTS_BYTES = 300 * 1024  # CLAUDE.md section 6: compact live weights
DENVER = ZoneInfo("America/Denver")
NOW = datetime(2026, 1, 10, 6, 10, tzinfo=DENVER)

# Three of the five default stations answer; the other two are absent from the AWDB body
# (a partial upstream response), so they must contribute no rows rather than break the fetch.
SERVED_STATIONS: tuple[HistoricalStation, ...] = WASATCH_STATIONS[:3]
# AWDB "missing" sentinels (-99.9 in depth, -9.99 in SWE) on a storm day of station 0. Read as
# data they give the *next* day a +3.5 m / +0.5 m-of-water "storm" whose SLR passes QC.
SNWD_SENTINEL_DAY = date(2023, 1, 14)
WTEQ_BLANK_DAY = date(2024, 2, 1)  # blank SWE the day before a storm of station 0

Handler = Callable[[httpx.Request], httpx.Response]


# --------------------------------------------------------------------------------------
# Fake upstreams (network only)
# --------------------------------------------------------------------------------------


def _is_storm_day(day: date, station_idx: int) -> bool:
    return day.month in (11, 12, 1, 2, 3, 4) and (day.toordinal() + 2 * station_idx) % 6 == 0


def _storm_temp_c(day: date) -> float:
    return -14.0 + float(day.toordinal() % 13)


def _storm_swe_in(day: date) -> float:
    return 0.3 + 0.1 * float(day.toordinal() % 7)


def _storm_slr(day: date) -> float:
    """Ground-truth SLR: colder storms are fluffier (10:1 at -2 C up to 16:1 at -14 C)."""
    return 9.0 - 0.5 * _storm_temp_c(day)


def _days(begin: date, end: date) -> Iterator[date]:
    for offset in range((end - begin).days + 1):
        yield begin + timedelta(days=offset)


def _awdb_daily_payload(begin: date, end: date) -> list[dict[str, Any]]:
    """AWDB DAILY body in native units (inches, deg F) with sentinels on station 0."""
    stations: list[dict[str, Any]] = []
    for s_idx, station in enumerate(SERVED_STATIONS):
        swe_in, depth_in = 5.0, 30.0
        snwd: list[dict[str, Any]] = []
        wteq: list[dict[str, Any]] = []
        tobs: list[dict[str, Any]] = []
        for day in _days(begin, end):
            if _is_storm_day(day, s_idx) and day > begin:
                swe_in += _storm_swe_in(day)
                depth_in += _storm_swe_in(day) * _storm_slr(day)
            depth_val: Any = round(depth_in, 4)
            swe_val: Any = round(swe_in, 4)
            if s_idx == 0 and day == SNWD_SENTINEL_DAY:
                depth_val, swe_val = -99.9, -9.99
            if s_idx == 0 and day == WTEQ_BLANK_DAY:
                swe_val = ""
            snwd.append({"date": day.isoformat(), "value": depth_val})
            wteq.append({"date": day.isoformat(), "value": swe_val})
            tobs.append({"date": day.isoformat(), "value": _storm_temp_c(day) * 9.0 / 5.0 + 32.0})
        stations.append(
            {
                "stationTriplet": station.station_id,
                "data": [
                    {"stationElement": {"elementCode": "SNWD"}, "values": snwd},
                    {"stationElement": {"elementCode": "WTEQ"}, "values": wteq},
                    {"stationElement": {"elementCode": "TOBS"}, "values": tobs},
                ],
            }
        )
    return stations


def _expected_storms(start_season: int, end_season: int) -> list[tuple[str, date]]:
    """(station_id, day) pairs the builder must emit, derived independently of the engine."""
    begin, end = date(start_season - 1, 11, 1), date(end_season, 4, 30)
    expected: list[tuple[str, date]] = []
    for s_idx, station in enumerate(SERVED_STATIONS):
        for day in _days(begin, end):
            if not _is_storm_day(day, s_idx):
                continue
            prev = day - timedelta(days=1)
            if s_idx == 0 and SNWD_SENTINEL_DAY in (day, prev):
                continue  # depth and SWE unknown on one side of the delta
            if s_idx == 0 and WTEQ_BLANK_DAY in (day, prev):
                continue
            expected.append((station.station_id, day))
    return expected


def _archive_payload(request: httpx.Request) -> dict[str, Any]:
    params = request.url.params
    assert params["timezone"] == "America/Denver" and params["precipitation_unit"] == "mm"
    lat = float(params["latitude"])
    s_idx = next(i for i, s in enumerate(WASATCH_STATIONS) if abs(s.latitude - lat) < 1e-6)
    begin, end = (date.fromisoformat(params[k]) for k in ("start_date", "end_date"))
    days = list(_days(begin, end))
    wet = [s_idx < len(SERVED_STATIONS) and _is_storm_day(d, s_idx) for d in days]
    precip = [
        round(_storm_swe_in(d) * 25.4 * 0.9, 2) if w else 0.0
        for d, w in zip(days, wet, strict=True)
    ]
    return {
        "daily": {
            "time": [d.isoformat() for d in days],
            "temperature_2m_mean": [_storm_temp_c(d) for d in days],
            "relative_humidity_2m_mean": [88.0 if w else 60.0 for w in wet],
            "wind_speed_10m_max": [18.0 + float(d.toordinal() % 9) for d in days],
            "precipitation_sum": precip,
            "snowfall_sum": [
                round(p * _storm_slr(d) / 10.0, 2) for p, d in zip(precip, days, strict=True)
            ],
        }
    }


def _live_open_meteo_payload(model: str, midnight: datetime, n_hours: int = 96) -> dict[str, Any]:
    """Hourly payload from local midnight: 1 mm/h cold snow for the first 60 hours."""
    scale = {
        "ncep_hrrr_conus": 1.15,
        "gfs_seamless": 0.8,
        "ecmwf_aifs025_single": 0.9,
    }.get(model, 1.0)
    wet = [h < 60 for h in range(n_hours)]
    series: dict[str, list[Any]] = {
        "time": [
            (midnight + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(n_hours)
        ],
        "temperature_2m": [-9.0 + 0.05 * h for h in range(n_hours)],
        "relative_humidity_2m": [92.0] * n_hours,
        "apparent_temperature": [-14.0] * n_hours,
        "precipitation": [round(1.0 * scale, 2) if w else 0.0 for w in wet],
        "snowfall": [round(1.2 * scale, 2) if w else 0.0 for w in wet],
        "precipitation_probability": [90.0 if w else 10.0 for w in wet],
        "cloud_cover": [100.0 if w else 30.0 for w in wet],
        "visibility": [800.0 if w else 20000.0 for w in wet],
        "wind_speed_10m": [22.0] * n_hours,
        "wind_gusts_10m": [35.0] * n_hours,
        "wind_direction_10m": [300.0] * n_hours,
        "freezing_level_height": [1500.0] * n_hours,
        "temperature_500hPa": [-29.0] * n_hours,
    }
    assert set(series) == {"time", *HOURLY_VARIABLES}
    return {"elevation": 2600.0, "hourly": series}


class Upstream:
    """Routes every host the engine talks to; records requests so tests can count them."""

    def __init__(self, midnight: datetime | None = None, open_meteo: Handler | None = None):
        local_now = datetime.now(DENVER)
        self.midnight = midnight or local_now.replace(
            hour=0, minute=0, second=0, microsecond=0, tzinfo=None
        )
        self.open_meteo = open_meteo
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        host, params = request.url.host, request.url.params
        if host == "wcc.sc.egov.usda.gov":
            if params.get("duration") == "DAILY":
                body = _awdb_daily_payload(
                    date.fromisoformat(params["beginDate"]), date.fromisoformat(params["endDate"])
                )
                return httpx.Response(200, json=body)
            return httpx.Response(200, json=[])  # live hourly obs: nothing reported
        if host == "archive-api.open-meteo.com":
            return httpx.Response(200, json=_archive_payload(request))
        if host == "api.open-meteo.com":
            if self.open_meteo is not None:
                return self.open_meteo(request)
            return httpx.Response(
                200, json=_live_open_meteo_payload(params["models"], self.midnight)
            )
        if host == "api.weather.gov":
            return httpx.Response(503, text="NWS down")  # non-fatal for the forecast
        return httpx.Response(404, json={"error": f"unexpected host {host}"})


def _install_upstream(mp: pytest.MonkeyPatch, upstream: Upstream) -> Upstream:
    real_async_client = httpx.AsyncClient

    def _factory(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        kwargs["transport"] = httpx.MockTransport(upstream)
        return real_async_client(*args, **kwargs)

    mp.setattr(httpx, "AsyncClient", _factory)
    mp.setattr(ingest_http, "DEFAULT_BACKOFF_S", 0.0)
    return upstream


# --------------------------------------------------------------------------------------
# Fixtures: one real pipeline run per module
# --------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Pipeline:
    root: Path
    csv: Path
    weights: Path
    fetch_summary: dict[str, Any]
    train_summary: dict[str, Any]


def _shipped_copy(directory: Path) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    return Path(shutil.copyfile(SHIPPED_WEIGHTS, directory / "model_weights.json"))


@pytest.fixture(autouse=True)
def _isolated_shipped_weights(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Stand-in for the shipped artifact; the repo's own file is never a write target."""
    shipped = _shipped_copy(tmp_path / "shipped")
    monkeypatch.setenv("CIRQUE_WEIGHTS_PATH", str(shipped))
    return shipped


@pytest.fixture(scope="module")
def pipeline(tmp_path_factory: pytest.TempPathFactory) -> Pipeline:
    root = tmp_path_factory.mktemp("e2e-pipeline")
    csv_path, weights = root / "data" / "storms.csv", root / "model" / "weights.json"
    runner = CliRunner()
    with pytest.MonkeyPatch.context() as mp:
        mp.setenv("CIRQUE_WEIGHTS_PATH", str(_shipped_copy(root / "shipped")))
        _install_upstream(mp, Upstream())
        fetched = runner.invoke(
            app,
            ["fetch-history", "-o", str(csv_path),
             "--start-season", "2023", "--end-season", "2025"],
        )  # fmt: skip
        assert fetched.exit_code == 0, fetched.output
        trained = runner.invoke(app, ["train", "--csv", str(csv_path), "-o", str(weights)])
        assert trained.exit_code == 0, trained.output
    return Pipeline(
        root=root,
        csv=csv_path,
        weights=weights,
        fetch_summary=json.loads(fetched.stdout),
        train_summary=json.loads(trained.stdout),
    )


@pytest.fixture(scope="module")
def synthetic_weights(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Weights trained on the built-in simulated storms, written to an explicit scratch path."""
    out = tmp_path_factory.mktemp("e2e-synthetic") / "synthetic_weights.json"
    with pytest.MonkeyPatch.context() as mp:
        mp.setenv("CIRQUE_WEIGHTS_PATH", str(_shipped_copy(out.parent / "shipped")))
        result = CliRunner().invoke(app, ["train", "-o", str(out)])
    assert result.exit_code == 0, result.output
    assert json.loads(result.stdout)["dataSource"] == SYNTHETIC_DATA_SOURCE
    return out


@pytest.fixture
def alta() -> Resort:
    return get_resort("alta")


@pytest.fixture
def upstream(monkeypatch: pytest.MonkeyPatch) -> Upstream:
    return _install_upstream(monkeypatch, Upstream())


def _load_strict(path: Path) -> dict[str, Any]:
    def _reject(token: str) -> float:
        raise AssertionError(f"non-finite JSON constant {token} in {path}")

    loaded = json.loads(path.read_text(encoding="utf-8"), parse_constant=_reject)
    assert isinstance(loaded, dict)
    return loaded


def _without_timestamp(path: Path) -> dict[str, Any]:
    artifact = _load_strict(path)
    assert artifact.pop("generatedAt").endswith("Z")
    return artifact


def _assert_clean_failure(result: Any, fragment: str, exit_code: int = 1) -> None:
    """A CLI failure is a non-zero exit with a one-line message, never a raw exception."""
    assert result.exit_code == exit_code, result.output
    assert isinstance(result.exception, SystemExit), repr(result.exception)
    assert fragment in result.output, result.output
    assert "Traceback" not in result.output
    assert result.stdout == ""  # nothing that could be parsed as a success payload


def _files_under(directory: Path) -> list[str]:
    return sorted(str(p.relative_to(directory)) for p in directory.rglob("*") if p.is_file())


# --------------------------------------------------------------------------------------
# Stage 1-2: ingest -> dataset -> train -> exported artifact
# --------------------------------------------------------------------------------------


def test_ingest_builds_real_format_dataset_with_units_sentinels_and_partial_stations(
    pipeline: Pipeline,
) -> None:
    expected = _expected_storms(2023, 2025)
    assert pipeline.fetch_summary == {
        "outputPath": str(pipeline.csv),
        "stormRows": len(expected),
        "startSeason": 2023,
        "endSeason": 2025,
    }
    with pipeline.csv.open(encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        assert tuple(reader.fieldnames or ()) == CSV_COLUMNS
        rows = list(reader)
    got = sorted((r["station_id"], r["date"]) for r in rows)
    assert got == sorted((sid, f"{d.isoformat()}T12:00:00Z") for sid, d in expected)
    # The two stations AWDB did not return contribute nothing; sentinel/blank days are gone.
    assert {r["station_id"] for r in rows} == {s.station_id for s in SERVED_STATIONS}
    station0 = SERVED_STATIONS[0].station_id
    lost_storms = (SNWD_SENTINEL_DAY, WTEQ_BLANK_DAY + timedelta(days=1))
    assert all(_is_storm_day(d, 0) for d in lost_storms)  # the fixture really hits storms
    dropped = {f"{d.isoformat()}T12:00:00Z" for d in lost_storms}
    assert not dropped & {r["date"] for r in rows if r["station_id"] == station0}
    all_storms = sum(
        _is_storm_day(d, i)
        for i in range(len(SERVED_STATIONS))
        for d in _days(date(2022, 11, 1), date(2025, 4, 30))
    )
    assert len(expected) == all_storms - len(lost_storms)

    # Unit conversion on every row: inches -> cm / mm, deg F -> deg C, SLR = cm * 10 / mm.
    for row in rows:
        day = date.fromisoformat(row["date"][:10])
        swe_in = _storm_swe_in(day)
        assert float(row["observed_precip_mm"]) == pytest.approx(swe_in * 25.4, abs=0.011)
        assert float(row["observed_snow_cm"]) == pytest.approx(
            swe_in * _storm_slr(day) * 2.54, abs=0.011
        )
        assert float(row["observed_slr"]) == pytest.approx(_storm_slr(day), abs=0.02)
        assert float(row["temp_c"]) == pytest.approx(_storm_temp_c(day), abs=0.011)
        assert int(row["season"]) == (day.year + 1 if day.month >= 11 else day.year)
        assert all(math.isfinite(float(row[c])) for c in CSV_COLUMNS[4:])
    # The loader the trainer uses accepts the file as written.
    assert len(load_storm_csv(pipeline.csv)) == len(expected)


def _skeleton(node: Any) -> Any:
    """Type skeleton of a JSON value; list elements must all share one skeleton."""
    if isinstance(node, dict):
        return {key: _skeleton(val) for key, val in sorted(node.items())}
    if isinstance(node, list):
        shapes = {json.dumps(_skeleton(val), sort_keys=True) for val in node}
        assert len(shapes) <= 1, f"heterogeneous list: {sorted(shapes)[:2]}"
        return [json.loads(shapes.pop())] if shapes else []
    if isinstance(node, bool):
        return "bool"
    if isinstance(node, (int, float)):
        return "number"
    return type(node).__name__


def test_cli_train_exports_valid_compact_non_synthetic_artifact(pipeline: Pipeline) -> None:
    summary, artifact = pipeline.train_summary, _load_strict(pipeline.weights)
    rows = pipeline.fetch_summary["stormRows"]

    # Provenance: real CSV input, never the synthetic benchmark; hashes tie data to weights.
    assert artifact["dataSource"] == "csv:storms.csv" != SYNTHETIC_DATA_SOURCE
    assert summary["dataSource"] == artifact["dataSource"]
    assert summary["weightsPath"] == str(pipeline.weights)
    assert summary["datasetSha256"] == sha256_file(pipeline.csv)
    assert summary["weightsSha256"] == sha256_file(pipeline.weights)
    assert artifact["schemaVersion"] == 1 and artifact["randomState"] == 42
    assert datetime.fromisoformat(artifact["generatedAt"].replace("Z", "+00:00")).tzinfo

    # Compact, strict JSON, and nothing else left in the output directory (no temp files).
    assert 1024 < pipeline.weights.stat().st_size < MAX_LIVE_WEIGHTS_BYTES
    assert _files_under(pipeline.weights.parent) == ["weights.json"]

    # Split bookkeeping agrees between the stdout summary, the artifact and the dataset.
    rng = artifact["trainingRange"]
    counts = (summary["trainSamples"], summary["valSamples"], summary["testSamples"])
    assert counts == (rng["trainCount"], rng["valCount"], rng["testCount"])
    assert sum(counts) == rows and min(counts) >= 20
    assert rng["trainEnd"] < REAL_VAL_START.isoformat() <= rng["valStart"]
    assert rng["valEnd"] < REAL_TEST_START.isoformat() <= rng["testStart"]
    for key in ("valSlrMae", "testSlrMae", "testSnowMaeCm", "testSnowRmseCm", "testSnowBiasCm"):
        assert isinstance(summary[key], float) and math.isfinite(summary[key])
    assert summary["testSnowRmseCm"] >= summary["testSnowMaeCm"] >= 0.0
    # The fixture's SLR is a clean function of temperature, so a trained model must beat a
    # constant guess by a wide margin; a pipeline that silently trained on nothing would not.
    assert summary["testSlrMae"] < 1.0

    # Both loaders (trainer-side strict, forecast-side) accept exactly what was written.
    slr_model, bias_cfg = load_weights_artifact(pipeline.weights)
    fc_model, fc_cfg = load_ml_artifacts(pipeline.weights)
    assert slr_model.is_trained and fc_model.to_dict() == slr_model.to_dict()
    assert fc_cfg.to_dict() == bias_cfg.to_dict() == artifact["biasBlend"]

    # Reader contract: same keys / shapes as the committed artifact that consumers load.
    shipped = _load_strict(SHIPPED_WEIGHTS)
    assert set(shipped) <= set(artifact)
    assert set(artifact) - set(shipped) <= {"dataSource", "randomState"}
    assert _skeleton(artifact["trainingRange"]) == _skeleton(shipped["trainingRange"])
    assert _skeleton(artifact["slrModel"]) == _skeleton(shipped["slrModel"])
    assert artifact["slrModel"]["features"] == shipped["slrModel"]["features"]
    assert artifact["slrModel"]["features"] == list(FEATURE_NAMES)
    assert artifact["slrModel"]["version"] == shipped["slrModel"]["version"]
    node = artifact["slrModel"]["rfTrees"][0][0]
    assert set(node) == {"f", "t", "l", "r", "v"}
    new_blend, old_blend = artifact["biasBlend"], shipped["biasBlend"]
    assert set(new_blend) == set(old_blend)
    assert _skeleton(new_blend["snowCalibration"]) == _skeleton(old_blend["snowCalibration"])
    assert set(new_blend["horizonWeights"]) <= {"short", "mid", "extended"}
    param_shape = _skeleton(next(iter(old_blend["models"].values())))
    assert all(_skeleton(p) == param_shape for p in new_blend["models"].values())
    for bucket in new_blend["horizonWeights"].values():
        assert sum(bucket.values()) == pytest.approx(1.0, abs=1e-3)
        assert set(bucket) <= set(new_blend["models"])


def _entry_point() -> list[str]:
    script = Path(sys.executable).parent / "cirque-engine"
    return [str(script)] if script.exists() else [sys.executable, "-m", "cirque_engine.cli"]


def _run_entry_point(args: list[str], shipped: Path) -> subprocess.CompletedProcess[str]:
    env = {
        **os.environ,
        "CIRQUE_WEIGHTS_PATH": str(shipped),
        "PYTHONHASHSEED": "1234",
        "OMP_NUM_THREADS": "2",
    }
    return subprocess.run(  # noqa: S603 - fixed argv, our own entry point
        [*_entry_point(), *args], capture_output=True, text=True, env=env, timeout=120, check=False
    )


def test_second_full_run_in_a_fresh_process_reproduces_the_artifact(
    pipeline: Pipeline, tmp_path: Path, _isolated_shipped_weights: Path
) -> None:
    out = tmp_path / "rerun" / "weights.json"
    proc = _run_entry_point(
        ["train", "--csv", str(pipeline.csv), "-o", str(out)], _isolated_shipped_weights
    )
    assert proc.returncode == 0, proc.stderr
    assert "Traceback" not in proc.stderr
    # Different process, different hash seed: identical weights apart from the wall clock.
    assert _without_timestamp(out) == _without_timestamp(pipeline.weights)
    rerun = json.loads(proc.stdout)
    first = pipeline.train_summary
    volatile = {"weightsPath", "weightsSha256"}  # path differs; hash covers generatedAt
    assert {k: v for k, v in rerun.items() if k not in volatile} == {
        k: v for k, v in first.items() if k not in volatile
    }
    assert rerun["weightsSha256"] == sha256_file(out)


def test_entry_point_failure_exits_non_zero_without_traceback(
    pipeline: Pipeline, tmp_path: Path, _isolated_shipped_weights: Path
) -> None:
    few = tmp_path / "few.csv"
    few.write_text(
        "".join(pipeline.csv.read_text(encoding="utf-8").splitlines(keepends=True)[:13]),
        encoding="utf-8",
    )
    out = tmp_path / "out" / "weights.json"
    proc = _run_entry_point(["train", "--csv", str(few), "-o", str(out)], _isolated_shipped_weights)
    assert proc.returncode == 1
    assert proc.stdout == ""
    assert "Need at least 20 storm records" in proc.stderr
    assert "Traceback" not in proc.stderr
    assert not out.exists()


# --------------------------------------------------------------------------------------
# Stage 3: reload + forecast with the exported file
# --------------------------------------------------------------------------------------


async def test_forecast_with_exported_file_equals_in_memory_models(
    pipeline: Pipeline, alta: Resort, monkeypatch: pytest.MonkeyPatch
) -> None:
    midnight = NOW.replace(hour=0, minute=0, tzinfo=None)
    _install_upstream(monkeypatch, Upstream(midnight=midnight))

    in_memory = train_pipeline(data_csv=pipeline.csv, weights_out=None)
    from_file_model, from_file_cfg = load_ml_artifacts(pipeline.weights)
    assert from_file_cfg.to_dict() == in_memory.bias_config.to_dict()
    features = [r.features for r in in_memory.split.test]
    np.testing.assert_array_equal(
        from_file_model.predict_batch(features), in_memory.slr_model.predict_batch(features)
    )
    np.testing.assert_array_equal(
        from_file_model.predict_raw_ml(extract_feature_matrix(features)),
        in_memory.slr_model.predict_raw_ml(extract_feature_matrix(features)),
    )

    from_file = await generate_resort_forecast(alta, weights_path=pipeline.weights, now=NOW)
    assert from_file.provenance.cache_status == "live"
    assert from_file.provenance.data_sources == ["Open-Meteo"]  # SNOTEL empty, NWS 503
    assert from_file.bands.mid.hourly[0].time == "2026-01-10T06:00"
    assert from_file.bands.mid.snow_24h.p50_cm > 5.0

    real_loader = forecast_module.load_ml_artifacts
    monkeypatch.setattr(
        forecast_module,
        "load_ml_artifacts",
        lambda _path=None: (in_memory.slr_model, in_memory.bias_config),
    )
    from_memory = await generate_resort_forecast(alta, now=NOW)
    assert from_memory.bands == from_file.bands
    assert from_memory.models == from_file.models and from_memory.briefing == from_file.briefing

    # The weights actually drive the output: physics priors give a different forecast.
    monkeypatch.setattr(
        forecast_module,
        "load_ml_artifacts",
        lambda _path=None: (SlrEnsembleModel(), default_bias_blend_config()),
    )
    priors = await generate_resort_forecast(alta, now=NOW)
    monkeypatch.setattr(forecast_module, "load_ml_artifacts", real_loader)
    assert priors.bands.mid.snow_24h != from_file.bands.mid.snow_24h
    assert [h.slr for h in priors.bands.mid.hourly[:24]] != [
        h.slr for h in from_file.bands.mid.hourly[:24]
    ]
    assert [m.weight for m in priors.models] != [m.weight for m in from_file.models]


@pytest.mark.parametrize("variable", ["precipitation", "temperature_2m"])
async def test_model_with_null_hours_sits_them_out_instead_of_forecasting_dry_or_zero_c(
    pipeline: Pipeline, alta: Resort, monkeypatch: pytest.MonkeyPatch, variable: str
) -> None:
    """A partial Open-Meteo response (nulls from payload hour 30 on) for one model."""
    midnight = NOW.replace(hour=0, minute=0, tzinfo=None)
    null_from = 30  # payload hour; forecast hour 0 is payload hour 6 at 06:10 local

    def _gfs(mode: str) -> Handler:
        def _handler(request: httpx.Request) -> httpx.Response:
            model = request.url.params["models"]
            payload = _live_open_meteo_payload(model, midnight)
            if model == "gfs_seamless" and mode == "down":
                return httpx.Response(503, text="unavailable")
            if model == "gfs_seamless" and mode in ("null_tail", "null_all"):
                start = null_from if mode == "null_tail" else 0
                series = payload["hourly"][variable]
                series[start:] = [None] * (len(series) - start)
            return httpx.Response(200, json=payload)

        return _handler

    async def _forecast(mode: str) -> ForecastResponse:
        with monkeypatch.context() as mp:
            _install_upstream(mp, Upstream(midnight=midnight, open_meteo=_gfs(mode)))
            return await generate_resort_forecast(alta, weights_path=pipeline.weights, now=NOW)

    healthy, down = await _forecast("healthy"), await _forecast("down")
    tail, everything = await _forecast("null_tail"), await _forecast("null_all")
    assert "noaa_gfs" in healthy.provenance.models_used
    assert "noaa_gfs" not in down.provenance.models_used
    # GFS runs drier than the consensus here, so dropping it must change the wet hours.
    assert healthy.bands.mid.hourly[0] != down.bands.mid.hourly[0]

    # No usable hours at all: the model is out, exactly as if the request had failed.
    assert everything.provenance.models_used == down.provenance.models_used
    assert everything.bands == down.bands

    # Null tail: full member of the blend while it has data, absent afterwards.
    assert tail.provenance.cache_status == "live"
    assert "noaa_gfs" in tail.provenance.models_used
    split_at = null_from - 6
    for band in ("base", "mid", "summit"):
        got = getattr(tail.bands, band).hourly
        assert got[:split_at] == getattr(healthy.bands, band).hourly[:split_at]
        assert got[split_at:] == getattr(down.bands, band).hourly[split_at:]
        assert len(got) == len(getattr(healthy.bands, band).hourly)


# --------------------------------------------------------------------------------------
# Stage 4-5: CLI forecast, backtest, PowderBench export, run record
# --------------------------------------------------------------------------------------


def test_cli_forecast_evaluate_powderbench_and_run_record(
    pipeline: Pipeline,
    upstream: Upstream,
    alta: Resort,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    runner = CliRunner()
    weights_before = pipeline.weights.read_bytes()

    fc_path = tmp_path / "out" / "alta.json"
    made = runner.invoke(
        app, ["forecast", "alta", "--weights", str(pipeline.weights), "-o", str(fc_path)]
    )
    assert made.exit_code == 0, made.output
    assert made.stderr == ""  # live ingest worked: no fallback warning
    fc = ForecastResponse.model_validate(_load_strict(fc_path))
    assert fc.provenance.cache_status == "live"
    assert fc.provenance.ml_model_version == _load_strict(pipeline.weights)["slrModel"]["version"]
    assert _files_under(fc_path.parent) == ["alta.json"]
    mid = fc.bands.mid
    assert len(mid.hourly) >= 72 and mid.snow_24h.p50_cm > 5.0
    assert 0.0 <= mid.snow_24h.p10_cm <= mid.snow_24h.p50_cm <= mid.snow_24h.p90_cm
    assert mid.snow_24h.p50_cm <= mid.snow_48h.p50_cm <= mid.snow_7d.p50_cm
    # Hour 0 is the current local hour, not the midnight Open-Meteo starts the payload at.
    first = datetime.fromisoformat(mid.hourly[0].time).replace(tzinfo=DENVER)
    assert abs(first - datetime.now(DENVER)) <= timedelta(hours=1, minutes=1)

    # Backtest on the same dataset: the scorecard's Cirque row is the trainer's test metrics.
    card_path = tmp_path / "out" / "scorecard.json"
    scored = runner.invoke(app, ["evaluate", "--csv", str(pipeline.csv), "-o", str(card_path)])
    assert scored.exit_code == 0, scored.output
    card = AccuracyScorecard.model_validate(_load_strict(card_path))
    summary = pipeline.train_summary
    by_id = {m.model_id: m for m in card.models}
    assert set(by_id) == {"cirque_ml_v1", "ecmwf_ifs", "noaa_hrrr", "noaa_nbm", "noaa_gfs"}
    assert {m.sample_count for m in card.models} == {summary["testSamples"]}
    cirque = by_id["cirque_ml_v1"]
    assert (cirque.mae_cm, cirque.rmse_cm, cirque.bias_cm) == (
        summary["testSnowMaeCm"],
        summary["testSnowRmseCm"],
        summary["testSnowBiasCm"],
    )
    assert cirque.skill_score_vs_raw > 0.0  # beats raw NWP on its own paired records
    assert "Real SNOTEL" in card.evaluation_period
    assert not any("SYNTHETIC" in note for note in card.notes)
    assert sorted(h.horizon_hours for h in card.horizons) == [24, 48, 72, 120]
    assert pipeline.weights.read_bytes() == weights_before  # evaluate never rewrites weights

    # PowderBench submission from the live (stubbed) forecast with the trained weights.
    monkeypatch.setattr(cli_module, "list_resorts", lambda *a, **k: [alta])
    sub_path = tmp_path / "out" / "submission.jsonl"
    exported = runner.invoke(
        app, ["export-powderbench", "--weights", str(pipeline.weights), "-o", str(sub_path)]
    )
    assert exported.exit_code == 0, exported.output
    sub_rows = [json.loads(line) for line in sub_path.read_text(encoding="utf-8").splitlines()]
    assert [r["horizon_hours"] for r in sub_rows] == [24 * (i + 1) for i in range(len(sub_rows))]
    assert 3 <= len(sub_rows) <= 7 and {r["resort_slug"] for r in sub_rows} == {"alta"}
    assert all(r["ml_model_version"] == fc.provenance.ml_model_version for r in sub_rows)
    assert all(0.0 <= r["snow_p10_cm"] <= r["snow_p50_cm"] <= r["snow_p90_cm"] for r in sub_rows)
    assert sum(r["snow_p50_cm"] for r in sub_rows) == pytest.approx(mid.snow_7d.p50_cm, abs=1.0)

    # Run record: links dataset hash -> weights hash -> metrics; append-only.
    run = ExperimentRun(
        run_id="e2e-smoke-run",
        created_at_utc=_load_strict(pipeline.weights)["generatedAt"],
        git_sha="0" * 40,
        hardware="cpu",
        dataset_id="e2e-wasatch-storms",
        dataset_sha256=summary["datasetSha256"],
        split={k: summary[k] for k in ("trainSamples", "valSamples", "testSamples")},
        hyperparameters={"randomState": 42},
        models={"Cirque Consensus ML v2": {"mae_cm": cirque.mae_cm, "rmse_cm": cirque.rmse_cm}},
        artifact_r2_key="models/model_weights.json",
        artifact_size_bytes=pipeline.weights.stat().st_size,
        artifact_sha256=summary["weightsSha256"],
    )
    record_path = save_experiment_run(run, tmp_path / "runs")
    record = _load_strict(record_path)
    assert record["dataset_sha256"] == hashlib.sha256(pipeline.csv.read_bytes()).hexdigest()
    assert record["artifact_sha256"] == hashlib.sha256(weights_before).hexdigest()
    assert record["models"]["Cirque Consensus ML v2"]["mae_cm"] == summary["testSnowMaeCm"]
    assert save_experiment_run(run, tmp_path / "runs") == record_path  # identical: no-op
    changed = ExperimentRun(**{**run.to_dict(), "artifact_sha256": "f" * 64})
    with pytest.raises(FileExistsError):
        save_experiment_run(changed, tmp_path / "runs")
    assert _load_strict(record_path) == record


def test_cli_publish_posts_only_real_weight_live_forecasts(
    pipeline: Pipeline,
    synthetic_weights: Path,
    upstream: Upstream,
    alta: Resort,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    posted: list[httpx.Request] = []
    real_client = httpx.Client

    def _capture(request: httpx.Request) -> httpx.Response:
        posted.append(request)
        return httpx.Response(200, json={"ok": True})

    def _client(*args: Any, **kwargs: Any) -> httpx.Client:
        kwargs["transport"] = httpx.MockTransport(_capture)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "Client", _client)
    monkeypatch.setattr(cli_module, "list_resorts", lambda *a, **k: [alta])
    runner = CliRunner()
    endpoint = "https://ingest.example.test/"

    # Synthetic-benchmark weights are refused before any forecast is built or pushed.
    synth_dir = tmp_path / "synthetic-publish"
    refused = runner.invoke(
        app,
        ["publish", "--resort", "alta", "--out-dir", str(synth_dir),
         "--weights", str(synthetic_weights), "--endpoint", endpoint],
    )  # fmt: skip
    _assert_clean_failure(refused, "synthetic-benchmark weights")
    assert str(synthetic_weights) in refused.output
    assert posted == [] and upstream.requests == []
    assert not synth_dir.exists() or _files_under(synth_dir) == []

    submission = tmp_path / "synthetic.jsonl"
    refused_export = runner.invoke(
        app, ["export-powderbench", "--weights", str(synthetic_weights), "-o", str(submission)]
    )
    _assert_clean_failure(refused_export, "synthetic-benchmark weights")
    assert not submission.exists() and upstream.requests == []

    # Local, unpublished use of synthetic weights stays possible (and labelled by the file).
    local = runner.invoke(
        app, ["forecast", "alta", "--offline", "--weights", str(synthetic_weights)]
    )
    assert local.exit_code == 0, local.output

    # Real-data weights + live ingest: forecasts are written, then POSTed byte-for-byte.
    out_dir = tmp_path / "publish"
    pushed = runner.invoke(
        app,
        ["publish", "--resort", "alta", "--out-dir", str(out_dir),
         "--weights", str(pipeline.weights), "--endpoint", endpoint],
    )  # fmt: skip
    assert pushed.exit_code == 0, pushed.output
    assert _files_under(out_dir) == ["accuracy-scorecard.json", "forecast-alta.json"]
    assert [str(r.url) for r in posted] == ["https://ingest.example.test/forecasts/alta"]
    sent = ForecastResponse.model_validate_json(posted[0].content)
    assert sent == ForecastResponse.model_validate(_load_strict(out_dir / "forecast-alta.json"))
    assert sent.provenance.cache_status == "live"
    # The bundled scorecard comes from the simulated backtest and says so.
    card = AccuracyScorecard.model_validate(_load_strict(out_dir / "accuracy-scorecard.json"))
    assert any(note.startswith("SYNTHETIC DATA") for note in card.notes)


# --------------------------------------------------------------------------------------
# Failure paths: training inputs
# --------------------------------------------------------------------------------------


def _rewrite_csv(src: Path, dst: Path, edit: Callable[[list[dict[str, str]]], Any]) -> Path:
    with src.open(encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        fieldnames = list(reader.fieldnames or [])
        rows = list(reader)
    edited = edit(rows)
    if isinstance(edited, list):
        fieldnames = edited
    with dst.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    return dst


def _set_column(column: str, value: str) -> Callable[[list[dict[str, str]]], None]:
    def _edit(rows: list[dict[str, str]]) -> None:
        for row in rows:
            row[column] = value

    return _edit


def _drop_column(column: str) -> Callable[[list[dict[str, str]]], list[str]]:
    return lambda rows: [c for c in CSV_COLUMNS if c != column]


def _same_timestamp(rows: list[dict[str, str]]) -> None:
    for row in rows:
        row["date"] = "2024-01-05T12:00:00Z"


BAD_INPUTS: dict[str, tuple[Callable[[list[dict[str, str]]], Any], str]] = {
    "too_few_rows": (lambda rows: rows.__delitem__(slice(12, None)), "Need at least 20 storm"),
    "header_only": (lambda rows: rows.clear(), "contains no data rows"),
    "all_nan_feature": (_set_column("temp_c", "nan"), "'temp_c' must be finite"),
    "all_nan_target": (_set_column("observed_slr", "NaN"), "'observed_slr' must be finite"),
    "all_blank_target": (_set_column("observed_slr", ""), "missing value for 'observed_slr'"),
    "infinite_precip": (_set_column("precip_mm", "inf"), "'precip_mm' must be finite"),
    "text_in_numeric_column": (_set_column("wind_kph", "calm"), "'wind_kph' is not a number"),
    "missing_required_column": (_drop_column("observed_slr"), "missing required column"),
    "bad_dates": (_set_column("date", "last tuesday"), "'date' is not an ISO timestamp"),
    "one_distinct_timestamp": (_same_timestamp, "empty partition"),
}


@pytest.mark.parametrize("case", sorted(BAD_INPUTS))
@pytest.mark.parametrize("command", ["train", "evaluate"])
def test_cli_rejects_unusable_training_input_cleanly(
    pipeline: Pipeline, tmp_path: Path, case: str, command: str
) -> None:
    edit, message = BAD_INPUTS[case]
    bad_csv = _rewrite_csv(pipeline.csv, tmp_path / f"{case}.csv", edit)
    out_dir = tmp_path / "out"
    weights, card = out_dir / "weights.json", out_dir / "scorecard.json"
    args = (
        ["train", "--csv", str(bad_csv), "-o", str(weights)]
        if command == "train"
        else ["evaluate", "--csv", str(bad_csv), "--weights-out", str(weights), "-o", str(card)]
    )
    result = CliRunner().invoke(app, args)
    _assert_clean_failure(result, message)
    assert bad_csv.name in result.output or case in ("too_few_rows", "one_distinct_timestamp")
    # No artifact, no scorecard, no temp file: a failed run leaves nothing to pick up.
    assert not out_dir.exists() or _files_under(out_dir) == []


def test_cli_train_missing_input_is_a_usage_error_not_a_synthetic_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner = CliRunner()
    out = tmp_path / "weights.json"
    missing = runner.invoke(app, ["train", "--csv", str(tmp_path / "nope.csv"), "-o", str(out)])
    _assert_clean_failure(missing, "CSV file not found", exit_code=2)
    assert not out.exists()

    monkeypatch.setenv("CIRQUE_REAL_CSV_PATH", str(tmp_path / "cache" / "absent.csv"))
    for command in ("train", "evaluate"):
        no_cache = runner.invoke(app, [command, "--real", "--weights-out", str(out)])
        _assert_clean_failure(no_cache, "Real historical CSV not found", exit_code=2)
        assert "fetch-history" in no_cache.output
    assert not out.exists()

    # A directory where the CSV should be is the same class of mistake.
    is_dir = runner.invoke(app, ["train", "--csv", str(tmp_path), "-o", str(out)])
    assert is_dir.exit_code != 0 and isinstance(is_dir.exception, SystemExit)
    assert "Traceback" not in is_dir.output and not out.exists()


# --------------------------------------------------------------------------------------
# Failure paths: output location, interrupted writes, shipped-weights guard
# --------------------------------------------------------------------------------------


@pytest.mark.skipif(os.geteuid() == 0, reason="root ignores directory permissions")
def test_cli_unwritable_output_fails_before_training_and_leaves_nothing(
    pipeline: Pipeline, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    locked = tmp_path / "locked"
    locked.mkdir()
    locked.chmod(0o555)
    runner = CliRunner()

    def _no_training(*args: Any, **kwargs: Any) -> Any:
        raise AssertionError("output location must be checked before any training work")

    try:
        with monkeypatch.context() as mp:
            mp.setattr(cli_module, "train_pipeline", _no_training)
            mp.setattr(cli_module, "run_chronological_backtest", _no_training)
            for target in (locked / "weights.json", locked / "nested" / "weights.json"):
                result = runner.invoke(
                    app, ["train", "--csv", str(pipeline.csv), "-o", str(target)]
                )
                _assert_clean_failure(result, "Cannot write")
                assert str(target) in result.output
            # An existing directory can never be replaced by the weights file.
            as_dir = runner.invoke(app, ["train", "--csv", str(pipeline.csv), "-o", str(tmp_path)])
            _assert_clean_failure(as_dir, "Cannot write")
            scored = runner.invoke(
                app, ["evaluate", "--csv", str(pipeline.csv), "-o", str(locked / "card.json")]
            )
            _assert_clean_failure(scored, "Cannot write")

        forecast = runner.invoke(
            app, ["forecast", "alta", "--offline", "-o", str(locked / "alta.json")]
        )
        _assert_clean_failure(forecast, "Cannot write")
        published = runner.invoke(
            app, ["publish", "--offline", "--resort", "alta", "--out-dir", str(locked / "pub")]
        )
        _assert_clean_failure(published, "Cannot write")
        assert _files_under(locked) == []
    finally:
        locked.chmod(0o755)


def test_interrupted_weights_write_keeps_previous_file_and_no_partial(
    pipeline: Pipeline, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    out_dir = tmp_path / "model"
    out_dir.mkdir()
    target = out_dir / "weights.json"
    previous = pipeline.weights.read_bytes()
    target.write_bytes(previous)
    real_replace = os.replace
    seen: list[Path] = []

    def _crash_on_weights(src: Any, dst: Any, **kwargs: Any) -> None:
        if Path(dst) == target:
            # The full payload has been written to the sibling temp file at this point.
            seen.append(Path(src))
            assert Path(src).parent == out_dir and Path(src).stat().st_size > 1024
            raise OSError(28, "No space left on device")
        real_replace(src, dst, **kwargs)

    monkeypatch.setattr(os, "replace", _crash_on_weights)
    result = CliRunner().invoke(app, ["train", "--csv", str(pipeline.csv), "-o", str(target)])
    _assert_clean_failure(result, "No space left on device")
    assert len(seen) == 1
    assert target.read_bytes() == previous  # still the old, loadable artifact
    assert _files_under(out_dir) == ["weights.json"]  # the temp file was removed
    assert load_weights_artifact(target)[0].is_trained


def test_cli_never_replaces_shipped_weights_without_explicit_overwrite(
    pipeline: Pipeline, tmp_path: Path, _isolated_shipped_weights: Path
) -> None:
    shipped = _isolated_shipped_weights
    shipped_bytes = shipped.read_bytes()
    runner = CliRunner()
    # The guard covers the in-repo artifact as well as a CIRQUE_WEIGHTS_PATH deployment copy.
    protected = {p.resolve() for p in cli_module.protected_weights_paths()}
    assert {SHIPPED_WEIGHTS.resolve(), shipped.resolve()} <= protected

    # Real data, default destination: refused until --overwrite is passed.
    implicit = runner.invoke(app, ["train", "--csv", str(pipeline.csv)])
    _assert_clean_failure(implicit, "Refusing to overwrite the shipped model weights")
    assert "--overwrite" in implicit.output and str(shipped) in implicit.output
    explicit = runner.invoke(app, ["train", "--csv", str(pipeline.csv), "-o", str(shipped)])
    _assert_clean_failure(explicit, "Refusing to overwrite the shipped model weights")
    via_symlink = tmp_path / "alias.json"
    via_symlink.symlink_to(shipped)
    aliased = runner.invoke(app, ["train", "--csv", str(pipeline.csv), "-o", str(via_symlink)])
    _assert_clean_failure(aliased, "Refusing to overwrite the shipped model weights")
    backtest = runner.invoke(
        app, ["evaluate", "--csv", str(pipeline.csv), "--weights-out", str(shipped)]
    )
    _assert_clean_failure(backtest, "shipped model weights")
    assert shipped.read_bytes() == shipped_bytes

    # Synthetic (no CSV) training can never land on the shipped path, even with --overwrite.
    for args in (["train"], ["train", "--overwrite"], ["train", "-o", str(shipped), "--overwrite"],
                 ["evaluate", "--weights-out", str(shipped)]):  # fmt: skip
        synthetic = runner.invoke(app, args)
        _assert_clean_failure(synthetic, "synthetic")
        assert "--csv" in synthetic.output
    assert shipped.read_bytes() == shipped_bytes
    assert _files_under(shipped.parent) == ["model_weights.json"]

    # The deliberate path still works, and the result is the real-data artifact.
    replaced = runner.invoke(app, ["train", "--csv", str(pipeline.csv), "--overwrite"])
    assert replaced.exit_code == 0, replaced.output
    assert json.loads(replaced.stdout)["weightsPath"] == str(shipped)
    assert _without_timestamp(shipped) == _without_timestamp(pipeline.weights)
    assert _files_under(shipped.parent) == ["model_weights.json"]


def test_synthetic_training_is_labelled_synthetic_end_to_end(synthetic_weights: Path) -> None:
    artifact = _load_strict(synthetic_weights)
    assert artifact["dataSource"] == SYNTHETIC_DATA_SOURCE
    assert forecast_module.weights_data_source(synthetic_weights) == SYNTHETIC_DATA_SOURCE
    assert load_weights_artifact(synthetic_weights)[0].is_trained  # usable, just not shippable


# --------------------------------------------------------------------------------------
# Failure paths: weights artifacts handed to the forecast commands
# --------------------------------------------------------------------------------------


def _mutated(artifact: dict[str, Any], mutate: Callable[[dict[str, Any]], None]) -> str:
    clone = json.loads(json.dumps(artifact))
    mutate(clone)
    return json.dumps(clone)


def _swap_features(artifact: dict[str, Any]) -> None:
    names = artifact["slrModel"]["features"]
    names[0], names[1] = names[1], names[0]


def _bad_weights_cases(good_text: str) -> dict[str, tuple[str, str]]:
    artifact = json.loads(good_text)
    return {
        "truncated_half": (good_text[: len(good_text) // 2], "not readable JSON"),
        "truncated_last_byte": (good_text.rstrip()[:-1], "not readable JSON"),
        "empty_file": ("", "not readable JSON"),
        "reordered_features": (_mutated(artifact, _swap_features), "feature order"),
        "fewer_features": (
            _mutated(artifact, lambda a: a["slrModel"]["features"].pop()),
            f"must contain {len(FEATURE_NAMES)} feature names",
        ),
        "renamed_feature": (
            _mutated(artifact, lambda a: a["slrModel"]["features"].__setitem__(3, "swe_mm")),
            "feature order",
        ),
        "feature_index_out_of_range": (
            _mutated(artifact, lambda a: a["slrModel"]["rfTrees"][0][0].__setitem__("f", 99)),
            "is invalid",
        ),
        "half_an_ensemble": (
            _mutated(artifact, lambda a: a["slrModel"].__setitem__("lgbmTrees", [])),
            "incomplete",
        ),
        "edge_model_file_instead": (
            json.dumps({"version": "cirque-3.2", "sweBiasSlope": 1.0, "slrBase": 9.0}),
            "neither 'slrModel' nor 'biasBlend'",
        ),
        "newer_schema": (_mutated(artifact, lambda a: a.update(schemaVersion=2)), "schemaVersion"),
    }


def test_cli_forecast_commands_reject_damaged_or_foreign_weights(
    pipeline: Pipeline, alta: Resort, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(cli_module, "list_resorts", lambda *a, **k: [alta])
    runner = CliRunner()
    cases = _bad_weights_cases(pipeline.weights.read_text(encoding="utf-8"))
    for name, (text, message) in cases.items():
        bad = tmp_path / f"{name}.json"
        bad.write_text(text, encoding="utf-8")
        out = tmp_path / f"{name}-out"
        for args in (
            ["forecast", "alta", "--offline", "--weights", str(bad), "-o", str(out / "fc.json")],
            ["publish", "--offline", "--resort", "alta", "--weights", str(bad),
             "--out-dir", str(out / "publish")],
            ["export-powderbench", "--offline", "--weights", str(bad),
             "-o", str(out / "sub.jsonl")],
        ):  # fmt: skip
            result = runner.invoke(app, args)
            _assert_clean_failure(result, message)
            assert str(bad) in result.output, name
        assert not out.exists() or _files_under(out) == [], name
        with pytest.raises(ValueError):  # the trainer-side loader agrees
            load_weights_artifact(bad)
