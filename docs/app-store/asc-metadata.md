# App Store Connect Listing Metadata — Cirque

Ready-to-paste metadata for App Store Connect (iOS, iPadOS, and macOS).

## App Information

- **Name** (`<= 30` chars, 6 chars):
  ```text
  Cirque
  ```
  *(Fallback if globally taken on App Store: `Cirque Weather` or `Cirque Snow` — icon display name remains `Cirque`.)*
- **Subtitle** (`<= 30` chars, 23 chars):
  ```text
  Mountain Snow Forecasts
  ```
- **Bundle ID (App)**: `com.biermancollective.cirque.app`
- **Bundle ID (Widgets)**: `com.biermancollective.cirque.app.widgets`
- **Team**: Bierman Collective LLC (`666HGMV2LU`)
- **Primary Category**: `Weather`
- **Secondary Category**: `Sports`
- **Age Rating**: `4+` (No objectionable content)
- **Export Compliance**: `ITSAppUsesNonExemptEncryption = NO` (Standard HTTPS/TLS only)

## Version Information (Current Release — tracks `MARKETING_VERSION` in `apps/apple/project.yml`)

- **Promotional Text** (`<= 170` chars, 170 chars):
  ```text
  Elevation-calibrated snow forecasts for Base, Mid & Summit. 7-day hourly snow, SNOTEL observations and accuracy results. Free, and loaded forecasts stay readable offline.
  ```
- **Keywords** (`<= 100` chars, 99 chars):
  ```text
  ski,snow,powder,weather,forecast,mountain,resort,snowfall,snotel,backcountry,alpine,skiing,snowboard
  ```

- **Marketing URL**: `https://cirque.ski/about`
- **Privacy Policy URL**: `https://cirque.ski/privacy`
- **Support URL**: `https://github.com/andrew-bierman/cirque/issues`

### Description

```text
Cirque is a free, open-source mountain weather and snowfall forecasting app for skiers, snowboarders, and backcountry travelers. Instead of a single valley forecast and a generic 10:1 snow ratio, Cirque calibrates multi-model ensembles to Base, Mid, and Summit elevations and verifies accuracy against SNOTEL and global station observations.

STORM DASHBOARD & GLOBAL RANKINGS
• Track active storms and 7-day snowfall leaders across resorts and backcountry peaks in North America, Europe, Japan, and the Southern Hemisphere.
• Save favorite mountains and search any resort or custom mountain coordinate.

ELEVATION-BAND FORECASTS & LIVE SNOTEL
• Switch between Base, Mid, and Summit for 24h, 48h, and 7-day snowfall totals with calibrated P10–P90 spread ranges.
• See live USDA SNOTEL 24h observed snowfall and base depth alongside expected totals, snow density (SLR), snow line, wind-hold risk, and Powder Score (1–10).

7-DAY HOURLY EXPLORER & MULTI-MODEL CONSENSUS
• Inspect hour-by-hour snowfall, temperature, wind gusts, and snow line across 24h, 48h, 72h, and 7-day horizons.
• Compare ECMWF IFS, NOAA HRRR, NOAA NBM, and NOAA GFS side by side, backed by Cirque's open-source ML ensemble verified across 792 mountain stations (506 US SNOTEL and 286 global) and 197,350 storms (dataset rows, including 26,728 holdout storms).

INTERACTIVE MAP, COMPARE, WIDGETS & CACHED FORECASTS
• Browse snow totals and powder scores for resorts worldwide on an interactive MapKit map, and rank resorts side by side.
• Cached forecasts keep your saved mountains readable when mountain cell service drops.
• Add a Snow Widget (Home Screen and Lock Screen on iPhone and iPad, desktop on Mac) and set Powder Alert rules that flag mountains meeting your snowfall and powder-score thresholds inside the app.

PRIVATE & OPEN SOURCE
• Completely free with no accounts, no ads, no subscriptions, and no tracking. Saved mountains, units (°F/in/ft or °C/cm/m), and alert rules stay on your device.
```

## App Privacy (Nutrition Labels)

- **Data Not Collected**: Cirque does not collect any user data.
- **Tracking**: None (`NSPrivacyTracking = false`).
- **Required Reason APIs**: `UserDefaults` (`CA92.1`) strictly for storing user preferences (selected resort, elevation band, saved mountains, unit system, and local alert rules) on-device.

## App Review Notes

```text
Thank you for reviewing Cirque.

- Physical device testing & video note: Cirque is built and tested natively on physical iPhone, iPad, and Mac hardware with no simulator-only behavior. If App Review needs a screen recording captured on a physical device showing forecast loading, elevation-band switching, map browsing, or local alerts, please reply in Resolution Center and we will upload one.
- Purpose & audience: Cirque is a free, open-source mountain weather and snow forecasting app for skiers, snowboarders, and backcountry travelers. It shows Base, Mid, and Summit elevation-band forecasts, 7-day hourly snow and wind telemetry, freezing levels, wind hold risk, resort comparisons, and historical forecast verification.
- No login required: No account, sign-in, or demo credentials are needed. Launch the app to access Dashboard, Forecast, Map, Compare, Accuracy, and Alerts immediately, select any resort or backcountry peak, or search any mountain coordinate.
- External services & data sources: Forecast and verification data is fetched anonymously over HTTPS from Cirque's API (https://api.cirque.ski), which aggregates public numerical weather prediction and station observations from NOAA (HRRR, GFS, NBM), USDA NRCS SNOTEL, and Open-Meteo (ECMWF IFS, ICON, GEM). A bundled sample forecast and local caching keep previously loaded screens readable offline.
- Regional NWP coverage differences: Core app features work consistently worldwide across North America, Europe, Japan, and the Southern Hemisphere. High-resolution USDA SNOTEL ground-station overlays and NWS alerts appear specifically for US mountain stations where those public networks operate.
- Content rights & safety scope: Cirque contains no third-party copyrighted media, licensed broadcast streams, or regulated material. All forecast data comes from public meteorological feeds and open weather APIs, and all app code, graphics, and bundled data belong to Bierman Collective LLC. Cirque provides weather information only and is not an official avalanche bulletin.
- Monetization (zero IAP): Cirque is completely free with zero in-app purchases, zero subscriptions, zero ads, and no paid or locked features.
- Location: the app declares NSLocationWhenInUseUsageDescription but does not currently read device location, and no location data is sent to any server.
- Widgets: Includes the "Cirque Snow Widgets" WidgetKit extension supporting Small and Medium widgets on iOS and macOS, plus Lock Screen families on iOS (iOS and macOS families differ).
```
