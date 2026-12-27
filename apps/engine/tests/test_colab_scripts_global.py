"""Offline regression tests for the Global (ERA5 / ARCO) Colab training + dataset scripts.

The scripts need pandas / torch / xarray / catboost at import time, none of which are engine
dependencies, so they are imported here with those modules stubbed. Only pure numpy / stdlib
helpers are exercised; nothing trains, downloads, or touches a GPU.
"""

from __future__ import annotations

import ast
import importlib
import json
import math
import subprocess
import sys
import time
import types
import urllib.error
import warnings
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from cirque_engine.ml import scientific_eval as se

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"

GLOBAL_SCRIPTS: tuple[str, ...] = (
    "colab_train_global_cirque30",
    "colab_train_global_cirque32",
    "colab_train_global_mh_c32",
    "colab_train_global_residual_c32",
    "colab_train_global_v33",
    "colab_train_global_phase4",
    "colab_train_global_phase5",
    "colab_train_global_phase7",
    "colab_backfill_train_global_v6",
    "build_global_arco_era5",
    "train_global_arco_era5",
    "train_global_cirque23",
    "train_distilled_cirque23",
    "backfill_winter_2026_and_nbm",
)

# Stubbed only when the real package is not installed.
_OPTIONAL_HEAVY = (
    "pandas",
    "xarray",
    "zarr",
    "gcsfs",
    "catboost",
    "xgboost",
    "eccodes",
    "torch",
    "torch.nn",
    "torch.nn.functional",
    "torch.utils",
    "torch.utils.data",
)
# Sibling scripts owned elsewhere: always stubbed so these tests never execute them.
_FOREIGN_SIBLINGS = (
    "colab_train_conus_cirque30",
    "colab_train_hrrr_phase6",
    "calibrate_cirque2_mondrian",
    "run_scientific_benchmark",
)


class _StubModule(types.ModuleType):
    """Module whose every attribute is a throwaway class (usable as base class or callable)."""

    __path__: list[str] = []

    def __getattr__(self, name: str) -> Any:
        if name.startswith("__"):
            raise AttributeError(name)
        value = type(name, (), {"__init__": lambda self, *a, **k: None})
        setattr(self, name, value)
        return value


@pytest.fixture(scope="module")
def scripts() -> Any:
    """Import every Global script with heavy deps stubbed; drop scripts and stubs afterwards."""
    with pytest.MonkeyPatch.context() as mp:

        def _no_pip(*args: Any, **kwargs: Any) -> None:
            raise AssertionError(f"script tried to shell out at import time: {args}")

        mp.setattr(subprocess, "check_call", _no_pip)
        mp.syspath_prepend(str(SCRIPTS_DIR))
        for name in _OPTIONAL_HEAVY:
            if name in sys.modules:
                continue
            try:
                importlib.import_module(name)
            except ImportError:
                stub = _StubModule(name)
                mp.setitem(sys.modules, name, stub)
                parent, _, child = name.rpartition(".")
                if parent:
                    setattr(sys.modules[parent], child, stub)
        for name in _FOREIGN_SIBLINGS:
            mp.setitem(sys.modules, name, _StubModule(name))

        loaded = {name: importlib.import_module(name) for name in GLOBAL_SCRIPTS}
        yield types.SimpleNamespace(**loaded)

    # Stubs are restored by the MonkeyPatch context; the scripts hold references to them, so
    # drop the scripts too rather than leak stub-backed modules into other test files.
    for name in GLOBAL_SCRIPTS:
        sys.modules.pop(name, None)


@pytest.fixture
def phase7(scripts: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Any:
    """phase7 module with an isolated cache dir, clean failure list, and no network."""
    mod = scripts.colab_train_global_phase7
    monkeypatch.setenv("CIRQUE_CACHE_DIR", str(tmp_path / "cirque-cache"))
    monkeypatch.delenv("CIRQUE_GHCN_STATION_CACHE", raising=False)
    monkeypatch.delenv("CIRQUE_GHCN_REFRESH", raising=False)
    monkeypatch.setattr(mod, "FAILED_STATION_IDS", [])
    monkeypatch.setattr(mod.time, "sleep", lambda _s: None)

    def _no_network(*args: Any, **kwargs: Any) -> None:
        raise AssertionError(f"unexpected network access: {args}")

    monkeypatch.setattr(mod.urllib.request, "urlopen", _no_network)
    return mod


# --------------------------------------------------------------------------- static checks


def _tree(name: str) -> ast.Module:
    return ast.parse((SCRIPTS_DIR / f"{name}.py").read_text(encoding="utf-8"), filename=name)


@pytest.mark.parametrize("name", GLOBAL_SCRIPTS)
def test_script_static_hygiene(name: str) -> None:
    tree = _tree(name)

    has_main_guard = any(
        isinstance(node, ast.If)
        and isinstance(node.test, ast.Compare)
        and isinstance(node.test.left, ast.Name)
        and node.test.left.id == "__name__"
        for node in tree.body
    )
    assert has_main_guard, f"{name}: main() must sit behind an `if __name__ == '__main__'` guard"

    for node in ast.walk(tree):
        if isinstance(node, ast.ExceptHandler):
            assert node.type is not None, f"{name}:{node.lineno}: bare `except:`"
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            for banned in ("/tmp", "/content"):
                assert not node.value.startswith(banned), (
                    f"{name}:{node.lineno}: hard-coded {banned} path {node.value!r}"
                )


@pytest.mark.parametrize("name", GLOBAL_SCRIPTS)
def test_every_estimator_and_sampler_is_seeded(name: str) -> None:
    seeded_by = {
        "CatBoostRegressor": {"random_seed", "random_state"},
        "LGBMRegressor": {"random_state", "seed"},
        "XGBRegressor": {"random_state", "seed"},
        "sample": {"random_state"},
    }
    tree = _tree(name)
    shuffles = manual_seeds = 0
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        callee = func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", "")
        kwargs = {kw.arg for kw in node.keywords}
        if callee in seeded_by:
            assert kwargs & seeded_by[callee], f"{name}:{node.lineno}: unseeded {callee}(...)"
        if callee == "DataLoader" and any(
            kw.arg == "shuffle" and getattr(kw.value, "value", False) for kw in node.keywords
        ):
            shuffles += 1
        if callee == "manual_seed":
            manual_seeds += 1
    if shuffles:
        assert manual_seeds, f"{name}: shuffling DataLoader without torch.manual_seed"


def test_scripts_import_without_side_effects(scripts: Any) -> None:
    # Reaching here means all 13 modules imported with pip-install blocked and no training run.
    assert set(vars(scripts)) == set(GLOBAL_SCRIPTS)


# --------------------------------------------------------------------------- edge weights


def _valid_model(rng: np.random.Generator | None = None) -> dict[str, Any]:
    rng = rng or np.random.default_rng(7)
    dims = [14, 8, 4, 3]
    layers: list[dict[str, Any]] = []
    for i in range(3):
        layer: dict[str, Any] = {
            "weight": np.round(rng.normal(size=(dims[i + 1], dims[i])), 6).tolist(),
            "bias": np.round(rng.normal(size=dims[i + 1]), 6).tolist(),
        }
        if i < 2:
            layer["lnWeight"] = [1.0] * dims[i + 1]
            layer["lnBias"] = [0.0] * dims[i + 1]
        layers.append(layer)
    return {
        "version": "cirque-test-global",
        "sweBiasSlope": 1.02,
        "sweSpreadScale": 1.12,
        "slrBase": 9.2,
        "slrDgzBoost": 5.8,
        "slrWindPenalty": 0.09,
        "slrLakeEffectBoost": 0.0,
        "windwardOrographicGain": 0.18,
        "mlp": {
            "inputMean": [0.0] * 14,
            "inputStd": [1.0] * 14,
            "conformalOffsetCm": 0.0,
            "layers": layers,
            "mondrianConformal": {
                "featureIndex": 2,
                "binEdges": [8.0, 20.0, 40.0, 65.0],
                "lowerOffsetsCm": [0.1, 0.2, 0.3, 0.4, 0.5],
                "upperOffsetsCm": [0.5, 0.6, 0.7, 0.8, 0.9],
                "binCounts": [10, 10, 10, 10, 10],
                "alpha": 0.2,
            },
        },
    }


def test_valid_edge_model_passes_and_runs_through_python_forward_pass(scripts: Any) -> None:
    g30 = scripts.colab_train_global_cirque30
    model = _valid_model()
    assert g30.validate_edge_model(model) == []
    preds = se.evaluate_exported_mlp(np.zeros((4, 14)), model["mlp"], apply_conformal=True)
    assert preds.shape == (4, 3)
    assert np.all(np.diff(preds, axis=1) >= 0.0), "quantiles must not cross"


def _break_nan_weight(m: dict[str, Any]) -> None:
    m["mlp"]["layers"][0]["weight"][0][0] = float("nan")


def _break_inf_bias(m: dict[str, Any]) -> None:
    m["mlp"]["layers"][1]["bias"][0] = float("inf")


def _break_mean_len(m: dict[str, Any]) -> None:
    m["mlp"]["inputMean"] = [0.0] * 13


def _break_negative_std(m: dict[str, Any]) -> None:
    m["mlp"]["inputStd"][3] = -1.0


def _break_output_width(m: dict[str, Any]) -> None:
    m["mlp"]["layers"][-1]["weight"].pop()
    m["mlp"]["layers"][-1]["bias"].pop()


def _break_layer_chain(m: dict[str, Any]) -> None:
    m["mlp"]["layers"][1]["weight"] = [row[:-1] for row in m["mlp"]["layers"][1]["weight"]]


def _break_offsets_len(m: dict[str, Any]) -> None:
    m["mlp"]["mondrianConformal"]["upperOffsetsCm"].pop()


def _break_feature_index(m: dict[str, Any]) -> None:
    m["mlp"]["mondrianConformal"]["featureIndex"] = 14


def _break_unsorted_edges(m: dict[str, Any]) -> None:
    m["mlp"]["mondrianConformal"]["binEdges"] = [20.0, 8.0, 40.0, 65.0]


def _break_scalar(m: dict[str, Any]) -> None:
    m["slrBase"] = 0.0


def _break_version(m: dict[str, Any]) -> None:
    m["version"] = ""


def _break_single_layer(m: dict[str, Any]) -> None:
    m["mlp"]["layers"] = m["mlp"]["layers"][:1]


@pytest.mark.parametrize(
    "breaker",
    [
        _break_nan_weight,
        _break_inf_bias,
        _break_mean_len,
        _break_negative_std,
        _break_output_width,
        _break_layer_chain,
        _break_offsets_len,
        _break_feature_index,
        _break_unsorted_edges,
        _break_scalar,
        _break_version,
        _break_single_layer,
    ],
)
def test_validate_edge_model_rejects_what_edge_ml_ts_would_reject(
    scripts: Any, breaker: Any
) -> None:
    model = _valid_model()
    breaker(model)
    assert scripts.colab_train_global_cirque30.validate_edge_model(model), breaker.__name__


def test_save_edge_model_is_atomic_strict_json(scripts: Any, tmp_path: Path) -> None:
    g30 = scripts.colab_train_global_cirque30
    dst = tmp_path / "cirque-x-global.json"
    size = g30.save_edge_model(dst, _valid_model())
    assert size == dst.stat().st_size < g30.MAX_EDGE_MODEL_BYTES
    assert json.loads(dst.read_text(encoding="utf-8"))["version"] == "cirque-test-global"
    assert [p.name for p in tmp_path.iterdir()] == [dst.name], "temp file left behind"


def test_save_edge_model_never_replaces_good_weights_with_nan(
    scripts: Any, tmp_path: Path
) -> None:
    g30 = scripts.colab_train_global_cirque30
    dst = tmp_path / "cirque-x-global.json"
    g30.save_edge_model(dst, _valid_model())
    good = dst.read_bytes()

    diverged = _valid_model()
    _break_nan_weight(diverged)
    # The pre-hardening code path: plain json.dumps emits a bare NaN token JSON.parse rejects.
    assert "NaN" in json.dumps(diverged)
    with pytest.raises(ValueError, match="Refusing to write"):
        g30.save_edge_model(dst, diverged)
    assert dst.read_bytes() == good
    assert (tmp_path / "cirque-x-global.json.rejected").exists()


def test_save_edge_model_enforces_300kb_budget(scripts: Any, tmp_path: Path) -> None:
    g30 = scripts.colab_train_global_cirque30
    assert g30.MAX_EDGE_MODEL_BYTES == 300 * 1024
    dst = tmp_path / "big.json"
    with pytest.raises(ValueError, match="edge budget"):
        g30.save_edge_model(dst, _valid_model(), max_bytes=512)
    assert not dst.exists()


def test_load_edge_model_fails_fast_with_actionable_message(
    scripts: Any, tmp_path: Path
) -> None:
    g30 = scripts.colab_train_global_cirque30
    with pytest.raises(FileNotFoundError, match="upload it next to this script"):
        g30.load_edge_model(tmp_path / "cirque-3.0-global.json")

    no_mlp = _valid_model()
    del no_mlp["mlp"]
    path = tmp_path / "base.json"
    path.write_text(json.dumps(no_mlp), encoding="utf-8")
    with pytest.raises(ValueError, match="mlp block is missing"):
        g30.load_edge_model(path)

    path.write_text(json.dumps(_valid_model()), encoding="utf-8")
    assert g30.load_edge_model(path)["mlp"]["conformalOffsetCm"] == 0.0


def test_require_rows_names_the_empty_split(scripts: Any) -> None:
    g30 = scripts.colab_train_global_cirque30
    g30.require_rows(train=[1], calibration=[1])
    with pytest.raises(ValueError, match="holdout_v6"):
        g30.require_rows(train=[1], holdout_v6=[])


# --------------------------------------------------------------------------- conformal


def _legacy_quintile_offsets(
    cal_preds: np.ndarray, y_cal: np.ndarray, cal_cond: np.ndarray
) -> tuple[list[float], list[float]]:
    """The inline loop mh_c32 shipped with, kept verbatim as the numeric reference."""
    edges = np.quantile(cal_cond, [0.2, 0.4, 0.6, 0.8]).tolist()
    lower: list[float] = []
    upper: list[float] = []
    for b in range(5):
        lo_e = -float("inf") if b == 0 else edges[b - 1]
        hi_e = float("inf") if b == 4 else edges[b]
        mask = (cal_cond >= lo_e) & (cal_cond < hi_e)
        alpha_b = 0.12 if b == 4 else 0.20
        with np.errstate(all="ignore"):
            q_lo = float(np.quantile(cal_preds[mask, 0] - y_cal[mask], 1.0 - alpha_b / 2.0))
            q_hi = float(np.quantile(y_cal[mask] - cal_preds[mask, 2], 1.0 - alpha_b / 2.0))
        lower.append(round(max(0.0, q_lo), 4))
        upper.append(round(max(0.0, q_hi), 4))
    return lower, upper


def _cal_arrays(n: int = 400) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    rng = np.random.default_rng(11)
    cond = rng.gamma(2.0, 10.0, size=n)
    mid = cond * 0.9
    preds = np.column_stack([mid * 0.6, mid, mid * 1.5])
    y = np.maximum(0.0, mid + rng.normal(0.0, 6.0, size=n))
    return preds, y, cond


def test_quintile_mondrian_matches_shipped_numbers_and_is_schema_valid(scripts: Any) -> None:
    mh = scripts.colab_train_global_mh_c32
    preds, y, cond = _cal_arrays()
    fitted = mh._fit_quintile_mondrian(preds, y, cond)
    lower, upper = _legacy_quintile_offsets(preds, y, cond)
    assert fitted["lowerOffsetsCm"] == lower
    assert fitted["upperOffsetsCm"] == upper
    assert sum(fitted["binCounts"]) == len(y)

    model = _valid_model()
    model["mlp"]["mondrianConformal"] = fitted
    assert scripts.colab_train_global_cirque30.validate_edge_model(model) == []

    # Offsets are fit on calibration only; applied to those rows they must reach >= 80%.
    adj = se.apply_mondrian_conformal(preds, cond, fitted)
    coverage = float(np.mean((y >= adj[:, 0]) & (y <= adj[:, 2])))
    assert coverage >= 0.80


def test_quintile_mondrian_empty_bin_uses_pooled_offsets_not_silent_zero(scripts: Any) -> None:
    mh = scripts.colab_train_global_mh_c32
    preds, y, cond = _cal_arrays()
    cond = np.where(cond < np.quantile(cond, 0.5), 0.0, cond)  # ties collapse edges 0.2 == 0.4
    preds[:, 2] = preds[:, 1]  # degenerate upper quantile so a real upper offset is required

    fitted = mh._fit_quintile_mondrian(preds, y, cond)
    empty = [i for i, c in enumerate(fitted["binCounts"]) if c == 0]
    assert empty, "fixture must produce an empty quintile"
    assert all(fitted["upperOffsetsCm"][b] > 0.0 for b in empty)

    # The shipped inline loop either crashed after training (numpy >= 2: IndexError on the
    # empty slice) or turned the NaN quantile into a silent 0.0 offset (max(0.0, nan)).
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            _, legacy_upper = _legacy_quintile_offsets(preds, y, cond)
    except IndexError:
        pass
    else:
        assert all(legacy_upper[b] == 0.0 for b in empty)
    assert all(math.isfinite(v) for v in fitted["lowerOffsetsCm"] + fitted["upperOffsetsCm"])


def test_quintile_mondrian_rejects_nan_and_empty_calibration(scripts: Any) -> None:
    mh = scripts.colab_train_global_mh_c32
    preds, y, cond = _cal_arrays(50)
    y_nan = y.copy()
    y_nan[3] = np.nan
    with pytest.raises(ValueError, match="finite"):
        mh._fit_quintile_mondrian(preds, y_nan, cond)
    with pytest.raises(ValueError, match="non-empty"):
        mh._fit_quintile_mondrian(np.empty((0, 3)), np.empty(0), np.empty(0))


# --------------------------------------------------------------------------- grid lookup


def _era5_grid() -> tuple[np.ndarray, np.ndarray]:
    return np.arange(90.0, -90.25, -0.25), np.arange(0.0, 360.0, 0.25)


def test_nearest_grid_indices_wraps_longitude_across_greenwich(phase7: Any) -> None:
    lats, lons = _era5_grid()
    # Pyrenees-like station just west of the prime meridian: true nearest column is 0.0 deg.
    st_lat, st_lon = np.array([42.7]), np.array([-0.05])
    lat_idx, lon_idx = phase7._nearest_grid_indices(lats, lons, st_lat, st_lon)
    assert lons[lon_idx[0]] == 0.0
    assert lats[lat_idx[0]] == 42.75

    legacy = int(np.argmin(np.abs(lons - (st_lon[0] % 360.0))))  # pre-fix linear distance
    assert lons[legacy] == 359.75, "legacy lookup lands one column (0.25 deg) too far west"


def test_nearest_grid_indices_handles_both_longitude_conventions(phase7: Any) -> None:
    lats, lons = _era5_grid()
    st_lat = np.array([36.6, -43.5, 61.2, -33.0])
    st_lon = np.array([137.8, 170.1, 8.9, -70.3])  # Japan, NZ, Norway, Chile
    lat_idx, lon_idx = phase7._nearest_grid_indices(lats, lons, st_lat, st_lon)
    np.testing.assert_allclose(lats[lat_idx], [36.5, -43.5, 61.25, -33.0])
    np.testing.assert_allclose(lons[lon_idx], [137.75, 170.0, 9.0, 289.75])

    # Same stations given as 0..360, and against a -180..180 grid, select the same cells.
    _, lon_idx_360 = phase7._nearest_grid_indices(lats, lons, st_lat, st_lon % 360.0)
    np.testing.assert_array_equal(lon_idx_360, lon_idx)
    grid_180 = np.arange(-180.0, 180.0, 0.25)
    _, lon_idx_180 = phase7._nearest_grid_indices(lats, grid_180, st_lat, st_lon)
    np.testing.assert_allclose(grid_180[lon_idx_180] % 360.0, lons[lon_idx])


def test_nearest_grid_indices_rejects_bad_coordinates(phase7: Any) -> None:
    lats, lons = _era5_grid()
    with pytest.raises(ValueError, match="finite"):
        phase7._nearest_grid_indices(lats, lons, np.array([np.nan]), np.array([10.0]))
    with pytest.raises(ValueError, match="out of range"):
        phase7._nearest_grid_indices(lats, lons, np.array([137.8]), np.array([36.6]))  # swapped


# --------------------------------------------------------------------------- retry


def test_retry_call_backs_off_then_succeeds_and_reraises_when_exhausted(phase7: Any) -> None:
    sleeps: list[float] = []
    calls = {"n": 0}

    def flaky(value: int) -> int:
        calls["n"] += 1
        if calls["n"] < 3:
            raise OSError("transient")
        return value * 2

    assert phase7._retry_call(flaky, 21, attempts=4, base_delay_s=1.0, sleep=sleeps.append) == 42
    assert sleeps == [1.0, 2.0]

    def always(_: int) -> int:
        raise TimeoutError("gcs down")

    with pytest.raises(TimeoutError, match="gcs down"):
        phase7._retry_call(always, 1, attempts=3, sleep=sleeps.append)
    assert len(sleeps) == 4


# --------------------------------------------------------------------------- GHCN parsing

_STATION_NH = {
    "station_id": "USS0011J42S",
    "name": "ALTA TEST",
    "macro_region": "North America",
    "country": "US",
    "latitude": 40.59,
    "longitude": -111.64,
    "elevation_m": 2661.0,
}
_STATION_SH = {**_STATION_NH, "station_id": "NZ000093994", "country": "NZ", "latitude": -43.5}

_CSV_HEADER = "ID,DATE,ELEMENT,DATA_VALUE,M_FLAG,Q_FLAG,S_FLAG,OBS_TIME"


def _csv(rows: list[tuple[str, str, Any, str]], sid: str = "USS0011J42S") -> str:
    body = [f"{sid},{d},{el},{val},,{q},S," for d, el, val, q in rows]
    return "\n".join([_CSV_HEADER, *body]) + "\n"


class _Resp:
    def __init__(self, text: str) -> None:
        self._text = text

    def __enter__(self) -> _Resp:
        return self

    def __exit__(self, *exc: object) -> None:
        return None

    def read(self) -> bytes:
        return self._text.encode("utf-8")


def test_parse_ghcn_rows_drops_flagged_and_keeps_first_value(phase7: Any) -> None:
    raw = _csv(
        [
            ("20200103", "SNOW", 120, ""),
            ("20200102", "SNWD", 900, ""),
            ("20200102", "SNOW", 999, "I"),  # failed QC -> dropped
            ("20200102", "SNOW", 50, ""),
            ("20200102", "SNOW", 70, ""),  # duplicate -> first wins
            ("20200102", "TMAX", -55, ""),
            ("2020-1-4", "SNOW", 10, ""),  # malformed date
            ("20200105", "SNOW", "", ""),  # missing value
        ]
    )
    assert phase7._parse_ghcn_snow_rows(raw) == [
        ("20200102", 50.0, 900.0),
        ("20200103", 120.0, None),
    ]
    rows = phase7._parse_ghcn_snow_rows(raw)
    assert phase7._rows_from_cache_text(phase7._rows_to_cache_text(rows)) == rows


def test_daily_snow_units_depth_delta_and_winter_filter(phase7: Any) -> None:
    rows = [
        ("20200110", 254.0, None),  # GHCN SNOW is mm: 254 mm -> 25.4 cm
        ("20200111", None, 1000.0),
        ("20200112", None, 1300.0),  # consecutive-day depth delta 30 cm
        ("20200114", None, 1900.0),  # 2-day gap -> no delta
        ("20200115", None, 1880.0),  # 2 cm of settling -> clamped to 0
        ("20200116", 99999.0, None),  # absurd SNOW rejected, no depth fallback
        ("20200710", 300.0, None),  # NH summer ignored
    ]
    daily = phase7._daily_snow_from_rows(rows, is_sh=False)
    assert daily == {"2020-01-10": 25.4, "2020-01-12": 30.0, "2020-01-15": 0.0}

    # Southern Hemisphere keeps May-Oct instead.
    assert phase7._daily_snow_from_rows(rows, is_sh=True) == {"2020-07-10": 30.0}


def test_min_date_default_truncates_pre_2019_seasons_and_can_be_lowered(phase7: Any) -> None:
    rows = [("20160115", 200.0, None), ("20190115", 300.0, None)]
    assert phase7._daily_snow_from_rows(rows, is_sh=False) == {"2019-01-15": 30.0}
    widened = phase7._daily_snow_from_rows(rows, is_sh=False, min_date="20151001")
    assert widened == {"2016-01-15": 20.0, "2019-01-15": 30.0}


def test_events_multi_horizon_windows_and_season_labels(phase7: Any) -> None:
    daily = {"2019-12-30": 10.0, "2019-12-31": 4.0, "2020-01-01": 1.0, "2020-01-05": 1.9}
    events = phase7._events_from_daily_snow(_STATION_NH, daily)
    got = {(e["date"], e["horizon_hours"]): e["obs_snow_cm"] for e in events}
    assert got == {
        ("2019-12-30", 24): 10.0,
        ("2019-12-31", 24): 4.0,
        ("2019-12-31", 48): 14.0,
        ("2020-01-01", 48): 5.0,
        ("2020-01-01", 72): 15.0,
    }
    assert {e["season"] for e in events} == {2020}

    # SH winter: May-Sep stay in the calendar year, October rolls into the next season label.
    sh = phase7._events_from_daily_snow(_STATION_SH, {"2024-07-01": 12.0, "2024-10-02": 12.0})
    assert {e["date"]: e["season"] for e in sh} == {"2024-07-01": 2024, "2024-10-02": 2025}


def test_fetch_station_storms_caches_per_station_and_never_refetches(
    phase7: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    raw = _csv([("20160115", "SNOW", 200, ""), ("20190115", "SNOW", 300, "")])
    hits: list[str] = []

    def fake_urlopen(url: str, timeout: float = 0) -> _Resp:
        hits.append(url)
        return _Resp(raw)

    monkeypatch.setattr(phase7.urllib.request, "urlopen", fake_urlopen)
    first = phase7._fetch_station_storms(_STATION_NH)
    assert [(e["date"], e["season"], e["obs_snow_cm"]) for e in first] == [
        ("2019-01-15", 2019, 30.0)
    ]
    cache_file = tmp_path / "cirque-cache" / "ghcn" / "by_station" / "USS0011J42S.csv"
    assert cache_file.exists() and len(hits) == 1

    def boom(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("station was re-fetched despite the on-disk cache")

    monkeypatch.setattr(phase7.urllib.request, "urlopen", boom)
    assert phase7._fetch_station_storms(_STATION_NH) == first
    # The cache holds the full record, so a wider window needs no new download either.
    wide = phase7._fetch_station_storms(_STATION_NH, min_date="20151001")
    assert [e["season"] for e in wide] == [2016, 2019]
    assert phase7.FAILED_STATION_IDS == []


def test_station_download_failure_is_recorded_not_silently_dropped(
    phase7: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    attempts: list[str] = []

    def down(url: str, timeout: float = 0) -> None:
        attempts.append(url)
        raise urllib.error.URLError("connection reset")

    monkeypatch.setattr(phase7.urllib.request, "urlopen", down)
    assert phase7._fetch_station_storms(_STATION_NH) == []
    assert len(attempts) == 3, "transient failures must be retried"
    assert phase7.FAILED_STATION_IDS == ["USS0011J42S"]
    assert not (tmp_path / "cirque-cache" / "ghcn" / "by_station" / "USS0011J42S.csv").exists()

    phase7._check_station_failures(1000)  # 0.1% lost: warn only
    with pytest.raises(RuntimeError, match="silently lose stations"):
        phase7._check_station_failures(10)


def test_station_without_ghcn_file_is_an_empty_cacheable_result(
    phase7: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    def not_found(url: str, timeout: float = 0) -> None:
        raise urllib.error.HTTPError(url, 404, "Not Found", None, None)  # type: ignore[arg-type]

    monkeypatch.setattr(phase7.urllib.request, "urlopen", not_found)
    assert phase7._fetch_station_storms(_STATION_NH) == []
    assert phase7.FAILED_STATION_IDS == []


# --------------------------------------------------------------------------- v6 backfill


def test_v6_backfill_requests_its_whole_window_in_station_order(
    scripts: Any, phase7: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    backfill = scripts.colab_backfill_train_global_v6
    seen_min_dates: set[str] = set()

    def fake_fetch(station: dict[str, Any], *, min_date: str = "20181001") -> list[dict[str, Any]]:
        seen_min_dates.add(min_date)
        time.sleep(0.02 * (3 - station["rank"]))  # later stations finish first
        return [
            {"station_id": station["station_id"], "season": season}
            for season in range(2015, 2023)
            if f"{season - 1}1101" >= min_date  # what a real fetch can see for NH winters
        ]

    monkeypatch.setattr(phase7, "_fetch_station_storms", fake_fetch)
    stations = [{"station_id": f"S{i}", "rank": i} for i in range(3)]
    events = backfill._collect_backfill_events(stations)

    assert len(seen_min_dates) == 1
    (min_date,) = seen_min_dates
    assert min_date <= "20151001", "2016 season starts Oct 2015; 20181001 dropped 3 of 5 winters"
    assert [(e["station_id"], e["season"]) for e in events] == [
        (f"S{i}", season) for i in range(3) for season in range(2016, 2021)
    ]


# --------------------------------------------------------------------------- NBM coords


def test_nbm_scoring_excludes_stations_without_coordinates(scripts: Any) -> None:
    mod = scripts.backfill_winter_2026_and_nbm
    coord_map = {"A": (40.5, -111.6), "C": (46.8, -121.7)}
    keep, coords = mod._known_station_coords(["A", "B", "C"], coord_map)
    assert keep.tolist() == [True, False, True]
    np.testing.assert_allclose(coords, [[40.5, -111.6], [46.8, -121.7]])

    keep, coords = mod._known_station_coords(["B"], coord_map)
    assert keep.tolist() == [False] and coords.shape == (0, 2)
