# Live D1 Verification Drift Audit

- **Audited At**: `2026-12-16T03:42:46.100911+00:00`
- **Live Last Verified**: `2026-12-16T03:01:09.568Z`
- **Live Cirque Overall (n=929)**: CRPS `2.17 cm`, MAE `5.38 cm`, 80% Cov `39.4%`
- **Recent 100 Scored Windows**: `45/100` misses, `25/45` (`55.6%`) occurred when `observedSnowCm == 0.0`.

## Regional Live Coverage vs Offline Holdout (~80%)

| Region | Samples | CRPS (cm) | MAE (cm) | Live 80% Cov |
| --- | ---: | ---: | ---: | ---: |
| United States | 391 | 2.762 | 6.77 | 28.9% |
| Europe | 238 | 1.569 | 3.95 | 55.0% |
| Japan | 120 | 0.880 | 2.59 | 34.2% |
| Canada | 118 | 3.841 | 9.23 | 21.2% |
| Southern Hemisphere | 62 | 0.054 | 0.16 | 90.3% |

## Root Cause & Recommendations

- Clamp p10 to 0.0 cm on low-precip/trace windows (nwp_p50_swe_mm < 5 mm or q10 < 2.0 cm) so dry/trace live windows (observedSnowCm == 0) do not fail the lower bound (currently 25/45 misses in the latest 100 scored rows).
- Report both all-windows and storm-only (obs >= 0.5 cm or p50 >= 1.0 cm) coverage in /v1/accuracy/live-summary for apples-to-apples comparison against storm-filtered offline holdouts.
- Apply regional online conformal widening for US (28.9% live cov) and CA (21.2% live cov) once >= 200 Cirque-3.0 scored windows accumulate.
