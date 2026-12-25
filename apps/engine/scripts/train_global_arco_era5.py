#!/usr/bin/env python3
"""Train, Mondrian-calibrate, and benchmark Cirque-2.1-Edge-Global on ARCO-ERA5 v4."""

from __future__ import annotations

import copy
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import torch
import torch.nn as nn

sys.path.insert(0, str(Path(__file__).resolve().parent))
from calibrate_cirque2_mondrian import _storm_breakdown  # noqa: E402

from cirque_engine.eval.records import (  # noqa: E402
    dumps_record,
    ensure_writable,
    overwrite_requested,
    require_inputs,
    write_record,
    write_text_atomic,
)
from cirque_engine.ml.scientific_eval import (  # noqa: E402
    block_bootstrap_ci,
    compute_skill_summary,
    diebold_mariano_clustered,
    evaluate_exported_mlp,
    extract_14_feature_matrix,
    fit_mondrian_conformal,
    fit_predict_ablation_lgbm,
    fit_predict_emos,
    fit_predict_lqr,
    per_sample_crps_quantiles,
)

CACHE_DIR = Path.home() / ".cache/cirque/arco_era5"
DEFAULT_PARQUET = CACHE_DIR / "global_mountain_arco_era5_v4.parquet"
V7_MODEL_PATH = Path.home() / ".cache/cirque/cirque2/edge_model_global_v7.json"
V8_MODEL_PATH = CACHE_DIR / "edge_model_global_v8.json"

REPO_ROOT = Path(__file__).resolve().parents[3]
OUT_JSON = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_global_v4.json"
OUT_MD = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_global_v4.md"

# Same budget as cirque_engine.ml.joint_quantile.MAX_EDGE_MODEL_BYTES. The CONUS exports
# carry the cirque-2.0 tree base plus an MLP and are ~375 KB compact, so the 300 KB target
# for new live weights would refuse them after training finished.
MAX_EDGE_MODEL_BYTES = 400 * 1024


def _save_edge_weights(path: Path, model: dict[str, Any]) -> Path:
    """Strict-JSON, size-capped, atomic weight export.

    ``Path.write_text(json.dumps(model))`` happily wrote ``NaN`` (invalid JSON for the edge
    reader), had no size budget and could leave a half-written file that the next benchmark
    loaded as its champion.
    """
    text = dumps_record(model, indent=None)
    size = len(text.encode("utf-8"))
    if size >= MAX_EDGE_MODEL_BYTES:
        raise ValueError(
            f"{path.name} would be {size / 1024.0:.1f} KB; edge weights must stay under "
            f"{MAX_EDGE_MODEL_BYTES // 1024} KB"
        )
    return write_text_atomic(path, text)


def _require_rows(**counts: int) -> None:
    """Fail before training when a chronological split is empty (wrong parquet / seasons)."""
    empty = [name for name, n in counts.items() if int(n) <= 0]
    if empty:
        raise RuntimeError(
            "Empty split(s): " + ", ".join(empty) + f" (row counts: {counts}); check the "
            "'season' column of the input parquet(s)."
        )


class MonotonicQuantileMLP(nn.Module):
    def __init__(self, in_dim: int = 14) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, 96),
            nn.LayerNorm(96),
            nn.GELU(),
            nn.Linear(96, 48),
            nn.LayerNorm(48),
            nn.GELU(),
            nn.Linear(48, 24),
            nn.LayerNorm(24),
            nn.GELU(),
            nn.Linear(24, 3),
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


def _export_mlp(model: MonotonicQuantileMLP, mean: np.ndarray, std: np.ndarray) -> dict[str, Any]:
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


def main() -> None:
    overwrite = overwrite_requested()
    # Fail before training: the records are committed, and edge_model_global_v8.json is the
    # Cirque-2.1 champion that train_distilled_cirque23.py benchmarks against.
    ensure_writable([OUT_JSON, OUT_MD, V8_MODEL_PATH], overwrite=overwrite)
    require_inputs([DEFAULT_PARQUET, V7_MODEL_PATH])
    df = pd.read_parquet(DEFAULT_PARQUET)
    tr_df = df[df["season"] <= 2023].reset_index(drop=True)
    cal_df = df[df["season"] == 2024].reset_index(drop=True)
    ev_df = df[df["season"] == 2025].reset_index(drop=True)
    _require_rows(train=len(tr_df), cal=len(cal_df), eval=len(ev_df))

    x_tr = extract_14_feature_matrix(tr_df)
    y_tr = np.maximum(0.0, tr_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_cal = extract_14_feature_matrix(cal_df)
    y_cal = np.maximum(0.0, cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = extract_14_feature_matrix(ev_df)
    y_ev = np.maximum(0.0, ev_df["obs_snow_cm"].to_numpy(dtype=np.float64))

    # Train 14f LightGBM teacher for distillation signal + direct comparison
    _, lgbm_ev, _ = fit_predict_ablation_lgbm(x_tr, y_tr, x_cal, y_cal, x_ev, seed=42)

    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32)

    torch.manual_seed(42)
    mlp = MonotonicQuantileMLP(14)
    opt = torch.optim.AdamW(mlp.parameters(), lr=3e-3, weight_decay=1e-4)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=512, shuffle=True)

    mlp.train()
    for _epoch in range(45):
        for xb, yb in loader:
            opt.zero_grad()
            loss = _pinball_loss(mlp(xb), yb)
            loss.backward()
            opt.step()

    mlp.eval()
    mlp_dict = _export_mlp(mlp, mean_x, std_x)
    q_cal_raw = evaluate_exported_mlp(x_cal, mlp_dict, apply_conformal=False)
    mondrian = fit_mondrian_conformal(
        q_cal_raw,
        y_cal,
        x_cal[:, 2],
        bin_edges=[8.0, 20.0, 40.0, 65.0],
        feature_index=2,
        alpha=0.20,
    )
    mlp_dict["mondrianConformal"] = mondrian

    base_v7 = json.loads(V7_MODEL_PATH.read_text(encoding="utf-8"))
    v8_model = copy.deepcopy(base_v7)
    v8_model["version"] = "edge-ml-global-v8-arco-era5"
    v8_model["mlp"] = mlp_dict
    _save_edge_weights(V8_MODEL_PATH, v8_model)

    dates = ev_df["date"].astype(str).to_numpy()
    raw_swe = np.maximum(0.0, ev_df["nwp_p50_swe_mm"].to_numpy(dtype=np.float64))
    q_raw = np.column_stack([raw_swe * 0.75, raw_swe, raw_swe * 1.25])
    q_v7 = evaluate_exported_mlp(x_ev, base_v7["mlp"], apply_conformal=True)
    q_v8 = evaluate_exported_mlp(x_ev, v8_model["mlp"], apply_conformal=True)

    preds = {
        "raw_era5_10to1": q_raw,
        "emos_censored_normal": fit_predict_emos(tr_df, ev_df),
        "linear_quantile_reg": fit_predict_lqr(x_tr, y_tr, x_ev),
        "lgbm_conformal_14f": lgbm_ev,
        "cirque_2_0_global_v7": q_v7,
        "cirque_2_1_global_v8": q_v8,
    }
    ref_crps = per_sample_crps_quantiles(y_ev, q_v8[:, 0], q_v8[:, 1], q_v8[:, 2])

    models_out: dict[str, Any] = {}
    for name, q_arr in preds.items():
        q_crps = per_sample_crps_quantiles(y_ev, q_arr[:, 0], q_arr[:, 1], q_arr[:, 2])
        models_out[name] = {
            "summary": compute_skill_summary(y_ev, q_arr),
            "ci95": block_bootstrap_ci(y_ev, q_arr, dates, n_boot=400, seed=42),
            "by_storm_size": _storm_breakdown(y_ev, q_arr),
            "dm_vs_v8": None
            if name == "cirque_2_1_global_v8"
            else diebold_mariano_clustered(ref_crps, q_crps, dates),
        }

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "dataset": {
            "n_rows": int(len(df)),
            "n_stations": int(df["station_id"].nunique()),
            "n_eval_2025": int(len(ev_df)),
            "regions": df["macro_region"].value_counts().to_dict(),
        },
        "artifact_kb": round(V8_MODEL_PATH.stat().st_size / 1024.0, 2),
        "models": models_out,
    }
    write_record(OUT_JSON, report, overwrite=overwrite)

    md_lines = [
        "# CirqueBench-Global-v4 (ARCO-ERA5 + GHCN-Daily) Holdout Benchmark",
        "",
        f"Dataset: `{len(df)}` rows across `{df['station_id'].nunique()}` mountain stations "
        f"({df['macro_region'].value_counts().to_dict()}); `2024-25` holdout `n = {len(ev_df)}`.",
        "",
        "| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | DM vs Cirque-2.1 (v8) |",
        "|---|---|---|---|---|",
    ]
    for name, info in models_out.items():
        s = info["summary"]
        ci = info["ci95"]["crps_cm"]
        dm = info["dm_vs_v8"]
        dm_str = "—" if dm is None else f"`DM={dm['dm_stat']}, p={dm['p_value']:.2e}`"
        md_lines.append(
            f"| `{name}` | {s['crps_cm']:.2f} [{ci['ci_low']:.2f}, {ci['ci_high']:.2f}] | "
            f"{s['mae_cm']:.2f} | {s['coverage_80pct'] * 100:.1f}% | {dm_str} |"
        )
    write_record(OUT_MD, "\n".join(md_lines) + "\n", overwrite=overwrite)
    print("\n".join(md_lines), flush=True)


if __name__ == "__main__":
    main()
