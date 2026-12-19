#!/usr/bin/env bash
set -euo pipefail

TARGET="${1:-}"
if [ "$TARGET" != "api" ] && [ "$TARGET" != "web" ]; then
  echo "Usage: scripts/cf-build.sh <api|web>" >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

bun_version_ok() {
  local rev
  rev="$(bun --revision 2>/dev/null || true)"
  [ -n "$rev" ] || return 1
  if [[ "$rev" == *"-canary"* ]]; then
    return 0
  fi
  local ver="${rev%%[-+]*}"
  local major minor patch
  IFS='.' read -r major minor patch <<< "$ver"
  [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ && "$patch" =~ ^[0-9]+$ ]] || return 1
  if [ "$major" -gt 1 ]; then
    return 0
  fi
  if [ "$major" -eq 1 ] && [ "$minor" -gt 4 ]; then
    return 0
  fi
  if [ "$major" -eq 1 ] && [ "$minor" -eq 4 ] && [ "$patch" -ge 6 ]; then
    return 0
  fi
  return 1
}

if ! bun_version_ok; then
  if [ ! -x "$HOME/.bun/bin/bun" ]; then
    curl -fsSL https://bun.sh/install | bash
  fi
  export PATH="$HOME/.bun/bin:$PATH"
  bun upgrade --canary
fi

bun --version
bun install --frozen-lockfile
(cd "apps/$TARGET" && bun run build)
