# Contributing to Cirque

Thank you for helping build free, transparent, scientifically grounded mountain weather forecasts.

## Development Workflow

1. Fork the repository and create a branch from `main`.
2. Keep changes focused and ensure all relevant test suites pass before opening a pull request:
   - **TypeScript (`packages/contracts`, `apps/api`, `apps/web`):**
     ```sh
     bun install
     bun run lint
     bun run typecheck
     bun run test
     bun run build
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
3. If you modify any schema in `packages/contracts`, regenerate and verify the golden fixtures (`packages/contracts/fixtures/`) and mirror any fixture updates into `apps/apple/Sources/CirqueCore/Resources/`.

## Data & Licensing Principles

- Cirque's consumer apps and forecasting engine must rely only on **free, publicly accessible meteorological data** (no paid weather APIs).
- Respect upstream rate limits and cache forecast responses responsibly.
- All contributions are licensed under the [MIT License](LICENSE).
