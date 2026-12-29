import { EditorialChrome } from "@/components/editorial-chrome";
import { CIRQUE_GITHUB_URL } from "@/components/site-footer";
import { Card } from "@/components/ui/card";

const PRIVACY_FACTS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "App Store Label", value: "Data Not Collected" },
  { label: "Cross-App Tracking", value: "NSPrivacyTracking = false" },
  { label: "Preference Storage", value: "On-Device (Local Only)" },
];

/** Multi-surface Privacy Policy page matching docs/app-store/privacy-policy.md. */
export function PrivacyPage() {
  return (
    <EditorialChrome>
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-4xl px-4 py-10 sm:px-6 sm:py-16">
        <header className="space-y-4 pb-8">
          <h1 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
            Cirque Privacy Policy
          </h1>
          <p className="text-sm text-ink-muted tabular-nums">
            Effective Date: December 10, 2026
          </p>
          <p className="max-w-[65ch] text-base leading-relaxed text-ink-secondary">
            Cirque respects your privacy across all Cirque surfaces—the web app (
            <code className="font-mono text-sm text-ink">https://cirque.ski</code>), native Apple
            apps (iOS, iPadOS, macOS, watchOS, tvOS), Android app, and remote MCP server (
            <code className="font-mono text-sm break-all text-ink">
              https://mcp.cirque.ski/mcp
            </code>
            ). Cirque delivers mountain weather and ski forecasts without accounts, tracking, or
            personal data collection.
          </p>
        </header>

        <section aria-label="Privacy summary" className="pb-10">
          <Card>
            <dl className="grid divide-y divide-border/50 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              {PRIVACY_FACTS.map((fact) => (
                <div key={fact.label} className="space-y-1 p-5">
                  <dt className="text-xs font-medium text-ink-muted">{fact.label}</dt>
                  <dd className="text-sm font-semibold tracking-tight text-ink">
                    {fact.value}
                  </dd>
                </div>
              ))}
            </dl>
          </Card>
        </section>

        <div className="divide-y divide-border border-t border-border">
          <section className="space-y-3 py-7">
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              1. Data We Do Not Collect
            </h2>
            <p className="max-w-[68ch] text-sm leading-relaxed text-ink-secondary">
              Cirque does not collect personal information or telemetry across its web, Apple,
              Android, or MCP surfaces. Cirque does not:
            </p>
            <ul className="max-w-[68ch] list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-secondary">
              <li>Require user accounts, logins, emails, or names.</li>
              <li>
                Collect personal identifiers, device identifiers, advertising IDs (IDFA/AAID), or
                usage analytics.
              </li>
              <li>
                Track you across apps or websites (
                <code className="font-mono text-xs text-ink">NSPrivacyTracking</code> is{" "}
                <code className="font-mono text-xs text-ink">false</code> on Apple platforms).
              </li>
              <li>Share or sell any data with third-party advertisers or data brokers.</li>
            </ul>
          </section>

          <section className="space-y-3 py-7">
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              2. Anonymous Forecast Requests
            </h2>
            <p className="max-w-[68ch] text-sm leading-relaxed text-ink-secondary">
              When you view forecasts, station observations, canyon travel conditions, resort
              comparisons, accuracy scorecards, or search for a mountain location—via the web app,
              Apple or Android apps, or read-only MCP tool calls (
              <code className="font-mono text-xs break-all text-ink">
                https://mcp.cirque.ski/mcp
              </code>
              )—Cirque makes anonymous HTTPS requests to the Cirque forecast API (
              <code className="font-mono text-xs break-all text-ink">
                https://api.cirque.ski
              </code>
              ). These requests contain only the resort slug, travel corridor identifier, or public
              map coordinates/query needed to return weather data—never user accounts, device
              identifiers, or personal information.
            </p>
          </section>

          <section className="space-y-3 py-7">
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              3. On-Device Preferences
            </h2>
            <p className="max-w-[68ch] text-sm leading-relaxed text-ink-secondary">
              Your preferences—including your selected resort, elevation band, favorite resorts,
              unit system (Imperial or Metric), theme, and custom powder alert thresholds—are
              stored locally on your device:
            </p>
            <ul className="max-w-[68ch] list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-secondary">
              <li>
                <strong className="font-medium text-ink">
                  Apple (iOS, iPadOS, macOS, watchOS, tvOS):
                </strong>{" "}
                Standard Apple <code className="font-mono text-xs text-ink">UserDefaults</code> (
                <code className="font-mono text-xs break-all text-ink">
                  NSPrivacyAccessedAPICategoryUserDefaults
                </code>
                , reason <code className="font-mono text-xs text-ink">CA92.1</code>) and local app
                forecast cache.
              </li>
              <li>
                <strong className="font-medium text-ink">Android:</strong> Android Jetpack{" "}
                <code className="font-mono text-xs text-ink">DataStore</code> preferences and local
                app forecast cache.
              </li>
              <li>
                <strong className="font-medium text-ink">Web:</strong> Browser{" "}
                <code className="font-mono text-xs text-ink">localStorage</code> on your device.
              </li>
              <li>
                <strong className="font-medium text-ink">MCP:</strong> Stateless—no user
                preferences or session state are persisted by the MCP server.
              </li>
            </ul>
            <p className="max-w-[68ch] text-sm leading-relaxed text-ink-secondary">
              You can clear this data at any time by clearing browser storage or deleting the native
              app.
            </p>
          </section>

          <section className="space-y-3 py-7">
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              4. Optional Location Access
            </h2>
            <p className="max-w-[68ch] text-sm leading-relaxed text-ink-secondary">
              If you grant optional &ldquo;While Using the App&rdquo; or browser location
              permission, Cirque uses your approximate position strictly on-device to center or
              highlight nearby ski resorts on the Snow Map. Your device location is never uploaded,
              stored, or logged by Cirque servers.
            </p>
          </section>

          <section className="space-y-3 py-7">
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              5. Local Notifications
            </h2>
            <p className="max-w-[68ch] text-sm leading-relaxed text-ink-secondary">
              If you enable local Powder Alerts on native mobile/desktop apps, alert rules are stored
              and evaluated on your device. The Apple apps can ask for notification permission
              through Apple&rsquo;s{" "}
              <code className="font-mono text-xs text-ink">UserNotifications</code> framework, but
              Powder Alerts currently appear as in-app flags only; no push notifications are sent.
            </p>
          </section>

          <section className="space-y-3 py-7">
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              6. Children&rsquo;s Privacy
            </h2>
            <p className="max-w-[68ch] text-sm leading-relaxed text-ink-secondary">
              Cirque does not collect personal information from anyone, including children under 13.
            </p>
          </section>

          <section className="space-y-3 py-7">
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              7. Contact
            </h2>
            <p className="max-w-[68ch] text-sm leading-relaxed text-ink-secondary">
              For questions about this privacy policy, open an issue in the{" "}
              <a
                href={CIRQUE_GITHUB_URL}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-glacier underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
              >
                Cirque GitHub repository
              </a>
              .
            </p>
          </section>
        </div>
      </main>
    </EditorialChrome>
  );
}

export default PrivacyPage;
