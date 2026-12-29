# What's New — Mac App Store update (version-agnostic draft)

Replaces live macOS 1.0.2 (source `a415d24`). Draft only; nothing here has been submitted. Compared `a415d24..origin/main` (581 commits) for `apps/apple/Sources`, `project.yml`, `packages/*`, `apps/api`.

## Short (324 chars)

```text
Hourly charts now show the correct hours. If one data request fails, the rest of your forecast data stays on screen instead of the whole app dropping to offline. The map plots only resorts that have snow data, says when totals are unavailable, keeps the selected pin's name visible, and its region follows your pan and zoom.
```

## Full (855 chars, ASC limit 4000)

```text
Fixes and improvements

• Hourly charts and the hourly strip now show the correct hours for each forecast point.
• If one data request fails, the data that did load stays live. The app no longer drops everything to offline mode.
• Map: only resorts with snow data are plotted, and a "Snow totals unavailable" note appears when there are none. The selected pin's name is no longer hidden, the region label follows as you pan and zoom, and pins shrink when you zoom out.
• Resort pages for Alta, Snowbird, Brighton, Solitude and Palisades Tahoe show ski-access road status for Little Cottonwood, Big Cottonwood and Donner Pass, with a link to the official agency feed.
• Search shows matching mountains from the built-in catalog right away instead of waiting for the network.
• Powder Alerts use standard Mac list styling, with a delete button on each rule.
```

Notes: the **short variant (324 chars) is exactly** the `WHATS_NEW` constant in `apps/apple/scripts/asc_submit.py` (shared by iOS and macOS, so it only claims shared fixes). The full variant is not wired into the script. Deliberately omitted: Live Activities, Watch/TV, pull-to-refresh, widgets, radar, push notifications, model version numbers, accuracy numbers.

## Claim evidence (paths under `apps/apple/Sources/`)

| Claim | Evidence | Mac-verified (code, not run) |
|---|---|---|
| Hourly charts use the real hours | `CirqueCore/Models.swift:224-245` (`parsedDate` parses seconds before minute-only); used at `CirqueUI/ResortDetailView.swift:935,938,1201,1212,1468`; commit `4493f79` | Yes, shared code, no `#if` |
| One failed request no longer drops all live data to offline | `CirqueCore/ResortStore.swift:452-469,608` (task groups, per-fetch outcome); commits `2549b7b`, `3555233` | Yes, shared store |
| Map plots only resorts with snow data | `CirqueUI/ResortMapView.swift:74-83` + `CirqueCore/MapPinSelection.swift` | Yes, no macOS guard on this logic |
| "Snow totals unavailable" | `ResortMapView.swift:211-212`, `MapPinSelection.swift:38` | Yes |
| Selected pin label visible | `ResortMapView.swift:247-270`; commit `67a47c2` | Yes |
| Region label follows pan/zoom | `ResortMapView.swift:125` (`MapRegionPreset.resolve`), `CirqueCore/MapRegionPreset.swift`; commit `b915caf` | Yes |
| Pins compact when zoomed out | `ResortMapView.swift:249`, `MapPinSelection.swift:32` | Yes |
| Ski-access road status (5 resorts) | `CirqueUI/ResortDetailView.swift:75-76`, `CirqueUI/TravelCorridorCard.swift:5-36`, `CirqueCore/TravelCorridor.swift:309-317` (alta, snowbird, brighton, solitude, palisades-tahoe). Not in 1.0.2 (`be983c0`). Card appears only when the API returns a corridor | Yes, no `#if`; data availability depends on live UDOT/Caltrans feeds |
| Search shows catalog matches immediately | `CirqueCore/ResortStore.swift:774-787`; commits `184c655`, `d9e6332` | Yes |
| Alerts: standard list styling and delete button | `CirqueUI/AlertsView.swift:14-18,120-125` (`#if os(macOS)` delete button) | Yes, Mac-specific |
| Powder Alerts are in-app flags only | `AlertsView.swift:142-153` asks for permission, but no `UNNotificationRequest` exists anywhere in `Sources/`; `CHANGELOG.md:11` says "in-app flags only" | n/a, so NOT claimed as notifications |
| Cirque model update | Server side; app only shows a provenance footer `ResortDetailView.swift:1458`; Accuracy screen hardcodes "Cirque-3.0" (`AccuracyView.swift:160-186`) | Not claimed |
| Snow widget on Mac | `project.yml` embeds `CirqueWidgets_macOS`; `CirqueWidgets/SnowWidget.swift:244-252` (Mac: small, medium); configurable resort via `SnowWidgetIntent.swift`. Widgets already shipped in 1.0.2; the configurable widget is newer | Code only; widget never run, not claimed |
| Live Activities, Lock Screen widgets, Watch, TV, pull-to-refresh | `#if os(iOS)` (`CirqueWidgetBundle.swift:8`, `StormActivityController.swift:1`); separate Watch/TV targets | No: not Mac features |

## Listing audit

See the PR description for the repo-vs-live split. Strings fixed in this PR: subtitle ("Powder Alerts"), promotional text ("live storms", "ML-verified", "offline-ready"), description ("snow stakes", "global snow overlays", "Lock Screen" widgets on Mac, "local Powder Alerts"), `WHATS_NEW` constant (Watch/TV/"SwiftUI polish"), review-note location and offline claims, screenshot subtitle "real-time powder score", privacy policy section 5 (notifications), README radar line (web only).

Open, not fixed here (needs app or live-listing changes):
- `AlertsView.swift:146-151` button reads "Enable Local Powder Notifications" but nothing schedules a notification.
- No code reads device location (`grep CLLocationManager|UserAnnotation` finds none), yet `project.yml` declares `NSLocationWhenInUseUsageDescription`; consider removing the key.
- Live macOS 1.0.2 screenshot `macos/03-map.png` is blank (fails `check_screenshot_quality.py`: one color covers 96.4%).
- `docs/app-store/privacy-policy.md` mirrors the web `/privacy` page; check the web copy separately.
