#!/usr/bin/env python3
"""CONUS ML v6 experiments: Residual-over-Kuchera teacher & Auxiliary q95 tail supervision.

Every candidate exports the exact 14-feature ``DistilledQuantileMLP`` (14->128->64->32->3)
contract used by ``@cirque/weather-core``.

Selection protocol (no holdout peeking):
* ``validate`` trains on ``season <= 2024`` (``snotel_hrrr_3km_v3.parquet``), selects seed &
  epoch on ``season == 2025`` raw pinball loss, and compares Mondrian conformal layouts via
  2-fold station-grouped cross-fit on ``season == 2025``.
* ``holdout`` evaluates a single selected candidate against ``Cirque-3.0-Edge-CONUS`` on the
  unseen ``2025-26`` backfill (``snotel_hrrr_3km_2026_backfill.parquet``) and checks the
  strict promotion gate.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import sys
import zlib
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
from train_distilled_cirque23 import (  # noqa: E402
    DistilledQuantileMLP,
    _export_mlp,
    _pinball_loss,
    _score_pair,
)

from cirque_engine.ml.scientific_eval import (  # noqa: E402
    apply_mondrian_conformal,
    compute_skill_summary,
    evaluate_exported_mlp,
    extract_14_feature_matrix,
    fit_mondrian_conformal,
    per_sample_crps_quantiles,
)

CACHE = Path.home() / ".cache/cirque"
V3_PARQUET = CACHE / "phase6/snotel_hrrr_3km_v3.parquet"
B26_PARQUET = CACHE / "cirque2/snotel_hrrr_3km_2026_backfill.parquet"
CHAMPION_C30 = CACHE / "cirque30/cirque-3.0-conus.json"

WORK_DIR = CACHE / "ml_v6_conus"
RESULTS_JSONL = WORK_DIR / "validation_results.jsonl"

REPO_ROOT = Path(__file__).resolve().parents[3]
REPORT_JSON = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_conus_v6.json"
REPORT_MD = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_conus_v6.md"

RICH_COLS = (
    "hrrr_asnow_cm",
    "hrrr_kuchera_cm",
    "upwind_lift_15km_m",
    "barrier_shadow_45km_m",
    "hrrr_10to1_cm",
    "rh_pct",
    "temp_500mb_c",
    "ivt_proxy",
    "lapse_rate_c_per_km",
    "elevation_m",
)

BIN_LAYOUTS: dict[str, tuple[int, list[float], float]] = {
    "c30_heavy12": (2, [8.0, 20.0, 40.0, 65.0], 0.12),
    "default_20": (2, [8.0, 20.0, 40.0, 65.0], 0.20),
    "p50_20": (1, [3.0, 6.0, 12.0, 20.0, 35.0], 0.20),
    "p50_heavy12": (1, [3.0, 6.0, 12.0, 20.0, 35.0], 0.12),
}


def _nonneg_finite(values: Any, name: str = "obs_snow_cm") -> np.ndarray:
    """Clamp at zero, refusing NaN/inf instead of training or scoring on them."""
    arr = np.asarray(values, dtype=np.float64)
    bad = int(np.sum(~np.isfinite(arr)))
    if bad:
        raise ValueError(f"{name} has {bad} non-finite value(s) out of {arr.size}; clean the data")
    return np.maximum(0.0, arr)


def _target(df: pd.DataFrame) -> np.ndarray:
    return _nonneg_finite(df["obs_snow_cm"].to_numpy(dtype=np.float64))


def _load_cached_teacher(path: Path, n_rows: int) -> np.ndarray | None:
    """Return the cached OOF teacher only if it still matches the current training frame.

    The cache key is just the teacher kind, so a rebuilt parquet would otherwise distil the
    student against rows from a different dataset (same length) or die deep inside torch.
    """
    if not path.exists():
        return None
    try:
        oof = np.load(path, allow_pickle=False)
    except (OSError, ValueError) as exc:
        print(f"  Ignoring unreadable teacher cache {path} ({exc}); retraining.", flush=True)
        return None
    if oof.shape != (n_rows, 4) or not np.all(np.isfinite(oof)):
        print(
            f"  Ignoring stale teacher cache {path}: shape {oof.shape}, expected ({n_rows}, 4) "
            "finite; retraining.",
            flush=True,
        )
        return None
    return oof


def _save_npy_atomic(path: Path, arr: np.ndarray) -> None:
    tmp = path.with_name(path.name + ".tmp.npy")
    np.save(tmp, arr)
    tmp.replace(path)


def _load_conus() -> dict[str, pd.DataFrame]:
    v3 = pd.read_parquet(V3_PARQUET)
    return {
        "train": v3[v3["season"] <= 2024].reset_index(drop=True),
        "cal": v3[v3["season"] == 2025].reset_index(drop=True),
        "holdout": pd.read_parquet(B26_PARQUET).reset_index(drop=True),
    }


def _rich_features(df: pd.DataFrame) -> np.ndarray:
    base = extract_14_feature_matrix(df)
    extra = [df[c].astype(np.float64).fillna(0.0).to_numpy() for c in RICH_COLS]
    return np.hstack([base, np.column_stack(extra)])


def _oof_lgbm_4q(
    x: np.ndarray,
    y: np.ndarray,
    groups: np.ndarray,
    *,
    residual_base: np.ndarray | None = None,
    seed: int = 42,
    n_jobs: int = 3,
) -> np.ndarray:
    """5-fold GroupKFold LightGBM teacher for quantiles (0.1, 0.5, 0.9, 0.95)."""
    target = y if residual_base is None else (y - residual_base)
    oof = np.zeros((len(y), 4), dtype=np.float64)
    for fold, (tr_idx, va_idx) in enumerate(GroupKFold(n_splits=5).split(x, target, groups)):
        for q_idx, alpha in enumerate((0.1, 0.5, 0.9, 0.95)):
            model = lgb.LGBMRegressor(
                objective="quantile",
                alpha=alpha,
                n_estimators=550,
                learning_rate=0.04,
                num_leaves=47,
                min_child_samples=40,
                subsample=0.85,
                subsample_freq=1,
                colsample_bytree=0.85,
                n_jobs=n_jobs,
                random_state=seed + fold * 10 + q_idx,
                verbose=-1,
            )
            model.fit(x[tr_idx], target[tr_idx])
            pred = model.predict(x[va_idx])
            if residual_base is not None:
                pred = pred + residual_base[va_idx]
            oof[va_idx, q_idx] = np.maximum(0.0, pred)
        print(f"    teacher fold {fold + 1}/5 done", flush=True)
    oof.sort(axis=1)
    return oof


def get_teacher(kind: str, tr: pd.DataFrame, n_jobs: int) -> np.ndarray:
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    if kind == "blend":
        t_dir = get_teacher("direct", tr, n_jobs)
        t_res = get_teacher("res_kuchera", tr, n_jobs)
        oof = 0.5 * t_dir + 0.5 * t_res
        oof.sort(axis=1)
        return oof

    path = WORK_DIR / f"teacher_{kind}_4q.npy"
    cached = _load_cached_teacher(path, len(tr))
    if cached is not None:
        return cached

    x_t = _rich_features(tr)
    y_t = _target(tr)
    g_t = tr["station_id"].astype(str).to_numpy()
    res_base = (
        tr["hrrr_kuchera_cm"].astype(np.float64).fillna(0.0).to_numpy()
        if kind == "res_kuchera"
        else None
    )
    print(f"  Training {kind} 24-feat 4q teacher (n={len(tr)})...", flush=True)
    oof = _oof_lgbm_4q(x_t, y_t, g_t, residual_base=res_base, seed=42, n_jobs=n_jobs)
    _save_npy_atomic(path, oof)
    return oof


class AuxQ95QuantileMLP(nn.Module):
    """14->128->64->32->4 student with auxiliary q95 tail head; exports 3-head slice."""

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
            nn.Linear(32, 4),
        )
        self.softplus = nn.Softplus()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.net(x)
        q10 = self.softplus(h[:, 0:1])
        q50 = q10 + self.softplus(h[:, 1:2])
        q90 = q50 + self.softplus(h[:, 2:3])
        q95 = q90 + self.softplus(h[:, 3:4])
        return torch.cat([q10, q50, q90, q95], dim=1)


def _pinball_4q(preds: torch.Tensor, target: torch.Tensor, aux_weight: float) -> torch.Tensor:
    qs = torch.tensor([0.1, 0.5, 0.9, 0.95], device=preds.device, dtype=preds.dtype).view(1, 4)
    ws = torch.tensor([1.0, 1.0, 1.0, aux_weight], device=preds.device, dtype=preds.dtype).view(
        1, 4
    )
    err = target.unsqueeze(1) - preds
    return torch.mean(ws * torch.maximum(qs * err, (qs - 1.0) * err))


def _export_aux_q95(model: AuxQ95QuantileMLP, mean: np.ndarray, std: np.ndarray) -> dict[str, Any]:
    exported = _export_mlp(model, mean, std)  # type: ignore[arg-type]
    last = exported["layers"][-1]
    last["weight"] = last["weight"][:3]
    last["bias"] = last["bias"][:3]
    return exported


def train_student(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_4q: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    aux_q95_weight: float,
    distill_weight: float,
    ema_decay: float,
    epochs: int = 65,
) -> tuple[dict[str, Any], float]:
    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32)
    x_cal_s = torch.tensor((x_cal - mean_x) / std_x, dtype=torch.float32)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32)
    y_cal_t = torch.tensor(y_cal, dtype=torch.float32)

    use_aux = aux_q95_weight > 0.0
    t_target = teacher_4q if use_aux else teacher_4q[:, :3]
    t_t = torch.tensor(t_target, dtype=torch.float32)

    torch.manual_seed(seed)
    mlp: nn.Module = AuxQ95QuantileMLP(14) if use_aux else DistilledQuantileMLP(14)
    ema = copy.deepcopy(mlp) if ema_decay > 0.0 else None
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.5e-3, weight_decay=2e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    huber = nn.SmoothL1Loss(beta=1.5)
    gen = torch.Generator().manual_seed(seed)
    loader = torch.utils.data.DataLoader(
        torch.utils.data.TensorDataset(x_tr_s, y_tr_t, t_t),
        batch_size=512,
        shuffle=True,
        generator=gen,
    )

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0
    for _epoch in range(epochs):
        mlp.train()
        for xb, yb, tb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            if use_aux:
                loss = (1.0 - distill_weight) * _pinball_4q(
                    preds, yb, aux_q95_weight
                ) + distill_weight * huber(preds, tb)
            else:
                loss = (1.0 - distill_weight) * _pinball_loss(preds, yb) + distill_weight * huber(
                    preds, tb
                )
            loss.backward()
            opt.step()
            if ema is not None:
                with torch.no_grad():
                    for p_e, p in zip(ema.parameters(), mlp.parameters(), strict=True):
                        p_e.mul_(ema_decay).add_(p, alpha=1.0 - ema_decay)
        sched.step()

        ev_mod = ema if ema is not None else mlp
        ev_mod.eval()
        with torch.no_grad():
            val = float(_pinball_loss(ev_mod(x_cal_s)[:, :3], y_cal_t).item())
        if val < best_val - 1e-4:
            best_val = val
            best_state = {k: v.detach().clone() for k, v in ev_mod.state_dict().items()}
            patience = 0
        else:
            patience += 1
            if patience >= 12:
                break

    final = AuxQ95QuantileMLP(14) if use_aux else DistilledQuantileMLP(14)
    if best_state is None:
        raise RuntimeError(
            f"seed={seed}: student never reached a finite calibration pinball loss (diverged)"
        )
    final.load_state_dict(best_state)
    final.eval()
    exported = (
        _export_aux_q95(final, mean_x, std_x)  # type: ignore[arg-type]
        if use_aux
        else _export_mlp(final, mean_x, std_x)  # type: ignore[arg-type]
    )
    return exported, best_val


def _fit_layout(
    q_raw: np.ndarray, y: np.ndarray, x: np.ndarray, layout: str
) -> dict[str, Any]:
    feat_idx, edges, heavy_alpha = BIN_LAYOUTS[layout]
    base_m = fit_mondrian_conformal(
        q_raw, y, x[:, feat_idx], bin_edges=edges, feature_index=feat_idx, alpha=0.20
    )
    if heavy_alpha < 0.20:
        heavy_m = fit_mondrian_conformal(
            q_raw, y, x[:, feat_idx], bin_edges=edges, feature_index=feat_idx, alpha=heavy_alpha
        )
        base_m["lowerOffsetsCm"][-2:] = heavy_m["lowerOffsetsCm"][-2:]
        base_m["upperOffsetsCm"][-2:] = heavy_m["upperOffsetsCm"][-2:]
    return base_m


def _crossfit_layout(
    q_raw: np.ndarray, y: np.ndarray, x: np.ndarray, halves: np.ndarray, layout: str
) -> dict[str, float]:
    feat_idx, _, _ = BIN_LAYOUTS[layout]
    q_out = np.zeros_like(q_raw)
    for h in (0, 1):
        fit, score = halves != h, halves == h
        mond = _fit_layout(q_raw[fit], y[fit], x[fit], layout)
        q_out[score] = apply_mondrian_conformal(q_raw[score], x[score, feat_idx], mond)
    s = compute_skill_summary(y, q_out)
    heavy = y >= 30.0
    # No >=30 cm rows -> 0.0 (fails the 0.40 gate) rather than NaN leaking into the JSONL.
    h_cov = (
        float(np.mean((y[heavy] >= q_out[heavy, 0]) & (y[heavy] <= q_out[heavy, 2])))
        if bool(np.any(heavy))
        else 0.0
    )
    return {
        "crps_cm": s["crps_cm"],
        "mae_cm": s["mae_cm"],
        "coverage_80pct": s["coverage_80pct"],
        "heavy_ge30cm_cov": round(h_cov, 4),
    }


def _station_halves(stations: np.ndarray) -> np.ndarray:
    return np.array([zlib.crc32(s.encode()) % 2 for s in stations.astype(str)], dtype=np.int64)


def run_champion_cal() -> None:
    data = _load_conus()
    champ = json.loads(CHAMPION_C30.read_text(encoding="utf-8"))
    x_cal = extract_14_feature_matrix(data["cal"])
    y_cal = _target(data["cal"])
    halves = _station_halves(data["cal"]["station_id"].to_numpy())
    q_raw = evaluate_exported_mlp(x_cal, champ["mlp"], apply_conformal=False)
    pin = float(_pinball_loss(torch.tensor(q_raw), torch.tensor(y_cal)).item())
    layouts = {name: _crossfit_layout(q_raw, y_cal, x_cal, halves, name) for name in BIN_LAYOUTS}
    row = {
        "tag": "champion-c30",
        "cal_pinball_raw": round(pin, 5),
        "crossfit_cal": layouts,
        "generated_at": datetime.now(UTC).isoformat(),
    }
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    with RESULTS_JSONL.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(row) + "\n")
    print(json.dumps(row, indent=2), flush=True)


def run_validate(args: argparse.Namespace) -> None:
    data = _load_conus()
    teacher_4q = get_teacher(args.teacher, data["train"], args.n_jobs)
    x_tr = extract_14_feature_matrix(data["train"])
    y_tr = _target(data["train"])
    x_cal = extract_14_feature_matrix(data["cal"])
    y_cal = _target(data["cal"])
    halves = _station_halves(data["cal"]["station_id"].to_numpy())

    best: tuple[float, int, dict[str, Any]] | None = None
    per_seed: dict[str, float] = {}
    for seed in args.seeds:
        mlp, val = train_student(
            x_tr,
            y_tr,
            teacher_4q,
            x_cal,
            y_cal,
            seed=seed,
            aux_q95_weight=args.aux_q95,
            distill_weight=args.distill_weight,
            ema_decay=args.ema_decay,
        )
        per_seed[str(seed)] = round(val, 5)
        print(f"  seed={seed} cal_pinball={val:.5f}", flush=True)
        if best is None or val < best[0]:
            best = (val, seed, mlp)
    if best is None:
        raise RuntimeError("No seeds were trained; pass at least one value to --seeds")
    val, seed, mlp = best

    q_raw = evaluate_exported_mlp(x_cal, mlp, apply_conformal=False)
    layouts = {name: _crossfit_layout(q_raw, y_cal, x_cal, halves, name) for name in BIN_LAYOUTS}
    eligible = {k: v for k, v in layouts.items() if v["heavy_ge30cm_cov"] >= 0.40}
    pool = eligible if eligible else layouts
    best_layout = min(pool, key=lambda k: pool[k]["crps_cm"])
    mlp["mondrianConformal"] = _fit_layout(q_raw, y_cal, x_cal, best_layout)

    WORK_DIR.mkdir(parents=True, exist_ok=True)
    (WORK_DIR / f"{args.tag}.mlp.json").write_text(json.dumps(mlp), encoding="utf-8")
    row = {
        "tag": args.tag,
        "teacher": args.teacher,
        "aux_q95": args.aux_q95,
        "distill_weight": args.distill_weight,
        "ema_decay": args.ema_decay,
        "best_seed": seed,
        "cal_pinball_raw": round(val, 5),
        "per_seed_cal_pinball": per_seed,
        "crossfit_cal": layouts,
        "selected_layout": best_layout,
        "generated_at": datetime.now(UTC).isoformat(),
    }
    with RESULTS_JSONL.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(row) + "\n")
    print(json.dumps(row, indent=2), flush=True)


def run_holdout(args: argparse.Namespace) -> None:
    data = _load_conus()
    ev = data["holdout"]
    x_ev = extract_14_feature_matrix(ev)
    y_ev = _target(ev)
    dates = ev["date"].astype(str).to_numpy()

    champ = json.loads(CHAMPION_C30.read_text(encoding="utf-8"))
    cand_mlp = json.loads((WORK_DIR / f"{args.tag}.mlp.json").read_text(encoding="utf-8"))

    q_ch = evaluate_exported_mlp(x_ev, champ["mlp"], apply_conformal=True)
    q_ca = evaluate_exported_mlp(x_ev, cand_mlp, apply_conformal=True)
    scores = _score_pair(
        y_ev, dates, "cirque_3_0_edge_conus", q_ch, f"candidate_{args.tag}", q_ca
    )
    crps_ch = float(np.mean(per_sample_crps_quantiles(y_ev, *q_ch.T)))
    crps_ca = float(np.mean(per_sample_crps_quantiles(y_ev, *q_ca.T)))
    s_ch = scores["cirque_3_0_edge_conus"]["summary"]
    s_ca = scores[f"candidate_{args.tag}"]["summary"]
    heavy_ch = float(
        scores["cirque_3_0_edge_conus"]["by_storm_size"]
        .get("heavy_ge30cm", {})
        .get("coverage_80pct", 0.0)
    )
    heavy_ca = float(
        scores[f"candidate_{args.tag}"]["by_storm_size"]
        .get("heavy_ge30cm", {})
        .get("coverage_80pct", 0.0)
    )

    promote = (
        crps_ca < crps_ch
        and 0.78 <= s_ca["coverage_80pct"] <= 0.83
        and heavy_ca >= 0.40
    )

    cand_model = copy.deepcopy(champ)
    cand_model["version"] = f"cirque-3.1-conus-{args.tag}"
    cand_model["mlp"] = cand_mlp
    cand_path = WORK_DIR / f"cirque-3.1-conus-{args.tag}.json"
    cand_path.write_text(json.dumps(cand_model), encoding="utf-8")

    dm = scores["cirque_3_0_edge_conus"]["dm_vs_candidate"]
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "dataset": "snotel_hrrr_3km_2026_backfill",
        "n_eval": int(len(ev)),
        "candidate_tag": args.tag,
        "candidate_sha256": hashlib.sha256(cand_path.read_bytes()).hexdigest(),
        "artifact_kb": round(cand_path.stat().st_size / 1024.0, 2),
        "champion_crps_exact": round(crps_ch, 5),
        "candidate_crps_exact": round(crps_ca, 5),
        "promote": promote,
        "models": scores,
    }
    REPORT_JSON.write_text(json.dumps(report, indent=2), encoding="utf-8")

    md = [
        "# Cirque-3.1 CONUS Experiment Benchmark (2025-26 Unseen Holdout)",
        "",
        f"- **Generated:** {report['generated_at']}",
        f"- **Dataset:** `snotel_hrrr_3km_2026_backfill` (n={len(ev):,})",
        f"- **Candidate:** `{args.tag}` | **Promote Gate:** `{'PASS' if promote else 'HOLD'}`",
        "",
        "| Model | CRPS (cm) | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Candidate |",
        "| --- | ---: | ---: | ---: | ---: | --- |",
        (
            f"| Cirque-3.0-Edge-CONUS | {crps_ch:.4f} | {s_ch['mae_cm']:.4f} | "
            f"{s_ch['coverage_80pct']*100:.2f}% | {heavy_ch*100:.2f}% | "
            f"`DM={dm['dm_stat']}, p={dm['p_value']:.2e}` |"
        ),
        (
            f"| Candidate (`{args.tag}`) | {crps_ca:.4f} | {s_ca['mae_cm']:.4f} | "
            f"{s_ca['coverage_80pct']*100:.2f}% | {heavy_ca*100:.2f}% | — |"
        ),
        "",
    ]
    REPORT_MD.write_text("\n".join(md), encoding="utf-8")
    print("\n".join(md), flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("champion", "validate", "holdout"))
    parser.add_argument("--tag", default="")
    parser.add_argument("--teacher", choices=("direct", "res_kuchera", "blend"), default="direct")
    parser.add_argument("--aux-q95", type=float, default=0.0)
    parser.add_argument("--distill-weight", type=float, default=0.45)
    parser.add_argument("--ema-decay", type=float, default=0.995)
    parser.add_argument("--seeds", type=int, nargs="+", default=[42, 108, 208, 314, 512])
    parser.add_argument("--n-jobs", type=int, default=3)
    args = parser.parse_args()

    torch.set_num_threads(args.n_jobs)
    if args.mode == "champion":
        run_champion_cal()
    elif args.mode == "validate":
        if not args.tag:
            parser.error("--tag is required")
        run_validate(args)
    else:
        if not args.tag:
            parser.error("--tag is required")
        run_holdout(args)


if __name__ == "__main__":
    main()
