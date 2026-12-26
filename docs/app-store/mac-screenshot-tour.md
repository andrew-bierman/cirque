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
`screencapture -l` may need Screen Recording permission for the terminal running it.

```sh
APP=path/to/Debug/Cirque.app            # unsigned Debug build
M=$HOME/.cache/cirque/mac-tour/markers; rm -rf "$M"; mkdir -p "$M" raw
INTERVAL=30; SCREENS="forecast charts map compare accuracy"
before=$(pgrep -x Cirque | sort)
open -n "$APP" --args -ApplePersistenceIgnoreState YES \
  -CirqueScreenshotTour forecast,charts,map,compare,accuracy \
  -CirqueScreenshotWindowSize 1800x940 -CirqueScreenshotInterval $INTERVAL \
  -CirqueScreenshotMarkerDir "$M"
sleep 2
PID=$(comm -13 <(echo "$before") <(pgrep -x Cirque | sort) | tail -1)
[ -n "$PID" ] || { echo "Cirque did not start"; exit 1; }
trap 'kill -TERM "$PID" 2>/dev/null' EXIT
for s in $SCREENS; do
  waited=0
  until [ -f "$M/$s.ready" ]; do
    sleep 2; waited=$((waited+2))
    if [ $waited -gt $((60+INTERVAL)) ]; then
      echo "timeout waiting for $s.ready: unsigned Debug build? marker dir writable? see app stderr [cirque-tour]"; exit 1
    fi
  done
  wid=$(python3 -c "import Quartz;print(next(w['kCGWindowNumber'] for w in Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly,0) if w['kCGWindowOwnerPID']==$PID and w['kCGWindowLayer']==0))")
  screencapture -o -l "$wid" "raw/$s.png"
done
```
Only the new PID is terminated; any Cirque you already have open is left alone. The accuracy step is a sheet over the same window.

## Display
Check `system_profiler SPDisplaysDataType`. A 1x display gives 1 px per point, and `frame_asc_screenshots.py` resizes the raw capture into the 2880x1800 frame (about 1.3x for 1800x940). True 2x needs a Retina display.
