#!/usr/bin/env python3
"""Colab GPU trainer: 5-fold CB+LGBM+XGB teacher -> 5-seed distilled Cirque-3.0-CONUS."""

from __future__ import annotations

import copy
import json
import os
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

# Colab bootstrap: inputs are uploaded next to this script (historically the filesystem root).
# Set CIRQUE_COLAB_WORKDIR to run from any other directory holding the parquets + base weights.
if os.environ.get("CIRQUE_COLAB_WORKDIR"):
    os.chdir(os.environ["CIRQUE_COLAB_WORKDIR"])
elif Path("/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/")

import numpy as np
import pandas as pd
import torch
import torch.nn as nn
from sklearn.model_selection import GroupKFold

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    import tarfile

    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))
from cirque_engine.ml import scientific_eval as se  # noqa: E402

# Hard ceiling shared with cirque_engine.ml.joint_quantile.MAX_EDGE_MODEL_BYTES; the repo
# standard for live weights is < 300 KB, so anything above that is flagged loudly.
MAX_ARTIFACT_BYTES = 400 * 1024
COMPACT_ARTIFACT_BYTES = 300 * 1024
_EDGE_SCALAR_KEYS: tuple[tuple[str, bool], ...] = (
    ("sweBiasSlope", True),
    ("sweSpreadScale", True),
    ("slrBase", True),
    ("slrDgzBoost", False),
    ("slrWindPenalty", False),
    ("slrLakeEffectBoost", False),
    ("windwardOrographicGain", False),
)


def _ensure_deps() -> None:
    missing: list[str] = []
    for pkg in ("catboost", "lightgbm", "xgboost"):
        try:
            __import__(pkg)
        except ImportError:
            missing.append(pkg)
    if missing:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", *missing])


def _teacher_libs() -> tuple[Any, Any, Any]:
    """Import (installing on Colab if needed) the teacher GBDT libraries on first use.

    Kept out of module import so importing this file never shells out to pip.
    """
    _ensure_deps()
    import lightgbm as lgb
    import xgboost as xgb
    from catboost import CatBoostRegressor

    return lgb, xgb, CatBoostRegressor


def _require_inputs(*names: str) -> None:
    """Fail before any GPU time is spent when an uploaded input is missing."""
    missing = [n for n in names if not Path(n).is_file()]
    if missing:
        raise FileNotFoundError(
            f"Missing required input file(s) in {Path.cwd()}: {', '.join(missing)}. "
            "Upload them next to this script or set CIRQUE_COLAB_WORKDIR."
        )


def _require_rows(**counts: int) -> None:
    empty = [name for name, n in counts.items() if n <= 0]
    if empty:
        raise RuntimeError(
            f"Empty split(s): {', '.join(empty)} (row counts: {counts}). "
            "Check the 'season' column of the input parquets."
        )


def _nonneg_finite_target(values: Any, name: str = "obs_snow_cm") -> np.ndarray:
    """Clamp a target column at zero, refusing NaN/inf instead of training on them."""
    arr = np.asarray(values, dtype=np.float64)
    bad = int(np.sum(~np.isfinite(arr)))
    if bad:
        raise ValueError(f"{name} has {bad} non-finite value(s) out of {arr.size}; clean the data")
    return np.maximum(0.0, arr)


def _interval_coverage(y: np.ndarray, q: np.ndarray, mask: np.ndarray) -> tuple[float, int]:
    """Fraction of masked rows with q10 <= y <= q90; (0.0, 0) when the mask selects nothing."""
    n = int(np.sum(mask))
    if n == 0:
        return 0.0, 0
    inside = (y[mask] >= q[mask, 0]) & (y[mask] <= q[mask, 2])
    return float(np.mean(inside)), n


def _finite_vector(value: Any, name: str, length: int | None = None) -> np.ndarray:
    try:
        arr = np.asarray(value, dtype=np.float64)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} must be a numeric array") from exc
    if arr.ndim != 1 or (length is not None and arr.size != length):
        want = "1D" if length is None else f"length {length}"
        raise ValueError(f"{name} must be {want}, got shape {arr.shape}")
    if not np.all(np.isfinite(arr)):
        raise ValueError(f"{name} contains non-finite values")
    return arr


def _validate_quantile_mlp(mlp: Any) -> None:
    """Mirror QuantileMlpWeightsSchema + evaluateQuantileMlp in weather-core/src/edge-ml.ts."""
    if not isinstance(mlp, dict):
        raise ValueError("mlp must be an object")
    _finite_vector(mlp.get("inputMean"), "mlp.inputMean", 14)
    std = _finite_vector(mlp.get("inputStd"), "mlp.inputStd", 14)
    if np.any(std < 0.0):
        raise ValueError("mlp.inputStd must be >= 0")
    offset = mlp.get("conformalOffsetCm")
    if isinstance(offset, bool) or not isinstance(offset, (int, float)) or not np.isfinite(offset):
        raise ValueError("mlp.conformalOffsetCm must be a finite number")

    layers = mlp.get("layers")
    if not isinstance(layers, list) or not 2 <= len(layers) <= 12:
        raise ValueError("mlp.layers must hold between 2 and 12 layers")
    in_dim = 14
    for i, layer in enumerate(layers):
        try:
            w = np.asarray(layer["weight"], dtype=np.float64)
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError(f"mlp.layers[{i}].weight must be a rectangular matrix") from exc
        if w.ndim != 2 or w.shape[1] != in_dim:
            raise ValueError(
                f"mlp.layers[{i}].weight has shape {w.shape}, expected (*, {in_dim})"
            )
        if not np.all(np.isfinite(w)):
            raise ValueError(f"mlp.layers[{i}].weight contains non-finite values")
        _finite_vector(layer.get("bias"), f"mlp.layers[{i}].bias", w.shape[0])
        for key in ("lnWeight", "lnBias"):
            if key in layer:
                _finite_vector(layer[key], f"mlp.layers[{i}].{key}", w.shape[0])
        in_dim = int(w.shape[0])
    if in_dim != 3:
        raise ValueError(f"mlp output layer must emit 3 quantile logits, got {in_dim}")

    mondrian = mlp.get("mondrianConformal")
    if mondrian is None:
        return
    if not isinstance(mondrian, dict):
        raise ValueError("mlp.mondrianConformal must be an object")
    feat_idx = mondrian.get("featureIndex")
    if isinstance(feat_idx, bool) or not isinstance(feat_idx, int) or not 0 <= feat_idx <= 13:
        raise ValueError("mondrianConformal.featureIndex must be an integer in [0, 13]")
    edges = _finite_vector(mondrian.get("binEdges"), "mondrianConformal.binEdges")
    if np.any(np.diff(edges) < 0.0):
        raise ValueError("mondrianConformal.binEdges must be sorted ascending")
    for key in ("lowerOffsetsCm", "upperOffsetsCm"):
        _finite_vector(mondrian.get(key), f"mondrianConformal.{key}", edges.size + 1)
    if "binCounts" in mondrian:
        counts = _finite_vector(mondrian["binCounts"], "mondrianConformal.binCounts")
        if np.any(counts < 0.0) or np.any(counts != np.floor(counts)):
            raise ValueError("mondrianConformal.binCounts must be non-negative integers")
    if "alpha" in mondrian:
        alpha = mondrian["alpha"]
        if isinstance(alpha, bool) or not isinstance(alpha, (int, float)):
            raise ValueError("mondrianConformal.alpha must be a number")
        if not (np.isfinite(alpha) and 0.0 < alpha <= 1.0):
            raise ValueError("mondrianConformal.alpha must be in (0, 1]")


def _validate_edge_model(model: Any) -> None:
    """Mirror CirqueEdgeModelWeightsSchema so a bad artifact is rejected before it is written."""
    if not isinstance(model, dict):
        raise ValueError("edge model must be an object")
    if not isinstance(model.get("version"), str) or not model["version"]:
        raise ValueError("edge model version must be a non-empty string")
    for key, strictly_positive in _EDGE_SCALAR_KEYS:
        val = model.get(key)
        if isinstance(val, bool) or not isinstance(val, (int, float)) or not np.isfinite(val):
            raise ValueError(f"edge model {key} must be a finite number, got {val!r}")
        if val < 0.0 or (strictly_positive and val == 0.0):
            bound = "> 0" if strictly_positive else ">= 0"
            raise ValueError(f"edge model {key} must be {bound}, got {val!r}")
    if model.get("mlp") is not None:
        _validate_quantile_mlp(model["mlp"])


def _nan_to_null(obj: Any) -> Any:
    """Replace non-finite floats with None so benchmark reports stay strict, parseable JSON."""
    if isinstance(obj, dict):
        return {k: _nan_to_null(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_nan_to_null(v) for v in obj]
    if isinstance(obj, np.generic):
        obj = obj.item()
    if isinstance(obj, float) and not np.isfinite(obj):
        return None
    return obj


def _write_json_atomic(
    path: Path | str,
    payload: Any,
    *,
    max_bytes: int | None = None,
    indent: int | None = None,
    nan_to_null: bool = False,
) -> Path:
    """Serialize strict JSON (no NaN) and replace ``path`` atomically; enforce ``max_bytes``.

    Weights must never contain NaN, so the default raises; reports pass ``nan_to_null=True``.
    """
    out = Path(path)
    separators = (",", ":") if indent is None else None
    if nan_to_null:
        payload = _nan_to_null(payload)
    text = json.dumps(payload, allow_nan=False, indent=indent, separators=separators)
    size = len(text.encode("utf-8"))
    if max_bytes is not None and size > max_bytes:
        raise ValueError(
            f"{out.name} would be {size / 1024.0:.1f} KB, "
            f"over the {max_bytes / 1024.0:.0f} KB limit"
        )
    tmp = out.with_name(out.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, out)
    return out


def _save_edge_model(path: Path | str, model: dict[str, Any]) -> Path:
    """Validate against the edge runtime schema, enforce the size ceiling, write atomically."""
    _validate_edge_model(model)
    out = _write_json_atomic(path, model, max_bytes=MAX_ARTIFACT_BYTES)
    size = out.stat().st_size
    if size > COMPACT_ARTIFACT_BYTES:
        print(
            f"WARNING: {out.name} is {size / 1024.0:.1f} KB, above the "
            f"{COMPACT_ARTIFACT_BYTES / 1024.0:.0f} KB compact-weights target.",
            flush=True,
        )
    return out


class DistilledQuantileMLP(nn.Module):
    """14 -> 128 -> 64 -> 32 -> 3 monotonic quantile MLP matching CirqueEdgeModel runtime."""

    def __init__(self, in_dim: int = 14) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, 128),
            nn.LayerNorm(128),
            nn.GELU(),
            nn.Linear(128, 64),
            nn.LayerNorm(64),
            nn.GELU(),
            nn.Linear(64, 32),
            nn.LayerNorm(32),
            nn.GELU(),
            nn.Linear(32, 3),
        )
        self.softplus = nn.Softplus()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.net(x)
        q10 = self.softplus(h[:, 0:1])
        q50 = q10 + self.softplus(h[:, 1:2])
        q90 = q50 + self.softplus(h[:, 2:3])
        return torch.cat([q10, q50, q90], dim=1)


def _pinball_loss(preds: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
    qs = torch.tensor([0.1, 0.5, 0.9], device=preds.device, dtype=preds.dtype).view(1, 3)
    err = target.unsqueeze(1) - preds
    return torch.mean(torch.maximum(qs * err, (qs - 1.0) * err))


def _export_mlp(model: DistilledQuantileMLP, mean: np.ndarray, std: np.ndarray) -> dict[str, Any]:
    linears = [m for m in model.net if isinstance(m, nn.Linear)]
    norms = [m for m in model.net if isinstance(m, nn.LayerNorm)]
    layers: list[dict[str, Any]] = []
    for i, lin in enumerate(linears):
        entry: dict[str, Any] = {
            "weight": np.round(lin.weight.detach().cpu().numpy(), 6).tolist(),
            "bias": np.round(lin.bias.detach().cpu().numpy(), 6).tolist(),
        }
        if i < len(norms):
            entry["lnWeight"] = np.round(norms[i].weight.detach().cpu().numpy(), 6).tolist()
            entry["lnBias"] = np.round(norms[i].bias.detach().cpu().numpy(), 6).tolist()
        layers.append(entry)
    return {
        "inputMean": np.round(mean, 6).tolist(),
        "inputStd": np.round(std, 6).tolist(),
        "conformalOffsetCm": 0.0,
        "layers": layers,
    }


def _extract_18_conus_features(df: pd.DataFrame) -> np.ndarray:
    base14 = se.extract_14_feature_matrix(df)
    extra = np.column_stack(
        [
            df["hrrr_asnow_cm"].fillna(0.0).to_numpy(dtype=np.float64),
            df["hrrr_kuchera_cm"].fillna(0.0).to_numpy(dtype=np.float64),
            df["upwind_lift_15km_m"].fillna(0.0).to_numpy(dtype=np.float64),
            df["barrier_shadow_45km_m"].fillna(0.0).to_numpy(dtype=np.float64),
        ]
    )
    return np.hstack([base14, extra])


def _oof_3family_teacher(
    x_teacher: np.ndarray,
    y: np.ndarray,
    groups: np.ndarray,
    seed: int = 42,
) -> np.ndarray:
    lgb, xgb, CatBoostRegressor = _teacher_libs()
    device = "GPU" if torch.cuda.is_available() else "CPU"
    xgb_device = "cuda" if torch.cuda.is_available() else "cpu"
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y), 3), dtype=np.float64)
    oof_xgb = np.zeros((len(y), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y, groups)):
        print(f"  Teacher fold {fold + 1}/5 (device={device})...", flush=True)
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
        cb.fit(x_teacher[tr_idx], y[tr_idx])
        oof_cb[va_idx] = np.maximum(0.0, cb.predict(x_teacher[va_idx]))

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
            lgbm.fit(x_teacher[tr_idx], y[tr_idx])
            oof_lgb[va_idx, q_idx] = np.maximum(0.0, lgbm.predict(x_teacher[va_idx]))

            xgbm = xgb.XGBRegressor(
                objective="reg:quantileerror",
                quantile_alpha=alpha,
                n_estimators=550,
                learning_rate=0.04,
                max_depth=6,
                subsample=0.85,
                colsample_bytree=0.85,
                tree_method="hist",
                device=xgb_device,
                random_state=seed + fold * 10 + q_idx,
            )
            xgbm.fit(x_teacher[tr_idx], y[tr_idx])
            oof_xgb[va_idx, q_idx] = np.maximum(0.0, xgbm.predict(x_teacher[va_idx]))

    oof = 0.40 * oof_cb + 0.35 * oof_lgb + 0.25 * oof_xgb
    oof.sort(axis=1)
    return oof


def _train_distilled_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    seed: int,
) -> tuple[dict[str, Any], float]:
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32, device=dev)
    t_oof_t = torch.tensor(teacher_oof, dtype=torch.float32, device=dev)
    x_cal_s = torch.tensor((x_cal - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_cal_t = torch.tensor(y_cal, dtype=torch.float32, device=dev)

    torch.manual_seed(seed)
    mlp = DistilledQuantileMLP(14).to(dev)
    ema_mlp = copy.deepcopy(mlp).to(dev)
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.5e-3, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=65)
    huber = nn.SmoothL1Loss(beta=1.5)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t, t_oof_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=512, shuffle=True)

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for _epoch in range(65):
        mlp.train()
        for xb, yb, tb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            loss = 0.55 * _pinball_loss(preds, yb) + 0.45 * huber(preds, tb)
            loss.backward()
            opt.step()
            with torch.no_grad():
                for p_ema, p in zip(ema_mlp.parameters(), mlp.parameters(), strict=True):
                    p_ema.mul_(0.995).add_(p, alpha=0.005)
        scheduler.step()

        ema_mlp.eval()
        with torch.no_grad():
            val_loss = float(_pinball_loss(ema_mlp(x_cal_s), y_cal_t).item())
        if val_loss < best_val - 1e-4:
            best_val = val_loss
            best_state = {k: v.detach().cpu().clone() for k, v in ema_mlp.state_dict().items()}
            patience = 0
        else:
            patience += 1
            if patience >= 12:
                break

    mlp_cpu = DistilledQuantileMLP(14)
    if best_state is not None:
        mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()

    mlp_dict = _export_mlp(mlp_cpu, mean_x, std_x)
    q_cal_raw = se.evaluate_exported_mlp(x_cal, mlp_dict, apply_conformal=False)
    base_m = se.fit_mondrian_conformal(
        q_cal_raw,
        y_cal,
        x_cal[:, 2],
        bin_edges=[8.0, 20.0, 40.0, 65.0],
        feature_index=2,
        alpha=0.20,
    )
    heavy_m = se.fit_mondrian_conformal(
        q_cal_raw,
        y_cal,
        x_cal[:, 2],
        bin_edges=[8.0, 20.0, 40.0, 65.0],
        feature_index=2,
        alpha=0.12,
    )
    base_m["lowerOffsetsCm"][-2:] = heavy_m["lowerOffsetsCm"][-2:]
    base_m["upperOffsetsCm"][-2:] = heavy_m["upperOffsetsCm"][-2:]
    mlp_dict["mondrianConformal"] = base_m
    return mlp_dict, best_val


def main() -> None:
    _require_inputs(
        "snotel_hrrr_3km_v3.parquet",
        "snotel_hrrr_3km_2026_backfill.parquet",
        "cirque-2.4-conus.json",
    )
    _teacher_libs()
    base_c24 = json.loads(Path("cirque-2.4-conus.json").read_text(encoding="utf-8"))
    _validate_edge_model(base_c24)

    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    ev_conus = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet").reset_index(drop=True)
    tr_conus = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)
    _require_rows(train=len(tr_conus), cal=len(cal_conus), holdout=len(ev_conus))

    x_tr_14 = se.extract_14_feature_matrix(tr_conus)
    x_tr_18 = _extract_18_conus_features(tr_conus)
    y_tr = _nonneg_finite_target(tr_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_conus["station_id"].astype(str).to_numpy()
    x_cal = se.extract_14_feature_matrix(cal_conus)
    y_cal = _nonneg_finite_target(cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = se.extract_14_feature_matrix(ev_conus)
    y_ev = _nonneg_finite_target(ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    print(
        f"Training 3-family 18f teacher (train={len(tr_conus)}, cal={len(cal_conus)})...",
        flush=True,
    )
    oof = _oof_3family_teacher(x_tr_18, y_tr, g_tr, seed=42)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 512):
        mlp_dict, val_pinball = _train_distilled_gpu(x_tr_14, y_tr, oof, x_cal, y_cal, seed=seed)
        print(f"  seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    if best_mlp is None:
        raise RuntimeError(
            "Every distillation seed diverged (no finite calibration pinball loss); "
            "refusing to export an untrained MLP."
        )
    model_c30 = copy.deepcopy(base_c24)
    model_c30["version"] = "cirque-3.0-conus"
    model_c30["mlp"] = best_mlp
    _save_edge_model("cirque-3.0-conus.json", model_c30)

    q_c24 = se.evaluate_exported_mlp(x_ev, base_c24["mlp"], apply_conformal=True)
    q_c30 = se.evaluate_exported_mlp(x_ev, model_c30["mlp"], apply_conformal=True)
    dates = ev_conus["date"].astype(str).to_numpy()

    ref_crps = se.per_sample_crps_quantiles(y_ev, q_c30[:, 0], q_c30[:, 1], q_c30[:, 2])
    c24_crps = se.per_sample_crps_quantiles(y_ev, q_c24[:, 0], q_c24[:, 1], q_c24[:, 2])
    s24 = se.compute_skill_summary(y_ev, q_c24)
    s30 = se.compute_skill_summary(y_ev, q_c30)
    heavy30, heavy_n = _interval_coverage(y_ev, q_c30, y_ev >= 30.0)
    heavy24, _ = _interval_coverage(y_ev, q_c24, y_ev >= 30.0)
    dm = se.diebold_mariano_clustered(ref_crps, c24_crps, dates)

    promote = (
        s30["crps_cm"] < s24["crps_cm"]
        and 0.78 <= s30["coverage_80pct"] <= 0.83
        and heavy30 >= 0.40
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.0-conus.json").stat().st_size / 1024.0, 2),
        "promote": promote,
        "heavy_ge30cm_n": heavy_n,
        "cirque_2_4_conus": {**s24, "heavy_ge30cm_cov": round(heavy24, 4), "dm_vs_c30": dm},
        "cirque_3_0_conus": {**s30, "heavy_ge30cm_cov": round(heavy30, 4)},
    }
    _write_json_atomic(
        "scientific_benchmark_conus_c30.json", report, indent=2, nan_to_null=True
    )
    md = [
        "# Cirque-3.0-Edge-CONUS vs Cirque-2.4-Edge-CONUS (2025-26 Unseen Holdout)",
        "",
        f"- **Generated:** {report['generated_at']}",
        f"- **Best Seed:** `{best_seed}` | **Promote Gate:** `{'PASS' if promote else 'HOLD'}`",
        "",
        "| Model | CRPS (cm) | MAE (cm) | 80% Cov | >=30cm Cov |",
        "| --- | ---: | ---: | ---: | ---: |",
        (
            f"| Cirque-2.4-Edge-CONUS | {s24['crps_cm']:.2f} | {s24['mae_cm']:.2f} | "
            f"{s24['coverage_80pct'] * 100:.1f}% | {heavy24 * 100:.1f}% |"
        ),
        (
            f"| Cirque-3.0-Edge-CONUS | {s30['crps_cm']:.2f} | {s30['mae_cm']:.2f} | "
            f"{s30['coverage_80pct'] * 100:.1f}% | {heavy30 * 100:.1f}% |"
        ),
        "",
    ]
    Path("scientific_benchmark_conus_c30.md").write_text("\n".join(md), encoding="utf-8")
    print(
        f"DONE CONUS c30: CRPS={s30['crps_cm']:.2f} MAE={s30['mae_cm']:.2f} "
        f"Cov={s30['coverage_80pct'] * 100:.1f}% Heavy={heavy30 * 100:.1f}% promote={promote}",
        flush=True,
    )


if __name__ == "__main__":
    main()
