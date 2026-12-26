# Mac store screenshot tour

Screenshot-only launch flags that size the window and step through the five Mac store screens in one launch. No Accessibility or AppleScript; an external `screencapture -l` takes the pictures when a marker file appears. Capture tooling only, not a product feature.

**Build requirements.** macOS **Debug** only (Release ignores every flag). Use an **unsigned** build (`CODE_SIGNING_ALLOWED=NO`, as `capture_review_screens.sh` does). A signed Debug build is sandboxed, cannot write markers outside its container, and logs `[cirque-tour] ERROR: marker directory ... is not writable` to stderr at start.

| Flag | Meaning | Default / clamp |
|---|---|---|
| `-CirqueScreenshotTour a,b,..` or `all` | Screens in the given order (`forecast,charts,map,compare,accuracy`). An unknown name rejects the tour. | Required; without it all other flags are ignored |
| `-CirqueScreenshotWindowSize WxH` | Content size in points | 800x600..3840x2400 |
| `-CirqueScreenshotInterval s` | Settle seconds per screen | 30; 3..120 |
| `-CirqueScreenshotMarkerDir dir` | Writes `<screen>.ready` after each settle | none |
| `-CirqueScreenshotMapSpan deg` | Map latitude span | 0.12 (Wasatch); 0.02..60 |
| `-CirqueScreenshotMapCenter lat,lon` | Map centre | 40.61,-111.58; latitude clamped so the region stays valid |

Also pass `-ApplePersistenceIgnoreState YES`. The tour runs once per process (a second window does not restart it). Problems are printed to stderr with the `[cirque-tour]` prefix.

## Runner
`screencapture -l` may need Screen Recording permission for the terminal running it. Window lookup uses `apps/apple/scripts/mac_window_id.py` (run with `uv`, since the system Python has no Quartz): it filters by owner PID and layer 0, picks the largest window, retries for 20 s, and exits non-zero with a message if no window appears. The loop below stops on any failure and never calls `screencapture -l ""`.

```sh
set -euo pipefail
APP=path/to/Debug/Cirque.app            # unsigned Debug build
S=apps/apple/scripts; M=$HOME/.cache/cirque/mac-tour/markers; LOG=$HOME/.cache/cirque/mac-tour/app.log
mkdir -p raw "$(dirname "$LOG")"; rm -rf "$M"; mkdir -p "$M"
INTERVAL=30; SIZE=1440x900             # content size; see Calibration
winid() { uv run --with pyobjc-framework-Quartz python -I "$S/mac_window_id.py" "$PID" "$@"; }

before=$(pgrep -x Cirque | sort || true)
open -n --stdout "$LOG" --stderr "$LOG" "$APP" --args -ApplePersistenceIgnoreState YES \
  -CirqueScreenshotTour forecast,charts,map,compare,accuracy \
  -CirqueScreenshotWindowSize "$SIZE" -CirqueScreenshotInterval $INTERVAL \
  -CirqueScreenshotMarkerDir "$M"
sleep 2
PID=$(comm -13 <(echo "$before") <(pgrep -x Cirque | sort) | tail -1)
[ -n "$PID" ] || { echo "Cirque did not start"; cat "$LOG"; exit 1; }
trap 'kill -TERM "$PID" 2>/dev/null || true' EXIT
for s in forecast charts map compare accuracy; do
  waited=0
  until [ -f "$M/$s.ready" ]; do
    sleep 2; waited=$((waited+2))
    if [ $waited -gt $((60+INTERVAL)) ]; then
      echo "timeout waiting for $s.ready (unsigned Debug build? marker dir writable?). App log:"; cat "$LOG"; exit 1
    fi
  done
  wid=$(winid) || { echo "no window for pid $PID"; exit 1; }
  screencapture -o -l "$wid" "raw/$s.png"
done
```
Only the new PID is terminated; any Cirque you already have open is left alone. The accuracy step is a sheet over the same window. The `[cirque-tour]` diagnostics land in `$LOG`.

## Calibration (exact 1440x900 captures)
The flag sets the **content** size. The captured window is content plus the title/toolbar height `t`, so a 1440x900 request captures about 1440x(900+t). Calibrate once:
1. Launch the tour as above with `-CirqueScreenshotWindowSize 1440x900`, then run `winid --size` (prints `id width height` in points) and note `t = height - 900`.
2. Relaunch with `-CirqueScreenshotWindowSize 1440x$((900 - t))`.
3. Check a capture: `sips -g pixelWidth -g pixelHeight raw/forecast.png` should say 1440 and 900.

On a 1x display pixels equal points. On a 2x (Retina) display the PNG is 2x the points (2880x1800 for the same window), which is what the store wants natively. I kept the flag as content size rather than setting the window frame through AppKit: it needs no extra app code, and the calibration is a one-time measurement.

## Display
Check `system_profiler SPDisplaysDataType`. A 1x display gives 1 px per point, and `frame_asc_screenshots.py` resizes the raw capture into the 2880x1800 frame (about 1.5x for 1440x900; a larger window such as 1800x940 lowers that to about 1.3x if the screen fits it). True 2x needs a Retina display.
