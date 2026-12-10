#!/usr/bin/env bash
set -euo pipefail

# Cirque App Store Connect / TestFlight release archive script (iOS & macOS)
# Modeled on Bierman Collective LLC release tooling (SSD-backed build paths).

APPLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APPLE_DIR"

PLATFORM="both"
TEAM_ID="${TEAM_ID:-666HGMV2LU}"
BUILD_NUMBER="${BUILD_NUMBER:-1}"
SKIP_TESTS=0
DO_UPLOAD=0
EXPORT_OPTIONS="${EXPORT_OPTIONS:-$APPLE_DIR/ExportOptions-AppStore.plist}"
BUILD_ROOT="${BUILD_ROOT:-$APPLE_DIR/.build/release}"

usage() {
  cat <<EOF
Usage: $0 [--platform ios|macos|both] [--team-id ID] [--build-number N] [--skip-tests] [--upload]

Generates Cirque.xcodeproj via xcodegen, archives Release builds for TestFlight /
App Store Connect, verifies ITSAppUsesNonExemptEncryption == false, and optionally
uploads via xcodebuild -exportArchive.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --platform)
      PLATFORM="${2:?Missing platform}"
      shift 2
      ;;
    --team-id)
      TEAM_ID="${2:?Missing team id}"
      shift 2
      ;;
    --build-number)
      BUILD_NUMBER="${2:?Missing build number}"
      shift 2
      ;;
    --skip-tests)
      SKIP_TESTS=1
      shift
      ;;
    --upload)
      DO_UPLOAD=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

mkdir -p "$BUILD_ROOT"
export TMPDIR="$BUILD_ROOT/tmp"
mkdir -p "$TMPDIR"

if [[ "$SKIP_TESTS" -eq 0 ]]; then
  swift test --package-path "$APPLE_DIR" --scratch-path "$BUILD_ROOT/swift-scratch"
fi

if ! command -v xcodegen >/dev/null 2>&1; then
  brew install xcodegen
fi
xcodegen generate --spec "$APPLE_DIR/project.yml"

archive_and_export() {
  local plat="$1"
  local scheme="Cirque_${plat}"
  local dest="generic/platform=${plat}"
  local archive_path="$BUILD_ROOT/Cirque-${plat}.xcarchive"
  local export_path="$BUILD_ROOT/export-${plat}"
  local plist_rel

  if [[ "$plat" == "iOS" ]]; then
    plist_rel="$archive_path/Products/Applications/Cirque.app/Info.plist"
  else
    plist_rel="$archive_path/Products/Applications/Cirque.app/Contents/Info.plist"
  fi

  rm -rf "$archive_path" "$export_path"

  local auth_flags=()
  if [[ -n "${APP_STORE_CONNECT_API_KEY_ID:-}" && -n "${APP_STORE_CONNECT_ISSUER_ID:-}" && -n "${ASC_KEY_PATH:-}" ]]; then
    auth_flags+=(
      -authenticationKeyPath "$ASC_KEY_PATH"
      -authenticationKeyID "$APP_STORE_CONNECT_API_KEY_ID"
      -authenticationKeyIssuerID "$APP_STORE_CONNECT_ISSUER_ID"
    )
  fi

  xcodebuild archive \
    -project "$APPLE_DIR/Cirque.xcodeproj" \
    -scheme "$scheme" \
    -configuration Release \
    -destination "$dest" \
    -derivedDataPath "$BUILD_ROOT/DerivedData" \
    -archivePath "$archive_path" \
    -allowProvisioningUpdates \
    "${auth_flags[@]}" \
    DEVELOPMENT_TEAM="$TEAM_ID" \
    CURRENT_PROJECT_VERSION="$BUILD_NUMBER"

  local enc_flag
  enc_flag="$(/usr/bin/plutil -extract ITSAppUsesNonExemptEncryption raw -expect bool -o - "$plist_rel")"
  if [[ "$enc_flag" != "false" ]]; then
    echo "ERROR: ITSAppUsesNonExemptEncryption must be false in $plist_rel (got: $enc_flag)" >&2
    exit 1
  fi

  if [[ "$DO_UPLOAD" -eq 1 ]]; then
    /usr/bin/plutil -replace teamID -string "$TEAM_ID" "$EXPORT_OPTIONS"
    xcodebuild -exportArchive \
      -archivePath "$archive_path" \
      -exportOptionsPlist "$EXPORT_OPTIONS" \
      -exportPath "$export_path" \
      -allowProvisioningUpdates \
      "${auth_flags[@]}"
  fi
}

case "$PLATFORM" in
  ios|iOS)
    archive_and_export "iOS"
    ;;
  macos|macOS)
    archive_and_export "macOS"
    ;;
  both)
    archive_and_export "iOS"
    archive_and_export "macOS"
    ;;
  *)
    echo "Invalid --platform: $PLATFORM (expected ios, macos, or both)" >&2
    exit 2
    ;;
esac
