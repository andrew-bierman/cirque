"""Offline guards for the Colab notebooks and the Earth2Studio script in apps/engine/colab.

Nothing here trains at scale, touches the network, or needs a GPU: notebooks are parsed as JSON
and checked statically against the installed ``cirque_engine`` package, and the few cells that
are executed run with stubbed subprocess/torch/Colab modules and tiny in-memory data.
"""

from __future__ import annotations

import ast
import importlib.util
import json
import os
import random
import re
import subprocess
import sys
import tomllib
import types
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from _notebook_utils import (
    COLAB_DIR,
    NOTEBOOK_PATHS,
    CodeCell,
    EngineUsageChecker,
    code_cells,
    list_assignment,
    load_notebook,
    magic_lines,
    ordered_calls,
    string_constants,
    top_level_imports,
)
from cirque_engine.ml.joint_quantile import EdgeModelV3, JointQuantileFeatures

ENGINE_DIR = COLAB_DIR.parent
ALTA_NB = COLAB_DIR / "alta_collins_deep_train.ipynb"
MULTI_NB = COLAB_DIR / "multi_station_joint_quantile_train.ipynb"

# Present on the Colab base image (or stdlib/first-party); everything else a notebook imports
# must come from its pinned PIP_REQUIREMENTS.
BASE_IMAGE_PACKAGES = {"numpy", "pandas", "pyarrow", "torch", "google", "packaging"}
TRAINING_CALL_SUFFIXES = (".fit", ".backward")
TRAINING_CALL_NAMES = {"train_pipeline", "train_and_export"}

notebooks = pytest.mark.parametrize("nb_path", NOTEBOOK_PATHS, ids=lambda p: p.stem)


def _locked_versions() -> dict[str, str]:
    lock = tomllib.loads((ENGINE_DIR / "uv.lock").read_text(encoding="utf-8"))
    return {pkg["name"]: pkg["version"] for pkg in lock["package"]}


def test_both_notebooks_are_discovered() -> None:
    assert {p.name for p in NOTEBOOK_PATHS} >= {ALTA_NB.name, MULTI_NB.name}


@notebooks
def test_notebook_is_valid_nbformat4_with_cleared_outputs(nb_path: Path) -> None:
    raw = nb_path.read_text(encoding="utf-8")
    nb = load_notebook(nb_path)
    assert raw.endswith("\n")
    assert set(nb) == {"cells", "metadata", "nbformat", "nbformat_minor"}
    assert nb["nbformat"] == 4
    assert nb["metadata"]["accelerator"] == "GPU"
    assert nb["metadata"]["kernelspec"]["name"] == "python3"
    assert nb["cells"]
    for i, cell in enumerate(nb["cells"]):
        assert cell["cell_type"] in {"code", "markdown"}, f"cell {i}"
        assert isinstance(cell["metadata"], dict), f"cell {i}"
        assert isinstance(cell["source"], list), f"cell {i}"
        assert all(isinstance(line, str) for line in cell["source"]), f"cell {i}"
        assert "".join(cell["source"]).strip(), f"cell {i} is empty"
        if cell["cell_type"] == "code":
            assert cell["outputs"] == [], f"cell {i} has stored outputs"
            assert cell["execution_count"] is None, f"cell {i} has an execution count"
        else:
            assert "outputs" not in cell and "execution_count" not in cell, f"cell {i}"


@notebooks
def test_every_code_cell_parses_as_python(nb_path: Path) -> None:
    # code_cells() runs ast.parse on each cell after replacing `!`/`%` magics with `pass`.
    assert code_cells(nb_path)


@notebooks
def test_cirque_engine_usage_matches_installed_package(nb_path: Path) -> None:
    checker = EngineUsageChecker()
    checker.check(code_cells(nb_path))
    assert not checker.errors, "\n".join(checker.errors)
    assert checker.objects, "notebook no longer imports cirque_engine; update this test"
    assert checker.checked_calls >= 3, "signature check went vacuous"


def test_engine_usage_checker_catches_api_drift() -> None:
    # The checker itself must flag the three kinds of drift it exists for.
    source = "\n".join(
        [
            "from cirque_engine.ml.joint_quantile import EdgeModelV3, no_such_function",
            "from cirque_engine.ml.train import train_pipeline",
            "res = train_pipeline(data_csv=None, weights_path='x.json')",
            "print(res.split.holdout, res.test_slr_mae)",
            "model = EdgeModelV3().fit([], [], [], trees=3)",
        ]
    )
    checker = EngineUsageChecker()
    checker.check([CodeCell(index=0, source=source, raw_source=source, tree=ast.parse(source))])
    joined = "\n".join(checker.errors)
    assert "no attribute 'no_such_function'" in joined
    assert "weights_path" in joined  # unknown keyword on train_pipeline
    assert "res.split.holdout does not exist on ChronologicalSplit" in joined
    assert "trees" in joined  # unknown keyword on EdgeModelV3.fit
    assert "test_slr_mae" not in joined


@notebooks
def test_dependencies_are_pinned_and_installs_cannot_fail_silently(nb_path: Path) -> None:
    cells = code_cells(nb_path)
    for cell in cells:
        for line in magic_lines(cell.raw_source):
            # `!cmd` never raises on a non-zero exit, so installs/clones must not use it.
            assert not re.search(r"\b(pip|uv|conda|git|apt(-get)?)\b", line), (
                f"cell {cell.index}: {line!r} would continue silently on failure; "
                "use subprocess.run(..., check=True)"
            )

    requirements = list_assignment(cells, "PIP_REQUIREMENTS") or []
    locked = _locked_versions()
    pinned: dict[str, str] = {}
    for req in requirements:
        match = re.fullmatch(r"([A-Za-z0-9_.-]+)(\[[A-Za-z0-9_,.-]+\])?==([A-Za-z0-9_.!+]+)", req)
        assert match, f"{req!r} is not pinned with =="
        pinned[match.group(1).lower()] = match.group(3)
    for name, pinned_version in pinned.items():
        if name in locked:
            assert pinned_version == locked[name], (
                f"{name}=={pinned_version} drifted from apps/engine/uv.lock ({locked[name]})"
            )

    # Any other spelling of `pip install` in code must go through the pinned list.
    for const in string_constants(cells):
        if re.search(r"\bpip3? install\b", const):
            pytest.fail(f"unpinned inline pip command string: {const!r}")
    pip_calls = [c for c in cells if "'pip'" in c.source or '"pip"' in c.source]
    for cell in pip_calls:
        assert "*PIP_REQUIREMENTS" in cell.source and "check=True" in cell.source

    third_party = {
        name
        for name in top_level_imports(cells)
        if name not in sys.stdlib_module_names
        and name != "cirque_engine"
        and name not in BASE_IMAGE_PACKAGES
    }
    assert third_party <= set(pinned), (
        f"imports without a pinned install: {sorted(third_party - set(pinned))}"
    )


@notebooks
def test_seeds_are_set_before_any_training_call(nb_path: Path) -> None:
    cells = code_cells(nb_path)
    calls = ordered_calls(cells)
    training = [
        pos
        for pos, name in calls
        if name.endswith(TRAINING_CALL_SUFFIXES) or name in TRAINING_CALL_NAMES
    ]
    assert training, "no training call found; update TRAINING_CALL_* in this test"
    first_training = min(training)
    required = {"random.seed", "np.random.seed"}
    if "torch" in top_level_imports(cells):
        required.add("torch.manual_seed")
    for seed_call in sorted(required):
        positions = [pos for pos, name in calls if name == seed_call]
        assert positions, f"{seed_call}(...) is never called"
        assert min(positions) < first_training, f"{seed_call}(...) runs after training starts"


@notebooks
def test_no_hard_coded_runtime_paths(nb_path: Path) -> None:
    cells = code_cells(nb_path)
    for const in string_constants(cells):
        assert not re.search(r"(^|[\s'\"=:])/(tmp|content|var/tmp)(/|\b)", const), (
            f"hard-coded runtime path in string literal: {const!r}"
        )
    source = "\n".join(c.source for c in cells)
    assert "CIRQUE_CACHE_DIR" in source and "'.cache' / 'cirque'" in source
    assert "os.environ.setdefault('TMPDIR'" in source  # never clobber a caller-provided TMPDIR


@notebooks
def test_runtime_shutdown_reminder_is_last(nb_path: Path) -> None:
    cells = load_notebook(nb_path)["cells"]
    last_code = [c for c in cells if c["cell_type"] == "code"][-1]
    tail = "".join(last_code["source"])
    assert "colab stop --all && colab sessions" in tail
    assert "runtime.unassign()" in tail or "colab_runtime.unassign()" in tail
    assert "CIRQUE_AUTO_SHUTDOWN" in tail
    markdown = "\n".join("".join(c["source"]) for c in cells if c["cell_type"] == "markdown")
    assert "Disconnect and delete runtime" in markdown


# --------------------------------------------------------------------------------------
# Executed cells (stubbed: no pip, no git, no torch, no Colab)
# --------------------------------------------------------------------------------------


@pytest.fixture
def notebook_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Isolate env vars, cwd, sys.path and RNG state that notebook cells mutate."""
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("CIRQUE_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setenv("CIRQUE_ENGINE_DIR", str(ENGINE_DIR))
    monkeypatch.setenv("CIRQUE_ARTIFACTS_DIR", str(tmp_path / "artifacts"))
    monkeypatch.setenv("TMPDIR", str(tmp_path / "caller-tmp"))
    monkeypatch.setenv("UV_CACHE_DIR", str(tmp_path / "caller-uv"))
    for var in ("CIRQUE_ALTA_COLLINS_CSV", "CIRQUE_CORPUS_PARQUET", "CIRQUE_AUTO_SHUTDOWN"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setattr(sys, "path", list(sys.path))
    py_state, np_state = random.getstate(), np.random.get_state()
    yield tmp_path
    random.setstate(py_state)
    np.random.set_state(np_state)


def _exec_cell(cell: CodeCell, namespace: dict[str, Any]) -> None:
    exec(compile(cell.tree, f"<notebook cell {cell.index}>", "exec"), namespace)


def test_setup_cells_execute_offline_with_pinned_install(
    notebook_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    commands: list[tuple[list[str], dict[str, Any]]] = []

    def fake_run(cmd: list[str], **kwargs: Any) -> Any:
        if cmd[0] != "nvidia-smi":
            commands.append((list(cmd), kwargs))
        return subprocess.CompletedProcess(cmd, 0, "", "")

    monkeypatch.setattr(subprocess, "run", fake_run)
    monkeypatch.setitem(sys.modules, "pandas", types.ModuleType("pandas"))

    # Alta-Collins: cells 1-2 (runtime check, engine lookup, dependency check).
    alta = code_cells(ALTA_NB)
    ns: dict[str, Any] = {}
    _exec_cell(alta[0], ns)
    _exec_cell(alta[1], ns)
    assert ns["ENGINE_DIR"] == ENGINE_DIR
    assert ns["CACHE_DIR"] == notebook_env / "cache"
    assert (notebook_env / "cache" / "tmp").is_dir()
    assert not commands, "the Alta notebook should not shell out for installs"

    # Multi-station: Cell 1 installs exactly the pinned list and does not clone when a
    # checkout is available.
    multi = code_cells(MULTI_NB)
    ns = {}
    _exec_cell(multi[0], ns)
    assert len(commands) == 1
    cmd, kwargs = commands[0]
    assert cmd[:4] == [sys.executable, "-m", "pip", "install"]
    assert cmd[-len(ns["PIP_REQUIREMENTS"]) :] == ns["PIP_REQUIREMENTS"]
    assert kwargs.get("check") is True
    assert ns["ENGINE_DIR"] == ENGINE_DIR
    assert str(ENGINE_DIR / "src") in sys.path
    assert ns["ARTIFACTS_DIR"] == notebook_env / "artifacts"
    # A caller-provided TMPDIR survives (the old cell overwrote it with /content/.cache/tmp).
    assert os.environ["TMPDIR"] == str(notebook_env / "caller-tmp")


def test_setup_cell_fails_loudly_on_bad_engine_dir_or_failed_install(
    notebook_env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    multi = code_cells(MULTI_NB)
    monkeypatch.setitem(sys.modules, "pandas", types.ModuleType("pandas"))

    def failing_run(cmd: list[str], **kwargs: Any) -> Any:
        if cmd[0] == "nvidia-smi":
            return subprocess.CompletedProcess(cmd, 0, "", "")
        raise subprocess.CalledProcessError(1, cmd)

    monkeypatch.setattr(subprocess, "run", failing_run)
    with pytest.raises(subprocess.CalledProcessError):
        _exec_cell(multi[0], {})

    monkeypatch.setattr(
        subprocess, "run", lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, "", "")
    )
    monkeypatch.setenv("CIRQUE_ENGINE_DIR", str(notebook_env / "not-a-checkout"))
    with pytest.raises(FileNotFoundError, match="CIRQUE_ENGINE_DIR"):
        _exec_cell(multi[0], {})


def _tiny_edge_model() -> tuple[EdgeModelV3, list[JointQuantileFeatures]]:
    rng = np.random.default_rng(7)
    feats: list[JointQuantileFeatures] = []
    swe: list[float] = []
    slr: list[float] = []
    for _ in range(60):
        base = float(rng.gamma(2.0, 6.0))
        temp_c = float(rng.uniform(-15.0, 0.0))
        feats.append(
            JointQuantileFeatures(
                nwp_p10_swe_mm=base * 0.7,
                nwp_p50_swe_mm=base,
                nwp_p90_swe_mm=base * 1.3,
                nwp_model_spread_mm=base * 0.2,
                temp_c=temp_c,
                temp_700mb_c=temp_c - 4.0,
                dgz_fraction=0.4,
                ridge_wind_kph=float(rng.uniform(5.0, 60.0)),
                windward_alignment=0.3,
                elevation_anomaly_m=120.0,
                slope_deg=20.0,
                aspect_deg=float(rng.uniform(0.0, 360.0)),
                lake_effect_signal=0.1,
            )
        )
        swe.append(max(0.0, base + float(rng.normal(0.0, 1.0))))
        slr.append(float(np.clip(10.0 - 0.4 * temp_c + rng.normal(0.0, 0.5), 3.0, 24.0)))
    model = EdgeModelV3().fit(feats, swe, slr, n_estimators=4, max_depth=2, num_leaves=3)
    return model, feats


class _StationColumn:
    def nunique(self) -> int:
        return 3


@pytest.mark.parametrize("synthetic", [True, False], ids=["synthetic", "real"])
def test_export_cell_never_presents_synthetic_weights_as_shippable(
    synthetic: bool, notebook_env: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    from cirque_engine.ml.joint_quantile import predict_joint_quantile_snow

    model, feats = _tiny_edge_model()
    artifacts = notebook_env / "artifacts"
    namespace: dict[str, Any] = {
        "os": os,
        "Path": Path,
        "SEED": 42,
        "ARTIFACTS_DIR": artifacts,
        "CORPUS_IS_SYNTHETIC": synthetic,
        "EdgeModelV3": EdgeModelV3,
        "predict_joint_quantile_snow": predict_joint_quantile_snow,
        "edge_v3": model,
        "holdout_feats": feats,
        "benchmark": {"Cirque EdgeModelV3 (LGBM)": {"mae_cm": 1.0, "crps_cm": 0.7}},
        "corpus_df": {"station_id": _StationColumn()},
    }
    _exec_cell(code_cells(MULTI_NB)[-1], namespace)
    printed = capsys.readouterr().out

    shippable = artifacts / "edge_model_v3.json"
    smoke = artifacts / "edge_model_v3.synthetic.json"
    written = smoke if synthetic else shippable
    assert written.is_file()
    assert not (shippable if synthetic else smoke).exists()
    metadata = json.loads(written.read_text(encoding="utf-8"))["metadata"]
    assert metadata["syntheticOnly"] is synthetic
    assert metadata["seed"] == 42
    assert ("wrangler r2 object put" in printed) is (not synthetic)
    assert ("do NOT upload" in printed) is synthetic
    assert "colab stop --all && colab sessions" in printed


def test_export_cell_refuses_untrained_or_oversized_model(notebook_env: Path) -> None:
    from cirque_engine.ml.joint_quantile import predict_joint_quantile_snow

    model, feats = _tiny_edge_model()
    cell = code_cells(MULTI_NB)[-1]
    base: dict[str, Any] = {
        "os": os,
        "Path": Path,
        "SEED": 42,
        "ARTIFACTS_DIR": notebook_env / "artifacts",
        "CORPUS_IS_SYNTHETIC": False,
        "EdgeModelV3": EdgeModelV3,
        "predict_joint_quantile_snow": predict_joint_quantile_snow,
        "holdout_feats": feats,
        "benchmark": {"Cirque EdgeModelV3 (LGBM)": {"mae_cm": 1.0}},
        "corpus_df": {"station_id": _StationColumn()},
    }
    with pytest.raises(RuntimeError, match="no trained"):
        _exec_cell(cell, {**base, "edge_v3": EdgeModelV3()})

    model.metadata["padding"] = "x" * (210 * 1024)  # push the payload over the 200 KB budget
    with pytest.raises(ValueError, match="exceeds"):
        _exec_cell(cell, {**base, "edge_v3": model})
    assert not (notebook_env / "artifacts" / "edge_model_v3.json").exists()


def test_alta_training_cell_keeps_synthetic_weights_away_from_shipped_artifact(
    notebook_env: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """Runs the real (tiny, synthetic) train_pipeline through the notebook's training cell."""
    seeds: list[int] = []
    fake_torch = types.ModuleType("torch")
    fake_torch.manual_seed = seeds.append  # type: ignore[attr-defined]
    fake_torch.cuda = types.SimpleNamespace(is_available=lambda: False)  # type: ignore[attr-defined]
    fake_nn = types.ModuleType("torch.nn")
    fake_torch.nn = fake_nn  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    monkeypatch.setitem(sys.modules, "torch.nn", fake_nn)

    shipped = ENGINE_DIR / "artifacts" / "model_weights.json"
    shipped_before = shipped.read_bytes()
    train_cell = next(c for c in code_cells(ALTA_NB) if "train_pipeline(" in c.source)
    namespace: dict[str, Any] = {"os": os, "Path": Path}
    _exec_cell(train_cell, namespace)

    artifacts = notebook_env / "artifacts"
    assert namespace["IS_SYNTHETIC_RUN"] is True
    assert seeds == [42]
    assert (artifacts / "model_weights.synthetic.json").is_file()
    assert not (artifacts / "model_weights.json").exists()
    assert "SYNTHETIC" in capsys.readouterr().out
    assert shipped.read_bytes() == shipped_before

    # A configured-but-missing real CSV is an error, not a silent fallback to synthetic data.
    monkeypatch.setenv("CIRQUE_ALTA_COLLINS_CSV", str(notebook_env / "missing.csv"))
    with pytest.raises(FileNotFoundError, match="ALTA_COLLINS_CSV"):
        _exec_cell(train_cell, {"os": os, "Path": Path})


# --------------------------------------------------------------------------------------
# colab/earth2studio_downscale.py
# --------------------------------------------------------------------------------------


@pytest.fixture
def e2s() -> Any:
    spec = importlib.util.spec_from_file_location(
        "earth2studio_downscale", COLAB_DIR / "earth2studio_downscale.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclass(slots=True) needs the module registered
    try:
        spec.loader.exec_module(module)
        yield module
    finally:
        sys.modules.pop(spec.name, None)


def _install_fake_earth2studio(
    monkeypatch: pytest.MonkeyPatch, *, cuda: bool, fail: bool, error: Exception | None = None
) -> dict[str, Any]:
    calls: dict[str, Any] = {"seeds": []}

    def deterministic(time: Any, nsteps: int, prognostic: Any, data: Any, io: Any) -> None:
        calls["run"] = {"time": time, "nsteps": nsteps, "io": io}
        if fail:
            raise error or OSError("GFS analysis not available")

    class _Loadable:
        @classmethod
        def load_default_package(cls) -> str:
            return "pkg"

        @classmethod
        def load_model(cls, package: str) -> str:
            return f"{cls.__name__}:{package}"

    modules = {
        "earth2studio": types.SimpleNamespace(__version__="1.0.0"),
        "earth2studio.data": types.SimpleNamespace(GFS=lambda: "gfs"),
        "earth2studio.io": types.SimpleNamespace(ZarrBackend=lambda path: path),
        "earth2studio.models": types.SimpleNamespace(),
        "earth2studio.models.px": types.SimpleNamespace(AIFS=type("AIFS", (_Loadable,), {})),
        "earth2studio.run": types.SimpleNamespace(deterministic=deterministic),
        "torch": types.SimpleNamespace(
            manual_seed=calls["seeds"].append,
            cuda=types.SimpleNamespace(
                is_available=lambda: cuda,
                get_device_name=lambda idx: "Fake L4",
                empty_cache=lambda: None,
            ),
        ),
    }
    for name, module in modules.items():
        monkeypatch.setitem(sys.modules, name, module)
    return calls


def test_earth2studio_dry_run_validates_inputs_and_writes_manifest(
    e2s: Any, tmp_path: Path
) -> None:
    manifest = e2s.run_aifs_corrdiff_experiment(
        domain=e2s.DOMAINS["wasatch"],
        init_time_iso="2026-01-15T06:00:00Z",
        lead_hours=48,
        downscaler="corrdiff",
        out_dir=tmp_path / "out",
        dry_run=True,
    )
    on_disk = json.loads((tmp_path / "out" / "earth2_wasatch_manifest.json").read_text())
    assert on_disk == manifest
    assert manifest["status"] == "dry_run"
    assert manifest["pipeline"]["initTime"] == "2026-01-15T06:00:00"
    assert manifest["pipeline"]["sixHourSteps"] == 8
    assert manifest["seed"] == e2s.DEFAULT_SEED

    # Leads that used to be silently rewritten by max(1, lead // 6) are now rejected.
    for bad_lead in (0, -6, 3, 50, e2s.MAX_LEAD_HOURS + 6):
        with pytest.raises(ValueError, match="--lead-hours"):
            e2s.validate_lead_hours(bad_lead)
    for bad_init in ("yesterday", "2026-01-15T05:00:00", "2026-01-15T06:30:00", "2999-01-01"):
        with pytest.raises(ValueError, match="--init-time"):
            e2s.parse_init_time(bad_init)
    with pytest.raises(ValueError, match="--lead-hours"):
        e2s.run_aifs_corrdiff_experiment(
            e2s.DOMAINS["wasatch"], "2026-01-15T00:00:00", 7, "corrdiff", tmp_path / "bad", True
        )
    assert not (tmp_path / "bad").exists()


def test_earth2studio_install_hint_is_pinned(e2s: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "earth2studio", None)  # force ImportError, even if installed
    available, message = e2s.check_earth2studio_available()
    assert available is False
    assert re.search(r'pip install "earth2studio\[aifs\]==\d+\.\d+\.\d+"', message)
    readme = (COLAB_DIR / "README.md").read_text(encoding="utf-8")
    assert f'pip install "{e2s.EARTH2STUDIO_REQUIREMENT}"' in readme


def test_earth2studio_run_requires_gpu_and_records_failures(
    e2s: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def run(out: str, **kwargs: Any) -> dict[str, Any]:
        return e2s.run_aifs_corrdiff_experiment(
            domain=e2s.DOMAINS["tetons"],
            init_time_iso="2026-01-15T00:00:00",
            lead_hours=12,
            downscaler="corrdiff",
            out_dir=tmp_path / out,
            **kwargs,
        )

    def manifest_of(out: str) -> dict[str, Any]:
        return json.loads((tmp_path / out / "earth2_tetons_manifest.json").read_text())

    calls = _install_fake_earth2studio(monkeypatch, cuda=False, fail=False)
    with pytest.raises(RuntimeError, match="No CUDA GPU"):
        run("cpu")
    assert "run" not in calls

    calls = _install_fake_earth2studio(monkeypatch, cuda=True, fail=True)
    with pytest.raises(OSError, match="GFS analysis"):
        run("failed")
    failed = manifest_of("failed")
    assert failed["status"] == "failed"
    assert failed["error"] == "OSError: GFS analysis not available"

    calls = _install_fake_earth2studio(monkeypatch, cuda=True, fail=False)
    result = run("ok", seed=7)
    assert calls["run"]["nsteps"] == 2
    assert calls["run"]["time"] == ["2026-01-15T00:00:00"]
    assert calls["seeds"] == [7]
    assert result == manifest_of("ok")
    assert result["status"] == "completed"
    # The script only runs the AIFS rollout; it must not claim a downscaled product.
    assert result["downscalingApplied"] is False
    assert "downscaling step is not applied" in capsys.readouterr().err


def test_earth2studio_cli_reminds_to_shut_down_after_every_gpu_attempt(
    e2s: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    reminder = "colab stop --all && colab sessions"

    def run_cli(out: str, *extra: str) -> None:
        argv = ["earth2studio_downscale.py", "--init-time", "2026-01-15T00:00:00"]
        monkeypatch.setattr(sys, "argv", [*argv, "--out-dir", str(tmp_path / out), *extra])
        e2s.main()

    _install_fake_earth2studio(monkeypatch, cuda=True, fail=False)
    run_cli("ok", "--lead-hours", "12")
    captured = capsys.readouterr()
    assert json.loads(captured.out)["status"] == "completed"
    assert reminder in captured.err

    # A failed rollout leaves the GPU running just the same.
    _install_fake_earth2studio(monkeypatch, cuda=True, fail=True)
    with pytest.raises(OSError, match="GFS analysis"):
        run_cli("failed", "--lead-hours", "12")
    assert reminder in capsys.readouterr().err

    # A dry run never touches the GPU, so there is nothing to shut down.
    run_cli("dry", "--lead-hours", "12", "--dry-run")
    assert reminder not in capsys.readouterr().err


def test_earth2studio_cli_only_reports_argument_problems_as_usage_errors(
    e2s: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def run_cli(out: str, lead_hours: str) -> None:
        argv = ["earth2studio_downscale.py", "--init-time", "2026-01-15T00:00:00"]
        argv += ["--out-dir", str(tmp_path / out), "--lead-hours", lead_hours]
        monkeypatch.setattr(sys, "argv", argv)
        e2s.main()

    with pytest.raises(SystemExit) as excinfo:
        run_cli("bad-args", "7")
    assert excinfo.value.code == 2
    assert "--lead-hours must be a positive multiple of 6" in capsys.readouterr().err
    assert not (tmp_path / "bad-args").exists()

    # A ValueError from inside the model run is a crash to debug, not a bad command line.
    _install_fake_earth2studio(
        monkeypatch, cuda=True, fail=True, error=ValueError("tensor shape mismatch in AIFS")
    )
    with pytest.raises(ValueError, match="tensor shape mismatch"):
        run_cli("model-error", "12")
    assert "usage:" not in capsys.readouterr().err
    failed = json.loads((tmp_path / "model-error" / "earth2_wasatch_manifest.json").read_text())
    assert failed["error"] == "ValueError: tensor shape mismatch in AIFS"
