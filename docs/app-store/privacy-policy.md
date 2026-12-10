# Cirque Privacy Policy

**Effective Date:** December 10, 2026

Cirque ("we", "our", or "the app") respects your privacy. Cirque is built to deliver mountain weather and ski forecasts without accounts, tracking, or personal data collection.

## 1. Data We Do Not Collect

Cirque does **not**:
- Require user accounts, logins, emails, or names.
- Collect personal identifiers, device identifiers, advertising IDs (IDFA), or usage analytics.
- Track you across apps or websites (`NSPrivacyTracking` is `false`).
- Share or sell any data with third-party advertisers or data brokers.

## 2. Anonymous Forecast Requests

When you view forecasts, station observations, resort comparisons, accuracy scorecards, or search for a mountain location, the Cirque app makes anonymous HTTPS `GET` requests to the Cirque forecast API (`https://cirque-api.abbierman101.workers.dev`). These requests contain only the resort slug or public map coordinates/query needed to return weather data—never user accounts, device identifiers, or personal information.

## 3. On-Device Preferences

Your preferences—including your selected resort, elevation band, favorite resorts, unit system (Imperial or Metric), and custom powder alert thresholds—are stored locally on your device via standard Apple `UserDefaults` (`NSPrivacyAccessedAPICategoryUserDefaults`, reason `CA92.1`). You can clear this data at any time by deleting the app.

## 4. Optional Location Access

If you grant optional "While Using the App" location permission, Cirque uses your approximate position strictly on-device to center or highlight nearby ski resorts on the Snow Map. Your device location is never uploaded, stored, or logged by Cirque servers.

## 5. Local Notifications

If you enable local Powder Alerts, notification permissions and alert evaluations happen on your device via Apple's `UserNotifications` framework.

## 6. Children's Privacy

Cirque does not collect personal information from anyone, including children under 13.

## 7. Contact

If you have questions about this privacy policy, please open an issue or contact the maintainer through the Cirque repository support channel.
