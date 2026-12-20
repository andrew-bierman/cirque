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
SETTLE_SECONDS="${SETTLE_SECONDS:-10}"

usage() {
  cat <<EOF
Usage: $0 [options]

Generates Cirque.xcodeproj via xcodegen, builds Cirque_iOS for iOS Simulator,
boots the newest available simulator for each requested iOS/iPadOS target
(e.g., iPhone 17/16 Pro Max for iphone-6-9, iPad Pro/Air 13-inch for ipad-13),
installs and launches Cirque, captures raw PNGs, and frames them via
frame_asc_screenshots.py.

Options:
  --udid <id>            Target a specific simulator UDID
  --targets <list>       Target key(s) from screenshots.json (default: iphone-6-9; or 'all')
  --configuration <cfg>  Xcode build configuration (default: Debug)
  --settle-seconds <n>   Wait seconds after launching before capture (default: 10)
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

mkdir -p "$BUILD_ROOT/tmp" "$BUILD_ROOT/pip-cache" "$DERIVED_DATA" "$RAW_DIR" "$FRAMED_DIR"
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

# Poll-capture a map slide until two consecutive captures are non-blank and
# nearly identical (map tiles loaded, no animation). Non-map slides keep the
# fixed settle. Usage: capture_when_rendered UDID SLIDE_ID OUT_PNG PY_BIN
RENDER_TIMEOUT="${RENDER_TIMEOUT:-45}"
RENDER_POLL_SECONDS="${RENDER_POLL_SECONDS:-2}"
capture_when_rendered() {
  local udid="$1" slide_id="$2" out_png="$3" py_bin="$4"
  local prev="${out_png%.png}.prev.png" rc
  local deadline=$((SECONDS + RENDER_TIMEOUT))
  xcrun simctl io "$udid" screenshot "$out_png" || return 1
  if [[ "$slide_id" != "map" ]]; then
    return 0
  fi
  while true; do
    cp "$out_png" "$prev"
    sleep "$RENDER_POLL_SECONDS"
    xcrun simctl io "$udid" screenshot "$out_png" || { rm -f "$prev"; return 1; }
    rc=0
    "$py_bin" "$SCRIPT_DIR/check_screenshot_quality.py" --slide "$slide_id" \
      --preset raw-ios --stable "$prev" "$out_png" || rc=$?
    rm -f "$prev"
    if [[ "$rc" -eq 0 ]]; then
      return 0
    fi
    if [[ "$rc" -ne 1 ]]; then
      echo "Error: quality checker failed (exit $rc, not a blank-map result) on slide '$slide_id' ($out_png); is Pillow available?" >&2
      return 1
    fi
    if (( SECONDS >= deadline )); then
      echo "Error: slide '$slide_id' still blank or changing after ${RENDER_TIMEOUT}s ($out_png)." >&2
      return 1
    fi
  done
}

resolve_sim_targets() {
  python3 -c '
import json, sys

spec = json.load(open(sys.argv[1], encoding="utf-8"))
targets_arg = sys.argv[2].strip()
targets = spec.get("targets", {})

if targets_arg.lower() == "all":
    selected = list(targets.keys())
else:
    selected = [t.strip() for t in targets_arg.split(",") if t.strip()]
    unknown = [t for t in selected if t not in targets]
    if unknown:
        print(f"Unknown target(s): {unknown}", file=sys.stderr)
        sys.exit(2)

for key in selected:
    family = str(targets[key].get("device_family", "")).lower()
    if family in ("iphone", "ipad"):
        print(f"{key}\t{family}")
' "$SPEC_PATH" "$TARGETS"
}

select_simulator_udid() {
  local device_family="${1:-iphone}"
  xcrun simctl list devices available -j | python3 -c '
import json, re, sys

device_family = sys.argv[1].lower()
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
        if device_family == "ipad":
            if "iPad" not in name:
                continue
            if "iPad Pro 13-inch" in name:
                tier = 4
            elif "iPad Air 13-inch" in name:
                tier = 3
            elif "13-inch" in name or "12.9-inch" in name:
                tier = 2
            else:
                tier = 1
        else:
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
' "$device_family"
}

if [[ "$SKIP_CAPTURE" -eq 0 ]]; then
  for cmd in xcodegen xcodebuild xcrun; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      echo "Error: required macOS tool '$cmd' not found in PATH." >&2
      exit 1
    fi
  done

  SIM_TARGET_ROWS="$(resolve_sim_targets)"
  if [[ -n "$UDID" ]]; then
    SIM_TARGET_COUNT="$(printf '%s\n' "$SIM_TARGET_ROWS" | grep -c . || true)"
    if [[ "$SIM_TARGET_COUNT" -ne 1 ]]; then
      echo "Error: --udid requires exactly one iPhone/iPad target in --targets (got $SIM_TARGET_COUNT)." >&2
      exit 2
    fi
    BUILD_DEST="id=$UDID"
  else
    BUILD_DEST="generic/platform=iOS Simulator"
  fi

  if [[ "$SKIP_BUILD" -eq 0 && -n "$SIM_TARGET_ROWS" ]]; then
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

  if [[ -n "$SIM_TARGET_ROWS" ]]; then
    APP_PATH="$DERIVED_DATA/Build/Products/${CONFIGURATION}-iphonesimulator/Cirque.app"
    if [[ ! -d "$APP_PATH" ]]; then
      APP_PATH="$(find "$DERIVED_DATA/Build/Products" -maxdepth 3 -name "Cirque.app" -print -quit || true)"
    fi
    if [[ -z "$APP_PATH" || ! -d "$APP_PATH" ]]; then
      echo "Error: built Cirque.app not found under $DERIVED_DATA/Build/Products" >&2
      exit 1
    fi

    SLIDE_ROWS="$(python3 -c '
import json, sys
spec = json.load(open(sys.argv[1], encoding="utf-8"))
for s in spec["slides"]:
    print("\t".join((s["id"], s["filename"], s["title"])))
' "$SPEC_PATH")"

    while IFS=$'\t' read -r target_key device_family; do
      [[ -z "$target_key" ]] && continue
      mkdir -p "$RAW_DIR/$target_key"

      if [[ -z "$UDID" ]]; then
        if ! selected="$(select_simulator_udid "$device_family")"; then
          echo "Error: no available $device_family simulator found via xcrun simctl." >&2
          exit 1
        fi
        TARGET_UDID="${selected%%$'\t'*}"
        SIM_NAME="${selected#*$'\t'}"
        echo "Selected $target_key simulator: $SIM_NAME ($TARGET_UDID)"
      else
        TARGET_UDID="$UDID"
        SIM_NAME="UDID $UDID"
        echo "Using specified simulator for $target_key: $TARGET_UDID"
      fi

      echo "Booting simulator $SIM_NAME ($TARGET_UDID)..."
      xcrun simctl boot "$TARGET_UDID" >/dev/null 2>&1 || true
      xcrun simctl bootstatus "$TARGET_UDID" -b

      xcrun simctl status_bar "$TARGET_UDID" override \
        --time "9:41" \
        --dataNetwork wifi \
        --wifiMode active \
        --wifiBars 3 \
        --cellularMode active \
        --cellularBars 4 \
        --batteryState charged \
        --batteryLevel 100 >/dev/null 2>&1 || true

      echo "Installing $APP_PATH on $TARGET_UDID..."
      xcrun simctl install "$TARGET_UDID" "$APP_PATH"

      PILLOW_PY="$(ensure_pillow_python)"
      FIRST_CAPTURE=1
      while IFS=$'\t' read -r slide_id filename title; do
        [[ -z "$slide_id" ]] && continue
        raw_out="$RAW_DIR/$target_key/$filename"

        if [[ "$FIRST_CAPTURE" -eq 1 || "$INTERACTIVE" -eq 0 ]]; then
          xcrun simctl terminate "$TARGET_UDID" "$BUNDLE_ID" >/dev/null 2>&1 || true
          xcrun simctl launch "$TARGET_UDID" "$BUNDLE_ID" -CirqueScreenshotScreen "$slide_id" >/dev/null
          sleep "$SETTLE_SECONDS"
          FIRST_CAPTURE=0
        fi

        if [[ "$INTERACTIVE" -eq 1 ]]; then
          echo ""
          echo "Navigate Simulator ($SIM_NAME) to [$slide_id] ($title), then press Enter to capture $filename..."
          read -r _ </dev/tty
        fi

        echo "Capturing $target_key/$slide_id -> $raw_out"
        capture_when_rendered "$TARGET_UDID" "$slide_id" "$raw_out" "$PILLOW_PY"
      done <<< "$SLIDE_ROWS"
    done <<< "$SIM_TARGET_ROWS"
  fi
fi

PY_BIN="$(ensure_pillow_python)"
# Fail before framing if any raw map capture is blank.
while IFS= read -r raw_map; do
  [[ -z "$raw_map" ]] && continue
  raw_preset="raw-ios"
  [[ "$raw_map" == */macos/* ]] && raw_preset="raw-macos"
  "$PY_BIN" "$SCRIPT_DIR/check_screenshot_quality.py" --slide map --preset "$raw_preset" "$raw_map" || {
    echo "Error: blank map in $raw_map; refusing to frame screenshots." >&2
    exit 1
  }
done < <(find "$RAW_DIR" -name '*map*.png' -not -name '*.prev.png' 2>/dev/null | sort)

echo "Framing screenshots with $PY_BIN..."
"$PY_BIN" "$SCRIPT_DIR/frame_asc_screenshots.py" \
  --spec "$SPEC_PATH" \
  --input-dir "$RAW_DIR" \
  --output-dir "$FRAMED_DIR" \
  --targets "$TARGETS"

echo "Done. Framed App Store Connect screenshots are in: $FRAMED_DIR"
