# Cirque Scientific Verification & Benchmarking Study

> **Archived Proposal (Cirque ML v2):** This document is the original v2 verification study proposal preserved for historical context. For current `Cirque-3` benchmarks, datasets, and forecasting methodology, see [docs/research/benchmarks.md](research/benchmarks.md) and [docs/research/how-cirque-works.md](research/how-cirque-works.md).

To rigorously establish whether Cirque's multi-model ML consensus outperforms raw NWP models (`ECMWF IFS`, `NOAA HRRR`, `NOAA NBM`, `NOAA GFS`) and commercial mountain weather baselines, Cirque uses a three-pillar verification methodology with strict zero-future-leakage controls.

## 1. Multi-Region Retrospective SNOTEL & Alta-Collins Benchmark

Current out-of-sample holdout (`2024–2025` Wasatch SNOTEL, `n = 205` unseen storms, trained on `2019–2023`, validated on `2023–2024`):
- **Cirque Consensus ML v2**: `5.60 cm` MAE, `7.62 cm` RMSE, `3.38` SLR MAE, `0.1649` Brier (15 cm), `+0.100` Skill Score vs Raw NWP (positive across all 24h / 48h / 72h / 120h horizons).

**Next expansion (v3 study)**:
- Expand historical CSV ingestion (`apps/engine/src/cirque_engine/ingest/historical.py`) beyond Utah Wasatch SNOTEL (`1308`, `766`, `366`, `814`, `689`) to **Tetons**, **Colorado Rockies**, **Sierra Nevada**, and **Pacific Northwest** SNOTEL stations + **Alta-Collins** snow-stake archives (`2000–2025`).
- Evaluate **Continuous Ranked Probability Score (CRPS)** on `p10–p50–p90` intervals, **Brier Skill Score** at `15 cm` (6"), `30 cm` (12"), and `45 cm` (18") powder-day thresholds, and **Top-10% Extreme Orographic Storm** MAE/bias.

## 2. Prospective Blind Live-Forecast Verification

Retrospective benchmarks can miss real-time NWP operational quirks. Cirque's Cloudflare Worker cron (`0 */3 * * *`) can archive live issued forecasts in **Cloudflare D1** *before* storms arrive, then score them once SNOTEL 24h/48h SWE and snow-depth observations settle:
1. Snapshot issued `24h`, `48h`, `72h`, `120h` forecasts (`cirque` + raw `ECMWF IFS` / `HRRR` / `NBM` / `GFS`) keyed by `(resort_slug, issued_at, valid_at, horizon_hours)`.
2. Join against settled SNOTEL `24h` SWE & snow-depth deltas at `valid_at`.
3. Publish rolling 30-day & season-to-date blind prospective verification directly to `/v1/accuracy`.

## 3. Regime-Sliced Error Attribution (Steering ML v3)

Rather than guessing model improvements, slice holdout residuals across physical storm regimes:
- **Cold-Smoke Dendritic (`< -8°C`, light wind)**: checks if SLR & dendritic growth zone peaks are over/under-predicted.
- **Warm Atmospheric River (`> -2°C`, high precip)**: checks wet-bulb snow-line placement and rain-snow transition bias.
- **Wind-Scoured Ridge (`> 35 kph`)**: checks wind compaction and sublimation penalties.
- **Great Salt Lake Lake-Effect / Post-Frontal NW Flow**: checks when high-res `HRRR` should outweigh coarser global models.

Each regime slice directly informs feature engineering and Google Colab GPU training for Cirque ML v3.
