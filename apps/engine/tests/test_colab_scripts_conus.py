"""Offline guards for the CONUS / HRRR Colab training scripts under ``apps/engine/scripts``.

The scripts need pandas / torch / zarr / s3fs / catboost at import time, none of which are
installed in the engine dev environment, so they are loaded through ``importlib`` with
permissive stub modules. Only pure numpy / stdlib helpers are exercised: no training, no
network, no GPU.
"""

from __future__ import annotations

import ast
import asyncio
import importlib
import importlib.util
import json
import math
import subprocess
import sys
import types
from datetime import date
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import pytest

from cirque_engine.ingest.historical import HistoricalStation
from cirque_engine.ml import scientific_eval as se

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"
OWNED_SCRIPTS: tuple[str, ...] = (
    "colab_train_hrrr_phase2.py",
    "colab_train_hrrr_phase3.py",
    "colab_train_hrrr_phase3b.py",
    "colab_train_hrrr_phase6.py",
    "colab_train_hrrr_phase8.py",
    "colab_train_conus_cirque30.py",
    "colab_train_multihorizon_c31.py",
    "colab_train_v3.py",
    "train_v3_cli.py",
    "train_conus_cirque22.py",
    "train_conus_cirque24.py",
    "experiment_conus_v6.py",
)
# Heavy third-party modules the scripts import that the dev venv does not ship, plus sibling
# scripts owned by other suites (stubbed so their import-time behaviour cannot leak in here).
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
    "train_distilled_cirque23",
    "calibrate_cirque2_mondrian",
)


class _PermissiveMeta(type):
    """Class attributes resolve to no-op callables (e.g. ``CRS.from_proj4(...)``)."""

    def __getattr__(cls, name: str) -> Any:
        if name.startswith("__"):
            raise AttributeError(name)
        return lambda *args, **kwargs: None


class _StubModule(types.ModuleType):
    """Module whose attributes are subclassable placeholder classes (e.g. ``nn.Module``)."""

    def __getattr__(self, name: str) -> Any:
        if name.startswith("__"):
            raise AttributeError(name)
        placeholder = _PermissiveMeta(name, (), {})
        setattr(self, name, placeholder)
        return placeholder


@pytest.fixture
def load_script(monkeypatch: pytest.MonkeyPatch):
    """Import a script by filename with heavy deps stubbed; undo every global side effect."""
    saved_path = list(sys.path)
    saved_modules = set(sys.modules)
    for name in STUBBED_MODULES:
        try:
            found = importlib.util.find_spec(name) is not None
        except (ImportError, ValueError):
            found = False
        if not found or name in ("train_distilled_cirque23", "calibrate_cirque2_mondrian"):
            stub = _StubModule(name)
            monkeypatch.setitem(sys.modules, name, stub)
            parent, _, child = name.rpartition(".")
            if parent and isinstance(sys.modules.get(parent), _StubModule):
                setattr(sys.modules[parent], child, stub)
    monkeypatch.syspath_prepend(str(SCRIPTS_DIR))
    monkeypatch.delenv("CIRQUE_COLAB_WORKDIR", raising=False)

    def _load(filename: str) -> types.ModuleType:
        return importlib.import_module(filename.removesuffix(".py"))

    yield _load

    sys.path[:] = saved_path
    for name in set(sys.modules) - saved_modules:
        del sys.modules[name]


def _tree(filename: str) -> ast.Module:
    return ast.parse((SCRIPTS_DIR / filename).read_text(encoding="utf-8"), filename=filename)


# --------------------------------------------------------------------------------------
# Static (AST) guards over every owned script
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize("filename", OWNED_SCRIPTS)
def test_script_is_import_safe_and_guarded(filename: str) -> None:
    tree = _tree(filename)

    guards = [
        node
        for node in tree.body
        if isinstance(node, ast.If) and "__main__" in ast.unparse(node.test)
    ]
    assert len(guards) == 1, "script needs exactly one `if __name__ == '__main__':` guard"

    # Nothing outside the guard may kick off work at import: no main(), no pip, no subprocess.
    forbidden_calls: list[str] = []
    for node in tree.body:
        if node in guards or isinstance(
            node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
        ):
            continue
        for sub in ast.walk(node):
            if isinstance(sub, ast.Call):
                called = ast.unparse(sub.func)
                if called in {"main", "_ensure_deps"} or called.startswith("subprocess."):
                    forbidden_calls.append(f"{called} (line {sub.lineno})")
    assert not forbidden_calls, f"import-time side effects: {forbidden_calls}"

    for node in ast.walk(tree):
        if isinstance(node, ast.ExceptHandler):
            assert node.type is not None, f"bare `except:` at line {node.lineno}"
        if isinstance(node, ast.Assert):
            # `python -O` strips asserts; export/divergence guards must be real raises.
            pytest.fail(f"runtime `assert` at line {node.lineno}; raise an explicit error")
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            for banned in ("/tmp", "/content"):
                assert banned not in node.value, (
                    f"hard-coded {banned} path at line {node.lineno}: {node.value!r}"
                )
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "extractall"
        ):
            assert any(kw.arg == "filter" for kw in node.keywords), (
                f"tarfile.extractall without filter= at line {node.lineno}"
            )


@pytest.mark.parametrize("filename", OWNED_SCRIPTS)
def test_torch_training_is_seeded(filename: str) -> None:
    source = (SCRIPTS_DIR / filename).read_text(encoding="utf-8")
    if "torch.optim" not in source:
        pytest.skip("script does not run a torch training loop itself")
    assert "torch.manual_seed(" in source, "torch training loop without torch.manual_seed"


def test_gbdt_teachers_pin_their_seeds() -> None:
    """Every LightGBM / XGBoost / CatBoost estimator must set an explicit seed."""
    estimators = {
        "LGBMRegressor": "random_state",
        "XGBRegressor": "random_state",
        "CatBoostRegressor": "random_seed",
    }
    unseeded: list[str] = []
    for filename in OWNED_SCRIPTS:
        for node in ast.walk(_tree(filename)):
            if not isinstance(node, ast.Call):
                continue
            name = ast.unparse(node.func).rsplit(".", 1)[-1]
            seed_kw = estimators.get(name)
            if seed_kw and not any(kw.arg == seed_kw for kw in node.keywords):
                unseeded.append(f"{filename}:{node.lineno} {name}")
    assert not unseeded, f"estimators without an explicit seed: {unseeded}"


def test_chronological_splits_never_use_random_splitters() -> None:
    """Train/val/holdout must stay season-based; shuffled splitters would leak across time."""
    banned = {"train_test_split", "KFold", "ShuffleSplit", "StratifiedKFold"}
    hits: list[str] = []
    for filename in OWNED_SCRIPTS:
        for node in ast.walk(_tree(filename)):
            if isinstance(node, ast.Name) and node.id in banned:
                hits.append(f"{filename}:{node.lineno} {node.id}")
            if isinstance(node, ast.ImportFrom):
                hits.extend(
                    f"{filename}:{node.lineno} {alias.name}"
                    for alias in node.names
                    if alias.name in banned
                )
    assert not hits, f"random/ungrouped splitters found (use season splits + GroupKFold): {hits}"


# --------------------------------------------------------------------------------------
# colab_train_conus_cirque30.py: import hygiene, artifact validation, atomic export
# --------------------------------------------------------------------------------------


def _tiny_edge_model() -> dict[str, Any]:
    rng = np.random.default_rng(7)
    return {
        "version": "cirque-test",
        "sweBiasSlope": 1.04,
        "sweSpreadScale": 1.15,
        "slrBase": 9.2,
        "slrDgzBoost": 5.8,
        "slrWindPenalty": 0.09,
        "slrLakeEffectBoost": 0.0,
        "windwardOrographicGain": 0.18,
        "mlp": {
            "inputMean": [0.0] * 14,
            "inputStd": [1.0] * 14,
            "conformalOffsetCm": 0.0,
            "layers": [
                {
                    "weight": np.round(rng.normal(size=(4, 14)), 4).tolist(),
                    "bias": [0.0] * 4,
                    "lnWeight": [1.0] * 4,
                    "lnBias": [0.0] * 4,
                },
                {"weight": np.round(rng.normal(size=(3, 4)), 4).tolist(), "bias": [0.0] * 3},
            ],
            "mondrianConformal": {
                "featureIndex": 2,
                "binEdges": [8.0, 20.0],
                "lowerOffsetsCm": [0.1, 0.2, 0.3],
                "upperOffsetsCm": [0.5, 1.0, 2.0],
                "binCounts": [10, 5, 2],
                "alpha": 0.2,
            },
        },
    }


def test_importing_trainers_never_shells_out_to_pip(
    load_script, monkeypatch: pytest.MonkeyPatch
) -> None:
    """catboost/xgboost are absent locally: import must not try to pip-install them."""
    calls: list[Any] = []
    monkeypatch.setattr(subprocess, "check_call", lambda *a, **k: calls.append(a))
    c30 = load_script("colab_train_conus_cirque30.py")
    load_script("colab_train_multihorizon_c31.py")
    assert calls == []
    assert callable(c30._teacher_libs)


def test_validate_edge_model_accepts_valid_and_rejects_corrupt(load_script) -> None:
    c30 = load_script("colab_train_conus_cirque30.py")
    c30._validate_edge_model(_tiny_edge_model())
    # The validated model must also run through the engine's reference forward pass.
    out = se.evaluate_exported_mlp(np.zeros((2, 14)), _tiny_edge_model()["mlp"])
    assert out.shape == (2, 3) and np.all(np.isfinite(out))

    def corrupt(mutate) -> dict[str, Any]:
        model = _tiny_edge_model()
        mutate(model)
        return model

    cases = {
        "truncated mondrian offsets": lambda m: m["mlp"]["mondrianConformal"][
            "upperOffsetsCm"
        ].pop(),
        "unsorted bin edges": lambda m: m["mlp"]["mondrianConformal"].update(
            binEdges=[20.0, 8.0]
        ),
        "feature index out of range": lambda m: m["mlp"]["mondrianConformal"].update(
            featureIndex=14
        ),
        "nan weight": lambda m: m["mlp"]["layers"][0]["weight"][0].__setitem__(0, math.nan),
        "wrong input width": lambda m: m["mlp"]["layers"][0]["weight"][0].pop(),
        "13-wide inputMean": lambda m: m["mlp"]["inputMean"].pop(),
        "negative inputStd": lambda m: m["mlp"]["inputStd"].__setitem__(3, -1.0),
        "bias/row mismatch": lambda m: m["mlp"]["layers"][0]["bias"].pop(),
        "layernorm length mismatch": lambda m: m["mlp"]["layers"][0]["lnWeight"].pop(),
        "4 output logits": lambda m: (
            m["mlp"]["layers"][1]["weight"].append([0.0] * 4),
            m["mlp"]["layers"][1]["bias"].append(0.0),
        ),
        "single layer": lambda m: m["mlp"]["layers"].pop(0),
        "zero sweBiasSlope": lambda m: m.update(sweBiasSlope=0.0),
        "missing slrBase": lambda m: m.pop("slrBase"),
        "empty version": lambda m: m.update(version=""),
    }
    for label, mutate in cases.items():
        with pytest.raises(ValueError):
            c30._validate_edge_model(corrupt(mutate))
            pytest.fail(f"corrupt artifact accepted: {label}")


def test_save_edge_model_is_atomic_strict_and_size_capped(
    load_script, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    c30 = load_script("colab_train_conus_cirque30.py")
    out = tmp_path / "cirque-3.0-conus.json"

    c30._save_edge_model(out, _tiny_edge_model())
    good_bytes = out.read_bytes()
    assert json.loads(good_bytes) == _tiny_edge_model()
    assert b", " not in good_bytes and b": " not in good_bytes  # compact separators
    assert sorted(p.name for p in tmp_path.iterdir()) == [out.name]  # no .tmp left behind

    # A corrupt model must be rejected *before* the previous good artifact is touched.
    bad = _tiny_edge_model()
    bad["mlp"]["layers"][1]["bias"][0] = math.inf
    with pytest.raises(ValueError):
        c30._save_edge_model(out, bad)
    assert out.read_bytes() == good_bytes

    monkeypatch.setattr(c30, "MAX_ARTIFACT_BYTES", 512)
    with pytest.raises(ValueError, match="KB limit"):
        c30._save_edge_model(out, _tiny_edge_model())
    assert out.read_bytes() == good_bytes
    assert sorted(p.name for p in tmp_path.iterdir()) == [out.name]


def test_report_writer_emits_strict_json(load_script, tmp_path: Path) -> None:
    c30 = load_script("colab_train_conus_cirque30.py")
    report = {"crps": math.nan, "nested": [1.0, math.inf, {"n": np.float64("nan")}], "ok": 2}

    with pytest.raises(ValueError):
        c30._write_json_atomic(tmp_path / "strict.json", report)
    assert not (tmp_path / "strict.json").exists()

    path = c30._write_json_atomic(tmp_path / "report.json", report, indent=2, nan_to_null=True)
    parsed = json.loads(path.read_text(encoding="utf-8"), parse_constant=pytest.fail)
    assert parsed == {"crps": None, "nested": [1.0, None, {"n": None}], "ok": 2}


def test_target_and_coverage_helpers_do_not_propagate_nan(load_script, tmp_path: Path) -> None:
    c30 = load_script("colab_train_conus_cirque30.py")

    np.testing.assert_array_equal(
        c30._nonneg_finite_target(np.array([-0.4, 0.0, 12.5])), np.array([0.0, 0.0, 12.5])
    )
    with pytest.raises(ValueError, match="1 non-finite"):
        c30._nonneg_finite_target(np.array([1.0, math.nan, 3.0]))

    y = np.array([1.0, 2.0, 40.0, 50.0])
    q = np.array([[0.0, 1.0, 2.0], [3.0, 4.0, 5.0], [30.0, 35.0, 45.0], [10.0, 20.0, 30.0]])
    assert c30._interval_coverage(y, q, y >= 30.0) == (0.5, 2)
    assert c30._interval_coverage(y, q, y >= 99.0) == (0.0, 0)  # was NaN + RuntimeWarning

    with pytest.raises(RuntimeError, match="cal"):
        c30._require_rows(train=10, cal=0, holdout=3)
    monkey_cwd_missing = tmp_path / "nope.parquet"
    with pytest.raises(FileNotFoundError, match="nope.parquet"):
        c30._require_inputs(str(monkey_cwd_missing))


# --------------------------------------------------------------------------------------
# colab_train_multihorizon_c31.py: quintile-bin Mondrian calibration
# --------------------------------------------------------------------------------------


def _legacy_quintile_mondrian(
    cal_preds: np.ndarray, y_cal: np.ndarray, cal_cond: np.ndarray
) -> tuple[list[float], list[float], list[float]]:
    """Verbatim copy of the pre-hardening inline loop from ``main()`` (numeric reference)."""
    edges = np.quantile(cal_cond, [0.2, 0.4, 0.6, 0.8]).tolist()
    lower_offs: list[float] = []
    upper_offs: list[float] = []
    for b in range(5):
        lo_e = -float("inf") if b == 0 else edges[b - 1]
        hi_e = float("inf") if b == 4 else edges[b]
        mask = (cal_cond >= lo_e) & (cal_cond < hi_e)
        alpha_b = 0.12 if b == 4 else 0.20
        q_lo = float(np.quantile(cal_preds[mask, 0] - y_cal[mask], 1.0 - alpha_b / 2.0))
        q_hi = float(np.quantile(y_cal[mask] - cal_preds[mask, 2], 1.0 - alpha_b / 2.0))
        lower_offs.append(round(max(0.0, q_lo), 4))
        upper_offs.append(round(max(0.0, q_hi), 4))
    return [round(float(e), 4) for e in edges], lower_offs, upper_offs


def _calibration_fixture(n: int, zero_fraction: float) -> tuple[np.ndarray, ...]:
    rng = np.random.default_rng(31)
    cond = rng.gamma(2.0, 9.0, size=n)
    cond[: int(n * zero_fraction)] = 0.0
    y = np.maximum(0.0, 0.9 * cond + rng.normal(0.0, 3.0, size=n))
    p50 = 0.85 * cond + 1.0
    preds = np.column_stack([np.maximum(0.0, p50 - 2.0), p50, p50 + 2.5])
    return preds, y, cond


def test_quantile_bin_mondrian_matches_legacy_numbers_on_continuous_data(load_script) -> None:
    c31 = load_script("colab_train_multihorizon_c31.py")
    preds, y, cond = _calibration_fixture(600, zero_fraction=0.0)

    got = c31._fit_quantile_bin_mondrian(preds, y, cond)
    edges, lower, upper = _legacy_quintile_mondrian(preds, y, cond)

    assert got["binEdges"] == edges
    assert got["lowerOffsetsCm"] == lower
    assert got["upperOffsetsCm"] == upper
    assert got["featureIndex"] == 2 and got["alpha"] == 0.20
    assert sum(got["binCounts"]) == 600


def test_quantile_bin_mondrian_survives_tie_collapsed_bins(load_script) -> None:
    """>40% zero-SWE rows collapse the first two quintile edges, emptying bins 0 and 1."""
    c30 = load_script("colab_train_conus_cirque30.py")
    c31 = load_script("colab_train_multihorizon_c31.py")
    preds, y, cond = _calibration_fixture(500, zero_fraction=0.55)

    with pytest.raises(IndexError):  # the original loop died here, after all GPU training
        _legacy_quintile_mondrian(preds, y, cond)

    got = c31._fit_quantile_bin_mondrian(preds, y, cond)

    assert got["binCounts"][:2] == [0, 0] and sum(got["binCounts"]) == 500
    assert len(got["lowerOffsetsCm"]) == len(got["upperOffsetsCm"]) == 5
    offsets = np.array(got["lowerOffsetsCm"] + got["upperOffsetsCm"])
    assert np.all(np.isfinite(offsets)) and np.all(offsets >= 0.0)
    # Empty bins inherit the pooled alpha=0.20 offset rather than a silent 0 cm.
    pooled_hi = round(max(0.0, float(np.quantile(y - preds[:, 2], 0.9))), 4)
    assert got["upperOffsetsCm"][0] == got["upperOffsetsCm"][1] == pooled_hi > 0.0

    # The export must satisfy the edge-runtime schema and the engine's reference applier.
    model = _tiny_edge_model()
    model["mlp"]["mondrianConformal"] = got
    c30._validate_edge_model(model)
    calibrated = se.apply_mondrian_conformal(preds, cond, got)
    coverage = float(np.mean((y >= calibrated[:, 0]) & (y <= calibrated[:, 2])))
    assert coverage >= 0.78


def test_quantile_bin_mondrian_rejects_bad_calibration_inputs(load_script) -> None:
    c31 = load_script("colab_train_multihorizon_c31.py")
    preds, y, cond = _calibration_fixture(50, zero_fraction=0.0)

    with pytest.raises(ValueError, match="empty"):
        c31._fit_quantile_bin_mondrian(preds[:0], y[:0], cond[:0])
    with pytest.raises(ValueError, match="shape mismatch"):
        c31._fit_quantile_bin_mondrian(preds, y[:-1], cond)
    y_nan = y.copy()
    y_nan[3] = math.nan
    with pytest.raises(ValueError, match="finite"):
        c31._fit_quantile_bin_mondrian(preds, y_nan, cond)


# --------------------------------------------------------------------------------------
# HRRR dataset builders (phase 2 / 3 / 6): NaN precipitation and retry
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "filename",
    ["colab_train_hrrr_phase2.py", "colab_train_hrrr_phase3.py", "colab_train_hrrr_phase6.py"],
)
def test_nonneg_or_nan_keeps_missing_precip_visible(load_script, filename: str) -> None:
    mod = load_script(filename)
    assert max(0.0, math.nan) == 0.0  # the Python behaviour that hid missing cells
    assert math.isnan(mod._nonneg_or_nan(math.nan))
    assert math.isnan(mod._nonneg_or_nan(math.inf))
    assert mod._nonneg_or_nan(-0.3) == 0.0
    assert mod._nonneg_or_nan(np.float32(4.25)) == 4.25


class _FakeZarrGroup:
    def __init__(self, array: np.ndarray) -> None:
        self._array = array

    def __getitem__(self, leaf: str) -> np.ndarray:
        return self._array


def test_phase6_day_reader_drops_rows_with_missing_hrrr_precip(
    load_script, monkeypatch: pytest.MonkeyPatch
) -> None:
    p6 = load_script("colab_train_hrrr_phase6.py")

    def field(value: float) -> np.ndarray:
        return np.full((24, 2, 2), value, dtype=np.float32)

    apcp = field(12.0)
    apcp[11] = 5.0
    apcp[:, 1, 1] = np.nan  # station B's grid cell has no precipitation data
    fields = {
        "surface/APCP_acc_fcst/surface": apcp,
        "surface/ASNOW_acc_fcst/surface": field(0.09),
        "2m_above_ground/TMP/2m_above_ground": field(268.15),
        "2m_above_ground/RH/2m_above_ground": field(90.0),
        "700mb/TMP/700mb": field(261.15),
        "700mb/UGRD/700mb": field(10.0),
        "700mb/VGRD/700mb": field(-4.0),
        "500mb/TMP/500mb": field(243.15),
    }
    opened: list[str] = []

    def fake_open(store: str, mode: str = "r") -> _FakeZarrGroup:
        opened.append(store)
        subpath = store.split("_00z_fcst.zarr/", 1)[1]
        return _FakeZarrGroup(fields[subpath])

    monkeypatch.setattr(p6.s3fs, "S3Map", lambda path, s3=None, check=False: path)
    monkeypatch.setattr(p6.zarr, "open", fake_open)

    def station(sid: str) -> HistoricalStation:
        return HistoricalStation(
            station_id=sid,
            name=sid,
            resort_slug="test",
            latitude=40.6,
            longitude=-111.6,
            elevation_m=2900.0,
            aspect_deg=330.0,
            slope_deg=22.0,
        )

    rows = p6._read_hrrr_day(
        date(2025, 1, 15),
        events=[(0, 10.0, 12.0, 12.0, -6.0), (1, 8.0, 10.0, 12.5, -5.0)],
        stations=[station("1:UT:SNTL"), station("2:UT:SNTL")],
        iy_list=[0, 1],
        ix_list=[0, 1],
        hrrr_elevs=[2700.0, 2750.0],
        hgt_grid=np.full((2, 2), 2700.0, dtype=np.float32),
        fs=None,
    )

    assert all("hrrrzarr/sfc/20250115/20250115_00z_fcst.zarr/" in s for s in opened)
    # Before the fix station B came back as a confident nwp_p50_swe_mm == 0.0 training row.
    assert [r["station_id"] for r in rows] == ["1:UT:SNTL"]
    row = rows[0]
    assert row["season"] == 2025 and row["date"] == "2025-01-15"
    assert row["nwp_p50_swe_mm"] == 12.0
    assert row["hrrr_10to1_cm"] == 12.0  # mm SWE at 10:1 -> cm of snow
    assert row["hrrr_asnow_cm"] == pytest.approx(9.0)  # ASNOW metres -> cm
    assert row["temp_700mb_c"] == pytest.approx(-12.0)
    assert row["ridge_wind_kph"] == pytest.approx(math.hypot(10.0, -4.0) * 3.6, abs=0.01)
    assert row["nwp_p10_swe_mm"] <= row["nwp_p50_swe_mm"] <= row["nwp_p90_swe_mm"]
    assert all(math.isfinite(v) for v in row.values() if isinstance(v, float))


def test_phase6_day_reader_logs_and_skips_unreadable_day(
    load_script, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    p6 = load_script("colab_train_hrrr_phase6.py")

    def missing(store: str, mode: str = "r") -> Any:
        raise FileNotFoundError(store)

    monkeypatch.setattr(p6.s3fs, "S3Map", lambda path, s3=None, check=False: path)
    monkeypatch.setattr(p6.zarr, "open", missing)
    rows = p6._read_hrrr_day(
        date(2025, 1, 15), [(0, 1.0, 1.0, 10.0, None)], [], [0], [0], [], None, None
    )
    assert rows == []
    assert "HRRR 20250115: day skipped (FileNotFoundError" in capsys.readouterr().out


def test_phase6_retry_backs_off_then_succeeds_and_skips_permanent_errors(load_script) -> None:
    p6 = load_script("colab_train_hrrr_phase6.py")
    sleeps: list[float] = []
    attempts = {"n": 0}

    def flaky() -> str:
        attempts["n"] += 1
        if attempts["n"] < 3:
            raise OSError("SlowDown")
        return "ok"

    assert p6._retry(flaky, attempts=3, base_delay_s=0.5, label="t", sleep=sleeps.append) == "ok"
    assert attempts["n"] == 3 and sleeps == [0.5, 1.0]

    def always() -> None:
        attempts["n"] += 1
        raise OSError("down")

    attempts["n"] = 0
    with pytest.raises(OSError, match="down"):
        p6._retry(always, attempts=2, base_delay_s=0.1, sleep=sleeps.append)
    assert attempts["n"] == 2

    def missing() -> None:
        attempts["n"] += 1
        raise FileNotFoundError("no such archive day")

    attempts["n"] = 0
    with pytest.raises(FileNotFoundError):
        p6._retry(missing, attempts=5, sleep=sleeps.append)
    assert attempts["n"] == 1  # permanent: no retries, no extra sleeps
    assert sleeps == [0.5, 1.0, 0.1]


def test_phase8_require_finite_names_the_offending_input(load_script) -> None:
    p8 = load_script("colab_train_hrrr_phase8.py")
    np.testing.assert_array_equal(p8._require_finite([1, 2.5], "x"), np.array([1.0, 2.5]))
    with pytest.raises(ValueError, match="train obs_snow_cm: 2 non-finite"):
        p8._require_finite([1.0, math.nan, math.inf], "train obs_snow_cm")
    crossed = np.array([[5.0, 1.0, -2.0]])
    np.testing.assert_array_equal(p8._sort_nonneg_quantiles(crossed), np.array([[0.0, 1.0, 5.0]]))


# --------------------------------------------------------------------------------------
# colab_train_v3.py: ERA5 batch <-> station alignment
# --------------------------------------------------------------------------------------


_REAL_ASYNC_CLIENT = httpx.AsyncClient


def _run_era5_fetch(mod: Any, monkeypatch: pytest.MonkeyPatch, archive_handler) -> dict[str, Any]:
    stations = [
        HistoricalStation(f"{i}:UT:SNTL", f"st{i}", "t", 40.0 + i, -111.0, 2800.0, 330.0, 22.0)
        for i in range(3)
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "archive-api.open-meteo.com":
            return archive_handler(request)
        return httpx.Response(200, json=[])  # AWDB station list

    class _FakeSnotel:
        def __init__(self, **_: Any) -> None:
            pass

        async def fetch_snotel_daily(self, *_: Any) -> list[dict[str, Any]]:
            return []

    async def no_sleep(_: float) -> None:
        return None

    monkeypatch.setattr(
        mod.httpx,
        "AsyncClient",
        lambda **_: _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler)),
    )
    monkeypatch.setattr(mod, "HistoricalDataClient", _FakeSnotel)
    monkeypatch.setattr(mod, "_select_multi_region_stations", lambda rows, max_stations: stations)
    monkeypatch.setattr(mod.asyncio, "sleep", no_sleep)
    _, _, archive_by_id = asyncio.run(mod._fetch_snotel_and_era5(2024, 2025, 3))
    return archive_by_id


def test_v3_era5_fetch_never_misassigns_a_short_batch(
    load_script, monkeypatch: pytest.MonkeyPatch
) -> None:
    v3 = load_script("colab_train_v3.py")

    full = _run_era5_fetch(
        v3,
        monkeypatch,
        lambda req: httpx.Response(200, json=[{"elevation": 2000.0 + i} for i in range(3)]),
    )
    assert {k: v["elevation"] for k, v in full.items()} == {
        "0:UT:SNTL": 2000.0,
        "1:UT:SNTL": 2001.0,
        "2:UT:SNTL": 2002.0,
    }

    # Two series for three stations: zip(strict=False) used to pin them on stations 0 and 1.
    short = _run_era5_fetch(
        v3, monkeypatch, lambda req: httpx.Response(200, json=[{"elevation": 1.0}] * 2)
    )
    assert short == {}


def test_v3_era5_fetch_retries_transport_errors(
    load_script, monkeypatch: pytest.MonkeyPatch
) -> None:
    v3 = load_script("colab_train_v3.py")
    calls = {"n": 0}

    def flaky(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            raise httpx.ReadTimeout("slow archive", request=request)
        return httpx.Response(200, json=[{"elevation": 5.0}] * 3)

    archive = _run_era5_fetch(v3, monkeypatch, flaky)
    assert calls["n"] == 2 and len(archive) == 3  # used to crash the whole fetch


# --------------------------------------------------------------------------------------
# experiment_conus_v6.py: teacher cache and cross-fit scoring
# --------------------------------------------------------------------------------------


def test_v6_teacher_cache_is_rejected_when_stale(load_script, tmp_path: Path) -> None:
    v6 = load_script("experiment_conus_v6.py")
    path = tmp_path / "teacher_direct_4q.npy"
    assert v6._load_cached_teacher(path, 6) is None

    oof = np.arange(24, dtype=np.float64).reshape(6, 4)
    v6._save_npy_atomic(path, oof)
    assert sorted(p.name for p in tmp_path.iterdir()) == [path.name]
    np.testing.assert_array_equal(v6._load_cached_teacher(path, 6), oof)

    # Training frame changed size since the cache was written -> must retrain, not reuse.
    assert v6._load_cached_teacher(path, 7) is None
    oof[2, 1] = math.nan
    v6._save_npy_atomic(path, oof)
    assert v6._load_cached_teacher(path, 6) is None
    path.write_bytes(b"not a npy file")
    assert v6._load_cached_teacher(path, 6) is None


def test_v6_crossfit_has_no_nan_without_heavy_storms(load_script) -> None:
    v6 = load_script("experiment_conus_v6.py")
    rng = np.random.default_rng(6)
    n = 240
    x = np.zeros((n, 14))
    x[:, 1] = rng.uniform(0.0, 30.0, size=n)
    x[:, 2] = x[:, 1] * 1.4
    y = np.minimum(25.0, np.maximum(0.0, x[:, 1] + rng.normal(0.0, 2.0, size=n)))  # all < 30 cm
    q_raw = np.column_stack([np.maximum(0.0, x[:, 1] - 2.0), x[:, 1], x[:, 1] + 2.0])
    stations = np.array([f"S{i % 12}" for i in range(n)])
    halves = v6._station_halves(stations)
    assert set(halves.tolist()) == {0, 1}
    np.testing.assert_array_equal(halves, v6._station_halves(stations))  # crc32: stable

    out = v6._crossfit_layout(q_raw, y, x, halves, "default_20")
    assert out["heavy_ge30cm_cov"] == 0.0  # was NaN, which json.dumps wrote as invalid JSON
    assert all(math.isfinite(v) for v in out.values())
    json.dumps(out, allow_nan=False)

    with pytest.raises(ValueError, match="non-finite"):
        v6._nonneg_finite(np.array([1.0, math.nan]))


# --------------------------------------------------------------------------------------
# train_v3_cli.py: synthetic corpus must never be published
# --------------------------------------------------------------------------------------


def test_v3_cli_refuses_to_publish_synthetic_weights(
    load_script, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    cli = load_script("train_v3_cli.py")

    with pytest.raises(SystemExit, match="synthetic-only"):
        cli._publish_guard({"trainingDataSource": cli.SYNTHETIC_DATA_SOURCE})
    with pytest.raises(SystemExit, match="unknown data source"):
        cli._publish_guard({})
    cli._publish_guard({"trainingDataSource": "usda-nrcs-snotel+noaa-hrrr-3km-00z-fcst-zarr"})

    def boom(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("must not train or upload when --publish is refused")

    monkeypatch.setattr(cli, "build_multi_station_corpus", boom)
    monkeypatch.setattr(cli.subprocess, "run", boom)
    monkeypatch.setattr(
        sys, "argv", ["train_v3_cli.py", "--publish", "--output", str(tmp_path / "w.json")]
    )
    with pytest.raises(SystemExit, match="Refusing to publish"):
        cli.main()
    assert not (tmp_path / "w.json").exists()


def test_v3_cli_corpus_is_deterministic_and_finite(load_script) -> None:
    cli = load_script("train_v3_cli.py")
    kwargs = {"n_stations": 6, "seasons": (2024, 2025), "events_per_season": 8, "seed": 11}
    first = cli.build_multi_station_corpus(**kwargs)
    assert first == cli.build_multi_station_corpus(**kwargs)
    assert first != cli.build_multi_station_corpus(**{**kwargs, "seed": 12})
    assert len(first) == 16 and {r["season"] for r in first} == {2024, 2025}
    for row in first:
        numeric = [v for v in row.values() if isinstance(v, float)]
        assert all(math.isfinite(v) for v in numeric)
        assert row["nwp_p10_swe_mm"] <= row["nwp_p50_swe_mm"] <= row["nwp_p90_swe_mm"]
        assert row["obs_snow_cm"] == pytest.approx(row["obs_swe_mm"] * row["obs_slr"] / 10.0)
