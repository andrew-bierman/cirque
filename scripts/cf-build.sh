#!/usr/bin/env bash
set -euo pipefail

TARGET="${1:-}"
if [ "$TARGET" != "api" ] && [ "$TARGET" != "web" ]; then
  echo "Usage: scripts/cf-build.sh <api|web>" >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

if ! bun --revision 2>/dev/null | grep -qE '^1\.4\.[6-9]|^1\.[5-9]|-canary'; then
  if [ ! -x "$HOME/.bun/bin/bun" ]; then
    curl -fsSL https://bun.sh/install | bash
  fi
  export PATH="$HOME/.bun/bin:$PATH"
  bun upgrade --canary
fi

bun --version
bun install --frozen-lockfile
(cd "apps/$TARGET" && bun run build)
