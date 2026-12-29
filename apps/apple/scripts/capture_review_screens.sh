#!/usr/bin/env bash
set -euo pipefail

# Cirque all-platform Apple review screenshot capture & HTML gallery generator.
# Keeps all DerivedData and temporary files on local SSD under
# apps/apple/.build/review-screens/ and outputs to ~/.cache/cirque-review-screens
# by default (never /tmp).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APPLE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
CALLER_DIR="$PWD"
cd "$APPLE_DIR"

BUNDLE_ID="com.biermancollective.cirque.app"
IOS_SCHEME="Cirque_iOS"
MAC_SCHEME="Cirque_macOS"
CONFIGURATION="${CONFIGURATION:-Debug}"

BUILD_ROOT="${BUILD_ROOT:-$APPLE_DIR/.build/review-screens}"
DERIVED_DATA="${DERIVED_DATA:-$BUILD_ROOT/DerivedData}"
OUT_DIR="${OUT_DIR:-$HOME/.cache/cirque-review-screens}"
PLATFORMS="${PLATFORMS:-iphone,ipad,macos}"
SETTLE_SECONDS="${SETTLE_SECONDS:-8}"
VENV_DIR="${VENV_DIR:-$BUILD_ROOT/venv}"
RENDER_TIMEOUT="${RENDER_TIMEOUT:-180}"
RENDER_POLL_SECONDS="${RENDER_POLL_SECONDS:-2}"
SKIP_BUILD=0

SCREENS=(
  "01-forecast:forecast"
  "02-charts:charts"
  "03-map:map"
  "04-compare:compare"
  "05-accuracy:accuracy"
  "06-alerts:alerts"
)

usage() {
  cat <<EOF
Usage: $0 [options]

Generates Cirque.xcodeproj via xcodegen, builds Cirque_iOS and/or Cirque_macOS
for local review, captures all 6 Cirque screens across the requested Apple
platforms, and writes a self-contained HTML comparison gallery at
<out-dir>/index.html.

Screens captured:
  01-forecast  -> -CirqueScreenshotScreen forecast
  02-charts    -> -CirqueScreenshotScreen charts
  03-map       -> -CirqueScreenshotScreen map
  04-compare   -> -CirqueScreenshotScreen compare
  05-accuracy  -> -CirqueScreenshotScreen accuracy
  06-alerts    -> -CirqueScreenshotScreen alerts

Mac store tour (macOS Debug build only, one launch, no clicking): see
docs/app-store/mac-screenshot-tour.md. Flags, all inert without the first:
  -CirqueScreenshotTour <forecast,charts,map,compare,accuracy|all>
  -CirqueScreenshotWindowSize WxH   -CirqueScreenshotInterval <s, 3..120, default 30>
  -CirqueScreenshotMarkerDir <dir>  (writes <screen>.ready; unsigned build only)
  -CirqueScreenshotMapSpan <deg>    -CirqueScreenshotMapCenter <lat,lon>

Options:
  --platforms <list>     Comma-separated platforms: iphone,ipad,macos
                         (default: iphone,ipad,macos)
  --out-dir <path>       Output directory for PNGs and index.html
                         (default: \$HOME/.cache/cirque-review-screens)
  --settle-seconds <n>   Seconds to wait after launch before capturing
                         (default: 8)
  --skip-build           Skip xcodegen and xcodebuild; reuse existing .app builds
  -h, --help             Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --platforms)
      PLATFORMS="${2:?Missing platforms list}"
      shift 2
      ;;
    --out-dir)
      OUT_DIR="${2:?Missing output directory}"
      shift 2
      ;;
    --settle-seconds)
      SETTLE_SECONDS="${2:?Missing settle seconds}"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=1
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

if ! [[ "$SETTLE_SECONDS" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
  echo "Error: --settle-seconds must be a non-negative number (got '$SETTLE_SECONDS')." >&2
  exit 2
fi

WANT_IPHONE=0
WANT_IPAD=0
WANT_MACOS=0

IFS=',' read -r -a RAW_PLATFORMS <<< "$PLATFORMS"
for raw_plat in "${RAW_PLATFORMS[@]}"; do
  plat="$(printf '%s' "$raw_plat" | tr '[:upper:]' '[:lower:]' | xargs)"
  [[ -z "$plat" ]] && continue
  case "$plat" in
    iphone)
      WANT_IPHONE=1
      ;;
    ipad)
      WANT_IPAD=1
      ;;
    macos)
      WANT_MACOS=1
      ;;
    *)
      echo "Error: unknown platform '$plat'. Valid values: iphone, ipad, macos." >&2
      exit 2
      ;;
  esac
done

if [[ "$WANT_IPHONE" -eq 0 && "$WANT_IPAD" -eq 0 && "$WANT_MACOS" -eq 0 ]]; then
  echo "Error: no valid platforms selected." >&2
  exit 2
fi

# A relative output directory belongs to the caller, not to apps/apple.
[[ "$OUT_DIR" == /* ]] || OUT_DIR="$CALLER_DIR/$OUT_DIR"
mkdir -p "$BUILD_ROOT/tmp" "$DERIVED_DATA" "$OUT_DIR"
export TMPDIR="$BUILD_ROOT/tmp"

ACTIVE_MAC_PID=""
cleanup() {
  if [[ -n "$ACTIVE_MAC_PID" ]] && kill -0 "$ACTIVE_MAC_PID" >/dev/null 2>&1; then
    kill "$ACTIVE_MAC_PID" >/dev/null 2>&1 || true
    wait "$ACTIVE_MAC_PID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

require_cmd() {
  local cmd="$1"
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: required tool '$cmd' not found in PATH." >&2
    exit 1
  fi
}

# Find a Python with Pillow (same approach as app_store_screenshots.sh).
ensure_pillow_python() {
  if python3 -c "import PIL" >/dev/null 2>&1; then
    echo "python3"
    return 0
  fi
  if [[ ! -x "$VENV_DIR/bin/python" ]]; then
    echo "Creating Python venv at $VENV_DIR..." >&2
    python3 -m venv "$VENV_DIR"
  fi
  if ! "$VENV_DIR/bin/python" -c "import PIL" >/dev/null 2>&1; then
    echo "Installing Pillow into $VENV_DIR..." >&2
    "$VENV_DIR/bin/pip" install --upgrade pip pillow >&2
  fi
  echo "$VENV_DIR/bin/python"
}

# capture_until_rendered SCREEN_ID PRESET OUT_PNG CMD...
# Runs CMD (which must write OUT_PNG) once for non-map slides. For the map
# slide it re-captures every RENDER_POLL_SECONDS until two consecutive
# captures are non-blank and nearly identical, or fails after RENDER_TIMEOUT.
capture_until_rendered() {
  local screen_id="$1" preset="$2" out_png="$3"
  shift 3
  "$@" || return 1
  if [[ "$screen_id" != "map" ]]; then
    return 0
  fi
  local prev="${out_png%.png}.prev.png" rc
  local deadline=$((SECONDS + RENDER_TIMEOUT))
  while true; do
    cp "$out_png" "$prev"
    sleep "$RENDER_POLL_SECONDS"
    "$@" || { rm -f "$prev"; return 1; }
    rc=0
    "$PILLOW_PY" "$SCRIPT_DIR/check_screenshot_quality.py" --slide "$screen_id" \
      --preset "$preset" --stable "$prev" "$out_png" || rc=$?
    rm -f "$prev"
    if [[ "$rc" -eq 0 ]]; then
      return 0
    fi
    if [[ "$rc" -ne 1 ]]; then
      echo "Error: quality checker failed (exit $rc, not a blank-map result) on slide '$screen_id' ($out_png); is Pillow available?" >&2
      return 1
    fi
    if (( SECONDS >= deadline )); then
      echo "Error: slide '$screen_id' still blank or changing after ${RENDER_TIMEOUT}s ($out_png)." >&2
      return 1
    fi
  done
}

# Fail non-zero if a captured map PNG has no map content.
assert_map_rendered() {
  local preset="$1" png="$2"
  [[ -f "$png" ]] || return 0
  "$PILLOW_PY" "$SCRIPT_DIR/check_screenshot_quality.py" --slide map --preset "$preset" "$png" || {
    echo "Error: blank map capture: $png" >&2
    exit 1
  }
}

select_simulator_udid() {
  local device_family="${1:-iphone}"
  xcrun simctl list devices available -j | python3 -c '
import json, re, sys

device_family = sys.argv[1].lower()
data = json.load(sys.stdin)
candidates = []

def runtime_version(runtime_id):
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

find_ios_sim_app() {
  local candidate="$DERIVED_DATA/Build/Products/${CONFIGURATION}-iphonesimulator/Cirque.app"
  if [[ -d "$candidate" ]]; then
    echo "$candidate"
    return 0
  fi
  find "$DERIVED_DATA/Build/Products" -maxdepth 3 -path "*-iphonesimulator/Cirque.app" -print -quit 2>/dev/null || true
}

find_macos_app() {
  local candidate="$DERIVED_DATA/Build/Products/${CONFIGURATION}/Cirque.app"
  if [[ -d "$candidate" ]]; then
    echo "$candidate"
    return 0
  fi
  find "$DERIVED_DATA/Build/Products" -maxdepth 3 -name "Cirque.app" ! -path "*-iphonesimulator*" -print -quit 2>/dev/null || true
}

capture_sim_platform() {
  local platform_key="$1"
  local device_family="$2"
  local app_path="$3"
  local platform_out="$OUT_DIR/$platform_key"
  local quality_preset="raw-ios"
  [[ "$platform_key" == "ipad" ]] && quality_preset="raw-ipad"
  mkdir -p "$platform_out"

  local selected=""
  if ! selected="$(select_simulator_udid "$device_family")"; then
    echo "Error: no available $device_family simulator found via xcrun simctl." >&2
    return 1
  fi

  local udid="${selected%%$'\t'*}"
  local sim_name="${selected#*$'\t'}"
  echo "Selected $platform_key simulator: $sim_name ($udid)"

  echo "Booting simulator $sim_name ($udid)..."
  xcrun simctl boot "$udid" >/dev/null 2>&1 || true
  xcrun simctl bootstatus "$udid" -b

  xcrun simctl status_bar "$udid" override \
    --time "9:41" \
    --dataNetwork wifi \
    --wifiMode active \
    --wifiBars 3 \
    --cellularMode active \
    --cellularBars 4 \
    --batteryState charged \
    --batteryLevel 100 >/dev/null 2>&1 || true

  echo "Installing $app_path on $udid..."
  xcrun simctl install "$udid" "$app_path"

  local entry file_stem screen_id out_png
  for entry in "${SCREENS[@]}"; do
    file_stem="${entry%%:*}"
    screen_id="${entry#*:}"
    out_png="$platform_out/${file_stem}.png"

    xcrun simctl terminate "$udid" "$BUNDLE_ID" >/dev/null 2>&1 || true
    xcrun simctl launch "$udid" "$BUNDLE_ID" -CirqueScreenshotScreen "$screen_id" >/dev/null
    sleep "$SETTLE_SECONDS"

    echo "Capturing $platform_key/$screen_id -> $out_png"
    capture_until_rendered "$screen_id" "$quality_preset" "$out_png" \
      xcrun simctl io "$udid" screenshot "$out_png" || exit 1
    if [[ "$screen_id" == "map" ]]; then assert_map_rendered "$quality_preset" "$out_png"; fi
  done

  xcrun simctl terminate "$udid" "$BUNDLE_ID" >/dev/null 2>&1 || true
}

resolve_quartz_python() {
  local py=""
  for py in python3 /usr/bin/python3; do
    if command -v "$py" >/dev/null 2>&1 && "$py" -c "import Quartz" >/dev/null 2>&1; then
      echo "$py"
      return 0
    fi
  done
  return 1
}

find_macos_window_id() {
  local py_bin="$1"
  local target_pid="$2"
  "$py_bin" -c '
import sys
import Quartz

target_pid = int(sys.argv[1])
opts = Quartz.kCGWindowListOptionOnScreenOnly | Quartz.kCGWindowListExcludeDesktopElements
windows = Quartz.CGWindowListCopyWindowInfo(opts, Quartz.kCGNullWindowID)
if windows is None:
    sys.exit(2)

matches = []
for win in windows:
    owner_pid = int(win.get("kCGWindowOwnerPID", 0) or 0)
    if owner_pid != target_pid:
        continue
    layer = int(win.get("kCGWindowLayer", 0) or 0)
    if layer != 0:
        continue
    bounds = win.get("kCGWindowBounds") or {}
    width = float(bounds.get("Width", 0) or 0)
    height = float(bounds.get("Height", 0) or 0)
    if width < 100 or height < 100:
        continue
    win_id = win.get("kCGWindowNumber")
    if win_id is not None:
        matches.append((width * height, int(win_id)))

if not matches:
    sys.exit(1)

matches.sort(reverse=True)
print(matches[0][1])
' "$target_pid"
}

terminate_macos_pid() {
  local pid="$1"
  if [[ -z "$pid" ]]; then
    return 0
  fi
  if kill -0 "$pid" >/dev/null 2>&1; then
    kill "$pid" >/dev/null 2>&1 || true
    local i=0
    while kill -0 "$pid" >/dev/null 2>&1 && [[ "$i" -lt 10 ]]; do
      sleep 0.2
      i=$((i + 1))
    done
    if kill -0 "$pid" >/dev/null 2>&1; then
      kill -9 "$pid" >/dev/null 2>&1 || true
    fi
  fi
  wait "$pid" >/dev/null 2>&1 || true
  ACTIVE_MAC_PID=""
}

MACOS_NOTE=""

mac_window_screenshot() {
  screencapture -x -o -l "$1" "$2" >/dev/null 2>&1
}

capture_macos_platform() {
  local mac_app_path="$1"
  local mac_bin="$mac_app_path/Contents/MacOS/Cirque"
  local platform_out="$OUT_DIR/macos"
  mkdir -p "$platform_out"

  if [[ ! -x "$mac_bin" ]]; then
    MACOS_NOTE="macOS binary not found at $mac_bin"
    echo "Warning: $MACOS_NOTE" >&2
    return 0
  fi

  local quartz_py=""
  if ! quartz_py="$(resolve_quartz_python)"; then
    MACOS_NOTE="Quartz Python module unavailable; skipped macOS window capture"
    echo "Warning: $MACOS_NOTE (requires PyObjC Quartz on macOS)." >&2
    return 0
  fi

  if ! command -v screencapture >/dev/null 2>&1; then
    MACOS_NOTE="screencapture command unavailable; skipped macOS capture"
    echo "Warning: $MACOS_NOTE" >&2
    return 0
  fi

  local entry file_stem screen_id out_png win_id rc
  for entry in "${SCREENS[@]}"; do
    file_stem="${entry%%:*}"
    screen_id="${entry#*:}"
    out_png="$platform_out/${file_stem}.png"

    "$mac_bin" -CirqueScreenshotScreen "$screen_id" >/dev/null 2>&1 &
    ACTIVE_MAC_PID=$!

    sleep "$SETTLE_SECONDS"

    win_id=""
    rc=0
    local attempt=0
    while [[ "$attempt" -lt 10 ]]; do
      if win_id="$(find_macos_window_id "$quartz_py" "$ACTIVE_MAC_PID" 2>/dev/null)"; then
        rc=0
        break
      else
        rc=$?
      fi
      if [[ "$rc" -eq 2 ]]; then
        break
      fi
      sleep 0.5
      attempt=$((attempt + 1))
    done

    if [[ "$rc" -eq 2 || -z "$win_id" ]]; then
      MACOS_NOTE="No macOS window available (headless session or WindowServer unavailable)"
      echo "Warning: $MACOS_NOTE; stopping macOS captures." >&2
      terminate_macos_pid "$ACTIVE_MAC_PID"
      return 0
    fi

    echo "Capturing macos/$screen_id (window $win_id) -> $out_png"
    if ! capture_until_rendered "$screen_id" raw-macos "$out_png" \
      mac_window_screenshot "$win_id" "$out_png"; then
      if [[ -f "$out_png" && "$screen_id" == "map" ]]; then
        # Render-wait timed out (blank/changing map): hard failure, not a skip.
        terminate_macos_pid "$ACTIVE_MAC_PID"
        echo "Error: macos map never rendered; aborting." >&2
        exit 1
      fi
      MACOS_NOTE="screencapture failed (check macOS Screen Recording permission or GUI session)"
      echo "Warning: $MACOS_NOTE; stopping macOS captures." >&2
      rm -f "$out_png"
      terminate_macos_pid "$ACTIVE_MAC_PID"
      return 0
    fi

    terminate_macos_pid "$ACTIVE_MAC_PID"
    if [[ "$screen_id" == "map" ]]; then assert_map_rendered raw-macos "$out_png"; fi
  done
}

# Validate required tooling up front.
require_cmd python3
PILLOW_PY="$(ensure_pillow_python)"
if [[ "$SKIP_BUILD" -eq 0 ]]; then
  require_cmd xcodegen
  require_cmd xcodebuild
fi
if [[ "$WANT_IPHONE" -eq 1 || "$WANT_IPAD" -eq 1 ]]; then
  require_cmd xcrun
fi

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "Generating Xcode project from $APPLE_DIR/project.yml..."
  xcodegen generate --spec "$APPLE_DIR/project.yml"

  if [[ "$WANT_IPHONE" -eq 1 || "$WANT_IPAD" -eq 1 ]]; then
    echo "Building $IOS_SCHEME ($CONFIGURATION) for generic/platform=iOS Simulator..."
    xcodebuild build \
      -project "$APPLE_DIR/Cirque.xcodeproj" \
      -scheme "$IOS_SCHEME" \
      -configuration "$CONFIGURATION" \
      -destination "generic/platform=iOS Simulator" \
      -derivedDataPath "$DERIVED_DATA" \
      CODE_SIGNING_ALLOWED=NO
  fi

  if [[ "$WANT_MACOS" -eq 1 ]]; then
    echo "Building $MAC_SCHEME ($CONFIGURATION) for platform=macOS..."
    xcodebuild build \
      -project "$APPLE_DIR/Cirque.xcodeproj" \
      -scheme "$MAC_SCHEME" \
      -configuration "$CONFIGURATION" \
      -destination "platform=macOS" \
      -derivedDataPath "$DERIVED_DATA" \
      CODE_SIGNING_ALLOWED=NO
  fi
fi

IOS_APP_PATH=""
MAC_APP_PATH=""

if [[ "$WANT_IPHONE" -eq 1 || "$WANT_IPAD" -eq 1 ]]; then
  IOS_APP_PATH="$(find_ios_sim_app)"
  if [[ -z "$IOS_APP_PATH" || ! -d "$IOS_APP_PATH" ]]; then
    echo "Error: iOS Simulator Cirque.app not found under $DERIVED_DATA/Build/Products" >&2
    exit 1
  fi
fi

if [[ "$WANT_MACOS" -eq 1 ]]; then
  MAC_APP_PATH="$(find_macos_app)"
  if [[ -z "$MAC_APP_PATH" || ! -d "$MAC_APP_PATH" ]]; then
    echo "Error: macOS Cirque.app not found under $DERIVED_DATA/Build/Products" >&2
    exit 1
  fi
fi

if [[ "$WANT_IPHONE" -eq 1 ]]; then
  capture_sim_platform "iphone" "iphone" "$IOS_APP_PATH"
fi

if [[ "$WANT_IPAD" -eq 1 ]]; then
  capture_sim_platform "ipad" "ipad" "$IOS_APP_PATH"
fi

if [[ "$WANT_MACOS" -eq 1 ]]; then
  capture_macos_platform "$MAC_APP_PATH"
fi

echo "Generating HTML review gallery at $OUT_DIR/index.html..."
python3 -c '
import datetime
import html
import os
import struct
import sys

out_dir = sys.argv[1]
want_iphone = sys.argv[2] == "1"
want_ipad = sys.argv[3] == "1"
want_macos = sys.argv[4] == "1"
macos_note = sys.argv[5]

screens = [
    ("01-forecast", "forecast", "Forecast", "Elevation-band snow forecast and powder breakdown"),
    ("02-charts", "charts", "Charts", "48-hour snowfall, freezing level, and ridgeline wind charts"),
    ("03-map", "map", "Map", "Interactive powder map with snow totals and 24h/48h/7d horizons"),
    ("04-compare", "compare", "Compare", "Side-by-side resort ranking and powder score comparison"),
    ("05-accuracy", "accuracy", "Accuracy", "Forecast verification against SNOTEL mountain telemetry"),
    ("06-alerts", "alerts", "Alerts", "Powder alert rules, thresholds, and recent triggers"),
]

platforms = [
    ("iphone", "iPhone", want_iphone),
    ("ipad", "iPad", want_ipad),
    ("macos", "macOS", want_macos),
]

def png_dimensions(path):
    try:
        with open(path, "rb") as fh:
            header = fh.read(24)
        if len(header) >= 24 and header[:8] == b"\x89PNG\r\n\x1a\n" and header[12:16] == b"IHDR":
            w, h = struct.unpack(">II", header[16:24])
            return (w, h)
    except OSError:
        return None
    return None

skipped_notices = []
for pkey, plabel, enabled in platforms:
    if not enabled:
        skipped_notices.append(plabel + " was skipped via --platforms.")
if want_macos and macos_note:
    skipped_notices.append("macOS: " + macos_note)

missing_counts = []
for pkey, plabel, enabled in platforms:
    if not enabled:
        continue
    found = 0
    for stem, _, _, _ in screens:
        if os.path.isfile(os.path.join(out_dir, pkey, stem + ".png")):
            found += 1
    if found == 0 and not (pkey == "macos" and macos_note):
        missing_counts.append(plabel + " has no captured screenshots.")

all_notices = skipped_notices + missing_counts
notice_html = ""
if all_notices:
    items = "".join("<li>" + html.escape(msg) + "</li>" for msg in all_notices)
    notice_html = "<section class=\"notice\" role=\"status\"><strong>Platform Notice</strong><ul>" + items + "</ul></section>"

sections_html = []
total_captured = 0
total_expected = sum(1 for _, _, en in platforms if en) * len(screens)

for stem, sid, title, desc in screens:
    cards = []
    for pkey, plabel, enabled in platforms:
        rel_path = pkey + "/" + stem + ".png"
        abs_path = os.path.join(out_dir, rel_path)
        dims = png_dimensions(abs_path) if os.path.isfile(abs_path) else None
        if dims is not None:
            total_captured += 1
            dim_text = str(dims[0]) + " × " + str(dims[1]) + " px"
            img_tag = (
                "<button type=\"button\" class=\"thumb-btn\" "
                "data-src=\"" + html.escape(rel_path) + "\" "
                "data-title=\"" + html.escape(title + " — " + plabel) + "\" "
                "data-dims=\"" + html.escape(dim_text) + "\">"
                "<img src=\"" + html.escape(rel_path) + "\" alt=\"" + html.escape(title + " on " + plabel) + "\" loading=\"lazy\">"
                "</button>"
            )
            badge = "<span class=\"dims\">" + html.escape(dim_text) + "</span>"
        else:
            if not enabled:
                reason = "Platform skipped"
            elif pkey == "macos" and macos_note:
                reason = macos_note
            else:
                reason = "Not captured"
            img_tag = "<div class=\"missing\"><span>" + html.escape(reason) + "</span></div>"
            badge = "<span class=\"dims dims-muted\">Missing</span>"

        card = (
            "<article class=\"card card-" + pkey + "\">"
            "<header class=\"card-head\">"
            "<span class=\"plat-name\">" + html.escape(plabel) + "</span>"
            + badge +
            "</header>"
            "<div class=\"frame\">" + img_tag + "</div>"
            "</article>"
        )
        cards.append(card)

    sec = (
        "<section class=\"screen-group\" id=\"" + html.escape(stem) + "\">"
        "<div class=\"screen-head\">"
        "<div>"
        "<span class=\"screen-id\">" + html.escape(stem) + " · <code>" + html.escape(sid) + "</code></span>"
        "<h2>" + html.escape(title) + "</h2>"
        "<p>" + html.escape(desc) + "</p>"
        "</div>"
        "</div>"
        "<div class=\"grid\">" + "".join(cards) + "</div>"
        "</section>"
    )
    sections_html.append(sec)

generated_at = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
summary_text = str(total_captured) + " / " + str(total_expected) + " screenshots captured · " + generated_at

page = """<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Cirque Apple Review Gallery</title>
  <style>
    :root {
      --bg: #0b1020;
      --surface: #131a2e;
      --surface-2: #1a233d;
      --border: rgba(148, 163, 184, 0.22);
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --notice-bg: rgba(245, 158, 11, 0.12);
      --notice-border: rgba(245, 158, 11, 0.45);
      --notice-text: #fde68a;
      --shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
    }
    html[data-theme="light"] {
      --bg: #f1f5f9;
      --surface: #ffffff;
      --surface-2: #f8fafc;
      --border: rgba(15, 23, 42, 0.12);
      --text: #0f172a;
      --muted: #475569;
      --accent: #0284c7;
      --notice-bg: rgba(245, 158, 11, 0.14);
      --notice-border: rgba(217, 119, 6, 0.45);
      --notice-text: #92400e;
      --shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 20;
      backdrop-filter: blur(14px);
      background: color-mix(in srgb, var(--bg) 85%, transparent);
      border-bottom: 1px solid var(--border);
    }
    .topbar-inner {
      max-width: 1480px;
      margin: 0 auto;
      padding: 14px 24px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .brand h1 {
      margin: 0;
      font-size: 1.15rem;
      letter-spacing: -0.01em;
    }
    .brand p {
      margin: 2px 0 0;
      font-size: 0.85rem;
      color: var(--muted);
    }
    .controls {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .nav-pills {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .nav-pills a {
      color: var(--muted);
      text-decoration: none;
      font-size: 0.82rem;
      padding: 5px 10px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
    }
    .nav-pills a:hover {
      color: var(--text);
      border-color: var(--accent);
    }
    .theme-btn {
      cursor: pointer;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      font-size: 0.84rem;
      font-weight: 600;
      padding: 6px 12px;
      border-radius: 8px;
    }
    .theme-btn:hover {
      border-color: var(--accent);
    }
    main {
      max-width: 1480px;
      margin: 0 auto;
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 28px;
    }
    .notice {
      background: var(--notice-bg);
      border: 1px solid var(--notice-border);
      color: var(--notice-text);
      border-radius: 12px;
      padding: 14px 18px;
      font-size: 0.92rem;
    }
    .notice ul {
      margin: 6px 0 0;
      padding-left: 20px;
    }
    .screen-group {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 20px;
      box-shadow: var(--shadow);
      scroll-margin-top: 84px;
    }
    .screen-head {
      margin-bottom: 16px;
    }
    .screen-id {
      font-size: 0.78rem;
      color: var(--accent);
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .screen-id code {
      text-transform: none;
      background: var(--surface-2);
      padding: 1px 6px;
      border-radius: 6px;
      border: 1px solid var(--border);
    }
    .screen-head h2 {
      margin: 4px 0 2px;
      font-size: 1.25rem;
    }
    .screen-head p {
      margin: 0;
      color: var(--muted);
      font-size: 0.9rem;
    }
    .grid {
      display: grid;
      grid-template-columns: minmax(220px, 0.85fr) minmax(260px, 1.05fr) minmax(320px, 1.45fr);
      gap: 16px;
      align-items: start;
    }
    @media (max-width: 980px) {
      .grid {
        grid-template-columns: 1fr;
      }
    }
    .card {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .card-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
      font-size: 0.85rem;
    }
    .plat-name {
      font-weight: 600;
    }
    .dims {
      font-size: 0.76rem;
      color: var(--muted);
      font-variant-numeric: tabular-nums;
    }
    .dims-muted {
      opacity: 0.75;
    }
    .frame {
      padding: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 220px;
    }
    .thumb-btn {
      border: 0;
      padding: 0;
      margin: 0;
      background: transparent;
      cursor: zoom-in;
      width: 100%;
      display: flex;
      justify-content: center;
    }
    .thumb-btn img {
      max-width: 100%;
      max-height: 520px;
      width: auto;
      height: auto;
      border-radius: 8px;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
      transition: transform 0.14s ease;
    }
    .thumb-btn:hover img {
      transform: scale(1.012);
    }
    .missing {
      width: 100%;
      min-height: 200px;
      border: 1px dashed var(--border);
      border-radius: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      text-align: center;
      padding: 16px;
      color: var(--muted);
      font-size: 0.86rem;
    }
    .lightbox {
      position: fixed;
      inset: 0;
      z-index: 100;
      background: rgba(2, 6, 23, 0.88);
      display: none;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px;
      gap: 12px;
    }
    .lightbox.open {
      display: flex;
    }
    .lightbox-bar {
      width: 100%;
      max-width: 1400px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      color: #f8fafc;
      gap: 12px;
    }
    .lightbox-meta {
      font-size: 0.95rem;
      font-weight: 600;
    }
    .lightbox-meta span {
      color: #94a3b8;
      font-weight: 400;
      margin-left: 10px;
      font-size: 0.85rem;
    }
    .lightbox-close {
      cursor: pointer;
      background: rgba(255, 255, 255, 0.12);
      border: 1px solid rgba(255, 255, 255, 0.25);
      color: #f8fafc;
      border-radius: 8px;
      padding: 6px 12px;
      font-size: 0.88rem;
      font-weight: 600;
    }
    .lightbox img {
      max-width: 94vw;
      max-height: calc(92vh - 64px);
      width: auto;
      height: auto;
      border-radius: 10px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <h1>Cirque Apple Review Gallery</h1>
        <p>__SUMMARY__</p>
      </div>
      <div class="controls">
        <nav class="nav-pills" aria-label="Screens">
          <a href="#01-forecast">Forecast</a>
          <a href="#02-charts">Charts</a>
          <a href="#03-map">Map</a>
          <a href="#04-compare">Compare</a>
          <a href="#05-accuracy">Accuracy</a>
          <a href="#06-alerts">Alerts</a>
        </nav>
        <button type="button" class="theme-btn" id="themeToggle" aria-label="Toggle color theme">Light Mode</button>
      </div>
    </div>
  </header>
  <main>
    __NOTICE__
    __SECTIONS__
  </main>
  <div class="lightbox" id="lightbox" role="dialog" aria-modal="true" aria-label="Screenshot preview">
    <div class="lightbox-bar">
      <div class="lightbox-meta" id="lightboxMeta"></div>
      <button type="button" class="lightbox-close" id="lightboxClose">Close (Esc)</button>
    </div>
    <img id="lightboxImg" src="" alt="">
  </div>
  <script>
    (function () {
      var root = document.documentElement;
      var toggle = document.getElementById("themeToggle");
      var saved = null;
      try { saved = localStorage.getItem("cirque-review-theme"); } catch (e) {}
      if (saved === "light" || saved === "dark") {
        root.setAttribute("data-theme", saved);
      }
      function syncLabel() {
        var current = root.getAttribute("data-theme") || "dark";
        toggle.textContent = current === "dark" ? "Light Mode" : "Dark Mode";
      }
      syncLabel();
      toggle.addEventListener("click", function () {
        var next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
        root.setAttribute("data-theme", next);
        try { localStorage.setItem("cirque-review-theme", next); } catch (e) {}
        syncLabel();
      });

      var lightbox = document.getElementById("lightbox");
      var lbImg = document.getElementById("lightboxImg");
      var lbMeta = document.getElementById("lightboxMeta");
      var lbClose = document.getElementById("lightboxClose");

      function closeLightbox() {
        lightbox.classList.remove("open");
        lbImg.removeAttribute("src");
      }

      document.addEventListener("click", function (ev) {
        var btn = ev.target.closest(".thumb-btn");
        if (btn) {
          var src = btn.getAttribute("data-src") || "";
          var title = btn.getAttribute("data-title") || "";
          var dims = btn.getAttribute("data-dims") || "";
          lbImg.src = src;
          lbImg.alt = title;
          lbMeta.textContent = "";
          lbMeta.appendChild(document.createTextNode(title));
          if (dims) {
            var span = document.createElement("span");
            span.textContent = dims;
            lbMeta.appendChild(span);
          }
          lightbox.classList.add("open");
        } else if (ev.target === lightbox || ev.target === lbClose) {
          closeLightbox();
        }
      });

      document.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape" && lightbox.classList.contains("open")) {
          closeLightbox();
        }
      });
    })();
  </script>
</body>
</html>
"""

page = (
    page.replace("__SUMMARY__", html.escape(summary_text))
        .replace("__NOTICE__", notice_html)
        .replace("__SECTIONS__", "\n".join(sections_html))
)

index_path = os.path.join(out_dir, "index.html")
with open(index_path, "w", encoding="utf-8") as fh:
    fh.write(page)
' "$OUT_DIR" "$WANT_IPHONE" "$WANT_IPAD" "$WANT_MACOS" "$MACOS_NOTE"

echo ""
echo "Done. Review gallery ready:"
echo "open \"$OUT_DIR/index.html\""
