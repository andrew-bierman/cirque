# TestFlight & App Store Setup Checklist

Follow these 5 steps to take Cirque from source code to TestFlight for iOS and macOS.

## 1. Register App IDs & App Group in Apple Developer Portal

In [Apple Developer Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/identifiers/list):

1. Create an **App Group**:
   - Identifier: `group.com.biermancollective.cirque.shared`
   - Description: `Cirque Shared Data`
2. Register the **Main App ID**:
   - Bundle ID: `com.biermancollective.cirque.app`
   - Capabilities: enable **App Groups** (assign `group.com.biermancollective.cirque.shared`).
3. Register the **Widget Extension App ID**:
   - Bundle ID: `com.biermancollective.cirque.app.widgets`
   - Capabilities: enable **App Groups** (assign `group.com.biermancollective.cirque.shared`).

## 2. Create the App Record in App Store Connect

In [App Store Connect](https://appstoreconnect.apple.com/apps):

1. Click **+** -> **New App**.
2. Select **iOS** and **macOS** platforms.
3. Enter **Name** (`Cirque: Ski & Snow Forecast`), **Primary Language**, **Bundle ID** (`com.biermancollective.cirque.app`), and **SKU** (e.g., `cirque-weather-app`).
4. Paste the listing copy, privacy policy URL, and review notes from [asc-metadata.md](asc-metadata.md).

## 3. Generate an App Store Connect API Key

1. In App Store Connect, go to **Users and Access** -> **Integrations** -> **App Store Connect API**.
2. Click **Generate API Key** (Role: **App Manager** or **Admin**).
3. Download the `.p8` private key file (only downloadable once) and note:
   - **Key ID** (10-character alphanumeric string)
   - **Issuer ID** (UUID)
   - **Team ID** (from Apple Developer Membership page)

## 4. Configure GitHub Secrets & Run the TestFlight Workflow

TestFlight uses manual signing on fresh GitHub runners. Store the existing
App Store profiles in Actions secrets so releases need no profile discovery
or provisioning permissions on the upload key. Local archives still use
automatic signing.

Under **Settings → Secrets and variables → Actions**, keep the three upload
secrets from step 3, `APP_STORE_CONNECT_API_KEY_ID`,
`APP_STORE_CONNECT_ISSUER_ID` and `APP_STORE_CONNECT_API_KEY_BASE64` (the
base64-encoded .p8). `APPLE_TEAM_ID` overrides the default team `666HGMV2LU`.

Add these six secrets for both platforms. Use single-line base64 for files.
On a Mac, copy the encoded file directly to the clipboard with
`base64 -i FILE | tr -d '\n' | pbcopy`.

| Secret | Contents |
| --- | --- |
| `APPLE_DIST_CERT_P12_BASE64` | One password-protected PKCS#12 export containing **Apple Distribution** and its private key. For macOS include **Mac Installer Distribution** (3rd Party Mac Developer Installer) and its private key in the same file. |
| `APPLE_DIST_CERT_PASSWORD` | Nonempty password for that export |
| `APPLE_IOS_APP_PROFILE_BASE64` | iOS App Store profile for `com.biermancollective.cirque.app` |
| `APPLE_IOS_WIDGET_PROFILE_BASE64` | iOS App Store profile for `com.biermancollective.cirque.app.widgets` |
| `APPLE_MACOS_APP_PROFILE_BASE64` | Mac App Store profile for `com.biermancollective.cirque.app` |
| `APPLE_MACOS_WIDGET_PROFILE_BASE64` | Mac App Store profile for `com.biermancollective.cirque.app.widgets` |

Export the [signing identities](https://developer.apple.com/help/account/certificates/certificates-overview/)
from **My Certificates** in Keychain Access. Download each matching distribution
profile from **Certificates, Identifiers & Profiles → Profiles**. Check the
team, platform, bundle ID, capabilities and expiry. All four profiles must
include the exported Apple Distribution certificate. Replace profiles before
expiry and whenever the signing certificate changes.

Run **Actions → TestFlight Release → Run workflow**. A single platform needs
only its two profiles. Selecting `both` or pushing an `apple-v*` tag uses all
four. The workflow imports the .p12 once, installs profiles by UUID, and
uses the same UUIDs for archive and upload. It fails on missing credentials
without requesting new certificates. Cleanup removes the keychain, private
key file and installed profiles.

## 5. Alternative: Xcode Cloud or Local Release Archive

- **Xcode Cloud**: `apps/apple/ci_scripts/ci_post_clone.sh` automatically runs `xcodegen generate` after clone, so Xcode Cloud workflows can archive `Cirque_iOS` / `Cirque_macOS` directly.
- **Local Mac Release Script**:

```bash
cd apps/apple
./scripts/release_archive.sh --platform both --upload
```

Or open the generated Xcode project directly:

```bash
brew install xcodegen
xcodegen generate --spec apps/apple/project.yml
open apps/apple/Cirque.xcodeproj
```

1. Select **Bierman Collective LLC (`666HGMV2LU`)** in **Signing & Capabilities** (already defaulted in `project.yml`).
2. Choose **Cirque_iOS** or **Cirque_macOS** and destination **Any iOS Device (arm64)** or **Any Mac (Apple Silicon, Intel)**.
3. Run **Product -> Archive**, then click **Distribute App -> App Store Connect**.
