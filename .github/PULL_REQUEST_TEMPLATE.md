## Summary
Describe what this PR changes and why.

## Verification
- [ ] `bun run lint` (`bun lint`)
- [ ] `bun run typecheck` (`bun check`)
- [ ] `bun run test`
- [ ] `cd apps/engine && uv run pytest && uv run ruff check src tests` (if Python touched)
- [ ] `cd apps/apple && swift test && swift build` (if Apple touched; runs in CI on `macos-15`)
