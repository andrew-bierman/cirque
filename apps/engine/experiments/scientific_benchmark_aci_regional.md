# Online Adaptive Conformal Inference (ACI) Regional Benchmark

Generated: `2026-12-17T22:23:44.282026+00:00`

## CONUS `2025–26` Unseen Holdout (`US`, `n=11,654`)

| Method | CRPS (cm) | MAE (cm) | 80% Cov | Roll Cov Std | Roll Cov MAD |
| --- | ---: | ---: | ---: | ---: | ---: |
| `static_mondrian` | 2.6967 | 4.2903 | 80.38% | 0.0655 | 0.0521 |
| `aci_sym_g0.02` | 2.7161 | 4.2903 | 79.47% | 0.0792 | 0.0626 |
| `aci_sym_g0.05` | 2.7163 | 4.2903 | 79.08% | 0.0816 | 0.0651 |
| `aci_sym_g0.10` | 2.7172 | 4.2903 | 79.01% | 0.0845 | 0.0677 |
| `aci_asym_g0.02` | 2.7359 | 4.2903 | 79.86% | 0.0821 | 0.0659 |
| `aci_asym_g0.05` | 2.7421 | 4.2903 | 79.59% | 0.0860 | 0.0686 |
| `aci_asym_g0.10` | 2.7467 | 4.2903 | 79.66% | 0.0898 | 0.0721 |

## Global `2024–25` Holdout (`v6_10yr`, `n=15,074`)

| Method | CRPS (cm) | MAE (cm) | 80% Cov | Roll Cov Std | Roll Cov MAD |
| --- | ---: | ---: | ---: | ---: | ---: |
| `static_mondrian` | 3.1465 | 4.7508 | 81.56% | 0.0867 | 0.0692 |
| `aci_sym_g0.02` | 3.1563 | 4.7508 | 80.01% | 0.1006 | 0.0777 |
| `aci_sym_g0.05` | 3.1570 | 4.7508 | 80.02% | 0.1013 | 0.0788 |
| `aci_sym_g0.10` | 3.1594 | 4.7508 | 80.20% | 0.1027 | 0.0800 |
| `aci_asym_g0.02` | 3.1611 | 4.7508 | 79.27% | 0.1003 | 0.0771 |
| `aci_asym_g0.05` | 3.1763 | 4.7508 | 80.61% | 0.1016 | 0.0793 |
| `aci_asym_g0.10` | 3.1842 | 4.7508 | 80.74% | 0.1010 | 0.0789 |

### Global Per-Macro-Region Breakdown (`static_mondrian` vs `aci_asym_g0.05` & `aci_sym_g0.05`)

| Region | N | Method | CRPS (cm) | MAE (cm) | 80% Cov | Roll Cov Std |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| North America | 6947 | `static_mondrian` | 3.2106 | 4.9167 | 80.96% | 0.0991 |
| North America | 6947 | `aci_sym_g0.05` | 3.2279 | 4.9167 | 79.40% | 0.1123 |
| North America | 6947 | `aci_asym_g0.05` | 3.2328 | 4.9167 | 78.68% | 0.1106 |
| Europe | 1730 | `static_mondrian` | 3.6122 | 5.3124 | 80.46% | 0.0688 |
| Europe | 1730 | `aci_sym_g0.05` | 3.5650 | 5.3124 | 80.52% | 0.0823 |
| Europe | 1730 | `aci_asym_g0.05` | 3.6672 | 5.3124 | 81.21% | 0.0863 |
| Nordics | 6298 | `static_mondrian` | 2.8580 | 4.3118 | 82.87% | 0.0831 |
| Nordics | 6298 | `aci_sym_g0.05` | 2.8783 | 4.3118 | 80.64% | 0.0928 |
| Nordics | 6298 | `aci_asym_g0.05` | 2.8934 | 4.3118 | 82.60% | 0.0927 |
| Japan | 99 | `static_mondrian` | 8.8684 | 11.2182 | 60.61% | 0.1401 |
| Japan | 99 | `aci_sym_g0.05` | 8.7798 | 11.2182 | 74.75% | 0.1461 |
| Japan | 99 | `aci_asym_g0.05` | 8.6277 | 11.2182 | 78.79% | 0.1209 |
