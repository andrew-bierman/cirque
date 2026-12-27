"""Unit and integration tests for Cirque-3.3-Global Colab script and notebook.

Covers:
- NRCS-style SNOTEL ultrasonic SNWD despiking & window depth/SWE deltas (cirque#559)
- Terrain-cleared upper-air lapse rate & real 700 hPa synoptic input (cirque#555)
- Column-aware DGZ, Arctic cold-column compaction, warm-nose riming, sub-grid orographics,
  continuous ridge wind scour, and frontal-passage phase-consistent aggregation (cirque#559)
- Proper scoring rules (MAE, CRPS, Winkler80, continuous exceedance probabilities) &
  strictly causal zero-leakage walk-forward calibration replay (cirque#559)
- Edge ML artifact validation (< 300 KB, exact SWE_FEATURE_NAMES parity, synthetic guard)
- Offline notebook JSON structure, Open-in-Colab badge, uv/pip setup execution, and export
  cell synthetic-vs-real safety guards
"""

from __future__ import annotations

import importlib.util
import json
import math
import os
import random
import subprocess
import sys
import types
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from _notebook_utils import COLAB_DIR, code_cells, exec_cell, load_notebook
from cirque_engine.ml import scientific_eval as se
from cirque_engine.ml.joint_quantile import SWE_FEATURE_NAMES, validate_edge_model_payload

ENGINE_DIR = COLAB_DIR.parent
V33_SCRIPT = ENGINE_DIR / "scripts" / "colab_train_global_v33.py"
V33_NB = COLAB_DIR / "cirque_global_snow_v33_colab.ipynb"


@pytest.fixture(scope="module")
def v33() -> Any:
    spec = importlib.util.spec_from_file_location("colab_train_global_v33", V33_SCRIPT)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


# --------------------------------------------------------------------------------------
# 1. NRCS-style SNOTEL SNWD despiking & QC (cirque#559 parity)
# --------------------------------------------------------------------------------------


def test_despike_preserves_short_series_and_legitimate_storm_ramp(v33: Any) -> None:
    t0 = 1_736_000_000_000
    hr = 3_600_000
    short = [v33.SnotelPoint(t0, 100.0), v33.SnotelPoint(t0 + hr, 145.0)]
    assert v33.despike_snow_depth_series(short) == short

    # Genuine heavy storm ramp: +12 cm/hr sustained without reverting
    ramp = [
        v33.SnotelPoint(t0 + i * hr, 100.0 + 12.0 * i)
        for i in range(6)
    ]
    assert v33.despike_snow_depth_series(ramp) == ramp


def test_despike_removes_interior_and_boundary_ultrasonic_glitches(v33: Any) -> None:
    t0 = 1_736_000_000_000
    hr = 3_600_000
    series = [
        v33.SnotelPoint(t0 + 0 * hr, 0.0),     # leading dropout (-120 cm)
        v33.SnotelPoint(t0 + 1 * hr, 120.0),
        v33.SnotelPoint(t0 + 2 * hr, 122.0),
        v33.SnotelPoint(t0 + 3 * hr, 165.0),   # interior +43 cm spike reverting to 125 cm
        v33.SnotelPoint(t0 + 4 * hr, 125.0),
        v33.SnotelPoint(t0 + 5 * hr, 127.0),
        v33.SnotelPoint(t0 + 6 * hr, 190.0),   # trailing +63 cm glitch
    ]
    cleaned = v33.despike_snow_depth_series(series)
    assert [p.value for p in cleaned] == [120.0, 122.0, 125.0, 127.0]

    delta = v33.compute_window_depth_delta_cm(series, t0 + 1 * hr, t0 + 5 * hr)
    assert delta == 7.0

    swe = [
        v33.SnotelPoint(t0 + 1 * hr, 310.0),
        v33.SnotelPoint(t0 + 5 * hr, 319.4),
    ]
    assert v33.compute_window_swe_delta_mm(swe, t0 + 1 * hr, t0 + 5 * hr) == 9.4


def test_filter_snotel_qc_rows_drops_sentinels_and_bad_slr(v33: Any) -> None:
    base = {
        "station_id": "1308:UT:SNTL",
        "temp_c": -6.0,
        "obs_swe_mm": 15.0,
        "obs_snow_cm": 18.0,  # SLR = 12:1 (valid)
    }
    rows = [
        base,
        {**base, "obs_snow_cm": -99.9},                # AWDB sentinel
        {**base, "temp_c": float("nan")},              # non-finite
        {**base, "obs_snow_cm": 320.0},                # impossible daily jump
        {**base, "obs_swe_mm": 4.0, "obs_snow_cm": 25.0},  # SLR = 62.5 > 30
        {**base, "obs_swe_mm": 20.0, "obs_snow_cm": 3.0},  # SLR = 1.5 < 3
    ]
    clean, stats = v33.filter_snotel_qc_rows(rows)
    assert len(clean) == 1
    assert stats == {
        "input_rows": 6,
        "dropped_nonfinite_or_sentinel": 2,
        "dropped_out_of_range": 1,
        "dropped_slr_qc": 2,
        "kept_rows": 1,
    }


# --------------------------------------------------------------------------------------
# 2. cirque#555 + cirque#559 physics & feature engineering
# --------------------------------------------------------------------------------------


def test_555_lapse_rate_ignores_subterranean_pressure_levels(v33: Any) -> None:
    # Resort grid at 2600 m: 850 hPa (~1460 m) is subterranean and must NOT trigger an inversion.
    lapse, is_inv = v33.compute_effective_lapse_rate_c_per_km(
        grid_temp_c=-6.0,
        rh_pct=80.0,
        precip_mm=0.0,
        wind_kph=25.0,
        temp_850mb_c=4.0,
        temp_700mb_c=-10.0,
        grid_elev_m=2600.0,
    )
    assert is_inv is False
    assert lapse == -6.8

    # True inversion aloft at 700 hPa (~3010 m > 2600 + 100 m) SHOULD damp/invert lapse rate.
    inv_lapse, inv_flag = v33.compute_effective_lapse_rate_c_per_km(
        grid_temp_c=-8.0,
        rh_pct=70.0,
        precip_mm=0.0,
        wind_kph=25.0,
        temp_700mb_c=-3.0,
        grid_elev_m=2600.0,
    )
    assert inv_flag is True
    assert inv_lapse > -6.8


def test_555_resolve_temp_700mb_preserves_real_synoptic_input(v33: Any) -> None:
    assert v33.resolve_temp_700mb_c(-11.4, temp_c=-4.0, elevation_m=2200.0) == -11.4
    fallback = v33.resolve_temp_700mb_c(None, temp_c=-4.0, elevation_m=2200.0)
    assert math.isclose(fallback, -4.0 - 6.2 * (3.01 - 2.2), rel_tol=1e-6)


def test_559_column_aware_slr_handles_dgz_arctic_compaction_and_warm_nose(v33: Any) -> None:
    slr_dgz = v33.compute_learned_slr_v33(
        temp_c=-14.0, wind_kph=12.0, rh_pct=92.0, elevation_m=2700.0,
        precip_mm=1.0, snow_fraction=1.0, temp_700mb_c=-14.0,
    )
    slr_arctic = v33.compute_learned_slr_v33(
        temp_c=-30.0, wind_kph=12.0, rh_pct=92.0, elevation_m=2700.0,
        precip_mm=1.0, snow_fraction=1.0, temp_700mb_c=-31.0,
    )
    # Arctic cold-column compaction prevents unbounded SLR inflation at -30 C.
    assert slr_arctic < slr_dgz
    assert slr_dgz >= 15.0

    # Aloft 700 hPa DGZ feeder cloud enhances SLR when surface is slightly warmer (-4 C).
    slr_no_aloft = v33.compute_learned_slr_v33(
        temp_c=-4.0, wind_kph=12.0, rh_pct=92.0, elevation_m=2200.0,
        precip_mm=1.0, snow_fraction=1.0, temp_700mb_c=-5.0,
    )
    slr_aloft_dgz = v33.compute_learned_slr_v33(
        temp_c=-4.0, wind_kph=12.0, rh_pct=92.0, elevation_m=2200.0,
        precip_mm=1.0, snow_fraction=1.0, temp_700mb_c=-14.0,
    )
    assert slr_aloft_dgz > slr_no_aloft

    # Warm nose aloft (-1 C over -8 C surface) suppresses SLR via riming penalty.
    slr_warm_nose = v33.compute_learned_slr_v33(
        temp_c=-8.0, wind_kph=12.0, rh_pct=92.0, elevation_m=2200.0,
        precip_mm=1.0, snow_fraction=1.0, temp_700mb_c=-1.0,
    )
    slr_normal = v33.compute_learned_slr_v33(
        temp_c=-8.0, wind_kph=12.0, rh_pct=92.0, elevation_m=2200.0,
        precip_mm=1.0, snow_fraction=1.0, temp_700mb_c=-10.0,
    )
    assert slr_warm_nose < slr_normal


def test_559_orographics_wind_scour_and_frontal_phase_consistency(v33: Any) -> None:
    # Windward > neutral > leeward when band > grid; zero double-counting at delta == 0.
    windward = v33.compute_orographic_precip_mm(
        10.0, 2000.0, 2800.0, wind_kph=45.0, windward_alignment=1.0, slope_deg=30.0
    )
    leeward = v33.compute_orographic_precip_mm(
        10.0, 2000.0, 2800.0, wind_kph=45.0, windward_alignment=-1.0, slope_deg=30.0
    )
    same_elev = v33.compute_orographic_precip_mm(
        10.0, 2500.0, 2500.0, wind_kph=45.0, windward_alignment=1.0, slope_deg=30.0
    )
    assert windward > leeward
    assert same_elev == 10.0

    # Continuous summit ridge wind scour at 55 kph (no cliff discontinuity) + cohesion/aspect.
    at_55 = v33.compute_ridge_wind_scour_factor("summit", 55.0, temp_c=-8.0, windward_alignment=1.0)
    at_56 = v33.compute_ridge_wind_scour_factor("summit", 56.0, temp_c=-8.0, windward_alignment=1.0)
    assert at_55 == 1.0
    assert abs(at_55 - at_56) < 0.01
    cold_windward = v33.compute_ridge_wind_scour_factor(
        "summit", 95.0, temp_c=-12.0, windward_alignment=1.0
    )
    warm_leeward = v33.compute_ridge_wind_scour_factor(
        "summit", 95.0, temp_c=0.5, windward_alignment=-1.0
    )
    assert cold_windward < warm_leeward

    # Frontal rain-to-snow transition: phase-weighted aggregation keeps cold snow microphysics.
    agg = v33.aggregate_frontal_window_features(
        [
            {
                "precip_mm": 10.0,
                "temp_c": 4.0,
                "rh_pct": 95.0,
                "wind_kph": 20.0,
                "wind_dir_deg": 200.0,
                "temp_700mb_c": -3.0,
            },
            {
                "precip_mm": 10.0,
                "temp_c": -5.0,
                "rh_pct": 90.0,
                "wind_kph": 30.0,
                "wind_dir_deg": 320.0,
                "temp_700mb_c": -14.0,
            },
        ]
    )
    assert agg["precip_mm"] == 20.0
    assert 0.45 <= agg["snow_fraction"] <= 0.55
    assert agg["temp_c"] < -4.0  # weighted toward snow-bearing hours, NOT naive mean -0.5 C
    assert agg["temp_700mb_c"] < -13.0


def test_extract_v33_features_aligns_14_edge_columns_and_25_teacher_columns(v33: Any) -> None:
    rows = v33.build_synthetic_v33_corpus(
        n_stations=6, seasons=(2024,), events_per_season=18, seed=9
    )
    x_edge, x_teacher, baseline = v33.extract_v33_features(rows)
    assert x_edge.shape == (len(rows), len(SWE_FEATURE_NAMES)) == (len(rows), 14)
    assert x_teacher.shape == (len(rows), len(v33.V33_TEACHER_FEATURE_NAMES)) == (len(rows), 25)
    assert baseline.shape == (len(rows),)
    assert np.all(np.isfinite(x_edge)) and np.all(np.isfinite(x_teacher))
    # Index 5 is temp_700mb_c in SWE_FEATURE_NAMES — must preserve real synoptic values.
    np.testing.assert_allclose(x_edge[:, 5], [r["temp_700mb_c"] for r in rows])


# --------------------------------------------------------------------------------------
# 3. Proper scoring rules & strictly causal walk-forward backtest (cirque#559 parity)
# --------------------------------------------------------------------------------------


def test_proper_scoring_rules_match_weather_core_backtest_ts(v33: Any) -> None:
    # Exact pinball CRPS & Winkler80 checks
    assert v33.compute_pinball_crps_cm(10.0, 10.0, 10.0, 14.0) == 2.0
    assert v33.crps_from_mean_pinball_cm(2.0) == 4.0  # equals deterministic MAE = |14 - 10|
    assert v33.compute_winkler_score_80(10.0, 20.0, 15.0) == 10.0  # inside -> width only
    assert v33.compute_winkler_score_80(10.0, 20.0, 24.0) == 50.0  # 10 + (2/0.2)*4 = 50
    assert v33.compute_winkler_score_80(10.0, 20.0, 7.0) == 40.0   # 10 + (2/0.2)*3 = 40

    # Continuous exceedance probability anchors exactly at p10->0.90, p50->0.50, p90->0.10.
    assert v33.estimate_exceedance_probability(8.0, 8.0, 15.0, 24.0) == pytest.approx(0.9)
    assert v33.estimate_exceedance_probability(15.0, 8.0, 15.0, 24.0) == pytest.approx(0.5)
    assert v33.estimate_exceedance_probability(24.0, 8.0, 15.0, 24.0) == pytest.approx(0.1)
    assert v33.estimate_exceedance_probability(0.0, 8.0, 15.0, 24.0) == 1.0


def test_walk_forward_backtest_is_strictly_causal_and_improves_biased_stream(v33: Any) -> None:
    t0 = 1_735_689_600_000  # 2025-01-01T00:00:00Z
    day = 24 * 3_600_000
    records = []
    for i in range(28):
        obs = 20.0 + (i % 5) * 3.0
        # Systematic under-prediction (~0.75x) and overly narrow interval
        p50 = obs * 0.74
        p10 = p50 * 0.90
        p90 = p50 * 1.10
        end_ms = t0 + (i + 1) * day
        records.append(
            v33.WalkForwardRecord(
                station_id="ALTA",
                horizon_hours=24,
                issued_at_ms=end_ms - day,
                target_window_end_ms=end_ms,
                observed_snow_cm=obs,
                p10_cm=p10,
                p50_cm=p50,
                p90_cm=p90,
                truth_source="station",
            )
        )

    res = v33.run_causal_walk_forward_backtest(records)
    assert res["evaluated_count"] == 28
    assert res["calibrated_window_count"] > 10
    assert res["comparison"]["delta_mae_cm"] < 0.0
    assert res["comparison"]["delta_crps_cm"] < 0.0
    assert res["comparison"]["delta_winkler80_cm"] < 0.0
    assert res["comparison"]["paired_crps_z_score"] > 2.0

    # Strict causality check: mutating the LAST record's observation must NOT change any prior
    # calibrated prediction!
    mutated = list(records)
    mutated[-1] = v33.WalkForwardRecord(
        station_id="ALTA",
        horizon_hours=24,
        issued_at_ms=records[-1].issued_at_ms,
        target_window_end_ms=records[-1].target_window_end_ms,
        observed_snow_cm=150.0,
        p10_cm=records[-1].p10_cm,
        p50_cm=records[-1].p50_cm,
        p90_cm=records[-1].p90_cm,
        truth_source="station",
    )
    res_mut = v33.run_causal_walk_forward_backtest(mutated)
    np.testing.assert_array_equal(
        res["calibrated_predictions"][:-1], res_mut["calibrated_predictions"][:-1]
    )

    # station_only=True excludes model_analysis records from calibration.
    analysis_only = [
        v33.WalkForwardRecord(
            station_id="EURO",
            horizon_hours=24,
            issued_at_ms=r.issued_at_ms,
            target_window_end_ms=r.target_window_end_ms,
            observed_snow_cm=r.observed_snow_cm,
            p10_cm=r.p10_cm,
            p50_cm=r.p50_cm,
            p90_cm=r.p90_cm,
            truth_source="model_analysis",
        )
        for r in records[:10]
    ]
    with pytest.raises(ValueError, match="No eligible"):
        v33.run_causal_walk_forward_backtest(analysis_only, station_only=True)


# --------------------------------------------------------------------------------------
# 4. Conformal calibration, end-to-end offline smoke trainer, and Edge ML export
# --------------------------------------------------------------------------------------


def test_quintile_mondrian_handles_empty_bins_and_rejects_nan(v33: Any) -> None:
    rng = np.random.default_rng(7)
    cond = np.where(np.arange(120) < 60, 0.0, rng.gamma(2.0, 12.0, size=120))
    mid = np.maximum(1.0, cond * 0.8)
    preds = np.column_stack([mid * 0.7, mid, mid * 1.1])
    y = np.maximum(0.0, mid + rng.normal(0.0, 5.0, size=120))
    mondrian = v33.fit_quintile_mondrian_conformal(preds, y, cond)
    assert len(mondrian["binEdges"]) == 4
    assert len(mondrian["lowerOffsetsCm"]) == 5
    assert len(mondrian["upperOffsetsCm"]) == 5
    assert all(math.isfinite(x) for x in mondrian["lowerOffsetsCm"] + mondrian["upperOffsetsCm"])

    y_bad = y.copy()
    y_bad[0] = math.nan
    with pytest.raises(ValueError, match="finite"):
        v33.fit_quintile_mondrian_conformal(preds, y_bad, cond)


def test_offline_smoke_trainer_and_edge_ml_export_end_to_end(v33: Any, tmp_path: Path) -> None:
    out_dir = tmp_path / "artifacts"
    rc = v33.main(
        ["--smoke", "--allow-numpy-smoke", "--mode", "both", "--output-dir", str(out_dir)]
    )
    assert rc == 0

    for base_name in ("cirque-3.3-global", "cirque-3.3-global-mh"):
        syn_path = out_dir / f"{base_name}.synthetic.json"
        live_path = out_dir / f"{base_name}.json"
        assert syn_path.is_file()
        assert not live_path.exists(), "synthetic run must never write a shippable artifact name"
        assert syn_path.stat().st_size < v33.MAX_EDGE_MODEL_BYTES

        payload = json.loads(syn_path.read_text(encoding="utf-8"))
        validate_edge_model_payload(payload)
        assert payload["sweFeatures"] == list(SWE_FEATURE_NAMES)
        assert payload["metadata"]["syntheticOnly"] is True
        assert payload["metadata"]["physicsRevision"] == v33.PHYSICS_REVISION

        # Forward pass parity via cirque_engine.ml.scientific_eval
        probe = np.zeros((5, 14), dtype=np.float64)
        preds = se.evaluate_exported_mlp(probe, payload["mlp"], apply_conformal=True)
        assert preds.shape == (5, 3)
        assert np.all(np.isfinite(preds))
        assert np.all(np.diff(preds, axis=1) >= 0.0)

        bench_json = out_dir / f"scientific_benchmark_{base_name.replace('-', '_')}.json"
        bench_md = out_dir / f"scientific_benchmark_{base_name.replace('-', '_')}.md"
        assert bench_json.is_file() and bench_md.is_file()
        report = json.loads(bench_json.read_text(encoding="utf-8"))
        assert "winkler80_cm" in report["holdout_raw_mlp"]
        assert "crps_cm" in report["holdout_raw_mlp"]
        assert "mae_cm" in report["holdout_raw_mlp"]
        assert "Winkler80" in bench_md.read_text(encoding="utf-8")


# --------------------------------------------------------------------------------------
# 5. Notebook structure & offline cell execution guards
# --------------------------------------------------------------------------------------


def test_v33_notebook_has_colab_badge_and_aligned_sections() -> None:
    nb = load_notebook(V33_NB)
    assert nb["nbformat"] == 4
    first_md = "".join(nb["cells"][0]["source"])
    assert "colab.research.google.com/github/andrew-bierman/cirque/blob/main/" in first_md
    assert "cirque_global_snow_v33_colab.ipynb" in first_md
    assert "cirque#555" in first_md and "cirque#559" in first_md

    all_code = "\n".join(c.source for c in code_cells(V33_NB))
    for token in (
        "despike_snow_depth_series",
        "temp_700mb_c",
        "compute_learned_slr_v33",
        "aggregate_frontal_window_features",
        "Winkler80",
        "export_v33_edge_artifact",
        "validate_edge_model_payload",
    ):
        assert token in all_code, f"notebook missing expected v3.3 component: {token}"


def test_v33_notebook_setup_cell_executes_offline_and_prefers_uv(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("CIRQUE_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setenv("CIRQUE_ENGINE_DIR", str(ENGINE_DIR))
    monkeypatch.setenv("CIRQUE_ARTIFACTS_DIR", str(tmp_path / "artifacts"))
    monkeypatch.setenv("TMPDIR", str(tmp_path / "caller-tmp"))

    commands: list[tuple[list[str], dict[str, Any]]] = []

    def fake_run(cmd: list[str], **kwargs: Any) -> Any:
        if cmd[0] != "nvidia-smi":
            commands.append((list(cmd), kwargs))
        return subprocess.CompletedProcess(cmd, 0, "", "")

    monkeypatch.setattr(subprocess, "run", fake_run)
    monkeypatch.setattr(sys, "path", list(sys.path))
    monkeypatch.setitem(sys.modules, "pandas", types.ModuleType("pandas"))
    fake_torch = types.ModuleType("torch")
    fake_torch.manual_seed = lambda seed: None  # type: ignore[attr-defined]
    fake_torch.cuda = types.SimpleNamespace(is_available=lambda: False)  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "torch", fake_torch)

    py_state, np_state = random.getstate(), np.random.get_state()
    try:
        ns: dict[str, Any] = {}
        exec_cell(code_cells(V33_NB)[0], ns)
    finally:
        random.setstate(py_state)
        np.random.set_state(np_state)

    assert len(commands) == 1
    cmd, kwargs = commands[0]
    assert kwargs.get("check") is True
    assert "pip" in cmd and "install" in cmd
    assert cmd[-len(ns["PIP_REQUIREMENTS"]) :] == ns["PIP_REQUIREMENTS"]
    assert ns["ENGINE_DIR"] == ENGINE_DIR
    assert os.environ["TMPDIR"] == str(tmp_path / "caller-tmp")


@pytest.mark.parametrize("synthetic", [True, False], ids=["synthetic", "real"])
def test_v33_notebook_export_cell_guards_synthetic_weights(
    synthetic: bool,
    v33: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("CIRQUE_AUTO_SHUTDOWN", raising=False)
    artifacts = tmp_path / "artifacts"
    artifacts.mkdir()

    # Run a tiny offline smoke fit to produce a real MLP payload for the export cell.
    rows = v33.build_synthetic_v33_corpus(
        n_stations=8, seasons=(2022, 2023, 2024, 2025), events_per_season=24, seed=7
    )
    tr = [r for r in rows if r["season"] <= 2023]
    cal = [r for r in rows if r["season"] == 2024]
    ev = [r for r in rows if r["season"] == 2025]
    res = v33.GlobalV33Trainer(
        version=v33.MODEL_VERSION_MH,
        seeds=(42,),
        fast_smoke=True,
        allow_numpy_smoke=True,
    ).fit(tr, cal, ev)

    ns: dict[str, Any] = {
        "os": os,
        "Path": Path,
        "np": np,
        "SEED": 42,
        "ARTIFACTS_DIR": artifacts,
        "CORPUS_IS_SYNTHETIC": synthetic,
        "base_scalar_weights": None,
        "qc_stats": {
            "input_rows": len(rows),
            "dropped_nonfinite_or_sentinel": 0,
            "dropped_out_of_range": 0,
            "dropped_slr_qc": 0,
            "kept_rows": len(rows),
        },
        "v33": v33,
        "results_by_model": {
            v33.MODEL_VERSION_MH: {
                "result": res,
                "holdout_rows": ev,
                "y_ev": np.array([r["obs_snow_cm"] for r in ev]),
            },
        },
    }
    exec_cell(code_cells(V33_NB)[-1], ns)
    printed = capsys.readouterr().out

    expected = artifacts / (
        "cirque-3.3-global-mh.synthetic.json" if synthetic else "cirque-3.3-global-mh.json"
    )
    other = artifacts / (
        "cirque-3.3-global-mh.json" if synthetic else "cirque-3.3-global-mh.synthetic.json"
    )
    assert expected.is_file()
    assert not other.exists()
    assert ("wrangler r2 object put" in printed) is (not synthetic)
    assert ("do NOT upload" in printed) is synthetic
    assert "colab stop --all && colab sessions" in printed
