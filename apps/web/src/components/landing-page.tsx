import {
  AlpineParallaxScene,
  TopographicSectionDivider,
  useAlpineParallax,
} from "@/components/alpine-parallax-scene";
import { EditorialChrome } from "@/components/editorial-chrome";
import {
  LandingAscentStage,
  LandingHeroSection,
  LandingOpenSourceCtaSection,
  LandingStormLeadersSection,
} from "@/components/landing-sections";
import { fetchCompare, fetchLiveVerificationSummary } from "@/lib/api";
import { HOLDOUT_METRICS } from "@/lib/site-content";
import { unitAtom } from "@/lib/store";
import { useElevationAscent } from "@/lib/use-elevation-ascent";
import { useIsHydrated } from "@/lib/use-hydrated";
import { useNow } from "@/lib/use-now";
import { formatRankingAge } from "@/lib/data-source";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useAtomValue } from "jotai";
import { ArrowRight } from "lucide-react";
import { useMemo, useRef } from "react";

function LandingVerificationSection({ isHydrated }: { isHydrated: boolean }) {
  const liveSummaryQuery = useQuery({
    queryKey: ["live-verification-summary"],
    queryFn: ({ signal }) => fetchLiveVerificationSummary({ signal }),
    staleTime: 1000 * 60 * 10,
    retry: false,
  });

  const metrics = useMemo(() => {
    if (!isHydrated) {
      return HOLDOUT_METRICS;
    }
    const live = liveSummaryQuery.data?.data;
    const cirque = live?.models.find((model) => model.modelId === "cirque");
    if (!live || live.source !== "d1" || live.sampleCount <= 0 || !cirque || cirque.coverage80pct === null) {
      return HOLDOUT_METRICS;
    }
    const nbm = live.models.find((model) => model.modelId === "noaa_nbm");
    const coveragePct = (cirque.coverage80pct * 100).toFixed(1);
    const nbmComparison = nbm ? ` vs ${nbm.maeCm.toFixed(2)} cm NOAA NBM` : "";

    return HOLDOUT_METRICS.map((metric) =>
      metric.label === "Live verification ledger"
        ? {
            label: "Live ledger coverage",
            value: `${coveragePct}% in range`,
            detail: `Measured across ${live.sampleCount.toLocaleString("en-US")} live scored windows (${cirque.maeCm.toFixed(2)} cm MAE, ${cirque.crpsCm.toFixed(2)} cm CRPS${nbmComparison}).`,
          }
        : metric,
    );
  }, [isHydrated, liveSummaryQuery.data]);

  return (
    <section
      aria-labelledby="verification-ledger-heading"
      className="pt-4 pb-10 sm:pt-6 sm:pb-12"
    >
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <div className="space-y-1">
          <h2
            id="verification-ledger-heading"
            className="text-lg font-semibold tracking-tight text-ink sm:text-xl"
          >
            Verified against mountain snowpack stations
          </h2>
          <p className="max-w-[65ch] text-sm text-ink-secondary">
            Every forecast pairs expected snowfall and snow quality with a confidence range, checked against real mountain sensors.
          </p>
        </div>
        <Link
          to="/accuracy"
          className="inline-flex items-center gap-1 text-xs font-medium text-glacier underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
        >
          View accuracy ledger
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>

      <div className="cirque-glass overflow-hidden">
        <dl className="grid grid-cols-1 divide-y divide-border/60 sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
          {metrics.map((metric) => (
            <div
              key={metric.label}
              className="flex flex-col justify-between gap-2 p-5 sm:border-b sm:border-border/60 sm:odd:border-r sm:odd:border-border/60 lg:border-b-0 lg:odd:border-r-0 sm:p-6"
            >
              <dt className="text-xs font-medium text-ink-muted">{metric.label}</dt>
              <dd className="text-base font-semibold tracking-tight text-ink tabular-nums sm:text-lg">
                {metric.value}
              </dd>
              <dd className="mt-1 text-xs leading-relaxed text-ink-secondary">{metric.detail}</dd>
            </div>
          ))}
        </dl>

        <details className="group border-t border-border/60 px-5 py-3.5 sm:px-6">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-xs font-medium text-ink-secondary transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
            <span>Model weights, 700 hPa physics &amp; CRPS scoring</span>
            <span className="text-glacier transition-transform group-open:rotate-90" aria-hidden="true">
              <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </summary>
          <div className="mt-3 grid gap-4 border-t border-border/40 pt-3 text-xs leading-relaxed text-ink-secondary sm:grid-cols-3">
            <div>
              <p className="font-semibold text-ink">Upper-air &amp; terrain physics</p>
              <p className="mt-1">
                Combines HRRR, NBM, ECMWF IFS, and GFS with slope, aspect, and 700 hPa dendritic growth zone (DGZ) temperatures.
              </p>
            </div>
            <div>
              <p className="font-semibold text-ink">Conformal p10–p90 intervals</p>
              <p className="mt-1">
                Quantile MLP weights run in under 5 ms in Cloudflare Workers and output calibrated p10–p90 snowfall bounds scored by CRPS.
              </p>
            </div>
            <div>
              <p className="font-semibold text-ink">Zero-leakage holdout</p>
              <p className="mt-1">
                Chronological 2024–25 holdout splits keep training and verification storms strictly separated before weights ship.
              </p>
            </div>
          </div>
        </details>
      </div>
    </section>
  );
}

/** Apple-style sticky scroll-driven Elevation Ascent landing page. */
export function LandingPage() {
  const storedUnit = useAtomValue(unitAtom);
  const isHydrated = useIsHydrated();
  const effectiveUnit = isHydrated ? storedUnit : "imperial";
  const parallaxRootRef = useRef<HTMLDivElement | null>(null);

  useAlpineParallax(parallaxRootRef);
  const ascent = useElevationAscent(effectiveUnit);

  const now = useNow();
  const compareQuery = useQuery({
    queryKey: ["compare"],
    queryFn: ({ signal }) => fetchCompare({ signal }),
    staleTime: 1000 * 60 * 10,
  });

  const stormLeaders = useMemo(() => {
    const items = compareQuery.data?.data ?? [];
    return [...items]
      .sort((a, b) => b.snow48h.p50Cm - a.snow48h.p50Cm || b.powderScore - a.powderScore)
      .slice(0, 3);
  }, [compareQuery.data]);

  return (
    <EditorialChrome>
      <div ref={parallaxRootRef} className="alpine-parallax-root relative overflow-x-clip">
        <AlpineParallaxScene />

        <main id="main-content" tabIndex={-1} className="relative z-10 mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
          <LandingHeroSection />

          <LandingAscentStage
            stageSectionRef={ascent.stageSectionRef}
            chapters={ascent.chapters}
            activeStageKey={ascent.activeStageKey}
            currentElevationLabel={ascent.currentElevationLabel}
            elevationRangeLabel={ascent.elevationRangeLabel}
            unit={effectiveUnit}
            onSelectStage={ascent.handleSelectStage}
            summitParallaxY={ascent.summitParallaxY}
            midParallaxY={ascent.midParallaxY}
            baseParallaxY={ascent.baseParallaxY}
            contourDashOffset={ascent.contourDashOffset}
            beaconY={ascent.beaconY}
            railScale={ascent.railScale}
          />

          <TopographicSectionDivider variant="ridge" />

          <LandingStormLeadersSection
            isPending={!isHydrated || compareQuery.isPending}
            stormLeaders={isHydrated ? stormLeaders : []}
            forecastAge={formatRankingAge(stormLeaders, now)}
            unit={effectiveUnit}
          />

          <TopographicSectionDivider variant="contour" />

          <LandingVerificationSection isHydrated={isHydrated} />

          <TopographicSectionDivider variant="contour" />

          <LandingOpenSourceCtaSection />
        </main>
      </div>
    </EditorialChrome>
  );
}

export default LandingPage;
