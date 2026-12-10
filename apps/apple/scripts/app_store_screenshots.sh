#!/usr/bin/env bash
set -euo pipefail

# Cirque App Store Connect screenshot capture & framing pipeline.
# Keeps all DerivedData, temporary files, and Python virtualenvs on SSD under
# apps/apple/.build/screenshots/ (never /tmp).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APPLE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$APPLE_DIR"

SPEC_PATH="${SPEC_PATH:-$SCRIPT_DIR/screenshots.json}"
BUILD_ROOT="${BUILD_ROOT:-$APPLE_DIR/.build/screenshots}"
DERIVED_DATA="${DERIVED_DATA:-$BUILD_ROOT/DerivedData}"
VENV_DIR="${VENV_DIR:-$BUILD_ROOT/venv}"
RAW_DIR="${RAW_DIR:-$APPLE_DIR/artifacts/app-store/raw}"
FRAMED_DIR="${FRAMED_DIR:-$APPLE_DIR/artifacts/app-store/framed}"

BUNDLE_ID="com.biermancollective.cirque.app"
SCHEME="Cirque_iOS"
CONFIGURATION="${CONFIGURATION:-Debug}"
TARGETS="${TARGETS:-iphone-6-9}"
UDID="${UDID:-}"
BUILD_DEST=""
SKIP_BUILD=0
SKIP_CAPTURE=0
INTERACTIVE=0
SETTLE_SECONDS="${SETTLE_SECONDS:-4}"

usage() {
  cat <<EOF
Usage: $0 [options]

Generates Cirque.xcodeproj via xcodegen, builds Cirque_iOS for iOS Simulator,
boots the newest available Pro Max iPhone simulator (iPhone 17 Pro Max ->
iPhone 16 Pro Max -> any Pro Max -> any iPhone), installs and launches Cirque,
captures raw PNGs, and frames them via frame_asc_screenshots.py.

Options:
  --udid <id>            Target a specific simulator UDID
  --targets <list>       Target key(s) from screenshots.json (default: iphone-6-9; or 'all')
  --configuration <cfg>  Xcode build configuration (default: Debug)
  --settle-seconds <n>   Wait seconds after launching before capture (default: 4)
  --interactive          Pause before each slide so you can navigate manually in Simulator
  --skip-build           Skip xcodegen + xcodebuild (reuse existing .app or --skip-capture)
  --skip-capture         Skip simulator boot/install/capture and only run framing
  -h, --help             Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --udid)
      UDID="${2:?Missing simulator UDID}"
      shift 2
      ;;
    --targets)
      TARGETS="${2:?Missing targets}"
      shift 2
      ;;
    --configuration)
      CONFIGURATION="${2:?Missing configuration}"
      shift 2
      ;;
    --settle-seconds)
      SETTLE_SECONDS="${2:?Missing seconds}"
      shift 2
      ;;
    --interactive)
      INTERACTIVE=1
      shift
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --skip-capture)
      SKIP_CAPTURE=1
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

mkdir -p "$BUILD_ROOT/tmp" "$BUILD_ROOT/pip-cache" "$DERIVED_DATA" "$RAW_DIR/iphone-6-9" "$FRAMED_DIR"
export TMPDIR="$BUILD_ROOT/tmp"
export PIP_CACHE_DIR="$BUILD_ROOT/pip-cache"

ensure_pillow_python() {
  if python3 -c "import PIL" >/dev/null 2>&1; then
    echo "python3"
    return 0
  fi

  if [[ ! -x "$VENV_DIR/bin/python" ]]; then
    echo "Creating SSD-backed Python venv at $VENV_DIR..." >&2
    python3 -m venv "$VENV_DIR"
  fi

  if ! "$VENV_DIR/bin/python" -c "import PIL" >/dev/null 2>&1; then
    echo "Installing Pillow into $VENV_DIR..." >&2
    "$VENV_DIR/bin/pip" install --upgrade pip pillow >&2
  fi

  echo "$VENV_DIR/bin/python"
}

select_simulator_udid() {
  xcrun simctl list devices available -j | python3 -c '
import json, re, sys

data = json.load(sys.stdin)
candidates = []

def runtime_version(runtime_id: str) -> tuple[int, ...]:
    match = re.search(r"iOS[- ](\d+)(?:[-.](\d+))?(?:[-.](\d+))?", runtime_id)
    if not match:
        return (0, 0, 0)
    return tuple(int(g or 0) for g in match.groups())

for runtime_id, devices in data.get("devices", {}).items():
    if "iOS" not in runtime_id:
        continue
    ver = runtime_version(runtime_id)
    for dev in devices:
        if not dev.get("isAvailable", False):
            continue
        name = dev.get("name", "")
        if "iPhone" not in name:
            continue
        if "iPhone 17 Pro Max" in name:
            tier = 4
        elif "iPhone 16 Pro Max" in name:
            tier = 3
        elif "Pro Max" in name:
            tier = 2
        else:
            tier = 1
        booted = 1 if dev.get("state") == "Booted" else 0
        candidates.append((tier, ver, booted, name, dev["udid"]))

if not candidates:
    sys.exit(1)

candidates.sort(key=lambda item: (item[0], item[1], item[2], item[3]), reverse=True)
best = candidates[0]
print(f"{best[4]}\t{best[3]}")
'
}

if [[ "$SKIP_CAPTURE" -eq 0 ]]; then
  for cmd in xcodegen xcodebuild xcrun; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      echo "Error: required macOS tool '$cmd' not found in PATH." >&2
      exit 1
    fi
  done

  if [[ -z "$UDID" ]]; then
    if ! selected="$(select_simulator_udid)"; then
      echo "Error: no available iPhone simulator found via xcrun simctl." >&2
      exit 1
    fi
    UDID="${selected%%$'\t'*}"
    SIM_NAME="${selected#*$'\t'}"
    BUILD_DEST="generic/platform=iOS Simulator"
    echo "Selected simulator: $SIM_NAME ($UDID)"
  else
    SIM_NAME="UDID $UDID"
    BUILD_DEST="id=$UDID"
    echo "Using specified simulator: $UDID"
  fi

  if [[ "$SKIP_BUILD" -eq 0 ]]; then
    echo "Generating Xcode project from $APPLE_DIR/project.yml..."
    xcodegen generate --spec "$APPLE_DIR/project.yml"

    echo "Building $SCHEME ($CONFIGURATION) for $BUILD_DEST..."
    xcodebuild build \
      -project "$APPLE_DIR/Cirque.xcodeproj" \
      -scheme "$SCHEME" \
      -configuration "$CONFIGURATION" \
      -destination "$BUILD_DEST" \
      -derivedDataPath "$DERIVED_DATA" \
      CODE_SIGNING_ALLOWED=NO
  fi

  APP_PATH="$DERIVED_DATA/Build/Products/${CONFIGURATION}-iphonesimulator/Cirque.app"
  if [[ ! -d "$APP_PATH" ]]; then
    APP_PATH="$(find "$DERIVED_DATA/Build/Products" -maxdepth 3 -name "Cirque.app" -print -quit || true)"
  fi
  if [[ -z "$APP_PATH" || ! -d "$APP_PATH" ]]; then
    echo "Error: built Cirque.app not found under $DERIVED_DATA/Build/Products" >&2
    exit 1
  fi

  echo "Booting simulator $SIM_NAME ($UDID)..."
  xcrun simctl boot "$UDID" >/dev/null 2>&1 || true
  xcrun simctl bootstatus "$UDID" -b

  xcrun simctl status_bar "$UDID" override \
    --time "9:41" \
    --dataNetwork wifi \
    --wifiMode active \
    --wifiBars 3 \
    --cellularMode active \
    --cellularBars 4 \
    --batteryState charged \
    --batteryLevel 100 >/dev/null 2>&1 || true

  echo "Installing $APP_PATH..."
  xcrun simctl install "$UDID" "$APP_PATH"

  SLIDE_ROWS="$(python3 -c '
import json, sys
spec = json.load(open(sys.argv[1], encoding="utf-8"))
for s in spec["slides"]:
    print(f"{s[\"id\"]}\t{s[\"filename\"]}\t{s[\"title\"]}")
' "$SPEC_PATH")"

  FIRST_CAPTURE=1
  while IFS=$'\t' read -r slide_id filename title; do
    [[ -z "$slide_id" ]] && continue
    raw_out="$RAW_DIR/iphone-6-9/$filename"

    if [[ "$FIRST_CAPTURE" -eq 1 || "$INTERACTIVE" -eq 0 ]]; then
      xcrun simctl terminate "$UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true
      xcrun simctl launch "$UDID" "$BUNDLE_ID" -CirqueScreenshotScreen "$slide_id" >/dev/null
      sleep "$SETTLE_SECONDS"
      FIRST_CAPTURE=0
    fi

    if [[ "$INTERACTIVE" -eq 1 ]]; then
      echo ""
      echo "Navigate Simulator to [$slide_id] ($title), then press Enter to capture $filename..."
      read -r _ </dev/tty
    fi

    echo "Capturing $slide_id -> $raw_out"
    xcrun simctl io "$UDID" screenshot "$raw_out"
  done <<< "$SLIDE_ROWS"
fi

PY_BIN="$(ensure_pillow_python)"
echo "Framing screenshots with $PY_BIN..."
"$PY_BIN" "$SCRIPT_DIR/frame_asc_screenshots.py" \
  --spec "$SPEC_PATH" \
  --input-dir "$RAW_DIR" \
  --output-dir "$FRAMED_DIR" \
  --targets "$TARGETS"

echo "Done. Framed App Store Connect screenshots are in: $FRAMED_DIR"
