#!/usr/bin/env python3
"""Train, calibrate, and benchmark Cirque-2.2-Edge-CONUS on 4-winter HRRR."""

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
    fit_predict_emos,
    fit_predict_lqr,
    per_sample_crps_quantiles,
)

V3_PARQUET = Path.home() / ".cache/cirque/phase6/snotel_hrrr_3km_v3.parquet"
B26_PARQUET = Path.home() / ".cache/cirque/cirque2/snotel_hrrr_3km_2026_backfill.parquet"
CIRQUE20_PATH = Path.home() / ".cache/cirque/cirque2/edge_model_v5.json"
OUT_DIR = Path.home() / ".cache/cirque/cirque22"
CIRQUE22_PATH = OUT_DIR / "cirque-2.2-conus.json"

REPO_ROOT = Path(__file__).resolve().parents[3]
OUT_JSON = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_cirque22.json"
OUT_MD = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_cirque22.md"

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


def _nonneg_finite(values: Any, name: str = "obs_snow_cm") -> np.ndarray:
    """Clamp at zero, refusing NaN/inf instead of training or scoring on them."""
    arr = np.asarray(values, dtype=np.float64)
    bad = int(np.sum(~np.isfinite(arr)))
    if bad:
        raise ValueError(f"{name} has {bad} non-finite value(s) out of {arr.size}; clean the data")
    return np.maximum(0.0, arr)


class MonotonicConusQuantileMLP(nn.Module):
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


def _export_mlp(
    model: MonotonicConusQuantileMLP,
    mean: np.ndarray,
    std: np.ndarray,
) -> dict[str, Any]:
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
    # Fail before any training: the records are committed, and cirque-2.2-conus.json is a
    # champion later benchmarks compare against.
    ensure_writable([OUT_JSON, OUT_MD, CIRQUE22_PATH], overwrite=overwrite)
    require_inputs([V3_PARQUET, B26_PARQUET, CIRQUE20_PATH])
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    v3 = pd.read_parquet(V3_PARQUET)
    ev_df = pd.read_parquet(B26_PARQUET).reset_index(drop=True)

    tr_df = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_df = v3[v3["season"] == 2025].reset_index(drop=True)
    _require_rows(train=len(tr_df), cal=len(cal_df), eval=len(ev_df))

    x_tr = extract_14_feature_matrix(tr_df)
    y_tr = _nonneg_finite(tr_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_cal = extract_14_feature_matrix(cal_df)
    y_cal = _nonneg_finite(cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = extract_14_feature_matrix(ev_df)
    y_ev = _nonneg_finite(ev_df["obs_snow_cm"].to_numpy(dtype=np.float64))

    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32)
    x_cal_s = torch.tensor((x_cal - mean_x) / std_x, dtype=torch.float32)
    y_cal_t = torch.tensor(y_cal, dtype=torch.float32)

    torch.manual_seed(42)
    mlp = MonotonicConusQuantileMLP(14)
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.5e-3, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=55)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=512, shuffle=True)

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for epoch in range(55):
        mlp.train()
        for xb, yb in loader:
            opt.zero_grad()
            loss = _pinball_loss(mlp(xb), yb)
            loss.backward()
            opt.step()
        scheduler.step()

        mlp.eval()
        with torch.no_grad():
            val_loss = float(_pinball_loss(mlp(x_cal_s), y_cal_t).item())
        if val_loss < best_val - 1e-4:
            best_val = val_loss
            best_state = {k: v.detach().clone() for k, v in mlp.state_dict().items()}
            patience = 0
        else:
            patience += 1
            if patience >= 10:
                print(
                    f"Early stop at epoch {epoch + 1} (best val pinball={best_val:.4f})",
                    flush=True,
                )
                break

    if best_state is None:
        raise RuntimeError(
            "MLP never reached a finite calibration pinball loss; refusing to export diverged "
            "weights. Check the inputs for NaN/inf."
        )
    mlp.load_state_dict(best_state)
    mlp.eval()

    mlp_dict = _export_mlp(mlp, mean_x, std_x)
    q_cal_raw = evaluate_exported_mlp(x_cal, mlp_dict, apply_conformal=False)
    mlp_dict["mondrianConformal"] = fit_mondrian_conformal(
        q_cal_raw,
        y_cal,
        x_cal[:, 2],
        bin_edges=[8.0, 20.0, 40.0, 65.0],
        feature_index=2,
        alpha=0.20,
    )

    base_v20 = json.loads(CIRQUE20_PATH.read_text(encoding="utf-8"))
    v22_model = copy.deepcopy(base_v20)
    v22_model["version"] = "cirque-2.2-conus"
    v22_model["mlp"] = mlp_dict
    _save_edge_weights(CIRQUE22_PATH, v22_model)

    dates = ev_df["date"].astype(str).to_numpy()
    hrrr_asnow = np.maximum(0.0, ev_df["hrrr_asnow_cm"].to_numpy(dtype=np.float64))
    hrrr_kuchera = np.maximum(0.0, ev_df["hrrr_kuchera_cm"].to_numpy(dtype=np.float64))
    q_v20 = evaluate_exported_mlp(x_ev, base_v20["mlp"], apply_conformal=True)
    q_v22 = evaluate_exported_mlp(x_ev, v22_model["mlp"], apply_conformal=True)

    preds = {
        "hrrr_kuchera": np.column_stack([hrrr_kuchera * 0.75, hrrr_kuchera, hrrr_kuchera * 1.25]),
        "hrrr_asnow": np.column_stack([hrrr_asnow * 0.75, hrrr_asnow, hrrr_asnow * 1.25]),
        "emos_censored_normal": fit_predict_emos(tr_df, ev_df),
        "linear_quantile_reg": fit_predict_lqr(x_tr, y_tr, x_ev),
        "cirque_2_0_edge_conus": q_v20,
        "cirque_2_2_edge_conus": q_v22,
    }
    ref_crps = per_sample_crps_quantiles(y_ev, q_v22[:, 0], q_v22[:, 1], q_v22[:, 2])

    models_out: dict[str, Any] = {}
    for name, q_arr in preds.items():
        q_crps = per_sample_crps_quantiles(y_ev, q_arr[:, 0], q_arr[:, 1], q_arr[:, 2])
        models_out[name] = {
            "summary": compute_skill_summary(y_ev, q_arr),
            "ci95": block_bootstrap_ci(y_ev, q_arr, dates, n_boot=400, seed=42),
            "by_storm_size": _storm_breakdown(y_ev, q_arr),
            "dm_vs_cirque22": None
            if name == "cirque_2_2_edge_conus"
            else diebold_mariano_clustered(ref_crps, q_crps, dates),
        }

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "dataset": {
            "n_train_2021_2024": int(len(tr_df)),
            "n_cal_2025": int(len(cal_df)),
            "n_eval_2026": int(len(ev_df)),
            "n_eval_stations": int(ev_df["station_id"].nunique()),
            "n_eval_days": int(ev_df["date"].nunique()),
        },
        "artifact_kb": round(CIRQUE22_PATH.stat().st_size / 1024.0, 2),
        "models": models_out,
    }
    write_record(OUT_JSON, report, overwrite=overwrite)

    md_lines = [
        "# Cirque-2.2-Edge-CONUS Benchmark (Unseen Winter 2025–26)",
        "",
        f"Trained on `2021–2024` (`n = {len(tr_df)}`), "
        f"calibrated on `2024–25` (`n = {len(cal_df)}`), "
        f"evaluated strictly out-of-time on `2025–26` (`n = {len(ev_df)}` storms, "
        f"`{ev_df['station_id'].nunique()}` SNOTEL stations, `{ev_df['date'].nunique()}` days).",
        "",
        "| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Cirque-2.2 |",
        "|---|---|---|---|---|---|",
    ]
    for name, info in models_out.items():
        s = info["summary"]
        ci = info["ci95"]["crps_cm"]
        heavy_cov = info["by_storm_size"].get("heavy_ge30cm", {}).get("coverage_80pct", 0.0)
        dm = info["dm_vs_cirque22"]
        dm_str = "—" if dm is None else f"`DM={dm['dm_stat']}, p={dm['p_value']:.2e}`"
        md_lines.append(
            f"| `{name}` | {s['crps_cm']:.2f} [{ci['ci_low']:.2f}, {ci['ci_high']:.2f}] | "
            f"{s['mae_cm']:.2f} | {s['coverage_80pct'] * 100:.1f}% | "
            f"{heavy_cov * 100:.1f}% | {dm_str} |"
        )
    write_record(OUT_MD, "\n".join(md_lines) + "\n", overwrite=overwrite)
    print("\n".join(md_lines), flush=True)


if __name__ == "__main__":
    main()
