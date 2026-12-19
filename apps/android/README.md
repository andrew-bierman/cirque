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

## Architecture

- **`MainActivity.kt` / `ui/CirqueApp.kt`**: Edge-to-edge Material 3 app shell with five bottom-bar tabs (`Mountains`, `Compare`, `Map`, `Accuracy`, `Settings`) and a resort/point forecast screen wired with `BackHandler` for system back navigation.
- **`ui/CirqueViewModel.kt`**: Unidirectional `StateFlow` state holder managing resorts/dashboard, debounced location search, forecast/observations/travel loading with job cancellation on resort switches, live verification/scorecard metrics, and offline fallback.
- **`data/CirqueApiClient.kt`**: OkHttp + `kotlinx.serialization` client executing requests on `Dispatchers.IO`.
- **`data/ForecastDiskCache.kt`**: Coroutine-safe offline JSON disk cache on `Dispatchers.IO` using unique temp files and atomic `Files.move` replacement.
- **`data/CirquePreferences.kt`**: Jetpack DataStore preferences for saved resort slugs (empty by default, matching `@cirque/contracts`), unit system (`imperial` / `metric`), and theme (`system` / `light` / `dark`).
- **`model/CirqueModels.kt`**: `@Serializable` data models matching `@cirque/contracts` and `/v1/*` API responses.
- **`util/CirqueUnits.kt` / `util/TravelVisibility.kt`**: Unit conversion/formatting helpers and fail-closed travel corridor visibility & checkpoint filtering.

## Current Parity Scope

- **Mountains & Global Search**: Curated resort directory, active storm tracker summary, local saved favorites (zero hardcoded defaults), and global point-forecast search.
- **Resort & Point Forecasts**: Base/Mid/Summit elevation bands, p10–p90 snowfall spread, 7-day forecast cards, past-24h SNOTEL station observations, and expandable Models & Physics breakdown.
- **Ski-Access Travel Corridors**: Fail-closed road/traction/closure/alert status cards for Little Cottonwood Canyon (`alta`, `snowbird`), Big Cottonwood Canyon (`brighton`, `solitude`), and I-80 Donner Pass (`palisades-tahoe`), including Caltrans sampled chain-control checkpoints and safe external agency links.
- **Accuracy & Verification**: Plain-English summary, live D1 SNOTEL verification metrics, and offline holdout scorecard.
- **Offline & Personalization**: Offline disk caching with stale-cache banner, Imperial/Metric units, and Material You / System / Light / Dark theming.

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
