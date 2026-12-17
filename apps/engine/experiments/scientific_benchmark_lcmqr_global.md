# Localized Climate-Cluster Conformal Calibration (`LCMQR`) Global Benchmark

Generated: `2026-12-17T22:24:08.141013+00:00`
Verdict: **`HOLD`**

## Overall `2024–25` Holdout Comparison (`v4`, `v5`, `v6`)

| Variant | v4 CRPS | v4 Cov | v5 CRPS | v5 Cov | v6 CRPS | v6 Cov | Gate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `baseline_static_mondrian` | 3.3147 | 80.94% | 3.1465 | 81.56% | 3.1465 | 81.56% | `HOLD` |
| `lcmqr_region_only` | 3.3222 | 80.89% | 3.1493 | 80.81% | 3.1493 | 80.81% | `HOLD` |
| `lcmqr_region_elev` | 3.3254 | 80.89% | 3.1503 | 80.76% | 3.1503 | 80.76% | `HOLD` |
| `lcmqr_region_swe` | 3.3293 | 81.03% | 3.1566 | 81.18% | 3.1566 | 81.18% | `HOLD` |
| `lcmqr_region_elev_swe` | 3.3451 | 81.13% | 3.1694 | 81.08% | 3.1694 | 81.08% | `HOLD` |

## `v6` `2024–25` Holdout by Macro-Region

| Region | N | Variant | CRPS (cm) | MAE (cm) | 80% Cov |
| --- | ---: | --- | ---: | ---: | ---: |
| North America | 6947 | `baseline_static_mondrian` | 3.2106 | 4.9167 | 80.96% |
| North America | 6947 | `lcmqr_region_only` | 3.2211 | 4.9167 | 82.11% |
| North America | 6947 | `lcmqr_region_elev` | 3.2217 | 4.9167 | 81.93% |
| North America | 6947 | `lcmqr_region_swe` | 3.2391 | 4.9167 | 82.02% |
| North America | 6947 | `lcmqr_region_elev_swe` | 3.2479 | 4.9167 | 81.81% |
| Europe | 1730 | `baseline_static_mondrian` | 3.6122 | 5.3124 | 80.46% |
| Europe | 1730 | `lcmqr_region_only` | 3.5737 | 5.3124 | 83.58% |
| Europe | 1730 | `lcmqr_region_elev` | 3.5714 | 5.3124 | 83.29% |
| Europe | 1730 | `lcmqr_region_swe` | 3.5953 | 5.3124 | 84.51% |
| Europe | 1730 | `lcmqr_region_elev_swe` | 3.6184 | 5.3124 | 83.99% |
| Nordics | 6298 | `baseline_static_mondrian` | 2.8580 | 4.3118 | 82.87% |
| Nordics | 6298 | `lcmqr_region_only` | 2.8638 | 4.3118 | 78.96% |
| Nordics | 6298 | `lcmqr_region_elev` | 2.8651 | 4.3118 | 79.09% |
| Nordics | 6298 | `lcmqr_region_swe` | 2.8554 | 4.3118 | 79.66% |
| Nordics | 6298 | `lcmqr_region_elev_swe` | 2.8683 | 4.3118 | 79.79% |
| Japan | 99 | `baseline_static_mondrian` | 8.8684 | 11.2182 | 60.61% |
| Japan | 99 | `lcmqr_region_only` | 8.8571 | 11.2182 | 59.60% |
| Japan | 99 | `lcmqr_region_elev` | 8.9305 | 11.2182 | 60.61% |
| Japan | 99 | `lcmqr_region_swe` | 8.8684 | 11.2182 | 60.61% |
| Japan | 99 | `lcmqr_region_elev_swe` | 8.9796 | 11.2182 | 61.62% |
