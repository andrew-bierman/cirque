# Pivotal-Score Mondrian CQR & Zero-Inflated Hurdle Benchmark

## 1. Pivotal-Score (Spread-Normalized) vs Additive Mondrian Conformal

| Domain | Method | CRPS (cm) | 80% Cov | Heavy (`>=30cm`) Cov | Group Cov Std |
| --- | --- | ---: | ---: | ---: | ---: |
| CONUS `2025-26` (n=11,654) | Additive Mondrian (`Cirque-3.0`) | 2.6967 | 80.38% | 40.37% | 0.0247 |
| CONUS `2025-26` (n=11,654) | Pivotal-Score Mondrian | 2.7053 | 83.34% | 45.12% | 0.0210 |
| Global `v5` `2024-25` (n=15,074) | Additive Mondrian (`Cirque-3.0`) | 3.1465 | 81.56% | 36.80% | 0.0906 |
| Global `v5` `2024-25` (n=15,074) | Pivotal-Score Mondrian | 3.1596 | 82.58% | 43.29% | 0.0964 |

## 2. Zero-Inflated Hurdle & Trace `p10 = 0` Clamp (CONUS `2025-26`)

- **Zero-snow slice (`obs == 0.0`, n=0)**: N/A (offline backfill parquet is storm-only; live all-weather D1 monitors dry/zero windows)
- **Overall CRPS**: Baseline `2.6967 cm` | Trace Clamp `2.7403 cm` | Hurdle `2.8837 cm`
