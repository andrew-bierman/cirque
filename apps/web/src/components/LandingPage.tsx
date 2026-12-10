import { EditorialChrome } from "@/components/EditorialChrome";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchCompare } from "@/lib/api";
import { formatSnow, loadUnitSystem } from "@/lib/units";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { useMemo, useState } from "react";

const GITHUB_URL = "https://github.com/andrew-bierman/cirque";

const QUICK_JUMP_RESORTS: ReadonlyArray<{ label: string; slug: string }> = [
  { label: "Alta", slug: "alta" },
  { label: "Jackson Hole", slug: "jackson-hole" },
  { label: "Mt. Superior", slug: "mt-superior" },
  { label: "Chamonix", slug: "chamonix" },
  { label: "Niseko", slug: "niseko" },
];

const LANDING_FOOTER_LINKS = [
  { label: "Open Forecast", to: "/" as const },
  { label: "Privacy Policy", to: "/privacy" as const },
  { label: "GitHub", href: GITHUB_URL, external: true as const },
];

/** Usage-first landing page explaining Cirque's elevation-calibrated forecasts. */
export function LandingPage() {
  const [unit] = useState(() => loadUnitSystem());

  const compareQuery = useQuery({
    queryKey: ["compare"],
    queryFn: ({ signal }) => fetchCompare({ signal }),
    staleTime: 1000 * 60 * 10,
  });

  const stormLeaders = useMemo(() => {
    const items = compareQuery.data?.data ?? [];
    return [...items]
      .sort(
        (a, b) =>
          b.snow48h.p50Cm - a.snow48h.p50Cm || b.powderScore - a.powderScore,
      )
      .slice(0, 3);
  }, [compareQuery.data]);

  return (
    <EditorialChrome footerLinks={LANDING_FOOTER_LINKS}>
      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-16">
        <section
          aria-labelledby="landing-hero-title"
          className="space-y-6 pb-12 sm:pb-16"
        >
          <h1
            id="landing-hero-title"
            className="max-w-3xl text-3xl font-semibold tracking-tight text-ink sm:text-5xl sm:leading-[1.08]"
          >
            Mountain snow forecasts, calibrated by elevation.
          </h1>

          <p className="max-w-[65ch] text-base leading-relaxed text-ink-secondary sm:text-lg">
            Cirque combines multi-model NWP consensus with learned snow-liquid ratios
            across Base, Mid, and Summit elevations—built for alpine skiers and
            backcountry travel, free, open-source, and without paywalls.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              to="/"
              className="inline-flex h-10 items-center gap-2 rounded-full bg-ink px-5 text-sm font-medium text-surface shadow-xs transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              Open Live Forecast
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-10 items-center gap-2 rounded-full border border-border-strong bg-surface px-5 text-sm font-medium text-ink transition-colors hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              GitHub &amp; Apple Apps
              <ArrowUpRight className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
            </a>
          </div>

          <nav
            aria-label="Quick-jump resort forecasts"
            className="flex flex-wrap items-center gap-2 pt-2"
          >
            <span className="mr-1 text-xs font-medium text-ink-muted">
              Jump to forecast:
            </span>
            {QUICK_JUMP_RESORTS.map((resort) => (
              <Link
                key={resort.slug}
                to="/"
                search={{ resort: resort.slug, tab: "forecast" }}
                className="cirque-glass-pill inline-flex h-8 items-center px-3.5 text-xs font-medium text-ink transition-colors hover:border-glacier/50 hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
              >
                {resort.label}
              </Link>
            ))}
          </nav>
        </section>

        <section aria-labelledby="storm-leaders-heading" className="pb-12 sm:pb-16">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <h2
              id="storm-leaders-heading"
              className="text-lg font-semibold tracking-tight text-ink"
            >
              Live 48-hour storm leaders
            </h2>
            <Link
              to="/"
              search={{ tab: "compare" }}
              className="inline-flex items-center gap-1 text-xs font-medium text-glacier underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              Full storm comparison
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>

          <Card>
            {compareQuery.isPending ? (
              <div className="grid divide-y divide-border/50 md:grid-cols-3 md:divide-x md:divide-y-0">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="space-y-4 p-5 sm:p-6">
                    <div className="space-y-2">
                      <Skeleton className="h-5 w-36" />
                      <Skeleton className="h-3.5 w-24" />
                    </div>
                    <Skeleton className="h-7 w-28" />
                  </div>
                ))}
              </div>
            ) : stormLeaders.length > 0 ? (
              <div className="grid divide-y divide-border/50 md:grid-cols-3 md:divide-x md:divide-y-0">
                {stormLeaders.map((item) => (
                  <Link
                    key={item.slug}
                    to="/"
                    search={{ resort: item.slug, tab: "forecast" }}
                    className="group flex flex-col justify-between gap-5 p-5 transition-colors hover:bg-surface-subtle/50 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-glacier sm:p-6"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-base font-semibold tracking-tight text-ink transition-colors group-hover:text-glacier">
                          {item.name}
                        </p>
                        <p className="truncate text-xs text-ink-muted">{item.region}</p>
                      </div>
                      <Badge
                        variant={item.powderScore >= 8 ? "glacier" : "secondary"}
                        className="shrink-0 tabular-nums"
                      >
                        {item.powderScore.toFixed(1)} score
                      </Badge>
                    </div>

                    <div className="flex items-baseline justify-between gap-3">
                      <p className="text-2xl font-semibold tracking-tight text-ink tabular-nums">
                        {formatSnow(item.snow48h.p50Cm, unit)}
                        <span className="ml-1.5 text-xs font-normal text-ink-muted">
                          48h mid
                        </span>
                      </p>
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-glacier">
                        Open
                        <ArrowRight
                          className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5"
                          aria-hidden="true"
                        />
                      </span>
                    </div>
                  </Link>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-5 text-sm text-ink-secondary">
                <span>Live storm rankings are currently unavailable.</span>
                <Link
                  to="/"
                  search={{ tab: "compare" }}
                  className="font-medium text-glacier underline-offset-4 hover:underline"
                >
                  Open comparison table
                </Link>
              </div>
            )}
          </Card>
        </section>

        <section
          aria-label="How Cirque models mountain weather"
          className="divide-y divide-border border-t border-border"
        >
          <div className="grid gap-3 py-8 md:grid-cols-12 md:gap-8 sm:py-10">
            <h2 className="text-lg font-semibold tracking-tight text-ink md:col-span-5">
              Base, Mid &amp; Summit Precision
            </h2>
            <p className="max-w-[65ch] text-sm leading-relaxed text-ink-secondary md:col-span-7">
              Valley weather stations miss what happens three thousand feet higher. Cirque
              models lapse-rate temperature gradients, freezing levels, and learned
              snow-liquid ratios independently across Base, Mid, and Summit bands so
              accumulation totals and crystal density match where you actually ski.
            </p>
          </div>

          <div className="grid gap-3 py-8 md:grid-cols-12 md:gap-8 sm:py-10">
            <h2 className="text-lg font-semibold tracking-tight text-ink md:col-span-5">
              Open NWP Ensemble &amp; SNOTEL Verification
            </h2>
            <div className="max-w-[65ch] space-y-3 md:col-span-7">
              <p className="text-sm leading-relaxed text-ink-secondary">
                Every forecast blends ECMWF IFS, NOAA HRRR, NBM, DWD ICON, and GFS into a
                calibrated p10/p50/p90 ensemble and continuously scores model error against
                live SNOTEL and mountain telemetry stations.
              </p>
              <Link
                to="/"
                search={{ tab: "accuracy" }}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-glacier underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
              >
                Inspect live accuracy scorecard
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          </div>

          <div className="grid gap-3 py-8 md:grid-cols-12 md:gap-8 sm:py-10">
            <h2 className="text-lg font-semibold tracking-tight text-ink md:col-span-5">
              Native Apple + Web, Free &amp; Private
            </h2>
            <div className="max-w-[65ch] space-y-3 md:col-span-7">
              <p className="text-sm leading-relaxed text-ink-secondary">
                Built as native SwiftUI apps for iOS, iPadOS, and macOS with WidgetKit
                alongside this open web client. No subscriptions, no accounts, and no
                cross-app tracking.
              </p>
              <div className="flex flex-wrap items-center gap-5 text-sm font-medium">
                <Link
                  to="/privacy"
                  className="text-glacier underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                >
                  Read Privacy Policy
                </Link>
                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-ink-secondary underline-offset-4 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                >
                  View source on GitHub
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>
    </EditorialChrome>
  );
}

export default LandingPage;
