"""Second-pass regression tests for the Colab / training scripts under ``apps/engine/scripts``.

Each test pins a defect found after the first hardening pass (commit 34d17ac): label leakage
into forecast features, missing-data cells turned into zeros, falsy-zero defaults, misaligned
batch responses, partial downloads cached as complete, run-to-run row ordering, committed
experiment records overwritten without ``--overwrite``, and figures / reports carrying
hard-coded sample sizes.

pandas / torch / zarr / s3fs / pyproj / matplotlib are not engine dev dependencies, so the
scripts are imported with permissive stubs and only pure numpy / stdlib helpers are run: no
network, no training, no GPU.
"""

from __future__ import annotations

import ast
import importlib
import importlib.util
import io
import json
import math
import sys
import types
import urllib.error
from datetime import date
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from cirque_engine.ingest.historical import HistoricalStation
from cirque_engine.ml.joint_quantile import MAX_EDGE_MODEL_BYTES

ENGINE_DIR = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = ENGINE_DIR / "scripts"

STUBBED_MODULES: tuple[str, ...] = (
    "pandas",
    "torch",
    "torch.nn",
    "torch.nn.functional",
    "torch.utils",
    "torch.utils.data",
    "s3fs",
    "zarr",
    "pyproj",
    "catboost",
    "xgboost",
    "matplotlib",
    "matplotlib.pyplot",
)
# Sibling scripts covered by other suites: always stubbed so their import chains stay out.
FOREIGN_SIBLINGS: tuple[str, ...] = ("calibrate_cirque2_mondrian",)

HRRR_BUILDERS = (
    "colab_train_hrrr_phase2.py",
    "colab_train_hrrr_phase3.py",
    "colab_train_hrrr_phase6.py",
)
GLOBAL_FETCHERS = (
    "colab_train_global_phase4.py",
    "colab_train_global_phase5.py",
    "colab_train_global_phase7.py",
)


class _PermissiveMeta(type):
    """Class attributes resolve to no-op callables (``CRS.from_proj4``, ``rcParams.update``)."""

    def __getattr__(cls, name: str) -> Any:
        if name.startswith("__"):
            raise AttributeError(name)
        return lambda *args, **kwargs: None


class _StubModule(types.ModuleType):
    """Module whose attributes are subclassable, instantiable placeholder classes."""

    __path__: list[str] = []

    def __getattr__(self, name: str) -> Any:
        if name.startswith("__"):
            raise AttributeError(name)
        placeholder = _PermissiveMeta(name, (), {"__init__": lambda self, *a, **k: None})
        setattr(self, name, placeholder)
        return placeholder


@pytest.fixture
def load_script(monkeypatch: pytest.MonkeyPatch):
    """Import a script by filename with heavy deps stubbed; drop the script modules afterwards."""
    for name in (*STUBBED_MODULES, *FOREIGN_SIBLINGS):
        try:
            found = name not in FOREIGN_SIBLINGS and importlib.util.find_spec(name) is not None
        except (ImportError, ValueError):
            found = False
        if found:
            continue
        stub = _StubModule(name)
        monkeypatch.setitem(sys.modules, name, stub)
        parent, _, child = name.rpartition(".")
        if parent and isinstance(sys.modules.get(parent), _StubModule):
            setattr(sys.modules[parent], child, stub)
    monkeypatch.syspath_prepend(str(SCRIPTS_DIR))
    monkeypatch.setattr(sys, "argv", ["pytest-script"])
    monkeypatch.delenv("CIRQUE_OVERWRITE_EXPERIMENTS", raising=False)
    monkeypatch.delenv("CIRQUE_COLAB_WORKDIR", raising=False)

    def _load(filename: str) -> types.ModuleType:
        return importlib.import_module(filename.removesuffix(".py"))

    yield _load

    for name, module in list(sys.modules.items()):
        origin = getattr(module, "__file__", None)
        if origin and Path(origin).parent == SCRIPTS_DIR:
            del sys.modules[name]


def _source(filename: str) -> str:
    return (SCRIPTS_DIR / filename).read_text(encoding="utf-8")


def _tree(filename: str) -> ast.Module:
    return ast.parse(_source(filename), filename=filename)


def _station(sid: str, *, lat: float = 40.6, lon: float = -111.6) -> HistoricalStation:
    return HistoricalStation(
        station_id=sid,
        name=sid,
        resort_slug="test",
        latitude=lat,
        longitude=lon,
        elevation_m=2900.0,
        aspect_deg=330.0,
        slope_deg=22.0,
    )


# --------------------------------------------------------------------------------------
# colab_train_v3.py: the observation must never leak into the forecast features
# --------------------------------------------------------------------------------------


def _v3_rows(mod: Any, monkeypatch: pytest.MonkeyPatch, era5_precip_mm: float) -> list[dict]:
    """Two stations, same ERA5 day, very different observed storms (10 mm vs 30 mm SWE)."""
    prev_day, day = date(2024, 1, 14), date(2024, 1, 15)
    snotel = {
        "1:UT:SNTL": {
            "WTEQ": {prev_day: 100.0, day: 110.0},
            "SNWD": {prev_day: 50.0, day: 62.0},
            "TOBS": {day: -6.0},
        },
        "2:UT:SNTL": {
            "WTEQ": {prev_day: 100.0, day: 130.0},
            "SNWD": {prev_day: 50.0, day: 80.0},
            "TOBS": {day: -6.0},
        },
    }
    monkeypatch.setattr(
        mod, "_parse_snotel_daily_series", lambda raw: snotel[raw["stationTriplet"]]
    )
    era5 = {
        "elevation": 2700.0,
        "daily": {
            "time": ["2024-01-14", "2024-01-15"],
            "temperature_2m_mean": [-5.0, -7.0],
            "temperature_2m_min": [-9.0, -11.0],
            "temperature_2m_max": [-1.0, -3.0],
            "relative_humidity_2m_mean": [80.0, 90.0],
            "wind_speed_10m_max": [20.0, 30.0],
            "wind_direction_10m_dominant": [300.0, 310.0],
            "precipitation_sum": [0.0, era5_precip_mm],
            "snowfall_sum": [0.0, era5_precip_mm],
        },
    }
    stations = [_station("1:UT:SNTL"), _station("2:UT:SNTL")]
    # pandas is stubbed: keep the row dicts the public builder would wrap in a DataFrame.
    monkeypatch.setattr(mod.pd, "DataFrame", lambda rows: rows)
    return mod._build_joined_dataset(
        stations,
        [{"stationTriplet": s.station_id} for s in stations],
        {s.station_id: era5 for s in stations},
        2024,
        2024,
    )


def test_v3_dry_era5_day_does_not_copy_the_observed_swe_into_features(
    load_script, monkeypatch: pytest.MonkeyPatch
) -> None:
    v3 = load_script("colab_train_v3.py")
    rows = _v3_rows(v3, monkeypatch, era5_precip_mm=0.0)

    assert [r["station_id"] for r in rows] == ["1:UT:SNTL", "2:UT:SNTL"]
    assert [r["obs_swe_mm"] for r in rows] == [10.0, 30.0]
    nwp_cols = ("nwp_p10_swe_mm", "nwp_p50_swe_mm", "nwp_p90_swe_mm", "nwp_model_spread_mm")
    # Identical reanalysis input => identical forecast features, whatever was observed.
    # The old fallback produced p50 = 0.85 * obs = 8.5 mm and 25.5 mm here.
    assert [rows[0][c] for c in nwp_cols] == [rows[1][c] for c in nwp_cols]
    assert rows[0]["nwp_p50_swe_mm"] == 0.0
    assert rows[0]["nwp_p10_swe_mm"] <= rows[0]["nwp_p50_swe_mm"] <= rows[0]["nwp_p90_swe_mm"]
    # The raw-ERA5 baselines were always scored without the leak; features now agree with them.
    assert rows[0]["era5_10to1_snow_cm"] == 0.0


def test_v3_wet_era5_day_uses_reanalysis_precip_and_real_units(
    load_script, monkeypatch: pytest.MonkeyPatch
) -> None:
    v3 = load_script("colab_train_v3.py")
    rows = _v3_rows(v3, monkeypatch, era5_precip_mm=12.0)

    for row in rows:
        assert row["nwp_p50_swe_mm"] == 12.0
        assert row["era5_10to1_snow_cm"] == 12.0  # 12 mm at 10:1 -> 12 cm
        assert row["season"] == 2024 and row["date"] == "2024-01-15"
        assert row["temp_c"] == pytest.approx(0.5 * -6.0 + 0.5 * -7.0)
        assert row["ridge_wind_kph"] == 30.0 and row["wind_dir_deg"] == 310.0
    assert rows[1]["obs_snow_cm"] == 30.0 and rows[1]["obs_slr"] == 10.0

    base, spread = v3._nwp_swe_prior(12.0, 8.0)
    assert base == 12.0 and spread == pytest.approx(12.0 * (0.18 + 0.16))
    assert v3._nwp_swe_prior(-3.0, 2.0) == (0.0, 1.0)  # negative precip clamps, spread floor


# --------------------------------------------------------------------------------------
# HRRR builders (phase 2 / 3 / 6): missing ASNOW cells and reproducible row order
# --------------------------------------------------------------------------------------


class _FakeZarrGroup:
    def __init__(self, array: np.ndarray) -> None:
        self._array = array

    def __getitem__(self, leaf: str) -> np.ndarray:
        return self._array


class _FakeS3:
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        pass

    def exists(self, path: str) -> bool:
        return True


@pytest.mark.parametrize("filename", HRRR_BUILDERS)
def test_hrrr_day_reader_drops_rows_with_missing_asnow(
    load_script, monkeypatch: pytest.MonkeyPatch, filename: str
) -> None:
    mod = load_script(filename)

    def field(value: float) -> np.ndarray:
        return np.full((24, 2, 2), value, dtype=np.float32)

    asnow = field(0.09)
    asnow[:, 1, 1] = np.nan  # station B's cell has precipitation but no ASNOW
    fields = {
        "surface/APCP_acc_fcst/surface": field(12.0),
        "surface/ASNOW_acc_fcst/surface": asnow,
        "2m_above_ground/TMP/2m_above_ground": field(268.15),
        "2m_above_ground/RH/2m_above_ground": field(90.0),
        "700mb/TMP/700mb": field(261.15),
        "700mb/UGRD/700mb": field(10.0),
        "700mb/VGRD/700mb": field(-4.0),
        "500mb/TMP/500mb": field(243.15),
    }
    monkeypatch.setattr(mod.s3fs, "S3FileSystem", _FakeS3)
    monkeypatch.setattr(mod.s3fs, "S3Map", lambda path, s3=None, check=False: path)
    monkeypatch.setattr(
        mod.zarr,
        "open",
        lambda store, mode="r": _FakeZarrGroup(fields[store.split("_00z_fcst.zarr/", 1)[1]]),
    )

    args: list[Any] = [
        date(2025, 1, 15),
        [(0, 10.0, 12.0, 12.0, -6.0), (1, 8.0, 10.0, 12.5, -5.0)],
        [_station("1:UT:SNTL"), _station("2:UT:SNTL")],
        [0, 1],
        [0, 1],
        [2700.0, 2750.0],
    ]
    if not filename.endswith("phase2.py"):
        args.append(np.full((2, 2), 2700.0, dtype=np.float32))
    if filename.endswith("phase6.py"):
        args.append(None)
    rows = mod._read_hrrr_day(*args)

    # Station B used to come back with hrrr_asnow_cm == 0.0: a confident "no snow" raw-HRRR
    # baseline (and teacher feature) invented from a missing cell.
    assert [r["station_id"] for r in rows] == ["1:UT:SNTL"]
    assert rows[0]["hrrr_asnow_cm"] == pytest.approx(9.0)  # 0.09 m -> 9 cm
    assert rows[0]["nwp_p50_swe_mm"] == 12.0


@pytest.mark.parametrize("filename", HRRR_BUILDERS)
def test_hrrr_rows_are_put_in_canonical_order(load_script, filename: str) -> None:
    mod = load_script(filename)
    arrival = [
        {"date": "2025-01-16", "station_id": "2:UT:SNTL"},
        {"date": "2025-01-15", "station_id": "9:CO:SNTL"},
        {"date": "2025-01-16", "station_id": "1:UT:SNTL"},
        {"date": "2025-01-15", "station_id": "1:UT:SNTL"},
    ]
    expected = [
        ("2025-01-15", "1:UT:SNTL"),
        ("2025-01-15", "9:CO:SNTL"),
        ("2025-01-16", "1:UT:SNTL"),
        ("2025-01-16", "2:UT:SNTL"),
    ]
    for order in (arrival, arrival[::-1]):
        assert [(r["date"], r["station_id"]) for r in mod._sorted_rows(order)] == expected
    assert len(arrival) == 4 and arrival[0]["date"] == "2025-01-16"  # input is not mutated

    # The thread-pool results must pass through the sort before they become the dataset.
    build = next(
        n
        for n in _tree(filename).body
        if isinstance(n, ast.FunctionDef) and n.name == "_build_hrrr_dataset"
    )
    frames_from_raw_rows = [
        ast.unparse(n)
        for n in ast.walk(build)
        if isinstance(n, ast.Call)
        and ast.unparse(n.func) == "pd.DataFrame"
        and n.args
        and ast.unparse(n.args[0]) == "all_rows"
    ]
    assert not frames_from_raw_rows, "dataset is built from as_completed() arrival order"


# --------------------------------------------------------------------------------------
# Global fetchers (phase 4 / 5 / 7): falsy zeros, batch pairing, ordering, download failures
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize("filename", GLOBAL_FETCHERS)
def test_real_zero_is_not_treated_as_missing(load_script, filename: str) -> None:
    mod = load_script(filename)
    assert mod._num_or(0, 270.0) == 0.0  # due-north wind used to become 270 deg (west)
    assert mod._num_or(0.0, 15.0) == 0.0  # calm day used to become 15 km/h
    assert mod._num_or(None, 270.0) == 270.0
    assert mod._num_or(math.nan, 15.0) == 15.0
    assert mod._num_or("12.5", 0.0) == 12.5
    assert math.cos(math.radians(mod._num_or(0, 270.0))) == pytest.approx(1.0)

    falsy_defaults = [
        f"{filename}:{node.lineno} {ast.unparse(node)}"
        for node in ast.walk(_tree(filename))
        if isinstance(node, ast.Call)
        and ast.unparse(node.func) == "float"
        and node.args
        and isinstance(node.args[0], ast.BoolOp)
        and isinstance(node.args[0].op, ast.Or)
        and ast.unparse(node.args[0].values[0]) in {"snow", "wspd", "wdir"}
    ]
    assert not falsy_defaults, f"`float(x or default)` swallows real zeros: {falsy_defaults}"


@pytest.mark.parametrize(
    "filename", ["colab_train_global_phase5.py", "colab_train_global_phase7.py"]
)
def test_short_open_meteo_batch_is_never_zipped_onto_the_wrong_station(
    load_script, capsys: pytest.CaptureFixture[str], filename: str
) -> None:
    mod = load_script(filename)
    batch = [
        {"station_id": "A", "latitude": 46.0, "longitude": 7.0},
        {"station_id": "B", "latitude": 36.7, "longitude": 137.8},
        {"station_id": "C", "latitude": -43.5, "longitude": 170.1},
    ]
    payload_b = {"latitude": 36.75, "longitude": 137.75, "daily": {"time": []}}
    payload_c = {"latitude": -43.5, "longitude": 170.0, "daily": {"time": []}}

    # One location missing: zip(strict=False) would have cached B's series under station A.
    assert mod._pair_batch_payloads(batch, [payload_b, payload_c], label="batch 1") == []
    assert "batch 1 skipped: 2 payloads for 3 stations" in capsys.readouterr().out

    payload_a = {"latitude": 46.0, "longitude": 7.0, "daily": {"time": []}}
    pairs = mod._pair_batch_payloads(batch, [payload_a, payload_b, payload_c])
    assert [(st["station_id"], p) for st, p in pairs] == [
        ("A", payload_a),
        ("B", payload_b),
        ("C", payload_c),
    ]

    # Right count, wrong order: the grid point is on another continent, so it is discarded.
    swapped = mod._pair_batch_payloads(batch, [payload_b, payload_a, payload_c])
    assert [st["station_id"] for st, _ in swapped] == ["C"]
    # Payloads that do not echo coordinates cannot be cross-checked and are kept.
    assert len(mod._pair_batch_payloads(batch[:1], [{"daily": {}}])) == 1
    # A station at +179.9 paired with a grid point at -179.9 is 0.2 degrees away, not 359.8.
    dateline = [{"station_id": "D", "latitude": 52.0, "longitude": 179.9}]
    assert len(mod._pair_batch_payloads(dateline, [{"latitude": 52.0, "longitude": -179.9}])) == 1


def test_no_script_zips_with_strict_false() -> None:
    hits = [
        f"{path.name}:{node.lineno}"
        for path in sorted(SCRIPTS_DIR.glob("*.py"))
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.Call)
        and ast.unparse(node.func) == "zip"
        and any(
            kw.arg == "strict" and getattr(kw.value, "value", None) is False for kw in node.keywords
        )
    ]
    assert not hits, f"zip(strict=False) silently misaligns short responses: {hits}"


@pytest.mark.parametrize("filename", GLOBAL_FETCHERS)
def test_events_are_put_in_canonical_order(load_script, filename: str) -> None:
    mod = load_script(filename)
    arrival = [
        {"station_id": "USS0002", "date": "2024-01-02", "horizon_hours": 24},
        {"station_id": "JA000001", "date": "2024-01-03", "horizon_hours": 72},
        {"station_id": "JA000001", "date": "2024-01-03", "horizon_hours": 24},
        {"station_id": "JA000001", "date": "2024-01-02"},  # phase 4 rows have no horizon
    ]
    expected = [
        ("JA000001", "2024-01-02", 24),
        ("JA000001", "2024-01-03", 24),
        ("JA000001", "2024-01-03", 72),
        ("USS0002", "2024-01-02", 24),
    ]
    for order in (arrival, arrival[::-1]):
        got = [
            (e["station_id"], e["date"], e.get("horizon_hours", 24))
            for e in mod._sorted_events(order)
        ]
        assert got == expected

    fetch = next(
        n
        for n in _tree(filename).body
        if isinstance(n, ast.FunctionDef) and n.name == "fetch_global_dataset"
    )
    assert "pd.DataFrame(_sorted_events(all_events))" in ast.unparse(fetch)


class _FakeResponse(io.BytesIO):
    def __enter__(self) -> _FakeResponse:
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()


@pytest.mark.parametrize(
    "filename", ["colab_train_global_phase4.py", "colab_train_global_phase5.py"]
)
def test_station_download_failures_are_retried_recorded_and_can_abort(
    load_script, monkeypatch: pytest.MonkeyPatch, filename: str
) -> None:
    mod = load_script(filename)
    monkeypatch.setattr(mod.time, "sleep", lambda _s: None)
    monkeypatch.setattr(mod, "FAILED_STATION_IDS", [])
    calls: list[str] = []
    script: list[Any] = []

    def fake_urlopen(url: str, timeout: float = 0.0) -> _FakeResponse:
        calls.append(url)
        outcome = script.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return _FakeResponse(outcome)

    monkeypatch.setattr(mod.urllib.request, "urlopen", fake_urlopen)

    # Transient error then success: one retry, nothing recorded.
    script[:] = [urllib.error.URLError("reset"), b"ID,DATE\nX,20240101\n"]
    assert mod._download_station_csv("OK000001") == "ID,DATE\nX,20240101\n"
    assert len(calls) == 2 and calls[0].endswith("/OK000001.csv")
    assert mod.FAILED_STATION_IDS == []

    # No by-station file is a real, non-retried "no data".
    script[:] = [urllib.error.HTTPError("u", 404, "Not Found", None, None)]  # type: ignore[arg-type]
    assert mod._download_station_csv("NOFILE01") == ""
    assert len(calls) == 3 and mod.FAILED_STATION_IDS == []

    # Persistent failure: the old code returned [] here and the station silently vanished.
    script[:] = [TimeoutError("t1"), urllib.error.URLError("t2"), TimeoutError("t3")]
    assert mod._fetch_station_storms({"station_id": "DOWN0001", "latitude": 46.0}) == []
    assert len(calls) == 6
    assert mod.FAILED_STATION_IDS == ["DOWN0001"]

    mod._check_station_failures(100)  # 1% lost: tolerated (and reported)
    with pytest.raises(RuntimeError, match="1/10 GHCN station downloads failed"):
        mod._check_station_failures(10)


def test_phase5_inventory_cache_is_written_atomically(
    load_script, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    p5 = load_script("colab_train_global_phase5.py")
    full_text = "".join(f"USS{idx:08d}  40.0 -111.0 2900.0 STATION {idx}\n" for idx in range(200))
    downloads: list[str] = []

    def fake_urlopen(url: str, timeout: float = 0.0) -> _FakeResponse:
        downloads.append(url)
        return _FakeResponse(full_text.encode("utf-8"))

    monkeypatch.setattr(p5.urllib.request, "urlopen", fake_urlopen)
    cache_path = tmp_path / "ghcn_cache" / "ghcnd-stations.txt"

    real_write_text = Path.write_text

    def crash_mid_write(self: Path, data: str, *args: Any, **kwargs: Any) -> int:
        real_write_text(self, data[: len(data) // 2], *args, **kwargs)
        raise OSError("Colab runtime disconnected")

    with monkeypatch.context() as mp:
        mp.setattr(Path, "write_text", crash_mid_write)
        with pytest.raises(OSError, match="disconnected"):
            p5._download_cached_text("https://example.invalid/stations", cache_path)

    # The half-written file (> 1000 bytes) used to sit at cache_path and be trusted forever,
    # silently halving the station inventory of every later run.
    assert not cache_path.exists()
    assert list(cache_path.parent.iterdir()) == []

    assert p5._download_cached_text("https://example.invalid/stations", cache_path) == full_text
    assert cache_path.read_text(encoding="utf-8") == full_text
    assert p5._download_cached_text("https://example.invalid/stations", cache_path) == full_text
    assert len(downloads) == 2  # crash + one good download; the third call is a cache hit


@pytest.mark.parametrize("filename", GLOBAL_FETCHERS)
def test_global_trainers_have_no_strippable_asserts(filename: str) -> None:
    asserts = [n.lineno for n in ast.walk(_tree(filename)) if isinstance(n, ast.Assert)]
    assert not asserts, (
        f"{filename}: `assert` at lines {asserts} disappears under `python -O`; a diverged "
        "student would then crash on load_state_dict(None) or export garbage"
    )


# --------------------------------------------------------------------------------------
# colab_train_hrrr_phase8.py: multi-day wind direction is a circular mean
# --------------------------------------------------------------------------------------


def test_phase8_wind_direction_uses_circular_mean(load_script) -> None:
    p8 = load_script("colab_train_hrrr_phase8.py")
    stacked = np.array([[350.0, 90.0, 10.0, 180.0], [10.0, 100.0, 350.0, 180.0]])
    assert float(np.mean(stacked[:, 0])) == 180.0  # what the arithmetic mean reported: south

    got = p8._circular_mean_deg(stacked)
    assert got.shape == (4,)
    assert np.all((got >= 0.0) & (got < 360.0))
    assert math.cos(math.radians(got[0])) == pytest.approx(1.0)  # north, not south
    assert math.cos(math.radians(got[2])) == pytest.approx(1.0)
    assert got[1] == pytest.approx(95.0)
    assert got[3] == pytest.approx(180.0)

    assert "wind_dir_deg" in p8.CIRCULAR_MEAN_COLS
    assert set(p8.CIRCULAR_MEAN_COLS) <= set(p8.MEAN_COLS)
    assert "_circular_mean_deg(" in ast.unparse(
        next(
            n
            for n in _tree("colab_train_hrrr_phase8.py").body
            if isinstance(n, ast.FunctionDef) and n.name == "build_multihorizon_hrrr_dataset"
        )
    )


# --------------------------------------------------------------------------------------
# train_* benchmark scripts: committed records / champion weights need --overwrite
# --------------------------------------------------------------------------------------

# script -> (record attrs, weight attrs it writes, input attrs it reads)
TRAIN_SCRIPTS: dict[str, tuple[tuple[str, ...], tuple[str, ...], tuple[str, ...]]] = {
    "train_conus_cirque22.py": (
        ("OUT_JSON", "OUT_MD"),
        ("CIRQUE22_PATH",),
        ("V3_PARQUET", "B26_PARQUET", "CIRQUE20_PATH"),
    ),
    "train_conus_cirque24.py": (
        ("OUT_JSON", "OUT_MD"),
        ("CIRQUE24_CONUS_PATH",),
        ("V3_PARQUET", "B26_PARQUET", "CIRQUE20_CONUS_PATH"),
    ),
    "train_distilled_cirque23.py": (
        ("OUT_JSON", "OUT_MD"),
        ("CIRQUE23_CONUS_PATH", "CIRQUE22_GLOBAL_PATH"),
        (
            "V3_PARQUET",
            "B26_PARQUET",
            "ARCO_PARQUET",
            "CIRQUE20_CONUS_PATH",
            "CIRQUE21_GLOBAL_PATH",
        ),
    ),
    "train_global_cirque23.py": (
        ("OUT_JSON", "OUT_MD"),
        ("CIRQUE23_GLOBAL_PATH",),
        ("V4_PARQUET", "V5_PARQUET", "CIRQUE22_GLOBAL_PATH"),
    ),
    "train_global_arco_era5.py": (
        ("OUT_JSON", "OUT_MD"),
        ("V8_MODEL_PATH",),
        ("DEFAULT_PARQUET", "V7_MODEL_PATH"),
    ),
}


def _sandbox_train_script(
    mod: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, filename: str
) -> dict[str, Path]:
    """Point every path constant at tmp_path and make any attempt to start work blow up."""
    records, weights, inputs = TRAIN_SCRIPTS[filename]
    paths: dict[str, Path] = {}
    for attr in (*records, *weights, *inputs):
        paths[attr] = tmp_path / attr.lower()
        monkeypatch.setattr(mod, attr, paths[attr])
    if hasattr(mod, "OUT_DIR"):
        monkeypatch.setattr(mod, "OUT_DIR", tmp_path / "out_dir")

    def started(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("training pipeline started reading inputs")

    monkeypatch.setattr(mod.pd, "read_parquet", started)
    return paths


@pytest.mark.parametrize("filename", sorted(TRAIN_SCRIPTS))
def test_train_script_refuses_to_clobber_committed_record_before_training(
    load_script, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, filename: str
) -> None:
    mod = load_script(filename)
    paths = _sandbox_train_script(mod, monkeypatch, tmp_path, filename)
    paths["OUT_JSON"].write_text('{"committed": true}\n', encoding="utf-8")

    with pytest.raises(FileExistsError, match="--overwrite"):
        mod.main()
    assert json.loads(paths["OUT_JSON"].read_text(encoding="utf-8")) == {"committed": True}


@pytest.mark.parametrize("filename", sorted(TRAIN_SCRIPTS))
def test_train_script_refuses_to_replace_champion_weights_before_training(
    load_script, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, filename: str
) -> None:
    mod = load_script(filename)
    paths = _sandbox_train_script(mod, monkeypatch, tmp_path, filename)
    weight_attr = TRAIN_SCRIPTS[filename][1][-1]
    paths[weight_attr].write_text('{"version": "champion"}', encoding="utf-8")

    with pytest.raises(FileExistsError, match=paths[weight_attr].name):
        mod.main()
    assert json.loads(paths[weight_attr].read_text(encoding="utf-8")) == {"version": "champion"}


@pytest.mark.parametrize("filename", sorted(TRAIN_SCRIPTS))
def test_train_script_lists_every_missing_input_up_front(
    load_script, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, filename: str
) -> None:
    mod = load_script(filename)
    paths = _sandbox_train_script(mod, monkeypatch, tmp_path, filename)
    inputs = TRAIN_SCRIPTS[filename][2]

    with pytest.raises(FileNotFoundError) as excinfo:
        mod.main()
    for attr in inputs:
        assert str(paths[attr]) in str(excinfo.value)


@pytest.mark.parametrize("filename", sorted(TRAIN_SCRIPTS))
def test_train_script_with_overwrite_gets_past_the_guard(
    load_script, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, filename: str
) -> None:
    mod = load_script(filename)
    paths = _sandbox_train_script(mod, monkeypatch, tmp_path, filename)
    for attr in (*TRAIN_SCRIPTS[filename][0], *TRAIN_SCRIPTS[filename][2]):
        paths[attr].write_text("{}", encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["pytest-script", "--overwrite"])

    with pytest.raises(AssertionError, match="started reading inputs"):
        mod.main()


@pytest.mark.parametrize(
    "filename",
    ["train_distilled_cirque23.py", "train_conus_cirque22.py", "train_global_arco_era5.py"],
)
def test_edge_weights_export_is_strict_capped_and_atomic(
    load_script, tmp_path: Path, filename: str
) -> None:
    mod = load_script(filename)
    target = tmp_path / "weights" / "model.json"

    good = {"version": "t", "mlp": {"inputMean": [0.5, 1.5], "conformalOffsetCm": 0.0}}
    assert mod._save_edge_weights(target, good) == target
    assert json.loads(target.read_text(encoding="utf-8")) == good

    for bad_value in (math.nan, math.inf):
        with pytest.raises(ValueError, match="NaN/Infinity"):
            mod._save_edge_weights(target, {"version": "t", "mlp": {"inputMean": [bad_value]}})
    with pytest.raises(ValueError, match="under 400 KB"):
        mod._save_edge_weights(target, {"version": "t", "blob": [0.123456] * 60_000})

    # Rejected exports leave the previous good file intact and no temp litter behind.
    assert json.loads(target.read_text(encoding="utf-8")) == good
    assert [p.name for p in target.parent.iterdir()] == ["model.json"]
    assert mod.MAX_EDGE_MODEL_BYTES == MAX_EDGE_MODEL_BYTES


@pytest.mark.parametrize(
    "filename",
    ["train_distilled_cirque23.py", "train_conus_cirque22.py", "train_global_arco_era5.py"],
)
def test_empty_split_is_named_before_training(load_script, filename: str) -> None:
    mod = load_script(filename)
    mod._require_rows(train=10, cal=3, eval=1)
    with pytest.raises(RuntimeError, match=r"Empty split\(s\): cal, eval"):
        mod._require_rows(train=10, cal=0, eval=0)


@pytest.mark.parametrize("filename", ["train_distilled_cirque23.py", "train_conus_cirque22.py"])
def test_diverged_student_is_not_exported(filename: str) -> None:
    """``if best_state is not None: load`` exported last-epoch NaN weights when every
    validation loss was NaN; the fallthrough must be an explicit error."""
    silent = [
        node.lineno
        for node in ast.walk(_tree(filename))
        if isinstance(node, ast.If) and ast.unparse(node.test) == "best_state is not None"
    ]
    assert not silent, f"{filename}: silent best_state fallthrough at lines {silent}"
    raises = [
        node
        for node in ast.walk(_tree(filename))
        if isinstance(node, ast.If)
        and ast.unparse(node.test) == "best_state is None"
        and any(isinstance(stmt, ast.Raise) for stmt in node.body)
    ]
    assert len(raises) == 1


def test_cirque23_report_headings_use_the_scored_sample_sizes(load_script) -> None:
    mod = load_script("train_distilled_cirque23.py")
    heading = mod._holdout_heading("## 1. CONUS (`2025–26` Unseen Holdout", 9321, 412)
    assert heading == "## 1. CONUS (`2025–26` Unseen Holdout, `9,321` storms, `412` stations)"

    source = _source("train_distilled_cirque23.py")
    for stale in ("11,654", "`506`", "11,886", "`227`"):
        assert stale not in source, f"hard-coded sample size {stale} in a generated record"


# --------------------------------------------------------------------------------------
# benchmark_lcmqr_global.py (previously untested)
# --------------------------------------------------------------------------------------


class _Col:
    def __init__(self, values: Any) -> None:
        self._values = np.asarray(values)

    def astype(self, dtype: Any) -> _Col:
        return _Col(self._values.astype(dtype))

    def to_numpy(self, dtype: Any = None) -> np.ndarray:
        return self._values if dtype is None else self._values.astype(dtype)


class _Frame:
    """The three column accessors ``benchmark_lcmqr_global`` needs from a DataFrame."""

    def __init__(self, **columns: Any) -> None:
        self._columns = {name: np.asarray(values) for name, values in columns.items()}

    def __getitem__(self, name: str) -> _Col:
        return _Col(self._columns[name])

    def __len__(self) -> int:
        return len(next(iter(self._columns.values())))


def _lcmqr_val(n_per_region: int = 60) -> tuple[_Frame, np.ndarray, np.ndarray]:
    rng = np.random.default_rng(11)
    n = 2 * n_per_region
    regions = np.array(["Europe"] * n_per_region + ["Japan"] * n_per_region)
    frame = _Frame(
        macro_region=regions,
        elevation_m=np.full(n, 1500.0),
        nwp_p90_swe_mm=np.full(n, 12.0),
    )
    y = rng.gamma(2.0, 4.0, size=n)
    raw = np.column_stack([y * 0.9, y, y * 1.1])
    # Japan's intervals are far too narrow: it needs much larger offsets than Europe.
    japan = regions == "Japan"
    y = y.copy()
    y[japan] += rng.normal(0.0, 6.0, size=int(japan.sum()))
    return frame, raw, np.maximum(0.0, y)


def test_lcmqr_region_offsets_match_split_conformal_and_fall_back_to_global(
    load_script,
) -> None:
    lc = load_script("benchmark_lcmqr_global.py")
    frame, raw, y = _lcmqr_val()
    tables = lc.fit_lcmqr_tables(frame, raw, y)

    regions = frame["macro_region"].to_numpy()
    for region in ("Europe", "Japan"):
        m = regions == region
        n = int(m.sum())
        level = math.ceil((n + 1) * 0.9) / n
        want_lo = round(float(np.quantile(raw[m, 0] - y[m], level, method="higher")), 4)
        want_hi = round(float(np.quantile(y[m] - raw[m, 2], level, method="higher")), 4)
        assert tables["by_region"][region] == (want_lo, want_hi)
    assert tables["by_region"]["Japan"][1] > tables["by_region"]["Europe"][1] + 1.0

    holdout = _Frame(
        macro_region=np.array(["Japan", "Europe", "Nordics"]),
        elevation_m=np.array([1500.0, 1500.0, 1500.0]),
        nwp_p90_swe_mm=np.array([12.0, 12.0, 12.0]),
    )
    raw_q = np.array([[4.0, 6.0, 8.0], [4.0, 6.0, 8.0], [4.0, 6.0, 8.0]])
    out = lc.apply_lcmqr_variant(holdout, raw_q, tables, "lcmqr_region_only")
    for row, key in enumerate(("Japan", "Europe")):
        lo, hi = tables["by_region"][key]
        assert out[row, 0] == pytest.approx(max(0.0, 4.0 - lo))
        assert out[row, 2] == pytest.approx(max(out[row, 1], 8.0 + hi))
    g_lo, g_hi = tables["global"]  # a region never seen in validation uses the pooled offsets
    assert out[2, 0] == pytest.approx(max(0.0, 4.0 - g_lo))
    assert out[2, 2] == pytest.approx(max(out[2, 1], 8.0 + g_hi))
    assert np.all(out[:, 0] <= out[:, 1]) and np.all(out[:, 1] <= out[:, 2])

    # Split-conformal guarantee on the calibration data itself: >= 80% two-sided coverage.
    cal = lc.apply_lcmqr_variant(frame, raw, tables, "lcmqr_region_only")
    assert float(np.mean((y >= cal[:, 0]) & (y <= cal[:, 2]))) >= 0.80
    with pytest.raises(ValueError, match="Unknown variant"):
        lc.apply_lcmqr_variant(holdout, raw_q, tables, "nope")


def test_lcmqr_refuses_empty_or_nan_calibration_inputs(load_script) -> None:
    lc = load_script("benchmark_lcmqr_global.py")
    empty = _Frame(
        macro_region=np.array([], dtype=str),
        elevation_m=np.array([], dtype=float),
        nwp_p90_swe_mm=np.array([], dtype=float),
    )
    # An empty validation season used to produce all-zero offsets: raw quantiles published
    # as a "calibrated" LCMQR variant.
    with pytest.raises(ValueError, match="non-empty validation set"):
        lc.fit_lcmqr_tables(empty, np.empty((0, 3)), np.empty(0))

    frame, raw, y = _lcmqr_val()
    with pytest.raises(ValueError, match="misaligned"):
        lc.fit_lcmqr_tables(frame, raw[:-1], y)

    y_nan = y.copy()
    y_nan[3] = np.nan
    with pytest.raises(ValueError, match="non-finite conformity score"):
        lc.fit_lcmqr_tables(frame, raw, y_nan)

    # np.digitize files NaN in the last bin: a row with missing SWE was calibrated (and
    # scored) as a > 65 mm storm with the heavy-tail alpha.
    assert int(lc._swe_bin(np.array([np.nan]))[0]) == len(lc.SWE_EDGES_MM)
    swe = np.full(len(frame), 12.0)
    swe[0] = np.nan
    bad = _Frame(
        macro_region=frame["macro_region"].to_numpy(),
        elevation_m=frame["elevation_m"].to_numpy(),
        nwp_p90_swe_mm=swe,
    )
    with pytest.raises(ValueError, match="nwp_p90_swe_mm has 1 non-finite"):
        lc.fit_lcmqr_tables(bad, raw, y)
    tables = lc.fit_lcmqr_tables(frame, raw, y)
    with pytest.raises(ValueError, match="nwp_p90_swe_mm has 1 non-finite"):
        lc.apply_lcmqr_variant(bad, raw, tables, "lcmqr_region_swe")


def test_lcmqr_gate_needs_every_dataset_inside_the_coverage_band(load_script) -> None:
    lc = load_script("benchmark_lcmqr_global.py")

    def result(crps: float, cov: float) -> dict[str, Any]:
        return {"overall": {"v": {"crps_cm": crps, "coverage_80pct": cov}}}

    passing = {"v4": result(3.30, 0.80), "v5": result(3.10, 0.80), "v6": result(3.10, 0.80)}
    assert lc._check_gate(passing, "v") is True
    assert lc._check_gate({**passing, "v5": result(3.10, 0.84)}, "v") is False  # over-covered
    assert lc._check_gate({**passing, "v6": result(3.1439, 0.80)}, "v") is False  # not < gate
    assert lc._check_gate({**passing, "v4": result(3.30, 0.779)}, "v") is False


# --------------------------------------------------------------------------------------
# generate_paper_figures.py (previously untested)
# --------------------------------------------------------------------------------------


def test_figure_captions_come_from_the_benchmark_json(load_script) -> None:
    fig = load_script("generate_paper_figures.py")
    other = {"conus": {"dataset": {"holdout_stations": 506, "holdout_rows": 11654}}}
    assert fig._conus_holdout_caption(other) == "506 SNOTEL Stations, 11,654 Storms"

    # The committed v1 record still renders exactly the caption that used to be hard-coded.
    v1 = json.loads(
        (ENGINE_DIR / "experiments" / "scientific_benchmark_v1.json").read_text(encoding="utf-8")
    )
    assert fig._conus_holdout_caption(v1) == "486 SNOTEL Stations, 15,933 Storms"
    assert int(v1["global"]["dataset"]["total_stations"]) == 65
    assert len(v1["conus"]["state_breakdown"]) == 10

    source = _source("generate_paper_figures.py")
    for stale in ("15,933", "486 SNOTEL", "65 Stations", "10-State"):
        assert stale not in source, f"hard-coded sample size {stale!r} in a figure title"


def test_figure_ablations_are_matched_by_stage_not_position(load_script) -> None:
    fig = load_script("generate_paper_figures.py")
    v1 = json.loads(
        (ENGINE_DIR / "experiments" / "scientific_benchmark_v1.json").read_text(encoding="utf-8")
    )
    ablations = v1["conus"]["ablations"]
    ordered = fig._ablations_by_stage(ablations)
    assert [a["id"].split("_")[0] for a in ordered] == ["A0", "A1", "A2", "A3", "A4"]
    assert ordered == ablations

    # A reordered record used to put the teacher's CRPS under the "A0: Raw HRRR" label and
    # plot the raw-HRRR CRPS as the "Teacher Ensemble" Pareto point.
    assert fig._ablations_by_stage(ablations[::-1]) == ablations
    with pytest.raises(KeyError, match="A3"):
        fig._ablations_by_stage([a for a in ablations if not a["id"].startswith("A3")])
    with pytest.raises(ValueError, match="duplicate ablation stage 'A1'"):
        fig._ablations_by_stage([*ablations, ablations[1]])

    legacy = [{"conformal": {"crps_cm": float(i)}} for i in range(5)]
    assert fig._ablations_by_stage(legacy) == legacy
    with pytest.raises(ValueError, match="expected 5 ablation stages"):
        fig._ablations_by_stage(legacy[:4])

    # No figure indexes the raw ablation list positionally any more.
    positional = [
        ast.unparse(node)
        for node in ast.walk(_tree("generate_paper_figures.py"))
        if isinstance(node, ast.Subscript)
        and isinstance(node.slice, ast.Constant)
        and isinstance(node.slice.value, int)
        and ast.unparse(node.value).endswith("['ablations']")
    ]
    assert not positional, positional


def test_figure_axis_limits_never_clip_a_point(load_script) -> None:
    fig = load_script("generate_paper_figures.py")
    assert fig._padded_ylim([2.6, 4.9, 5.8], 2.1, 6.2) == (2.1, 6.2)  # v1 layout unchanged
    lo, hi = fig._padded_ylim([1.9, 9.47], 2.1, 6.2)
    assert lo < 1.9 and hi > 9.47  # raw HRRR at 9.47 cm used to fall off the top of the axis
    with pytest.raises(ValueError, match="non-finite"):
        fig._padded_ylim([2.6, math.nan], 2.1, 6.2)
