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

Encode your `.p8` file to base64:

```bash
base64 -i AuthKey_YOURKEYID.p8 | tr -d '\n'
```

In your GitHub repository (**Settings -> Secrets and variables -> Actions**), add these 4 secrets:

| Secret Name | Value |
| --- | --- |
| `APP_STORE_CONNECT_API_KEY_ID` | Your 10-character Key ID |
| `APP_STORE_CONNECT_ISSUER_ID` | Your Issuer ID UUID |
| `APP_STORE_CONNECT_API_KEY_BASE64` | Single-line base64 contents of the `.p8` file |
| `APPLE_TEAM_ID` | Optional override (defaults to `666HGMV2LU` — Bierman Collective LLC) |

Then trigger `.github/workflows/testflight.yml` via **Actions -> TestFlight Release -> Run workflow** (choose `ios`, `macos`, or `both`), or push a `v*` tag (e.g., `git tag v1.0.0 && git push origin v1.0.0`).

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
