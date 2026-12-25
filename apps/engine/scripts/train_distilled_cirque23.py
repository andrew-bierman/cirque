#!/usr/bin/env python3
"""Train, teacher-distill, Mondrian-calibrate, and benchmark Cirque-2.3 CONUS & 2.2 Global."""

from __future__ import annotations

import copy
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import lightgbm as lgb
import numpy as np
import pandas as pd
import torch
import torch.nn as nn
from sklearn.model_selection import GroupKFold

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
    per_sample_crps_quantiles,
)

V3_PARQUET = Path.home() / ".cache/cirque/phase6/snotel_hrrr_3km_v3.parquet"
B26_PARQUET = Path.home() / ".cache/cirque/cirque2/snotel_hrrr_3km_2026_backfill.parquet"
ARCO_PARQUET = Path.home() / ".cache/cirque/arco_era5/global_mountain_arco_era5_v4.parquet"
CIRQUE20_CONUS_PATH = Path.home() / ".cache/cirque/cirque2/edge_model_v5.json"
CIRQUE21_GLOBAL_PATH = Path.home() / ".cache/cirque/arco_era5/edge_model_global_v8.json"

OUT_DIR = Path.home() / ".cache/cirque/cirque23"
CIRQUE23_CONUS_PATH = OUT_DIR / "cirque-2.3-conus.json"
CIRQUE22_GLOBAL_PATH = OUT_DIR / "cirque-2.2-global.json"

REPO_ROOT = Path(__file__).resolve().parents[3]
OUT_JSON = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_cirque23.json"
OUT_MD = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_cirque23.md"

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
    base14 = extract_14_feature_matrix(df)
    extra = np.column_stack(
        [
            df["hrrr_asnow_cm"].fillna(0.0).to_numpy(dtype=np.float64),
            df["hrrr_kuchera_cm"].fillna(0.0).to_numpy(dtype=np.float64),
            df["upwind_lift_15km_m"].fillna(0.0).to_numpy(dtype=np.float64),
            df["barrier_shadow_45km_m"].fillna(0.0).to_numpy(dtype=np.float64),
        ]
    )
    return np.hstack([base14, extra])


def _oof_lgbm_teacher(
    x_teacher: np.ndarray,
    y: np.ndarray,
    groups: np.ndarray,
    seed: int = 42,
) -> np.ndarray:
    gkf = GroupKFold(n_splits=3)
    oof = np.zeros((len(y), 3), dtype=np.float64)
    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y, groups)):
        for q_idx, alpha in enumerate((0.1, 0.5, 0.9)):
            model = lgb.LGBMRegressor(
                objective="quantile",
                alpha=alpha,
                n_estimators=450,
                learning_rate=0.05,
                num_leaves=47,
                min_child_samples=40,
                subsample=0.85,
                colsample_bytree=0.85,
                n_jobs=4,
                random_state=seed + fold * 10 + q_idx,
                verbose=-1,
            )
            model.fit(x_teacher[tr_idx], y[tr_idx])
            oof[va_idx, q_idx] = np.maximum(0.0, model.predict(x_teacher[va_idx]))
    oof.sort(axis=1)
    return oof


def _train_distilled_student(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    seed: int = 42,
) -> tuple[dict[str, Any], float]:
    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32)
    t_oof_t = torch.tensor(teacher_oof, dtype=torch.float32)
    x_cal_s = torch.tensor((x_cal - mean_x) / std_x, dtype=torch.float32)
    y_cal_t = torch.tensor(y_cal, dtype=torch.float32)

    torch.manual_seed(seed)
    mlp = DistilledQuantileMLP(14)
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.5e-3, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=55)
    huber = nn.SmoothL1Loss(beta=1.5)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t, t_oof_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=512, shuffle=True)

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for _epoch in range(55):
        mlp.train()
        for xb, yb, tb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            loss = 0.55 * _pinball_loss(preds, yb) + 0.45 * huber(preds, tb)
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
                break

    if best_state is None:
        # NaN/inf inputs make every epoch's validation loss NaN; the last-epoch (diverged)
        # weights used to be exported anyway with best_val == inf.
        raise RuntimeError(
            f"Distilled student (seed={seed}) never reached a finite calibration pinball loss; "
            "refusing to export diverged weights. Check the inputs for NaN/inf."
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
    return mlp_dict, best_val


def _holdout_heading(prefix: str, n_storms: int, n_stations: int) -> str:
    """Markdown heading with the holdout size taken from the data being scored.

    The published record used to hard-code the storm and station counts of one particular
    run, so a rerun on any other parquet printed sample sizes that were not the ones behind
    the numbers in the table below it.
    """
    return f"{prefix}, `{int(n_storms):,}` storms, `{int(n_stations):,}` stations)"


def _score_pair(
    y_ev: np.ndarray,
    dates: np.ndarray,
    champ_name: str,
    q_champ: np.ndarray,
    cand_name: str,
    q_cand: np.ndarray,
) -> dict[str, Any]:
    ref_crps = per_sample_crps_quantiles(y_ev, q_cand[:, 0], q_cand[:, 1], q_cand[:, 2])
    out: dict[str, Any] = {}
    for name, q_arr in ((champ_name, q_champ), (cand_name, q_cand)):
        q_crps = per_sample_crps_quantiles(y_ev, q_arr[:, 0], q_arr[:, 1], q_arr[:, 2])
        out[name] = {
            "summary": compute_skill_summary(y_ev, q_arr),
            "ci95": block_bootstrap_ci(y_ev, q_arr, dates, n_boot=400, seed=42),
            "by_storm_size": _storm_breakdown(y_ev, q_arr),
            "dm_vs_candidate": None
            if name == cand_name
            else diebold_mariano_clustered(ref_crps, q_crps, dates),
        }
    return out


def main() -> None:
    overwrite = overwrite_requested()
    # Fail before any training: the records are committed and the two weight files are the
    # champions later benchmarks (train_global_cirque23, ...) compare against.
    ensure_writable(
        [OUT_JSON, OUT_MD, CIRQUE23_CONUS_PATH, CIRQUE22_GLOBAL_PATH], overwrite=overwrite
    )
    require_inputs(
        [V3_PARQUET, B26_PARQUET, ARCO_PARQUET, CIRQUE20_CONUS_PATH, CIRQUE21_GLOBAL_PATH]
    )
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # Experiment A: Cirque-2.3-Edge-CONUS (18-feat teacher -> 14-feat distilled student)
    v3 = pd.read_parquet(V3_PARQUET)
    ev_conus = pd.read_parquet(B26_PARQUET).reset_index(drop=True)
    tr_conus = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)
    _require_rows(conus_train=len(tr_conus), conus_cal=len(cal_conus), conus_eval=len(ev_conus))

    x_tr_c14 = extract_14_feature_matrix(tr_conus)
    x_tr_c18 = _extract_18_conus_features(tr_conus)
    y_tr_c = np.maximum(0.0, tr_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr_c = tr_conus["station_id"].astype(str).to_numpy()
    x_cal_c = extract_14_feature_matrix(cal_conus)
    y_cal_c = np.maximum(0.0, cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev_c = extract_14_feature_matrix(ev_conus)
    y_ev_c = np.maximum(0.0, ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    print("Training 18f LightGBM teacher for Cirque-2.3-Edge-CONUS...", flush=True)
    oof_c = _oof_lgbm_teacher(x_tr_c18, y_tr_c, g_tr_c, seed=42)
    mlp_c23, val_c23 = _train_distilled_student(
        x_tr_c14, y_tr_c, oof_c, x_cal_c, y_cal_c, seed=42
    )

    base_c20 = json.loads(CIRQUE20_CONUS_PATH.read_text(encoding="utf-8"))
    model_c23 = copy.deepcopy(base_c20)
    model_c23["version"] = "cirque-2.3-conus"
    model_c23["mlp"] = mlp_c23
    _save_edge_weights(CIRQUE23_CONUS_PATH, model_c23)

    q_c20 = evaluate_exported_mlp(x_ev_c, base_c20["mlp"], apply_conformal=True)
    q_c23 = evaluate_exported_mlp(x_ev_c, model_c23["mlp"], apply_conformal=True)
    conus_scores = _score_pair(
        y_ev_c,
        ev_conus["date"].astype(str).to_numpy(),
        "cirque_2_0_edge_conus",
        q_c20,
        "cirque_2_3_edge_conus",
        q_c23,
    )

    # Experiment B: Cirque-2.2-Edge-Global (14f LightGBM teacher -> 128->64->32 distilled student)
    arco = pd.read_parquet(ARCO_PARQUET)
    tr_glob = arco[arco["season"] <= 2023].reset_index(drop=True)
    cal_glob = arco[arco["season"] == 2024].reset_index(drop=True)
    ev_glob = arco[arco["season"] == 2025].reset_index(drop=True)
    _require_rows(global_train=len(tr_glob), global_cal=len(cal_glob), global_eval=len(ev_glob))

    x_tr_g = extract_14_feature_matrix(tr_glob)
    y_tr_g = np.maximum(0.0, tr_glob["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr_g = tr_glob["station_id"].astype(str).to_numpy()
    x_cal_g = extract_14_feature_matrix(cal_glob)
    y_cal_g = np.maximum(0.0, cal_glob["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev_g = extract_14_feature_matrix(ev_glob)
    y_ev_g = np.maximum(0.0, ev_glob["obs_snow_cm"].to_numpy(dtype=np.float64))

    print("Training 14f LightGBM teacher for Cirque-2.2-Edge-Global...", flush=True)
    oof_g = _oof_lgbm_teacher(x_tr_g, y_tr_g, g_tr_g, seed=108)
    mlp_g22, val_g22 = _train_distilled_student(
        x_tr_g, y_tr_g, oof_g, x_cal_g, y_cal_g, seed=108
    )

    base_g21 = json.loads(CIRQUE21_GLOBAL_PATH.read_text(encoding="utf-8"))
    model_g22 = copy.deepcopy(base_g21)
    model_g22["version"] = "cirque-2.2-global"
    model_g22["mlp"] = mlp_g22
    _save_edge_weights(CIRQUE22_GLOBAL_PATH, model_g22)

    q_g21 = evaluate_exported_mlp(x_ev_g, base_g21["mlp"], apply_conformal=True)
    q_g22 = evaluate_exported_mlp(x_ev_g, model_g22["mlp"], apply_conformal=True)
    global_scores = _score_pair(
        y_ev_g,
        ev_glob["date"].astype(str).to_numpy(),
        "cirque_2_1_edge_global",
        q_g21,
        "cirque_2_2_edge_global",
        q_g22,
    )

    c20_s = conus_scores["cirque_2_0_edge_conus"]["summary"]
    c23_s = conus_scores["cirque_2_3_edge_conus"]["summary"]
    c23_heavy = (
        conus_scores["cirque_2_3_edge_conus"]["by_storm_size"]
        .get("heavy_ge30cm", {})
        .get("coverage_80pct", 0.0)
    )
    promote_conus = (
        c23_s["crps_cm"] < c20_s["crps_cm"]
        and 0.78 <= c23_s["coverage_80pct"] <= 0.83
        and c23_heavy >= 0.38
    )

    g21_s = global_scores["cirque_2_1_edge_global"]["summary"]
    g22_s = global_scores["cirque_2_2_edge_global"]["summary"]
    promote_global = (
        g22_s["crps_cm"] < g21_s["crps_cm"] and 0.78 <= g22_s["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "conus": {
            "n_train": int(len(tr_conus)),
            "n_cal": int(len(cal_conus)),
            "n_eval": int(len(ev_conus)),
            "best_val_pinball": round(val_c23, 5),
            "artifact_kb": round(CIRQUE23_CONUS_PATH.stat().st_size / 1024.0, 2),
            "promote": promote_conus,
            "models": conus_scores,
        },
        "global": {
            "n_train": int(len(tr_glob)),
            "n_cal": int(len(cal_glob)),
            "n_eval": int(len(ev_glob)),
            "best_val_pinball": round(val_g22, 5),
            "artifact_kb": round(CIRQUE22_GLOBAL_PATH.stat().st_size / 1024.0, 2),
            "promote": promote_global,
            "models": global_scores,
        },
    }
    write_record(OUT_JSON, report, overwrite=overwrite)

    md_lines = [
        "# Teacher-Distilled Cirque-2.3 (CONUS) & Cirque-2.2 (Global) Benchmarks",
        "",
        _holdout_heading(
            "## 1. CONUS (`2025–26` Unseen Holdout",
            len(ev_conus),
            ev_conus["station_id"].nunique(),
        ),
        "",
        f"Promotion gate: `promote={promote_conus}`",
        "",
        "| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Cirque-2.3 |",
        "|---|---|---|---|---|---|",
    ]
    for name, info in conus_scores.items():
        s = info["summary"]
        ci = info["ci95"]["crps_cm"]
        heavy = info["by_storm_size"].get("heavy_ge30cm", {}).get("coverage_80pct", 0.0)
        dm = info["dm_vs_candidate"]
        dm_str = "—" if dm is None else f"`DM={dm['dm_stat']}, p={dm['p_value']:.2e}`"
        md_lines.append(
            f"| `{name}` | {s['crps_cm']:.2f} [{ci['ci_low']:.2f}, {ci['ci_high']:.2f}] | "
            f"{s['mae_cm']:.2f} | {s['coverage_80pct'] * 100:.1f}% | "
            f"{heavy * 100:.1f}% | {dm_str} |"
        )

    md_lines.extend(
        [
            "",
            _holdout_heading(
                "## 2. Global (`CirqueBench-Global-v4`, `2024–25` holdout",
                len(ev_glob),
                ev_glob["station_id"].nunique(),
            ),
            "",
            f"Promotion gate: `promote={promote_global}`",
            "",
            "| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Cirque-2.2 |",
            "|---|---|---|---|---|---|",
        ]
    )
    for name, info in global_scores.items():
        s = info["summary"]
        ci = info["ci95"]["crps_cm"]
        heavy = info["by_storm_size"].get("heavy_ge30cm", {}).get("coverage_80pct", 0.0)
        dm = info["dm_vs_candidate"]
        dm_str = "—" if dm is None else f"`DM={dm['dm_stat']}, p={dm['p_value']:.2e}`"
        md_lines.append(
            f"| `{name}` | {s['crps_cm']:.2f} [{ci['ci_low']:.2f}, {ci['ci_high']:.2f}] | "
            f"{s['mae_cm']:.2f} | {s['coverage_80pct'] * 100:.1f}% | "
            f"{heavy * 100:.1f}% | {dm_str} |"
        )

    write_record(OUT_MD, "\n".join(md_lines) + "\n", overwrite=overwrite)
    print("\n".join(md_lines), flush=True)


if __name__ == "__main__":
    main()
