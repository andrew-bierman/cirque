#!/usr/bin/env python3
"""Colab GPU trainer: 5-fold CatBoost+LightGBM teacher -> 5-seed distilled Cirque-3.0-Global."""

from __future__ import annotations

import copy
import json
import math
import os
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

if Path("/global_mountain_arco_era5_v4.parquet").exists():
    os.chdir("/")

import numpy as np
import pandas as pd
from sklearn.model_selection import GroupKFold


def _ensure_deps() -> None:
    missing: list[str] = []
    for pkg in ("catboost", "lightgbm"):
        try:
            __import__(pkg)
        except ImportError:
            missing.append(pkg)
    if missing:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", *missing])


_ensure_deps()

import lightgbm as lgb  # noqa: E402
from catboost import CatBoostRegressor  # noqa: E402

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    import tarfile

    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))
import colab_train_conus_cirque30 as c30  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402

# CLAUDE.md section 6: live edge weights must stay below 300 KB.
MAX_EDGE_MODEL_BYTES = 300 * 1024
_EDGE_SCALAR_FIELDS: tuple[tuple[str, bool], ...] = (
    ("sweBiasSlope", True),
    ("sweSpreadScale", True),
    ("slrBase", True),
    ("slrDgzBoost", False),
    ("slrWindPenalty", False),
    ("slrLakeEffectBoost", False),
    ("windwardOrographicGain", False),
)


def _is_num(value: Any) -> bool:
    return (
        isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    )


def _is_num_list(value: Any, length: int | None = None) -> bool:
    return (
        isinstance(value, list)
        and (length is None or len(value) == length)
        and all(_is_num(v) for v in value)
    )


def validate_edge_model(model: Any) -> list[str]:
    """Return every way ``model`` violates ``CirqueEdgeModelWeightsSchema`` (edge-ml.ts).

    Mirrors the zod schema in ``packages/weather-core/src/edge-ml.ts`` and additionally checks
    that layer shapes chain 14 -> ... -> 3, which the TypeScript forward pass assumes.
    """
    errors: list[str] = []
    if not isinstance(model, dict):
        return [f"model must be a JSON object, got {type(model).__name__}"]
    if not isinstance(model.get("version"), str) or not model["version"]:
        errors.append("version must be a non-empty string")
    for key, strictly_positive in _EDGE_SCALAR_FIELDS:
        val = model.get(key)
        if not _is_num(val) or val < 0 or (strictly_positive and val <= 0):
            bound = "> 0" if strictly_positive else ">= 0"
            errors.append(f"{key} must be a finite number {bound}, got {val!r}")

    mlp = model.get("mlp")
    if mlp is None:
        return errors
    if not isinstance(mlp, dict):
        return [*errors, "mlp must be an object"]
    if not _is_num_list(mlp.get("inputMean"), 14):
        errors.append("mlp.inputMean must be 14 finite numbers")
    std = mlp.get("inputStd")
    if not _is_num_list(std, 14) or any(v < 0 for v in std):
        errors.append("mlp.inputStd must be 14 finite numbers >= 0")
    if not _is_num(mlp.get("conformalOffsetCm")):
        errors.append("mlp.conformalOffsetCm must be a finite number")

    layers = mlp.get("layers")
    if not isinstance(layers, list) or len(layers) < 2:
        errors.append("mlp.layers must contain at least 2 layers")
        layers = []
    width = 14
    for idx, layer in enumerate(layers):
        where = f"mlp.layers[{idx}]"
        weight = layer.get("weight") if isinstance(layer, dict) else None
        if not isinstance(weight, list) or not weight or not all(
            _is_num_list(row, width) for row in weight
        ):
            errors.append(f"{where}.weight must be a finite matrix with {width} columns")
            break
        if not _is_num_list(layer.get("bias"), len(weight)):
            errors.append(f"{where}.bias must be {len(weight)} finite numbers")
        for ln_key in ("lnWeight", "lnBias"):
            if ln_key in layer and not _is_num_list(layer[ln_key], len(weight)):
                errors.append(f"{where}.{ln_key} must be {len(weight)} finite numbers")
        width = len(weight)
    else:
        if layers and width != 3:
            errors.append(f"final layer must emit 3 quantile logits, got {width}")

    mondrian = mlp.get("mondrianConformal")
    if mondrian is not None:
        if not isinstance(mondrian, dict):
            return [*errors, "mlp.mondrianConformal must be an object"]
        feat = mondrian.get("featureIndex")
        if not isinstance(feat, int) or isinstance(feat, bool) or not 0 <= feat <= 13:
            errors.append("mondrianConformal.featureIndex must be an integer in [0, 13]")
        edges = mondrian.get("binEdges")
        if not _is_num_list(edges) or edges != sorted(edges):
            errors.append("mondrianConformal.binEdges must be finite and ascending")
            edges = None
        for key in ("lowerOffsetsCm", "upperOffsetsCm"):
            offs = mondrian.get(key)
            if not _is_num_list(offs) or not offs:
                errors.append(f"mondrianConformal.{key} must be a non-empty finite list")
            elif edges is not None and len(offs) != len(edges) + 1:
                errors.append(
                    f"mondrianConformal.{key} needs len(binEdges)+1={len(edges) + 1} entries, "
                    f"got {len(offs)}"
                )
        counts = mondrian.get("binCounts")
        if counts is not None and not (
            isinstance(counts, list)
            and all(isinstance(c, int) and not isinstance(c, bool) and c >= 0 for c in counts)
        ):
            errors.append("mondrianConformal.binCounts must be non-negative integers")
        alpha = mondrian.get("alpha")
        if alpha is not None and not (_is_num(alpha) and 0 < alpha <= 1):
            errors.append("mondrianConformal.alpha must be in (0, 1]")
    return errors


def atomic_write_text(path: Path | str, text: str) -> None:
    """Write through a sibling temp file + rename so a crash never leaves a truncated file."""
    dst = Path(path)
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(f"{dst.name}.tmp-{os.getpid()}")
    try:
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, dst)
    finally:
        tmp.unlink(missing_ok=True)


def load_edge_model(path: Path | str, *, require_mlp: bool = True) -> dict[str, Any]:
    """Load and validate a base edge model *before* training starts (fail in seconds, not hours)."""
    src = Path(path)
    if not src.exists():
        raise FileNotFoundError(
            f"Base edge model {src} not found in {Path.cwd()}; upload it next to this script "
            "before starting the run."
        )
    try:
        model = json.loads(src.read_text(encoding="utf-8"))
    except ValueError as err:
        raise ValueError(f"Base edge model {src} is not valid JSON: {err}") from err
    errors = validate_edge_model(model)
    if require_mlp and isinstance(model, dict) and "mlp" not in model:
        errors.append("mlp block is missing")
    if errors:
        raise ValueError(f"Base edge model {src} is invalid: " + "; ".join(errors[:6]))
    return model


def save_edge_model(
    path: Path | str, model: dict[str, Any], *, max_bytes: int = MAX_EDGE_MODEL_BYTES
) -> int:
    """Validate against the edge-ml.ts schema + size budget, then write atomically.

    A rejected payload is kept next to ``path`` as ``<name>.rejected`` (never under the real
    name) so an expensive run can be inspected without a broken artifact being uploaded.
    Returns the artifact size in bytes.
    """
    dst = Path(path)
    errors = validate_edge_model(model)
    payload = ""
    if not errors:
        try:
            payload = json.dumps(model, allow_nan=False)
        except ValueError as err:
            errors.append(f"not strict-JSON serializable: {err}")
    size = len(payload.encode("utf-8"))
    if not errors and size >= max_bytes:
        errors.append(
            f"artifact is {size / 1024.0:.1f} KB, over the {max_bytes / 1024.0:.0f} KB edge budget"
        )
    if errors:
        rejected = dst.with_name(dst.name + ".rejected")
        try:
            atomic_write_text(rejected, json.dumps(model))
        except (OSError, TypeError, ValueError):
            rejected = None
        kept = f" Rejected payload kept at {rejected}." if rejected else ""
        raise ValueError(f"Refusing to write {dst}: " + "; ".join(errors[:6]) + "." + kept)
    atomic_write_text(dst, payload)
    return size


def require_rows(**frames: Any) -> None:
    """Fail fast with the split name when a train/cal/eval frame is empty."""
    empty = [name for name, frame in frames.items() if len(frame) == 0]
    if empty:
        raise ValueError(
            f"Empty split(s): {', '.join(empty)}. Check the 'season' column of the input "
            "parquet (expected train <= 2023, calibration == 2024, holdout == 2025)."
        )



def _oof_global_teacher(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    groups: np.ndarray,
    seed: int = 208,
) -> np.ndarray:
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y_tr), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_tr), 3), dtype=np.float64)
    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_tr, y_tr, groups)):
        print(f"  Global teacher fold {fold + 1}/5...", flush=True)
        cb = CatBoostRegressor(
            loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
            iterations=900,
            learning_rate=0.045,
            depth=7,
            random_seed=seed + fold,
            task_type="CPU",
            thread_count=8,
            verbose=0,
        )
        cb.fit(x_tr[tr_idx], y_tr[tr_idx])
        oof_cb[va_idx] = np.maximum(0.0, cb.predict(x_tr[va_idx]))

        for q_idx, alpha in enumerate((0.1, 0.5, 0.9)):
            lgbm = lgb.LGBMRegressor(
                objective="quantile",
                alpha=alpha,
                n_estimators=600,
                learning_rate=0.04,
                num_leaves=47,
                min_child_samples=40,
                subsample=0.85,
                colsample_bytree=0.85,
                n_jobs=8,
                random_state=seed + fold * 10 + q_idx,
                verbose=-1,
            )
            lgbm.fit(x_tr[tr_idx], y_tr[tr_idx])
            oof_lgb[va_idx, q_idx] = np.maximum(0.0, lgbm.predict(x_tr[va_idx]))

    oof = 0.50 * oof_cb + 0.50 * oof_lgb
    oof.sort(axis=1)
    return oof


def main() -> None:
    base_g23 = load_edge_model("cirque-2.3-global.json")
    v4 = pd.read_parquet("global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")

    tr_g = v5[v5["season"] <= 2023].reset_index(drop=True)
    cal_g = v5[v5["season"] == 2024].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    require_rows(train=tr_g, calibration=cal_g, holdout_v5=ev_v5, holdout_v4=ev_v4)

    x_tr = se.extract_14_feature_matrix(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_g["station_id"].astype(str).to_numpy()
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    print(
        f"Training 5-fold CB+LGBM 14f global teacher (train={len(tr_g)}, cal={len(cal_g)})...",
        flush=True,
    )
    oof_g = _oof_global_teacher(x_tr, y_tr, g_tr, seed=208)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 512):
        mlp_dict, val_pinball = c30._train_distilled_gpu(x_tr, y_tr, oof_g, x_cal, y_cal, seed=seed)
        print(f"  seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    if best_mlp is None:
        raise RuntimeError("No student seed produced a finite calibration pinball loss")
    model_g30 = copy.deepcopy(base_g23)
    model_g30["version"] = "cirque-3.0-global"
    model_g30["mlp"] = best_mlp
    save_edge_model("cirque-3.0-global.json", model_g30)

    x_ev_v4 = se.extract_14_feature_matrix(ev_v4)
    y_ev_v4 = np.maximum(0.0, ev_v4["obs_snow_cm"].to_numpy(dtype=np.float64))
    s4_23 = se.compute_skill_summary(
        y_ev_v4, se.evaluate_exported_mlp(x_ev_v4, base_g23["mlp"], apply_conformal=True)
    )
    s4_30 = se.compute_skill_summary(
        y_ev_v4, se.evaluate_exported_mlp(x_ev_v4, model_g30["mlp"], apply_conformal=True)
    )

    x_ev_v5 = se.extract_14_feature_matrix(ev_v5)
    y_ev_v5 = np.maximum(0.0, ev_v5["obs_snow_cm"].to_numpy(dtype=np.float64))
    s5_23 = se.compute_skill_summary(
        y_ev_v5, se.evaluate_exported_mlp(x_ev_v5, base_g23["mlp"], apply_conformal=True)
    )
    s5_30 = se.compute_skill_summary(
        y_ev_v5, se.evaluate_exported_mlp(x_ev_v5, model_g30["mlp"], apply_conformal=True)
    )

    promote = (
        s4_30["crps_cm"] < s4_23["crps_cm"]
        and s5_30["crps_cm"] < s5_23["crps_cm"]
        and 0.78 <= s4_30["coverage_80pct"] <= 0.83
        and 0.78 <= s5_30["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.0-global.json").stat().st_size / 1024.0, 2),
        "promote": promote,
        "v4": {"cirque_2_3_global": s4_23, "cirque_3_0_global": s4_30},
        "v5": {"cirque_2_3_global": s5_23, "cirque_3_0_global": s5_30},
    }
    atomic_write_text("scientific_benchmark_global_v6_c30.json", json.dumps(report, indent=2))
    md = [
        "# Cirque-3.0-Edge-Global vs Cirque-2.3-Edge-Global",
        "",
        f"- **Generated:** {report['generated_at']}",
        f"- **Best Seed:** `{best_seed}` | **Promote Gate:** `{'PASS' if promote else 'HOLD'}`",
        "",
        "| Benchmark | Model | CRPS (cm) | MAE (cm) | 80% Cov |",
        "| --- | --- | ---: | ---: | ---: |",
        *(
            f"| {bench} | {label} | "
            f"{s['crps_cm']:.2f} | {s['mae_cm']:.2f} | "
            f"{s['coverage_80pct'] * 100:.1f}% |"
            for bench, label, s in (
                (f"v4 (n={len(ev_v4):,})", "Cirque-2.3-Edge-Global", s4_23),
                (f"v4 (n={len(ev_v4):,})", "Cirque-3.0-Edge-Global", s4_30),
                (f"v5 (n={len(ev_v5):,})", "Cirque-2.3-Edge-Global", s5_23),
                (f"v5 (n={len(ev_v5):,})", "Cirque-3.0-Edge-Global", s5_30),
            )
        ),
        "",
    ]
    atomic_write_text("scientific_benchmark_global_v6_c30.md", "\n".join(md))
    print(
        f"DONE GLOBAL c30: v4={s4_30['crps_cm']:.2f} ({s4_30['coverage_80pct'] * 100:.1f}%) | "
        f"v5={s5_30['crps_cm']:.2f} ({s5_30['coverage_80pct'] * 100:.1f}%) | promote={promote}",
        flush=True,
    )


if __name__ == "__main__":
    main()
