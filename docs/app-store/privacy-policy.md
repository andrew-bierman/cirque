# Cirque Privacy Policy

**Effective Date:** December 10, 2026

Cirque ("we", "our", or "the service") respects your privacy across all Cirque surfaces—the web app (`https://cirque.ski`), native Apple apps (iOS, iPadOS, macOS, watchOS, tvOS), Android app, and remote MCP server (`https://mcp.cirque.ski/mcp`). Cirque is built to deliver mountain weather and ski forecasts without accounts, tracking, or personal data collection.

## 1. Data We Do Not Collect

Cirque does **not**:
- Require user accounts, logins, emails, or names.
- Collect personal identifiers, device identifiers, advertising IDs (IDFA/AAID), or usage analytics.
- Track you across apps or websites (`NSPrivacyTracking` is `false` on Apple platforms).
- Share or sell any data with third-party advertisers or data brokers.

## 2. Anonymous Forecast Requests

When you view forecasts, station observations, canyon travel conditions, resort comparisons, accuracy scorecards, or search for a mountain location—via the web app, Apple or Android apps, or read-only MCP tool calls (`https://mcp.cirque.ski/mcp`)—Cirque makes anonymous HTTPS requests to the Cirque forecast API (`https://api.cirque.ski`). These requests contain only the resort slug, travel corridor identifier, or public map coordinates/query needed to return weather data—never user accounts, device identifiers, or personal information.

## 3. On-Device Preferences

Your preferences—including your selected resort, elevation band, favorite resorts, unit system (Imperial or Metric), theme, and custom powder alert thresholds—are stored locally on your device:
- **Apple (iOS, iPadOS, macOS, watchOS, tvOS):** Standard Apple `UserDefaults` (`NSPrivacyAccessedAPICategoryUserDefaults`, reason `CA92.1`) and local app forecast cache.
- **Android:** Android Jetpack `DataStore` preferences and local app forecast cache.
- **Web:** Browser `localStorage` on your device.
- **MCP:** Stateless—no user preferences or session state are persisted by the MCP server.

You can clear this data at any time by clearing browser storage or deleting the native app.

## 4. Optional Location Access

If you grant optional "While Using the App" or browser location permission, Cirque uses your approximate position strictly on-device to center or highlight nearby ski resorts on the Snow Map. Your device location is never uploaded, stored, or logged by Cirque servers.

## 5. Local Notifications

If you enable local Powder Alerts on native mobile/desktop apps, alert rules are stored and evaluated on your device. The Apple apps can ask for notification permission through Apple's `UserNotifications` framework, but Powder Alerts currently appear as in-app flags only; no push notifications are sent.

## 6. Children's Privacy

Cirque does not collect personal information from anyone, including children under 13.

## 7. Contact

If you have questions about this privacy policy, please open an issue or contact the maintainer through the Cirque repository support channel.
