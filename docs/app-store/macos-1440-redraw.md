# Redraw the framed set

The 1440x900 Mac store pictures in `docs/app-store/screenshots/macos-1440/` are two folders: `plain/` (window captures from the screenshot tour) and `framed/` (the same captures on the alpine backdrop with a headline and subtitle). The framed set can be redrawn with other headlines **without launching the app**: the plain captures are the source and the drawing is deterministic.

## One command
From the repo root (needs `uv`; Pillow is fetched on the fly):

```sh
uv run --with pillow python apps/apple/scripts/frame_asc_screenshots.py --canvas-size 1440x900 \
  --targets macos --slides forecast,charts,map,compare --flat \
  --input docs/app-store/screenshots/macos-1440/plain \
  --output docs/app-store/screenshots/macos-1440/framed \
  [--headlines path/to/screenshots.json]
```

- `--headlines` (alias of `--spec`) defaults to `apps/apple/scripts/screenshots.json`. It takes any file with the same shape: slide `title` / `subtitle`, and optional per-target overrides `target_overrides.<target>.<slide id>.{headline,subtitle}` (the Mac map caption lives there).
- `--targets macos --slides ... --flat` keeps the output in the committed layout (`framed/01-forecast.png`, no `macos/` subfolder; the numbered plain names are matched by slide id). The plain set has no dashboard or accuracy capture, so those slides are not listed.
- The capture is never enlarged: the window is shrunk to fit the canvas.
- `docs/app-store/screenshots/macos-1440/headlines-snapshot.json` is the headlines file the committed framed pictures were drawn with, and the byte-identical test uses it, so the test stays valid when `screenshots.json` changes. Copy/replace the snapshot only when you deliberately redraw: pass the new `screenshots.json` as `--headlines`, then `cp apps/apple/scripts/screenshots.json docs/app-store/screenshots/macos-1440/headlines-snapshot.json` and commit the snapshot and the framed files together.
- Output is **byte-identical** across runs on the same machine type (same Pillow and macOS system font). `test_redraw_mac_1440.py` redraws from the committed plain captures with the snapshot and compares bytes with the committed framed files (it skips, loudly, without the macOS system font). A second test redraws with the live `screenshots.json` and checks size, window pixels and the map quality check. The numbered-name matching only applies with `--flat`. These tests are local-only: CI does not run `apps/apple/scripts/test_*.py`.

Then check the result: `uv run --with pillow python apps/apple/scripts/check_screenshot_quality.py --slide map docs/app-store/screenshots/macos-1440/framed/03-map.png` (a 1440x900 file now selects the `framed-macos` region automatically), and look at the pictures.

## After #508 merges
The committed framed pictures still carry the headlines from `screenshots.json` as it was when they were drawn. Once #508 (new Mac map subtitle, shorter compare subtitle) is merged, run the command above with the merged `screenshots.json` (no `--headlines` needed), then update the snapshot as described above and commit it with the four framed files. Tested against #508's file: the map picture is unchanged except for its subtitle, and the compare picture changes its subtitle; forecast and charts come out byte-identical.

## Map caption (ready to apply)
The Mac map shows Alta, Snowbird and Brighton at street level, so the world-wide caption was wrong. Headline stays **Interactive Powder Map**; subtitle:

> See snow totals and powder scores for Alta, Snowbird, Brighton and nearby Wasatch resorts.

In `screenshots.json` (this is what #508 applies):

```json
"target_overrides": { "macos": { "map": { "subtitle": "See snow totals and powder scores for Alta, Snowbird, Brighton and nearby Wasatch resorts." } } }
```

At 1440x900 the 90-character subtitle fits on **one line** (about 906 of the 1152 px text width), so no wrapping; the repo has no subtitle length limit beyond fitting the frame.
