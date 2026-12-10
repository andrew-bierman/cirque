# Cirque

Free, open-source, Apple-grade mountain weather forecasting platform backed by multi-model NWP consensus, learned snow-to-liquid ratio (SLR) and bias correction, and PowderBench-compatible verification.

- **Live Web App:** https://cirque-web.abbierman101.workers.dev
- **Live Edge API:** https://cirque-api.abbierman101.workers.dev/v1/health
- **License:** MIT

## Architecture

Cirque is a polyglot **Turborepo + Bun workspaces + `portless`** monorepo anchored by a single strict JSON contract:

- `packages/contracts` — Canonical Zod schemas, TypeScript types, 14 curated resorts (Utah Wasatch proving ground + Global showcase), and golden JSON fixtures.
- `apps/engine` — Python 3.12+ (`uv`) forecasting & ML engine:
  - **Free data ingestion:** Open-Meteo multi-model (`ecmwf_ifs025`, `ecmwf_aifs025`, `hrrr_conus`, `nbm_conus`, `gfs_seamless`, `icon_seamless`), AWS Open Data `s3://openmeteo` `.om` reader helper, USDA NRCS SNOTEL AWDB REST API, and NOAA `api.weather.gov`.
  - **Physics & ML:** Moist/dry lapse-rate downscaling (`base`/`mid`/`summit`), Stull wet-bulb snow line, Kuchera SLR baseline, clean-room Random Forest + LightGBM SLR & precipitation bias-correction models (`Pletcher et al. 2024` / `Veals et al. 2025`), calibrated `p10/p50/p90` uncertainty ranges, and chronological seasonal backtesting (`PowderBench`-compatible).
  - **Colab GPU workflows:** `apps/engine/colab/earth2studio_downscale.py` (NVIDIA Earth2Studio AIFS + CorrDiff/StormCast) and `apps/engine/colab/alta_collins_deep_train.ipynb`.
- `apps/api` — Cloudflare Workers (`Hono`) + D1 (`cirque-db`) + R2 (`cirque-forecasts`) + Cron (`0 */3 * * *`) edge API serving `/v1/resorts`, `/v1/resorts/:slug/forecast`, `/v1/resorts/:slug/observations`, `/v1/compare`, and `/v1/accuracy`.
- `apps/web` — Bun + Vite 6 + React 19 + Tailwind CSS v4 + shadcn/ui + TanStack Query + Recharts web app deployed via Cloudflare Workers Static Assets.
- `apps/apple` — Swift 6 + SwiftUI multiplatform (`iOS 18`, `iPadOS 18`, `macOS 15`) package (`CirqueCore`, `CirqueUI`, `CirqueApp`, `CirqueWidgets`, `CirqueCoreTests`) + XcodeGen `project.yml`.

## Quickstart

### TypeScript / Web / API
```sh
bun install
bun run dev:portless   # cirque-api.localhost + cirque-web.localhost
bun run lint
bun run typecheck
bun run test
bun run build
```

### Python ML & Forecast Engine
```sh
cd apps/engine
uv sync
uv run pytest
uv run cirque-engine train
uv run cirque-engine evaluate
uv run cirque-engine forecast alta
```

### Native Apple (macOS / iOS / iPadOS)
```sh
cd apps/apple
swift test
swift build
# Or generate the full Xcode project (including WidgetKit extension):
xcodegen generate
open Cirque.xcodeproj
```
