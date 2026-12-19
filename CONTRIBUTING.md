# Contributing to Cirque

Thank you for helping build free, transparent, scientifically grounded mountain weather forecasts.

## Development Workflow

1. Fork the repository and create a branch from `main`.
2. Keep changes focused and ensure all relevant test suites pass before opening a pull request:
   - **TypeScript (`packages/*`, `apps/api`, `apps/web`):**
     ```sh
     bun install
     bun run lint
     bun run typecheck
     bun run test
     bun run test:workers
     bun run build
     ```
     Or target individual shared packages directly:
     ```sh
     bun --cwd packages/contracts test
     bun --cwd packages/weather-core test
     bun --cwd packages/ui-spec test
     ```
   - **MCP Server (`apps/mcp`):**
     ```sh
     cd apps/mcp
     bun install
     bun run typecheck
     bun run test
     bun run test:worker
     ```
   - **Python (`apps/engine`):**
     ```sh
     cd apps/engine
     uv sync
     uv run pytest
     uv run ruff check src tests
     ```
   - **Apple (`apps/apple`, on macOS 15+):**
     ```sh
     cd apps/apple
     swift test
     swift build
     ```
   - **Android (`apps/android`, JDK 17 + Android SDK):**
     ```sh
     gradle -p apps/android :app:testDebugUnitTest :app:assembleDebug
     ```
3. If you modify any schema in `packages/contracts`, regenerate and verify the golden fixtures (`packages/contracts/fixtures/`) and mirror any fixture updates into `apps/apple/Sources/CirqueCore/Resources/`.

## Data & Licensing Principles

- Cirque's consumer apps and forecasting engine must rely only on **free, publicly accessible meteorological data** (no paid weather APIs).
- Respect upstream rate limits and cache forecast responses responsibly.
- All contributions are licensed under the [GNU General Public License v3.0 or later (GPL-3.0-or-later)](LICENSE).
