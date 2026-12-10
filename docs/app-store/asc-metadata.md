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

- **Promotional Text** (`<= 170` chars, 146 chars):
  ```text
  Multi-model ski weather across Base, Mid, and Summit elevations. Track powder scores, snow-level freezing lines, and resort accuracy in real time.
  ```
- **Keywords** (`<= 100` chars, 97 chars):
  ```text
  ski,snow,powder,weather,forecast,mountain,resort,avalanche,snowfall,alpine,backcountry,conditions
  ```

- **Marketing URL**: `https://cirque-web.abbierman101.workers.dev/about`
- **Privacy Policy URL**: `https://cirque-web.abbierman101.workers.dev/privacy`
- **Support URL**: `https://github.com/andrew-bierman/cirque`

### Description

```text
Cirque is a precision mountain weather and snow forecasting app built for skiers, riders, and backcountry travelers. Instead of a single valley-floor number, Cirque models snowfall, temperature, wind, and snow quality separately across Base, Mid, and Summit elevation bands.

ELEVATION-BAND FORECASTS
• Inspect 24h and 48h snowfall totals with P10–P90 spread ranges across Base, Mid, and Summit elevations.
• See powder scores, snow quality classifications, snow-to-liquid ratios (SLR), and freezing levels at a glance.
• Switch seamlessly between Imperial (°F, in, ft) and Metric (°C, cm, m) units.

MULTI-MODEL CONSENSUS & ACCURACY
• Compare forecasts across weather models and inspect historical verification scorecards against real mountain telemetry (SNOTEL, MesoWest, SLF, and GHCN stations).
• Track storm rankings across curated resorts and backcountry peaks worldwide (including Mt. Superior, Tuckerman Ravine, and Rogers Pass)—from North America to Europe, Japan, and the Southern Hemisphere—or search any custom mountain coordinate.

INTERACTIVE SNOW MAP & RESORT COMPARE
• Browse ski regions on an interactive snow map and compare side-by-side 24h/48h snowfall and powder scores across resorts.

POWDER ALERTS & WIDGETS
• Set custom local powder alert thresholds by resort, elevation band, minimum snowfall, and powder score.
• Add Cirque Snow Widgets to your iPhone, iPad, or Mac for live 24h and 48h consensus snowfall and powder scores.

PRIVATE BY DESIGN
• No accounts, no tracking, and no third-party analytics. Preferences stay on your device.
```

## App Privacy (Nutrition Labels)

- **Data Not Collected**: Cirque does not collect any user data.
- **Tracking**: None (`NSPrivacyTracking = false`).
- **Required Reason APIs**: `UserDefaults` (`CA92.1`) strictly for storing user preferences (selected resort, elevation band, saved mountains, unit system, and local alert rules) on-device.

## App Review Notes

```text
Thank you for reviewing Cirque!

- No login or account is required. All forecast, map, compare, accuracy, and alert views are immediately accessible upon launch.
- Forecast data is fetched anonymously over HTTPS from the Cirque API (https://cirque-api.abbierman101.workers.dev). Bundled offline forecast fixtures are included in the app so all screens and widgets render reliably even if the device is offline.
- Location access (NSLocationWhenInUseUsageDescription) is optional and used strictly on-device on the Snow Map to highlight nearby ski resorts; no location data is transmitted to external servers.
- The app includes a WidgetKit extension ("Cirque Snow Widgets") supporting Small, Medium, and Lock Screen Rectangular (iOS) widgets.
```
