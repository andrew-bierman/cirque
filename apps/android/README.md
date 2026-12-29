# Cirque Android App

Native Jetpack Compose Android client for [Cirque Mountain Weather](https://cirque.ski), backed by the public Cirque API (`https://api.cirque.ski/v1`).

## Requirements

- **JDK**: 17+ (Temurin 17 is used in CI)
- **Gradle**: 8.11.1 (no wrapper script is checked in; CI provisions Gradle 8.11.1)
- **Android SDK**: `compileSdk = 35`, `targetSdk = 35`, `minSdk = 26`

## Local Build & Test

From the repository root:

```bash
# Run JVM unit tests
gradle -p apps/android :app:testDebugUnitTest

# Build the debug APK
gradle -p apps/android :app:assembleDebug

# Run lint and build release APK (R8 minified)
gradle -p apps/android :app:lintDebug :app:assembleRelease

# Run full suite (matches CI `android-compose` job)
gradle -p apps/android :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleRelease
```

### Emulator tests

The `:e2e` module drives the R8-shrunk app on a device or emulator. The app's `e2e` build type is the release build pointed at a stub API on the device, which serves `packages/contracts/fixtures`.

```bash
gradle -p apps/android :e2e:connectedE2eAndroidTest
```

## Architecture

- **`MainActivity.kt` / `ui/CirqueApp.kt`**: Edge-to-edge Material 3 app shell with five bottom-bar tabs (`Mountains`, `Compare`, `Map`, `Accuracy`, `Settings`) and a resort/point forecast screen wired with `BackHandler` for system back navigation.
- **`ui/CirqueViewModel.kt`**: Unidirectional `StateFlow` state holder managing resorts/dashboard, debounced location search, forecast/observations/travel loading with job cancellation on resort switches, live verification/scorecard metrics, and offline fallback.
- **`data/CirqueApiClient.kt`**: OkHttp + `kotlinx.serialization` client executing requests on `Dispatchers.IO`.
- **`data/ForecastDiskCache.kt`**: Coroutine-safe offline JSON disk cache on `Dispatchers.IO` using unique temp files and atomic `Files.move` replacement.
- **`data/CirquePreferences.kt`**: Jetpack DataStore preferences for saved resort slugs (empty by default, matching `@cirque/contracts`), unit system (`imperial` / `metric`), and theme (`system` / `light` / `dark`).
- **`model/CirqueModels.kt`**: `@Serializable` data models matching `@cirque/contracts` and `/v1/*` API responses.
- **`util/CirqueDeepLink.kt` / `util/ForecastShare.kt`**: Pure parser for links into a forecast, and the text of a shared one.
- **`util/CirqueUnits.kt` / `util/TravelVisibility.kt`**: Unit conversion/formatting helpers and fail-closed travel corridor visibility & checkpoint filtering.

## Current Parity Scope

- **Mountains & Global Search**: Curated resort directory, active storm tracker summary, local saved favorites (zero hardcoded defaults), and global point-forecast search.
- **Resort & Point Forecasts**: Base/Mid/Summit elevation bands, p10–p90 snowfall spread, 7-day forecast cards, past-24h SNOTEL station observations, and expandable Models & Physics breakdown.
- **Ski-Access Travel Corridors**: Fail-closed road/traction/closure/alert status cards for Little Cottonwood Canyon (`alta`, `snowbird`), Big Cottonwood Canyon (`brighton`, `solitude`), and I-80 Donner Pass (`palisades-tahoe`), including Caltrans sampled chain-control checkpoints and safe external agency links.
- **Map**: Region map whose pins work with touch, TalkBack and a keyboard, plus a list of the same resorts.
- **Forecast Track Record**: Recent 24-hour forecasts beside the snow that fell.
- **Accuracy & Verification**: Plain-English summary, live D1 SNOTEL verification metrics, and offline holdout scorecard.
- **Share & Deep Links**: Share a resort forecast as text with its link, and open one from a link.
- **Offline & Personalization**: Saved forecasts shown at once with their age, Imperial/Metric units, and Material You / System / Light / Dark theming.

## Deep Links

These links open a resort forecast:

- `cirque://resort/<slug>`, the same link as in the Apple app
- `https://cirque.ski/forecast/<slug>` and `https://www.cirque.ski/forecast/<slug>`

The web's `https://cirque.ski/forecast/point?...` pages are not read. Any other link that reaches the app only brings it to the front.

An intent filter cannot leave out one path on every Android version the app supports, so the `https` filter also matches `/forecast/point`. Once the app opens `cirque.ski` links by default, a point link lands in the app and shows no forecast.

```bash
adb shell am start -a android.intent.action.VIEW -d "cirque://resort/alta"
```

The `https` links are not verified, so on Android 12 and later they open in the browser until the user turns them on in the app's "Open by default" settings. To make them open the app at once, see the App Links step below.

## Play Store Release Readiness

- **R8 / ProGuard**: `isMinifyEnabled = true` and `isShrinkResources = true` are enabled for `release` builds with `app/proguard-rules.pro` keeping `kotlinx.serialization`, OkHttp, DataStore, and `com.biermancollective.cirque.model.**`.
- **Signing Config**: `app/build.gradle.kts` reads upload keystore credentials from environment variables when present (falling back to an unsigned release APK in CI):
  - `CIRQUE_UPLOAD_STORE_FILE`
  - `CIRQUE_UPLOAD_STORE_PASSWORD`
  - `CIRQUE_UPLOAD_KEY_ALIAS`
  - `CIRQUE_UPLOAD_KEY_PASSWORD`
- **Remaining Manual Steps (Requires Andrew)**:
  1. Generate an upload keystore (`keytool -genkeypair ...`) and configure Play App Signing in Google Play Console.
  2. Supply the four `CIRQUE_UPLOAD_*` secrets in CI or local environment to produce a signed `.aab` (`:app:bundleRelease`) / `.apk`.
  3. Complete Play Console store listing, data safety form, and initial track upload.
  4. Verify the App Links: serve `/.well-known/assetlinks.json` on both `cirque.ski` and `www.cirque.ski`, without a redirect, with the package name and the SHA-256 fingerprint of the Play App Signing key. Then set `android:autoVerify="true"` on the `https` intent filter. Do this only after the app opens `/forecast/point` links or hands them back to the browser (see "Deep Links").
