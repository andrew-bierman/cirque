#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
APPLE_DIR="$ROOT_DIR/apps/apple"
DERIVED_DATA="$APPLE_DIR/.build/GoldieDerivedData"

if ! command -v goldie >/dev/null 2>&1; then
  echo "error: goldie CLI not found. Install with: npm i -g goldie @swmansion/argent" >&2
  exit 1
fi

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "error: xcodegen not found. Install with: brew install xcodegen" >&2
  exit 1
fi

echo "==> Generating Cirque.xcodeproj..."
xcodegen generate --spec "$APPLE_DIR/project.yml"

echo "==> Building Release Cirque.app for iOS Simulator..."
nice -n 10 xcodebuild \
  -project "$APPLE_DIR/Cirque.xcodeproj" \
  -scheme Cirque_iOS \
  -configuration Release \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$DERIVED_DATA" \
  -jobs 3 \
  CODE_SIGNING_ALLOWED=NO \
  build

export CIRQUE_SIM_APP_PATH="$DERIVED_DATA/Build/Products/Release-iphonesimulator/Cirque.app"
if [[ ! -d "$CIRQUE_SIM_APP_PATH" ]]; then
  echo "error: built Cirque.app not found at $CIRQUE_SIM_APP_PATH" >&2
  exit 1
fi

cd "$APPLE_DIR"
echo "==> Running goldie doctor..."
goldie doctor

echo "==> Capturing & framing App Store screenshots..."
goldie screenshot
goldie frame
goldie manifest

echo "✅ Goldie screenshots rendered under $APPLE_DIR/out/screenshots/"
