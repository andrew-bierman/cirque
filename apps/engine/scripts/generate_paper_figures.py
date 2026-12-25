#!/usr/bin/env python3
"""Generate 300-DPI publication figures for the Cirque white paper from benchmark JSON."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

plt.rcParams.update(
    {
        "font.family": "sans-serif",
        "font.sans-serif": ["DejaVu Sans", "Arial", "Helvetica"],
        "font.size": 10,
        "axes.titlesize": 11,
        "axes.titleweight": "bold",
        "axes.labelsize": 10,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "axes.grid": True,
        "grid.alpha": 0.25,
        "grid.linestyle": "--",
        "figure.dpi": 300,
    }
)


def _load_json(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


ABLATION_STAGES: tuple[str, ...] = ("A0", "A1", "A2", "A3", "A4")


def _conus_holdout_caption(data: dict[str, Any]) -> str:
    """Holdout size for figure titles, read from the benchmark JSON being plotted.

    Titles used to hard-code the station and storm counts of ``scientific_benchmark_v1``;
    pointing ``--benchmark-json`` at any other benchmark then drew that benchmark's bars
    under the v1 sample sizes.
    """
    ds = data["conus"]["dataset"]
    return f"{int(ds['holdout_stations']):,} SNOTEL Stations, {int(ds['holdout_rows']):,} Storms"


def _ablations_by_stage(ablations: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Ablation records ordered A0..A4 by their ``id`` prefix, not by list position.

    The x-axis labels and the "Teacher" Pareto point are tied to specific stages; indexing
    the list positionally attached them to whichever record happened to sit there.
    """
    if not any(isinstance(a, dict) and "id" in a for a in ablations):
        if len(ablations) != len(ABLATION_STAGES):
            raise ValueError(
                f"expected {len(ABLATION_STAGES)} ablation stages, found {len(ablations)}"
            )
        return list(ablations)  # legacy records without ids: positional is all there is
    by_stage: dict[str, dict[str, Any]] = {}
    for record in ablations:
        stage = str(record.get("id", "")).split("_", 1)[0]
        if stage in by_stage:
            raise ValueError(f"duplicate ablation stage {stage!r} in benchmark JSON")
        by_stage[stage] = record
    missing = [stage for stage in ABLATION_STAGES if stage not in by_stage]
    if missing:
        raise KeyError(f"benchmark JSON is missing ablation stage(s): {missing}")
    return [by_stage[stage] for stage in ABLATION_STAGES]


def _padded_ylim(
    values: list[float], lo: float, hi: float, pad: float = 0.3
) -> tuple[float, float]:
    """Default ``(lo, hi)`` axis limits, widened so no plotted point is silently clipped."""
    finite = [float(v) for v in values if np.isfinite(v)]
    if len(finite) != len(values):
        raise ValueError(f"non-finite value in figure data: {values}")
    return min(lo, min(finite) - pad), max(hi, max(finite) + pad)


def fig1_model_comparison_ci(data: dict[str, Any], out_dir: Path) -> None:
    conus = data["conus"]
    lb = conus["leaderboard"]
    dm = conus["diebold_mariano_vs_edge_v4"]
    order = [
        ("raw_hrrr_10to1", "Raw HRRR 10:1"),
        ("hrrr_asnow", "HRRR ASNOW"),
        ("hrrr_kuchera", "HRRR Kuchera"),
        ("climatology", "Climatology"),
        ("emos_censored_normal", "EMOS (Censored NGR)"),
        ("linear_quantile_reg", "Linear Quantile Reg."),
        ("edge_v4_uncalibrated", "Cirque-1.4-Edge (Uncal)"),
        ("edge_v4_conformal", "Cirque-1.4-Edge-CONUS"),
    ]
    labels = [lbl for _, lbl in order]
    crps = [lb[k]["bootstrap_95ci"]["crps_cm"]["point"] for k, _ in order]
    crps_lo = [
        c - lb[k]["bootstrap_95ci"]["crps_cm"]["ci_low"]
        for (k, _), c in zip(order, crps, strict=True)
    ]
    crps_hi = [
        lb[k]["bootstrap_95ci"]["crps_cm"]["ci_high"] - c
        for (k, _), c in zip(order, crps, strict=True)
    ]
    mae_vals = [lb[k]["bootstrap_95ci"]["mae_cm"]["point"] for k, _ in order]
    mae_lo = [
        m - lb[k]["bootstrap_95ci"]["mae_cm"]["ci_low"]
        for (k, _), m in zip(order, mae_vals, strict=True)
    ]
    mae_hi = [
        lb[k]["bootstrap_95ci"]["mae_cm"]["ci_high"] - m
        for (k, _), m in zip(order, mae_vals, strict=True)
    ]

    colors = [
        "#94a3b8",
        "#94a3b8",
        "#64748b",
        "#cbd5e1",
        "#f59e0b",
        "#3b82f6",
        "#38bdf8",
        "#0284c7",
    ]
    y = np.arange(len(labels))

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11.5, 4.8), sharey=True)
    ax1.barh(y, crps, xerr=[crps_lo, crps_hi], color=colors, capsize=3, height=0.65)
    ax1.set_yticks(y)
    ax1.set_yticklabels(labels)
    ax1.invert_yaxis()
    ax1.set_xlabel("24h CRPS (cm, lower is better) [95% Block-Bootstrap CI]")
    ax1.set_title("A. Probabilistic Skill (CRPS)")
    for idx, (k, _) in enumerate(order):
        dm_key = f"edge_v4_vs_{k}"
        suffix = (
            f" (p={dm[dm_key]['p_value']:.1e})"
            if dm_key in dm and k != "edge_v4_uncalibrated"
            else ""
        )
        ax1.text(
            crps[idx] + crps_hi[idx] + 0.08,
            idx,
            f"{crps[idx]:.2f}{suffix}",
            va="center",
            fontsize=8,
        )
    ax1.set_xlim(0, max(crps) + 2.2)

    ax2.barh(y, mae_vals, xerr=[mae_lo, mae_hi], color=colors, capsize=3, height=0.65)
    ax2.set_xlabel("Median MAE (cm, lower is better) [95% CI]")
    ax2.set_title("B. Deterministic Median Error (MAE)")
    for idx, val in enumerate(mae_vals):
        ax2.text(val + mae_hi[idx] + 0.1, idx, f"{val:.2f}", va="center", fontsize=8)
    ax2.set_xlim(0, max(mae_vals) + 1.4)

    fig.suptitle(
        f"CONUS Chronological Holdout (Season 2025, {_conus_holdout_caption(data)})",
        fontsize=12,
        fontweight="bold",
        y=0.98,
    )
    fig.tight_layout(rect=(0, 0, 1, 0.94))
    fig.savefig(out_dir / "fig1_model_comparison_ci.png", dpi=300)
    plt.close(fig)


def fig2_feature_ablation(data: dict[str, Any], out_dir: Path) -> None:
    ablations = _ablations_by_stage(
        data["ablations"] if "ablations" in data else data["conus"]["ablations"]
    )
    short_names = [
        "A0: Raw HRRR 10:1\n(1 feat)",
        "A1: SWE + T/RH\n(6 feats)",
        "A2: + Upper-Air DGZ\n(11 feats)",
        "A3: + Orographic/Wind\n(19 feats, Teacher)",
        "A4: Cirque-1.4-Edge\n(14 feats, 171 KB)",
    ]
    crps = [a["conformal"]["crps_cm"] for a in ablations]
    cov = [a["conformal"]["coverage_80pct"] * 100.0 for a in ablations]
    uncal_cov = [a["uncalibrated"]["coverage_80pct"] * 100.0 for a in ablations]

    x = np.arange(len(short_names))
    fig, ax1 = plt.subplots(figsize=(9.5, 4.4))
    bars = ax1.bar(
        x, crps, width=0.52, color=["#94a3b8", "#60a5fa", "#3b82f6", "#1d4ed8", "#0284c7"]
    )
    ax1.set_ylabel("Holdout CRPS (cm, lower is better)")
    ax1.set_xticks(x)
    ax1.set_xticklabels(short_names, fontsize=9)
    ax1.set_ylim(0, max(crps) + 1.0)
    for bar, val in zip(bars, crps, strict=True):
        ax1.text(
            bar.get_x() + bar.get_width() / 2,
            val + 0.12,
            f"{val:.2f} cm",
            ha="center",
            fontsize=9,
            fontweight="bold",
        )

    ax2 = ax1.twinx()
    ax2.spines["top"].set_visible(False)
    ax2.plot(x, cov, marker="o", color="#0f766e", linewidth=2.2, label="Conformal 80% Coverage")
    ax2.plot(
        x,
        uncal_cov,
        marker="s",
        linestyle="--",
        color="#f97316",
        linewidth=1.6,
        label="Uncalibrated Coverage",
    )
    ax2.axhline(
        80.0, color="#0f766e", linestyle=":", linewidth=1.2, alpha=0.7, label="Nominal 80% Target"
    )
    ax2.set_ylabel("Empirical 80% Interval Coverage (%)")
    ax2.set_ylim(0, 105)
    ax2.legend(loc="upper right", fontsize=8.5, frameon=True)

    ax1.set_title(
        "Progressive Feature-Group Ablation & Split-Conformal Calibration (CONUS 2025 Holdout)"
    )
    fig.tight_layout()
    fig.savefig(out_dir / "fig2_feature_ablation.png", dpi=300)
    plt.close(fig)


def fig3_state_and_global_skill(data: dict[str, Any], out_dir: Path) -> None:
    states = sorted(data["conus"]["state_breakdown"], key=lambda r: r["edge_v4"]["crps_cm"])
    st_names = [f"{r['state']} ({r['n_stations']})" for r in states]
    st_hrrr = [r["raw_hrrr_crps_cm"] for r in states]
    st_emos = [r["emos_crps_cm"] for r in states]
    st_edge = [r["edge_v4"]["crps_cm"] for r in states]

    regions = sorted(data["global"]["by_region"], key=lambda r: r["global_v6"]["crps_cm"])
    reg_names = [f"{r['macro_region']} ({r['n_stations']})" for r in regions]
    reg_era5 = [r["raw_era5_crps_cm"] for r in regions]
    reg_emos = [r["emos_crps_cm"] for r in regions]
    reg_v6 = [r["global_v6"]["crps_cm"] for r in regions]

    fig, (ax1, ax2) = plt.subplots(
        1, 2, figsize=(12.0, 4.6), gridspec_kw={"width_ratios": [1.35, 1.0]}
    )

    x1 = np.arange(len(st_names))
    w = 0.27
    ax1.bar(x1 - w, st_hrrr, width=w, color="#94a3b8", label="Raw HRRR 10:1")
    ax1.bar(x1, st_emos, width=w, color="#f59e0b", label="EMOS")
    ax1.bar(x1 + w, st_edge, width=w, color="#0284c7", label="Cirque-1.4-Edge-CONUS")
    ax1.set_xticks(x1)
    ax1.set_xticklabels(st_names, rotation=30, ha="right", fontsize=8.5)
    ax1.set_ylabel("CRPS (cm)")
    ax1.set_title(
        f"A. {len(states)}-State Western US Holdout "
        f"({int(data['conus']['dataset']['holdout_stations'])} SNOTEL)"
    )
    ax1.legend(fontsize=8.5)

    x2 = np.arange(len(reg_names))
    ax2.bar(x2 - w, reg_era5, width=w, color="#94a3b8", label="Raw ERA5")
    ax2.bar(x2, reg_emos, width=w, color="#f59e0b", label="EMOS")
    ax2.bar(x2 + w, reg_v6, width=w, color="#0f766e", label="Cirque-1.6-Edge-Global")
    ax2.set_xticks(x2)
    ax2.set_xticklabels(reg_names, rotation=20, ha="right", fontsize=8.5)
    ax2.set_ylabel("CRPS (cm)")
    ax2.set_title(
        "B. Global Macro-Regions (24h-72h, "
        f"{int(data['global']['dataset']['total_stations'])} Stations)"
    )
    ax2.legend(fontsize=8.5)

    fig.suptitle(
        "Spatial Generalization Across US Mountain States & Global Regions (Season 2025)",
        fontsize=12,
        fontweight="bold",
        y=0.98,
    )
    fig.tight_layout(rect=(0, 0, 1, 0.94))
    fig.savefig(out_dir / "fig3_state_and_global_skill.png", dpi=300)
    plt.close(fig)


def fig4_calibration_and_storm_size(data: dict[str, Any], out_dir: Path) -> None:
    buckets = data["conus"]["storm_size_breakdown"]
    labels_map = {
        "trace_light_lt_5cm": "< 5 cm\n(Light)",
        "moderate_5_to_15cm": "5–15 cm\n(Moderate)",
        "heavy_15_to_30cm": "15–30 cm\n(Heavy)",
        "major_ge_30cm": ">= 30 cm\n(Major)",
    }
    b_labels = [f"{labels_map[b['bucket']]}\nn={b['n']}" for b in buckets]
    x = np.arange(len(buckets))
    w = 0.26

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11.2, 4.4))
    ax1.bar(
        x - w,
        [b["raw_hrrr_10to1"]["crps_cm"] for b in buckets],
        width=w,
        color="#94a3b8",
        label="Raw HRRR 10:1",
    )
    ax1.bar(
        x,
        [b["emos_censored_normal"]["crps_cm"] for b in buckets],
        width=w,
        color="#f59e0b",
        label="EMOS",
    )
    ax1.bar(
        x + w,
        [b["edge_v4_conformal"]["crps_cm"] for b in buckets],
        width=w,
        color="#0284c7",
        label="Cirque-1.4-Edge-CONUS",
    )
    ax1.set_xticks(x)
    ax1.set_xticklabels(b_labels, fontsize=8.5)
    ax1.set_ylabel("CRPS (cm)")
    ax1.set_title("A. CRPS Stratified by Observed Storm Size")
    ax1.legend(fontsize=8.5)

    ax2.plot(
        x,
        [b["raw_hrrr_10to1"]["coverage_80pct"] * 100 for b in buckets],
        marker="o",
        color="#64748b",
        label="Raw HRRR 10:1",
    )
    ax2.plot(
        x,
        [b["emos_censored_normal"]["coverage_80pct"] * 100 for b in buckets],
        marker="s",
        color="#f59e0b",
        label="EMOS",
    )
    ax2.plot(
        x,
        [b["edge_v4_conformal"]["coverage_80pct"] * 100 for b in buckets],
        marker="^",
        linewidth=2.2,
        color="#0284c7",
        label="Cirque-1.4-Edge-CONUS",
    )
    ax2.axhline(80.0, color="#0f766e", linestyle=":", linewidth=1.4, label="Nominal 80%")
    ax2.set_xticks(x)
    ax2.set_xticklabels(b_labels, fontsize=8.5)
    ax2.set_ylabel("Empirical 80% Interval Coverage (%)")
    ax2.set_ylim(0, 105)
    ax2.set_title("B. Tail Calibration Across Storm Magnitudes")
    ax2.legend(fontsize=8.5)

    fig.tight_layout()
    fig.savefig(out_dir / "fig4_calibration_and_storm_size.png", dpi=300)
    plt.close(fig)


def fig5_swe_vs_depth_and_pareto(data: dict[str, Any], out_dir: Path) -> None:
    qc = data["conus"]["swe_vs_depth_qc"]
    swe_v = qc["swe_verification"]
    slr_v = qc["depth_and_slr_verification"]

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11.0, 4.3))

    # Panel A: Observed SLR distribution quantiles vs standard 10:1 assumption
    q_labels = ["p10", "p25", "p50\n(Median)", "p75", "p90"]
    q_vals = [
        slr_v["obs_slr_p10"],
        slr_v["obs_slr_p25"],
        slr_v["obs_slr_p50"],
        slr_v["obs_slr_p75"],
        slr_v["obs_slr_p90"],
    ]
    ax1.bar(q_labels, q_vals, color="#38bdf8", width=0.55)
    ax1.axhline(10.0, color="#ef4444", linestyle="--", linewidth=1.5, label="Naive 10:1 SLR")
    ax1.axhline(
        slr_v["edge_implied_slr_p50"],
        color="#0284c7",
        linestyle="-",
        linewidth=1.8,
        label=f"Cirque Implied Median ({slr_v['edge_implied_slr_p50']:.2f}:1)",
    )
    ax1.set_ylabel("Observed Snow-to-Liquid Ratio (SLR)")
    ax1.set_title(
        f"A. SNOTEL WTEQ/SNWD QC SLR Distribution\n"
        f"(HRRR SWE MAE={swe_v['nwp_swe_mae_mm']:.2f} mm, "
        f"Cov={swe_v['nwp_swe_coverage_80pct'] * 100:.1f}%)"
    )
    ax1.legend(fontsize=8)

    # Panel B: Model size vs CRPS Pareto across baselines & teacher/student
    pts = [
        (
            "Raw HRRR",
            0.01,
            data["conus"]["leaderboard"]["raw_hrrr_10to1"]["metrics"]["crps_cm"],
            "#94a3b8",
        ),
        (
            "EMOS (7 params)",
            0.2,
            data["conus"]["leaderboard"]["emos_censored_normal"]["metrics"]["crps_cm"],
            "#f59e0b",
        ),
        (
            "LQR (45 params)",
            1.5,
            data["conus"]["leaderboard"]["linear_quantile_reg"]["metrics"]["crps_cm"],
            "#3b82f6",
        ),
        (
            "Cirque-1.4-Edge-CONUS\n(171 KB MLP)",
            171.1,
            data["conus"]["leaderboard"]["edge_v4_conformal"]["metrics"]["crps_cm"],
            "#0284c7",
        ),
        (
            "Teacher Ensemble\n(CB+LGBM, ~18 MB)",
            18000.0,
            _ablations_by_stage(data["conus"]["ablations"])[3]["conformal"]["crps_cm"],
            "#0f766e",
        ),
    ]
    for name, kb, crps_val, col in pts:
        ax2.scatter(kb, crps_val, s=110, color=col, zorder=4)
        offset_y = 0.16 if "Teacher" not in name else -0.25
        ha = "right" if kb > 5000 else "left"
        offset_x = 0.72 if kb > 5000 else 1.25
        ax2.annotate(
            f"{name}\n({crps_val:.2f} cm)",
            (kb, crps_val),
            xytext=(kb * offset_x, crps_val + offset_y),
            fontsize=8,
            ha=ha,
        )
    ax2.set_xscale("log")
    ax2.set_xlabel("Artifact Size (KB, log scale; <200 KB Cloudflare Worker budget)")
    ax2.set_ylabel("Holdout CRPS (cm)")
    ax2.set_xlim(0.005, 60000)
    ax2.set_ylim(*_padded_ylim([pt[2] for pt in pts], 2.1, 6.2))
    ax2.axvline(200.0, color="#dc2626", linestyle=":", linewidth=1.3, label="Edge Budget (200 KB)")
    ax2.set_title("B. Edge Deployment Size-Skill Pareto Frontier")
    ax2.legend(fontsize=8, loc="upper right")

    fig.tight_layout()
    fig.savefig(out_dir / "fig5_swe_vs_depth_and_pareto.png", dpi=300)
    plt.close(fig)


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate paper figures from benchmark JSON.")
    parser.add_argument(
        "--benchmark-json",
        type=Path,
        default=Path(__file__).resolve().parents[1]
        / "experiments"
        / "scientific_benchmark_v1.json",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path(__file__).resolve().parents[3] / "docs" / "research" / "figures",
    )
    args = parser.parse_args()
    data = _load_json(args.benchmark_json)
    args.out_dir.mkdir(parents=True, exist_ok=True)

    fig1_model_comparison_ci(data, args.out_dir)
    fig2_feature_ablation(data, args.out_dir)
    fig3_state_and_global_skill(data, args.out_dir)
    fig4_calibration_and_storm_size(data, args.out_dir)
    fig5_swe_vs_depth_and_pareto(data, args.out_dir)
    print(f"Generated 5 figures in {args.out_dir}")


if __name__ == "__main__":
    main()
