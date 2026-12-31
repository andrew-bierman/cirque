# Cirque Engineering Standards

Cirque is an open-source (`GPL-3.0-or-later` code & weights, `CC-BY-SA-4.0` datasets) mountain weather & snowfall forecasting platform.

## 1. Cross-Surface Parity (Mandatory)

Cirque ships across five surfaces backed by shared monorepo packages (`packages/contracts`, `packages/weather-core`, `packages/ui-spec`):

- **`packages/contracts` + `packages/weather-core` + `packages/ui-spec` + `apps/api`** (`https://api.cirque.ski`)
- **`apps/web`** (`https://cirque.ski`)
- **`apps/apple`** (iOS, iPadOS, macOS, watchOS, tvOS SwiftUI)
- **`apps/android`** (Jetpack Compose)
- **`apps/mcp`** (`https://mcp.cirque.ski/mcp`)

Any new endpoint, contract field, or core product screen/feature **must** keep all affected surfaces in sync in the same PR or an immediately chained follow-up PR. Never leave `apps/apple`, `apps/android`, or `apps/mcp` silently behind.

## 2. API-First View Models (`apps/api` + `packages/*`)

- Make the API (`https://api.cirque.ski`) the magic layer for every client, while keeping `apps/api` itself a thin HTTP/Worker transport layer and placing reusable domain logic (physics, ensemble blending, ML inference, verification, rankings, and view-model assembly) into shared monorepo `packages/*`.
- Keeping the domain logic in `packages/*` behind a thin API transport keeps Web, Apple, MCP, and any new native AI apps or UI/UX shells thin, consistent, and easy to add.
- Read `ENGINE_VERSION` from `apps/api/package.json` (`apps/api/src/version.ts`); never duplicate it in `apps/api/wrangler.toml`.
- Keep OpenAPI + Scalar (`/openapi`, `/openapi/json`) and `Server-Timing` working on every route.

## 3. Web Standards (`apps/web`)

- **Single-row, zero-CLS header**: Keep `<header>` strictly `h-14` across all viewports using a balanced 3-column grid (`sm:grid-cols-[1fr_auto_1fr]`), fixed-width `SettingsPopover`, and `scrollbar-gutter: stable`. Separate global screens (`/dashboard`, `/map`, `/compare`) from location screens (`/forecast/$slug`).
- **Kebab-case filenames** for all new TS/TSX modules (except TanStack Router special files such as `__root.tsx`, `$slug.tsx`, `routeTree.gen.ts`).
- **TanStack-first stack**: `@tanstack/react-start`, `router` (with route loaders), `query`, `table`, `db`, `virtual`, plus `jotai` for client preferences. Do not write raw IndexedDB boilerplate.
- Preserve stale-deploy chunk-reload recovery (`vite:preloadError` + `defaultErrorComponent` in `apps/web/src/router.tsx`).
- **Visual QA Gate**: Any PR touching `apps/web` UI must run `bun run qa:visual:web` and inspect the captured screenshots across all routes (`1280x900` and `390x844`, light & dark) before merging.

## 4. Apple Standards (`apps/apple`)

- Prefer standard SwiftUI defaults, native controls, system grouped backgrounds/materials, and Apple's Human Interface Guidelines over custom styling. Do not add custom drop shadows (`.shadow(...)`), specular border halos, scale/overflow effects, or bespoke decorative gradients outside Apple's standard SwiftUI guidance.
- **Native SwiftUI**: Use `NavigationStack` (or `NavigationSplitView` for sidebars), `.toolbar`, `Menu`, `.sheet`, and `Form`/`List` with `Section` for navigation, actions, pickers, modals, and settings. Never pin custom headers outside the `ScrollView`/`List` (no `.safeAreaInset(edge: .top)`, top-pinned overlays, or `VStack` header above a scroll view). `bun run check:swiftui-hig` (part of `bun run lint`) catches common violations.
- **iPhone Duo & Vertical Bars**: Never hide action bars with `.toolbar(.hidden, ...)` or build hand-rolled bottom/overlay action bars; use `Button("Title", systemImage: ...)` on every toolbar/sheet action and reuse `AdaptiveToolbar.swift` helpers gated with `#if compiler(>=6.4)` (or `#if canImport(SwiftUI, _version: 8.1)`) + `#available(iOS 27.0/27.1, *)`. Verify iOS UI changes with an `iPhone Duo` Simulator build on `macmini-andrew` (see [apps/apple/REVIEW.md](apps/apple/REVIEW.md)).
- Keep `CirqueCore` `Codable` models synced with `packages/contracts`.
- Maintain `ForecastDiskCache` offline fallback for flaky mountain service.
- Verify `Apple SwiftUI (macOS 15)` CI passes (`swift test`, `swift build`, iOS + macOS `xcodebuild`).
- **Apple Visual QA**: Run `bun run qa:visual:apple` on macOS (or `gh workflow run visual-qa.yml -f target=apple` from Linux) when changing `apps/apple/Sources/CirqueUI/`.

## 5. Cloudflare & Cost Guardrails

- Keep root `package.json` `packageManager` at `bun@1.4.4` (`engines.bun >= 1.4.4`) for Cloudflare Workers Builds tool setup, while `mise.toml` pins `github:oven-sh/bun = "canary"` locally and `scripts/cf-build.sh` upgrades to canary on Workers Builds (`SKIP_DEPENDENCY_INSTALL=true`).
- Keep `[previews]` blocks in `apps/api/wrangler.toml` and `apps/web/wrangler.jsonc` so PR preview builds deploy cleanly.
- Keep Workers Logs & OTel Traces `head_sampling_rate` conservative (`<= 0.5` logs, `<= 0.1` traces) to stay within included quotas ($0 extra cost).

## 6. ML & Data Standards (`apps/engine`)

- **Promotion gate**: a new served model needs a passing `bun run --cwd packages/weather-core gate:promotion` on a sealed holdout (hand-measured snowfall), an entry in `evals/promotion/served-models.json` and its weights in `evals/promotion/weights/`. Leaderboard CRPS alone promotes nothing. Commit every line the gate adds to `holdout-log.jsonl`, pass or fail. Never overwrite an existing `models/*.json` key in R2. The gate grades a candidate against the currently served US model, not a fixed baseline.
- Train and verify on real meteorological ground truth only (USDA SNOTEL + ERA5 / NOAA HRRR 3 km Zarr); never ship synthetic-only weights.
- Use bulk-friendly public archives for multi-year ML training (`hrrrzarr` / `noaa-nbm-grib2-pds` on AWS S3 for CONUS, `gs://gcp-public-data-arco-era5` on GCS for Global) instead of repeatedly hitting `archive-api.open-meteo.com`, and cache per-station downloads under `~/.cache/cirque/` so stations are never re-fetched across phases.
- Store Parquets and compact (`< 300 KB`; e.g., `Cirque-3.2-Edge-Global` is `270 KB`) live weights in R2 (`cirque-forecasts`); commit lightweight dataset manifests (`experiments/datasets/`), experiment run records (`experiments/runs/`), and `experiments/leaderboard.md` in git.
- Always shut down Colab GPUs immediately after runs (`colab stop --all && colab sessions` → 0 active).

## 7. Versioning

- **Monorepo (`1.x.y`)**: Keep all apps, packages, MCP, and AI platform manifests (`apps/api`, `apps/web`, `apps/apple`, `apps/android`, `apps/mcp`, `apps/engine`, `packages/contracts`, `packages/weather-core`, `packages/ui-spec`, `.claude-plugin`, `.cursor-plugin`, `.grok-plugin`, `integrations/*`) locked to the single root `package.json` version via `scripts/bump-version.ts` and `.github/workflows/semver-bump.yml`.
- **ML Models & Benchmarks**: Models version independently like frontier labs (`Cirque-3.0`, `Cirque-3.1`, `Cirque-3.2`) and are paired with seasonal/dataset identifiers (`CirqueBench-CONUS-v3`, `CirqueBench-Global-v6`).
