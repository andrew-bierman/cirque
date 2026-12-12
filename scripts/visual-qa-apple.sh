#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${OUT_DIR:-$HOME/.cache/cirque/audit/apple}"
EXTRA_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out-dir)
      OUT_DIR="${2:?Missing output directory}"
      shift 2
      ;;
    *)
      EXTRA_ARGS+=("$1")
      shift
      ;;
  esac
done

mkdir -p "$OUT_DIR"

if [[ "$(uname -s)" == "Darwin" ]]; then
  exec bash "$REPO_ROOT/apps/apple/scripts/capture_review_screens.sh" --out-dir "$OUT_DIR" "${EXTRA_ARGS[@]}"
fi

if [[ -n "${CIRQUE_APPLE_HOST:-}" ]]; then
  echo "Running Apple visual QA on remote macOS host $CIRQUE_APPLE_HOST..."
  ssh "$CIRQUE_APPLE_HOST" "bash -lc 'cd ~/Code/cirque && git pull --ff-only && bash apps/apple/scripts/capture_review_screens.sh ${EXTRA_ARGS[*]}'"
  exit 0
fi

echo "Apple Visual QA requires macOS + Xcode simulators."
echo "Run on macOS: bun run qa:visual:apple"
echo "Or trigger GitHub Actions macOS gallery from anywhere:"
echo "  gh workflow run visual-qa.yml -f target=apple"
