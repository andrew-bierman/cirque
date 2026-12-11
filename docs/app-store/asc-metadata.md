# App Store Connect Listing Metadata — Cirque

Ready-to-paste metadata for App Store Connect (iOS, iPadOS, and macOS).

## App Information

- **Name** (`<= 30` chars, 6 chars):
  ```text
  Cirque
  ```
  *(Fallback if globally taken on App Store: `Cirque Weather` or `Cirque Snow` — icon display name remains `Cirque`.)*
- **Subtitle** (`<= 30` chars, 29 chars):
  ```text
  Elevation-Band Snow Forecasts
  ```
- **Bundle ID (App)**: `com.biermancollective.cirque.app`
- **Bundle ID (Widgets)**: `com.biermancollective.cirque.app.widgets`
- **Team**: Bierman Collective LLC (`666HGMV2LU`)
- **Primary Category**: `Weather`
- **Secondary Category**: `Sports`
- **Age Rating**: `4+` (No objectionable content)
- **Export Compliance**: `ITSAppUsesNonExemptEncryption = NO` (Standard HTTPS/TLS only)

## Version Information (v1.0.0)

- **Promotional Text** (`<= 170` chars, 156 chars):
  ```text
  Multi-model snow forecasts for Base, Mid, and Summit elevations. Check 24h and 48h snowfall totals, freezing levels, powder scores, and SNOTEL verification.
  ```
- **Keywords** (`<= 100` chars, 97 chars):
  ```text
  ski,snow,powder,weather,forecast,mountain,resort,avalanche,snowfall,alpine,backcountry,conditions
  ```

- **Marketing URL**: `https://cirque.ski/about`
- **Privacy Policy URL**: `https://cirque.ski/privacy`
- **Support URL**: `https://github.com/andrew-bierman/cirque/issues`

### Description

```text
Cirque forecasts mountain snow and weather for skiers, snowboarders, and backcountry travelers. Each resort and backcountry peak splits snowfall, temperature, wind, and snow density across Base, Mid, and Summit elevation bands instead of using a single valley-floor number.

ELEVATION-BAND FORECASTS
• View 24h, 48h, and 7-day snowfall totals with P10–P90 spread ranges for Base, Mid, and Summit elevations.
• Check powder scores (1–10), snow quality labels, snow-to-liquid ratios (SLR), wind hold risk, and freezing levels.
• Switch between Imperial (°F, in, ft) and Metric (°C, cm, m) units.

MULTI-MODEL CONSENSUS & ACCURACY
• Compare weather models side by side and check historical forecast verification against SNOTEL, MesoWest, SLF, and GHCN mountain stations.
• Follow storm rankings across ski areas and backcountry peaks in North America, Europe, Japan, and the Southern Hemisphere (including Mt. Superior, Tuckerman Ravine, and Rogers Pass), or search any mountain coordinate.

SNOW MAP & RESORT COMPARE
• Browse ski regions on a map and rank mountains by 24h, 48h, or 7-day snowfall and powder score.

POWDER ALERTS & WIDGETS
• Set local notification thresholds by resort, elevation band, minimum snowfall, and powder score.
• Add Cirque Snow Widgets on iPhone, iPad, and Mac to view 24h and 48h snowfall totals and powder scores.

PRIVACY
• No accounts, no tracking, and no third-party analytics. Saved resorts, unit choices, and alert rules stay on your device.
```

## App Privacy (Nutrition Labels)

- **Data Not Collected**: Cirque does not collect any user data.
- **Tracking**: None (`NSPrivacyTracking = false`).
- **Required Reason APIs**: `UserDefaults` (`CA92.1`) strictly for storing user preferences (selected resort, elevation band, saved mountains, unit system, and local alert rules) on-device.

## App Review Notes

```text
Thank you for reviewing Cirque.

- Physical device testing & video note: Cirque is built and tested natively on physical iPhone, iPad, and Mac hardware with no simulator-only behavior. If App Review needs a screen recording captured on a physical device showing forecast loading, elevation-band switching, map browsing, or local alerts, please reply in Resolution Center and we will upload one.
- Purpose & audience: Cirque is a mountain weather and snow forecasting app for skiers, snowboarders, and backcountry travelers. It shows Base, Mid, and Summit elevation-band forecasts, freezing levels, wind hold risk, resort comparisons, and historical forecast verification.
- No login required: No account, sign-in, or demo credentials are needed. Open the app to access Forecast, Map, Compare, Accuracy, and Alerts immediately, select any resort or backcountry peak, or search any mountain coordinate.
- External services & data sources: Forecast and verification data is fetched anonymously over HTTPS from Cirque's API (https://api.cirque.ski), which aggregates public numerical weather prediction and station observations from NOAA (HRRR, NAM, GFS, NBM), USDA NRCS SNOTEL, MesoWest/Synoptic, SLF, GHCN, and Open-Meteo (ECMWF IFS, ICON, GEM). Bundled offline forecast data is included in the app bundle so all screens and widgets render when offline.
- Regional NWP coverage differences: Available weather models and station verification vary by region because meteorological agencies cover different geographies (for example, NOAA HRRR and NAM cover North America, USDA SNOTEL covers western US mountain sites, and global models such as ECMWF IFS and GFS cover Europe, Japan, and the Southern Hemisphere).
- Content rights & safety scope: Cirque contains no third-party copyrighted media, licensed broadcast streams, or regulated material. All forecast data comes from public meteorological feeds and open weather APIs, and all app code, graphics, and bundled data belong to Bierman Collective LLC. Cirque provides weather information only and is not an official avalanche bulletin.
- Monetization (zero IAP): Cirque is completely free with zero in-app purchases, zero subscriptions, zero ads, and no paid or locked features.
- Optional location access: NSLocationWhenInUseUsageDescription is optional and used strictly on-device on the Map view to highlight nearby ski areas. No location data is sent to any server.
- Widgets: Includes the "Cirque Snow Widgets" WidgetKit extension supporting Small, Medium, and Lock Screen Rectangular (iOS) widgets.
```
