import { EditorialChrome } from "@/components/editorial-chrome";
import { CIRQUE_GITHUB_URL } from "@/components/site-footer";
import { Card } from "@/components/ui/card";
import { RESORTS_CATALOG } from "@cirque/contracts";
import { Link } from "@tanstack/react-router";

const ABOUT_FACTS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "License", value: "GPL-3.0-or-later Open Source" },
  { label: "Access", value: "Free & No Accounts" },
  {
    label: "Coverage",
    value: `${RESORTS_CATALOG.length} Tracked Resorts + Global Point Forecasts`,
  },
];

/** Plain-English About page matching /about.md content and editorial layout. */
export function AboutPage() {
  return (
    <EditorialChrome>
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-4xl px-4 py-10 sm:px-6 sm:py-16">
        <header className="space-y-4 pb-8">
          <h1 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
            About Cirque
          </h1>
          <p className="max-w-[65ch] text-base leading-relaxed text-ink-secondary">
            Cirque is an open-source mountain weather and snowfall verification platform
            built on free public weather feeds. Instead of guessing from a single town-level
            forecast, Cirque calibrates snowfall across Base, Mid, and Summit elevations
            with realistic uncertainty ranges.
          </p>
        </header>

        <section aria-label="Cirque summary" className="pb-10">
          <Card>
            <dl className="grid divide-y divide-border/50 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              {ABOUT_FACTS.map((fact) => (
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
              1. How Forecasts Work
            </h2>
            <p className="max-w-[68ch] text-sm leading-relaxed text-ink-secondary">
              Mountain weather changes quickly with altitude. Cirque blends multi-model
              numerical weather prediction consensus with learned snow-liquid ratios and
              elevation-band adjustments so you can see low (p10), expected (p50), and
              high-end (p90) snowfall totals for Base, Mid, and Summit terrain.
            </p>
            <ul className="max-w-[68ch] list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-secondary">
              <li>
                <strong className="font-medium text-ink">Public NWP Feeds:</strong> NOAA
                HRRR (3 km), NOAA NBM (2.5 km), ECMWF IFS (9 km), NOAA GFS (13 km), DWD
                ICON, MSC GEM, JMA MSM, and M&eacute;t&eacute;o-France AROME/ARPEGE.
              </li>
              <li>
                <strong className="font-medium text-ink">Ground Truth:</strong> USDA NRCS
                SNOTEL snow water equivalent (WTEQ) and snow depth (SNWD), alongside NOAA
                GHCN-Daily and global mountain stations.
              </li>
            </ul>
          </section>

          <section className="space-y-3 py-7">
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              2. Open Verification &amp; Research
            </h2>
            <p className="max-w-[68ch] text-sm leading-relaxed text-ink-secondary">
              Every model update is scored chronologically against held-out seasons and
              tracked continuously in our live verification ledger. Explore live forecast
              accuracy or read the full technical methodology and open datasets:
            </p>
            <div className="flex flex-wrap gap-3 pt-1 text-sm font-medium">
              <Link
                to="/accuracy"
                className="text-glacier underline-offset-4 hover:underline"
              >
                Accuracy &amp; Verification
              </Link>
              <Link
                to="/research"
                className="text-glacier underline-offset-4 hover:underline"
              >
                Research &amp; White Paper
              </Link>
              <a
                href="https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km"
                target="_blank"
                rel="noopener noreferrer"
                className="text-glacier underline-offset-4 hover:underline"
              >
                Hugging Face Datasets
              </a>
              <a
                href="https://huggingface.co/andrewbierman/cirque-1-edge"
                target="_blank"
                rel="noopener noreferrer"
                className="text-glacier underline-offset-4 hover:underline"
              >
                Hugging Face Weights
              </a>
            </div>
          </section>

          <section className="space-y-3 py-7">
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              3. Privacy &amp; Open Source
            </h2>
            <p className="max-w-[68ch] text-sm leading-relaxed text-ink-secondary">
              Cirque requires no login, collects no personal telemetry, and stores your
              favorite peaks and unit preferences locally on your device. Source code is
              available under GPL-3.0-or-later.
            </p>
            <div className="flex flex-wrap gap-3 pt-1 text-sm font-medium">
              <Link
                to="/dashboard"
                className="text-glacier underline-offset-4 hover:underline"
              >
                Browse All Resorts
              </Link>
              <Link
                to="/privacy"
                className="text-glacier underline-offset-4 hover:underline"
              >
                Privacy Policy
              </Link>
              <a
                href={CIRQUE_GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-glacier underline-offset-4 hover:underline"
              >
                Source on GitHub
              </a>
            </div>
          </section>
        </div>
      </main>
    </EditorialChrome>
  );
}

export default AboutPage;
