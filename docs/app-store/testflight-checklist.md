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
3. Enter **Name** (`Cirque`), **Primary Language**, **Bundle ID** (`com.biermancollective.cirque.app`), and **SKU** (e.g., `cirque-weather-app`).
4. Paste the listing copy, privacy policy URL, and review notes from [asc-metadata.md](asc-metadata.md).

## 3. Generate an App Store Connect API Key

1. In App Store Connect, go to **Users and Access** -> **Integrations** -> **App Store Connect API**.
2. Click **Generate API Key** (Role: **App Manager** or **Admin**).
3. Download the `.p8` private key file (only downloadable once) and note:
   - **Key ID** (10-character alphanumeric string)
   - **Issuer ID** (UUID)
   - **Team ID** (from Apple Developer Membership page)

## 4. Configure GitHub Secrets & Run the TestFlight Workflow

TestFlight uses App Store Connect API automatic signing (`-allowProvisioningUpdates` with `apps/apple/ExportOptions-AppStore.plist`).

Under **Settings → Secrets and variables → Actions**, add the three upload
secrets from step 3 (single-line base64 for the `.p8` key, e.g.
`base64 -i AuthKey_XXXX.p8 | tr -d "\n" | pbcopy`):

| Secret | Contents |
| --- | --- |
| `APP_STORE_CONNECT_API_KEY_ID` | App Store Connect API Key ID |
| `APP_STORE_CONNECT_ISSUER_ID` | App Store Connect Issuer ID (UUID) |
| `APP_STORE_CONNECT_API_KEY_BASE64` | Base64-encoded `.p8` private key |
| `APPLE_TEAM_ID` | Optional override for default team `666HGMV2LU` |

Run **Actions → TestFlight Release → Run workflow** (or push an `apple-v*` tag).
The workflow archives without manual certificates or provisioning profiles,
exports with `signingStyle = automatic`, `method = app-store-connect`, and
`destination = upload`, and removes the temporary `.p8` key on cleanup.

### Keep iOS and macOS on one version

Both platforms ship the same `MARKETING_VERSION` from `apps/apple/project.yml`,
which `scripts/bump-version.ts` locks to the monorepo version. Release with
**TestFlight Release** `platform=both` so iOS and macOS builds are uploaded at
that version together. `apps/apple/scripts/asc_submit.py` only attaches builds
whose marketing version matches `MARKETING_VERSION`, and sets each editable
App Store version to it. If a platform has no VALID build at that version, the
script stops with an error for that platform instead of falling back to an
older build. Versions already in review are left alone.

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
