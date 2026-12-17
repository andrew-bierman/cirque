# Cirque ML Research Radar

Living log maintained by the daily ML Research Scout (`0 14 * * *`) to surface high-signal meteorological ML, probabilistic calibration, and edge distillation ideas into [ROADMAP.md](./ROADMAP.md).

## Tracked Themes & Benchmarks
1. **Probabilistic Weather Verification (`WeatherBench 2 / WeatherBench-X`)**: Strict chronological holdouts, Leave-Region-Out (LRO) spatial CV, CRPS, Brier skill on extreme events (`>= 6"` / `>= 12"`), and cluster-robust Diebold-Mariano significance tests.
2. **Data-Driven Global & Regional NWP (`ECMWF Anemoi`, `NVIDIA Earth2Studio`, `GraphCast/GenCast`)**: Upper-air `700 hPa` / `500 hPa` vertical structure, terrain elevation anomalies, and multi-model ensemble spread as uncertainty features.
3. **Mountain Snow Physics & SLR (`Pletcher / Steenburgh`, `SnoLIMIT`)**: Dendritic Growth Zone (`-12°C` to `-18°C`) residence, wet-bulb snow-level partitioning, orographic lift / rain-shadow asymmetry, and residual modeling over Kuchera/physical SLR baselines.
4. **Conformalized Quantile Regression (`CQR` & `Mondrian Conformal`)**: Regime-conditional split-conformal offsets across precipitation/SWE bins to preserve `78–83%` overall coverage without under-covering rare `>= 30 cm` powder storms.
5. **Edge Teacher-Student Distillation**: Distilling multi-family 3D-feature GBDT teachers (`CatBoost + LightGBM + XGBoost`) into `< 400 KB` monotonic PyTorch Quantile MLPs with EMA + cosine annealing for `< 5 ms` pure-TypeScript inference on Cloudflare Workers.

## Promotion Gate Policy
- Any candidate model must strictly beat the live champion's CRPS on untouched holdout data while maintaining `78–83%` 80%-interval coverage (and `>= 40%` `>= 30 cm` heavy-storm coverage for CONUS).

## Scout Log
### 2026-12-15 (Iteration 1)
- **Extreme-Tail Multi-Quantile Supervision (`Q-SRDRN`, Najafi et al., May 2026)**: Training multi-quantile networks with explicit upper-tail quantiles (`0.95`, `0.99`) alongside monotonicity constraints eliminates mean-seeking under-prediction on atmospheric-river / heavy-snowfall events.
  - *Action queued*: Test auxiliary `q95` pinball head during teacher distillation (keeping exported `q10/q50/q90` edge runtime unchanged) to boost `>= 30 cm` storm sharpness.
- **Conformalized Quantile Regression for Microphysics (Simm et al., Mar 2026)**: CQR delivers tighter, more consistent coverage than vanilla split conformal across skewed, multi-order-of-magnitude precipitation rates.
- **Topographic Elevation MLPs (2025–2026 Mountain Downscaling)**: Elevation-anomaly and topographic-position features are essential in complex terrain (Alps/Himalaya) to prevent model divergence and overconfident spreads, reinforced by post-hoc conformal layers.

### 2026-12-16 (Iteration 2)
- **Zero-Inflated Precipitation & Detection-Limit Modeling (*Abbas et al., 2025*; *Double zero-inflated spatio-temporal modeling, Jun 2026*)**: Separating zero/dry-day mass (`P(snow == 0)`) from conditional storm magnitude avoids forcing storm-trained continuous quantile heads to predict `p10 > 0` on dry/trace days — directly explaining Cirque's live D1 finding (`25/45` recent misses at `observedSnowCm == 0.0`).
  - *Action queued*: Train a lightweight binary `P(snow >= 0.5 cm)` hurdle classifier or zero-inflated training mix (including `precip < 0.5 mm` dry/trace days) and benchmark all-weather + storm-only CRPS & 80% coverage.
- **Pivotal-Score Conformal Prediction for Local Conditional Coverage (*arXiv May 2026*)**: Standard additive split-conformal offsets under-cover high-variance regimes and over-cover calm regimes; normalizing nonconformity residuals by predicted spread (`(y - q90) / max(eps, q90 - q50)`) improves local conditional coverage across disparate climate regions (`US`, `EU`, `JP`, `CA`, `SH`) without retraining the neural backbone.
  - *Action queued*: Benchmark spread-normalized (pivotal-score) Mondrian conformal calibration against additive Mondrian offsets on `2025–26` CONUS and `2024–25` Global holdouts.

### 2026-12-17 (Iteration 3)
- **Online Conformal Prediction for Operational AI Weather Forecasts (*Asch et al., Jun 2026*)**: Demonstrates that even calibrated probabilistic AI weather models (GenCast, NeuralGCM, AIFS-ENS) lose coverage on extreme events and regional shifts, and applies **online Adaptive Conformal Inference (ACI)** to live precipitation/temperature streams without modifying model weights.
  - *Action queued*: Benchmark rolling-window ACI (`gamma` sweep) per macro-region (`US`, `CA`, `EU`, `JP`, `SH`) on sequential `2025–26` CONUS and `2024–25` Global streams to close the live D1 regional coverage gap (`CA 44.4%`, `US 35.2%`) without widening offline storm intervals.
- **Extreme Conformal Prediction (*Pasche & Tawn, rev. Mar 2026*) & Localized Conformal Multi-Quantile Regression (`LCMQR`, *Lu, rev. Nov 2025*)**: Combines extreme-value tail calibration with localized regime/k-NN conformal groups to handle skewed precipitation heteroscedasticity across disparate climates.
  - *Action queued*: Benchmark localized climate-cluster / macro-region conformal offsets (`North America`, `Europe`, `Nordics`, `Japan`) on `Cirque-3.0-Edge-Global` (`v6_10yr`) to fix Japan (`60.6%` cov) and Europe (`3.61 cm` CRPS) without regressing global CRPS.
- **Conditional Residual Downscaling (`ECMWF Anemoi-D² / HourGlass`, `NVIDIA Earth2Studio CorrDiff`, 2025–2026)**: Learning conditional residuals over physical/coarse NWP baselines (`y - baseline_snow_cm`) stabilizes extreme-precipitation tails and reduces global terrain variance.
  - *Action queued*: Train a residual-over-ERA5-Kuchera global teacher + distilled `QuantileMLP` on `global_mountain_era5_v6_10yr` (`151,976` rows) on Colab GPU and test whether residual targets break the `3.14 cm` Global CRPS plateau across `v4`/`v5`/`v6`.
