import { CIRQUE_GITHUB_URL } from "@/components/site-footer";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatRankingAge } from "@/lib/data-source";
import { usePrefetchResort } from "@/lib/prefetch-resort";
import { Skeleton } from "@/components/ui/skeleton";
import {
  BASE_ELEVATION_FT,
  BASE_ELEVATION_M,
  MID_ELEVATION_FT,
  MID_ELEVATION_M,
  SUMMIT_ELEVATION_FT,
  SUMMIT_ELEVATION_M,
  type ElevationAscentDomRefs,
  type ElevationStageChapter,
  type ElevationStageKey,
  getNextAscentStageIndex,
  useElevationAscent,
} from "@/lib/use-elevation-ascent";
import { useNow } from "@/lib/use-now";
import { formatElevation, formatSnow, type UnitSystem } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { CompareResortItem } from "@cirque/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Compass, Mountain } from "lucide-react";
import { type KeyboardEvent, type RefObject, memo, useCallback, useRef } from "react";

const QUICK_JUMP_RESORTS: ReadonlyArray<{ label: string; slug: string }> = [
  { label: "Alta", slug: "alta" },
  { label: "Jackson Hole", slug: "jackson-hole" },
  { label: "Mt. Superior", slug: "mt-superior" },
  { label: "Chamonix", slug: "chamonix" },
  { label: "Niseko", slug: "niseko" },
];

// Stable initial inline style references so React never clobbers rAF-driven DOM transforms on stage transitions.
const INITIAL_LAYER_STYLE = { transform: "translate3d(0, 0.00px, 0)" } as const;
const INITIAL_BEACON_STYLE = { transform: "translate3d(0, 304.0px, 0)" } as const;
const INITIAL_RAIL_STYLE = { transform: "scaleX(0.0500)" } as const;

export const LandingHeroSection = memo(function LandingHeroSection() {
  const prefetchResort = usePrefetchResort();

  return (
    <section aria-labelledby="landing-hero-title" className="space-y-6 pb-10 sm:pb-14">
      <h1
        id="landing-hero-title"
        className="max-w-4xl text-4xl font-semibold tracking-tight text-ink sm:text-6xl sm:leading-[1.04]"
      >
        The best mountain snow data, completely free.
      </h1>

      <p className="max-w-[65ch] text-base leading-relaxed text-ink-secondary sm:text-xl">
        Real snowfall ranges, snow quality, and wind risk from base to summit—verified
        daily against real mountain snow stakes, with zero paywalls or ads.
      </p>

      <div className="flex flex-wrap items-center gap-3 pt-1">
        <Link
          to="/forecast/$slug"
          params={{ slug: "alta" }}
          onMouseEnter={() => prefetchResort("alta")}
          onFocus={() => prefetchResort("alta")}
          className="inline-flex h-11 items-center gap-2 rounded-full bg-ink px-6 text-sm font-medium text-surface shadow-sm transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
        >
          Open Forecast
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
        <Link
          to="/map"
          className="inline-flex h-11 items-center gap-2 rounded-full border border-border-strong bg-surface px-6 text-sm font-medium text-ink shadow-2xs transition-colors hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
        >
          <Compass className="h-4 w-4 text-glacier" aria-hidden="true" />
          Explore 3D Map
        </Link>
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
            to="/forecast/$slug"
            params={{ slug: resort.slug }}
            onMouseEnter={() => prefetchResort(resort.slug)}
            onFocus={() => prefetchResort(resort.slug)}
            className="cirque-glass-pill inline-flex h-8 items-center px-3.5 text-xs font-medium text-ink transition-colors hover:border-glacier/50 hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            {resort.label}
          </Link>
        ))}
      </nav>
    </section>
  );
});

function TelemetryChapterContent({
  chapter,
  isInteractive,
}: {
  chapter: ElevationStageChapter;
  isInteractive: boolean;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-glacier tabular-nums">
          {chapter.bandTitle} · {chapter.elevationLabel}
        </span>
      </div>

      <h3 className="text-xl font-semibold tracking-tight text-ink sm:text-2xl">
        {chapter.title}
      </h3>

      <p className="text-sm leading-relaxed text-ink-secondary">
        {chapter.description}
      </p>

      <dl className="divide-y divide-border/70 border-t border-border/70 pt-1">
        {chapter.specs.map((spec) => (
          <div
            key={spec.label}
            className="flex items-baseline justify-between gap-4 py-2.5 text-xs"
          >
            <dt className="text-ink-muted">{spec.label}</dt>
            <dd className="font-medium text-ink tabular-nums">{spec.value}</dd>
          </div>
        ))}
      </dl>

      {chapter.links && chapter.links.length > 0 && (
        <div className="flex flex-wrap items-center gap-4 pt-1">
          {chapter.links.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              tabIndex={isInteractive ? undefined : -1}
              className="inline-flex items-center gap-1 text-xs font-medium text-glacier underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              {item.label}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function AscentMountainSvg({
  activeStageKey,
  unit,
  domRefs,
  summitParallaxY,
  midParallaxY,
  baseParallaxY,
  contourDashOffset,
  beaconY,
  railScale,
}: {
  activeStageKey: ElevationStageKey;
  unit: UnitSystem;
  domRefs?: ElevationAscentDomRefs;
  summitParallaxY: number;
  midParallaxY: number;
  baseParallaxY: number;
  contourDashOffset: number;
  beaconY: number;
  railScale: number;
}) {
  const summitLabel = formatElevation(SUMMIT_ELEVATION_M, unit, SUMMIT_ELEVATION_FT);
  const midLabel = formatElevation(MID_ELEVATION_M, unit, MID_ELEVATION_FT);
  const baseLabel = formatElevation(BASE_ELEVATION_M, unit, BASE_ELEVATION_FT);

  return (
    <div className="relative overflow-hidden rounded-2xl border border-border/70 bg-surface-subtle/60 md:col-span-7">
      <svg
        viewBox="0 0 720 420"
        className="h-56 w-full sm:h-72 md:h-[360px]"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="cirque-sky-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--cirque-glacier)" stopOpacity="0.16" />
            <stop offset="100%" stopColor="var(--cirque-glacier)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="cirque-summit-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--cirque-glacier)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--cirque-ink)" stopOpacity="0.06" />
          </linearGradient>
          <linearGradient id="cirque-mid-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--cirque-alpine)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--cirque-ink)" stopOpacity="0.1" />
          </linearGradient>
          <linearGradient id="cirque-base-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--cirque-ink)" stopOpacity="0.18" />
            <stop offset="100%" stopColor="var(--cirque-ink)" stopOpacity="0.28" />
          </linearGradient>
        </defs>

        <rect x="0" y="0" width="720" height="420" fill="url(#cirque-sky-grad)" />

        <g className="text-ink-muted" fontSize="11" fontWeight="500">
          <line x1="20" y1="104" x2="700" y2="104" stroke="var(--cirque-border-strong)" strokeDasharray="4 6" />
          <text x="24" y="96" fill="currentColor">Summit {summitLabel}</text>
          <line x1="20" y1="212" x2="700" y2="212" stroke="var(--cirque-border-strong)" strokeDasharray="4 6" />
          <text x="24" y="204" fill="currentColor">Mid {midLabel}</text>
          <line x1="20" y1="304" x2="700" y2="304" stroke="var(--cirque-border-strong)" strokeDasharray="4 6" />
          <text x="24" y="296" fill="currentColor">Base {baseLabel}</text>
        </g>

        <g
          ref={domRefs?.summitLayerRef}
          style={domRefs ? INITIAL_LAYER_STYLE : { transform: `translate3d(0, ${summitParallaxY.toFixed(2)}px, 0)` }}
        >
          <path
            d="M 0 360 L 115 248 L 220 198 L 325 124 L 408 82 L 492 146 L 598 112 L 720 220 L 720 420 L 0 420 Z"
            fill="url(#cirque-summit-grad)"
          />
          <path
            d="M 115 248 L 220 198 L 325 124 L 408 82 L 492 146 L 598 112 L 720 220"
            fill="none"
            stroke="var(--cirque-glacier)"
            strokeWidth={activeStageKey === "summit" ? 2.2 : 1.2}
            strokeOpacity={activeStageKey === "summit" ? 0.92 : 0.45}
          />
        </g>

        <g fill="none" stroke="var(--cirque-glacier)">
          <path
            ref={domRefs?.contourPrimaryRef}
            d="M 48 278 Q 210 218 372 178 T 690 210"
            strokeWidth="1.5"
            strokeOpacity="0.55"
            strokeDasharray="680"
            strokeDashoffset={domRefs ? 260 : contourDashOffset}
          />
          <path
            ref={domRefs?.contourSecondaryRef}
            d="M 78 318 Q 260 258 430 226 T 684 252"
            strokeWidth="1.25"
            strokeOpacity="0.42"
            strokeDasharray="660"
            strokeDashoffset={domRefs ? 195 : Math.round(contourDashOffset * 0.75)}
          />
        </g>

        <g
          ref={domRefs?.midLayerRef}
          style={domRefs ? INITIAL_LAYER_STYLE : { transform: `translate3d(0, ${midParallaxY.toFixed(2)}px, 0)` }}
        >
          <path
            d="M 0 375 L 92 276 L 198 228 L 310 250 L 420 184 L 542 224 L 642 192 L 720 264 L 720 420 L 0 420 Z"
            fill="url(#cirque-mid-grad)"
          />
          <path
            d="M 0 375 L 92 276 L 198 228 L 310 250 L 420 184 L 542 224 L 642 192 L 720 264"
            fill="none"
            stroke="var(--cirque-alpine)"
            strokeWidth={activeStageKey === "mid" ? 2.2 : 1.2}
            strokeOpacity={activeStageKey === "mid" ? 0.92 : 0.45}
          />
        </g>

        <g
          ref={domRefs?.baseLayerRef}
          style={domRefs ? INITIAL_LAYER_STYLE : { transform: `translate3d(0, ${baseParallaxY.toFixed(2)}px, 0)` }}
        >
          <path
            d="M 0 342 L 136 306 L 268 326 L 392 288 L 520 314 L 638 294 L 720 328 L 720 420 L 0 420 Z"
            fill="url(#cirque-base-grad)"
          />
          <path
            d="M 0 342 L 136 306 L 268 326 L 392 288 L 520 314 L 638 294 L 720 328"
            fill="none"
            stroke="var(--cirque-ink)"
            strokeWidth={activeStageKey === "base" ? 2 : 1.1}
            strokeOpacity={activeStageKey === "base" ? 0.72 : 0.32}
          />
        </g>

        <g
          ref={domRefs?.beaconLayerRef}
          style={domRefs ? INITIAL_BEACON_STYLE : { transform: `translate3d(0, ${beaconY.toFixed(1)}px, 0)` }}
        >
          <line x1="20" y1="0" x2="700" y2="0" stroke="var(--cirque-glacier)" strokeWidth="1.5" strokeOpacity="0.7" />
          <circle cx="408" cy="0" r="5.5" fill="var(--cirque-surface)" stroke="var(--cirque-glacier)" strokeWidth="2.5" />
        </g>
      </svg>

      <div className="border-t border-border/60 px-4 py-2.5">
        <div className="h-1 w-full overflow-hidden rounded-full bg-border-strong/50" aria-hidden="true">
          <div
            ref={domRefs?.railBarRef}
            className="h-full w-full origin-left rounded-full bg-glacier"
            style={domRefs ? INITIAL_RAIL_STYLE : { transform: `scaleX(${railScale.toFixed(4)})` }}
          />
        </div>
      </div>
    </div>
  );
}

export interface LandingAscentStageProps {
  stageSectionRef: RefObject<HTMLElement | null>;
  domRefs?: ElevationAscentDomRefs;
  chapters: ReadonlyArray<ElevationStageChapter>;
  activeStageKey: ElevationStageKey;
  currentElevationLabel: string;
  elevationRangeLabel: string;
  unit: UnitSystem;
  onSelectStage: (stage: ElevationStageChapter) => void;
  summitParallaxY: number;
  midParallaxY: number;
  baseParallaxY: number;
  contourDashOffset: number;
  beaconY: number;
  railScale: number;
}

export const LandingAscentStage = memo(function LandingAscentStage({
  stageSectionRef,
  domRefs,
  chapters,
  activeStageKey,
  currentElevationLabel,
  elevationRangeLabel,
  unit,
  onSelectStage,
  summitParallaxY,
  midParallaxY,
  baseParallaxY,
  contourDashOffset,
  beaconY,
  railScale,
}: LandingAscentStageProps) {
  const stageButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleStageKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const currentIdx = chapters.findIndex((c) => c.key === activeStageKey);
      const nextIdx = getNextAscentStageIndex(
        currentIdx === -1 ? 0 : currentIdx,
        event.key,
        chapters.length,
      );
      if (nextIdx === null) return;
      const nextStage = chapters[nextIdx];
      if (!nextStage) return;
      event.preventDefault();
      onSelectStage(nextStage);
      stageButtonRefs.current[nextIdx]?.focus();
    },
    [activeStageKey, chapters, onSelectStage],
  );

  return (
    <section
      ref={stageSectionRef}
      aria-labelledby="ascent-stage-heading"
      className="relative pb-12 md:h-[260vh] md:pb-0"
    >
      <div className="flex flex-col justify-center gap-4 md:sticky md:top-16 md:h-[calc(100vh-4rem)] md:py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2
              id="ascent-stage-heading"
              className="inline-flex items-center gap-2 text-lg font-semibold tracking-tight text-ink sm:text-xl"
            >
              <Mountain className="h-4 w-4 text-glacier" aria-hidden="true" />
              <span>Elevation Ascent</span>
            </h2>
            <span
              ref={domRefs?.altitudeReadoutRef}
              data-testid="ascent-altitude-readout"
              className="text-sm font-semibold text-glacier tabular-nums"
            >
              {currentElevationLabel}
            </span>
            <span className="text-xs text-ink-muted tabular-nums">{elevationRangeLabel}</span>
          </div>

          <div
            role="group"
            aria-label="Elevation ascent stages"
            onKeyDown={handleStageKeyDown}
            className="inline-flex flex-wrap items-center gap-1.5 rounded-full border border-border-strong/80 bg-surface-subtle/80 p-1"
          >
            {chapters.map((stage, idx) => {
              const isActive = stage.key === activeStageKey;
              return (
                <button
                  key={stage.key}
                  ref={(node) => {
                    stageButtonRefs.current[idx] = node;
                  }}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => onSelectStage(stage)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                    isActive ? "bg-surface text-ink shadow-xs" : "text-ink-muted hover:text-ink",
                  )}
                >
                  <span>{stage.pillLabel}</span>
                  <span className="hidden sm:inline">{stage.elevationLabel}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="cirque-glass alpine-depth-card relative overflow-hidden rounded-3xl p-4 sm:p-6">
          <div className="grid gap-5 md:grid-cols-12 md:items-center md:gap-6">
            <AscentMountainSvg
              activeStageKey={activeStageKey}
              unit={unit}
              domRefs={domRefs}
              summitParallaxY={summitParallaxY}
              midParallaxY={midParallaxY}
              baseParallaxY={baseParallaxY}
              contourDashOffset={contourDashOffset}
              beaconY={beaconY}
              railScale={railScale}
            />

            <div className="cirque-glass hidden p-6 md:col-span-5 md:grid">
              {chapters.map((chapter) => {
                const isActive = chapter.key === activeStageKey;
                return (
                  <div
                    key={chapter.key}
                    aria-hidden={!isActive}
                    className={cn(
                      "[grid-area:1/1] transition-all duration-300 ease-out",
                      isActive ? "opacity-100 translate-y-0" : "pointer-events-none opacity-0 translate-y-2",
                    )}
                  >
                    <TelemetryChapterContent chapter={chapter} isInteractive={isActive} />
                  </div>
                );
              })}
            </div>

            <div className="flex flex-col gap-4 md:hidden">
              {chapters.map((chapter) => (
                <div key={chapter.key} className="cirque-liquid-card p-5">
                  <TelemetryChapterContent chapter={chapter} isInteractive />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});

/** Self-contained ascent stage isolating scroll-driven stage transitions from `LandingPage`. */
export const LandingAscentController = memo(function LandingAscentController({
  unit,
}: {
  unit: UnitSystem;
}) {
  const ascent = useElevationAscent(unit);

  return (
    <LandingAscentStage
      stageSectionRef={ascent.stageSectionRef}
      domRefs={ascent.domRefs}
      chapters={ascent.chapters}
      activeStageKey={ascent.activeStageKey}
      currentElevationLabel={ascent.currentElevationLabel}
      elevationRangeLabel={ascent.elevationRangeLabel}
      unit={unit}
      onSelectStage={ascent.handleSelectStage}
      summitParallaxY={ascent.summitParallaxY}
      midParallaxY={ascent.midParallaxY}
      baseParallaxY={ascent.baseParallaxY}
      contourDashOffset={ascent.contourDashOffset}
      beaconY={ascent.beaconY}
      railScale={ascent.railScale}
    />
  );
});

const LandingForecastAge = memo(function LandingForecastAge({
  stormLeaders,
  explicitAge,
}: {
  stormLeaders: CompareResortItem[];
  explicitAge?: string | null;
}) {
  const now = useNow();
  const age = explicitAge !== undefined ? explicitAge : formatRankingAge(stormLeaders, now);
  if (!age) return null;
  return (
    <p data-testid="forecast-made" className="mr-auto text-xs text-ink-muted tabular-nums">
      {age}
    </p>
  );
});

export const LandingStormLeadersSection = memo(function LandingStormLeadersSection({
  isPending,
  stormLeaders,
  forecastAge,
  unit,
}: {
  isPending: boolean;
  stormLeaders: CompareResortItem[];
  forecastAge?: string | null;
  unit: UnitSystem;
}) {
  const prefetchResort = usePrefetchResort();

  return (
    <section aria-labelledby="storm-leaders-heading" className="pt-4 pb-10 sm:pt-6 sm:pb-12">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="storm-leaders-heading" className="text-lg font-semibold tracking-tight text-ink sm:text-xl">
          Live 48-hour storm leaders
        </h2>
        <LandingForecastAge stormLeaders={stormLeaders} explicitAge={forecastAge} />
        <Link
          to="/compare"
          className="inline-flex items-center gap-1 text-xs font-medium text-glacier underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
        >
          Full storm comparison
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>

      <Card className="cirque-glass overflow-hidden">
        {isPending ? (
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
                to="/forecast/$slug"
                params={{ slug: item.slug }}
                onMouseEnter={() => prefetchResort(item.slug)}
                onFocus={() => prefetchResort(item.slug)}
                className="group flex flex-col justify-between gap-5 p-5 transition-colors hover:bg-surface-subtle/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glacier sm:p-6"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-base font-semibold tracking-tight text-ink transition-colors group-hover:text-glacier">
                      {item.name}
                    </p>
                    <p className="truncate text-xs text-ink-muted">{item.region}</p>
                  </div>
                  <Badge variant={item.powderScore >= 8 ? "glacier" : "secondary"} className="shrink-0 tabular-nums">
                    {item.powderScore.toFixed(1)} score
                  </Badge>
                </div>

                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-2xl font-semibold tracking-tight text-ink tabular-nums">
                    {formatSnow(item.snow48h.p50Cm, unit)}
                    <span className="ml-1.5 text-xs font-normal text-ink-muted">48h mid</span>
                  </p>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-glacier">
                    Open
                    <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                  </span>
                </div>
              </Link>
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-5 text-sm text-ink-secondary">
            <span>Storm rankings are unavailable right now.</span>
            <Link to="/compare" className="font-medium text-glacier underline-offset-4 hover:underline">
              Open comparison table
            </Link>
          </div>
        )}
      </Card>
    </section>
  );
});

export const LandingOpenSourceCtaSection = memo(function LandingOpenSourceCtaSection() {
  return (
    <section aria-labelledby="opensource-telemetry-heading" className="py-6 sm:py-10">
      <div className="cirque-liquid-card grid gap-6 p-6 sm:p-8 md:grid-cols-12 md:items-center md:gap-8">
        <div className="space-y-3 md:col-span-7">
          <h2 id="opensource-telemetry-heading" className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            Open-source forecasts, checked against real snow stakes.
          </h2>
          <p className="max-w-[65ch] text-sm leading-relaxed text-ink-secondary sm:text-base">
            Built in the open (GPL v3) from public weather models and verified every
            day against real mountain sensors—no ads, no paywalls.
          </p>
        </div>

        <div className="flex flex-col gap-3 md:col-span-5 md:items-end">
          <div className="flex flex-wrap gap-2.5 md:justify-end">
            <Link
              to="/dashboard"
              className="inline-flex h-10 items-center gap-2 rounded-full bg-ink px-5 text-sm font-medium text-surface shadow-xs transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              Open Dashboard
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <a
              href={CIRQUE_GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-10 items-center gap-1.5 rounded-full border border-border-strong bg-surface px-4 text-sm font-medium text-ink transition-colors hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              GitHub (GPL v3)
              <ArrowUpRight className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
            </a>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-ink-secondary md:justify-end">
            <Link to="/forecast/$slug" params={{ slug: "alta" }} className="transition-colors hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier">
              Forecast
            </Link>
            <Link to="/map" className="transition-colors hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier">
              3D Map
            </Link>
            <Link to="/accuracy" className="transition-colors hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier">
              SNOTEL Accuracy
            </Link>
            <Link to="/privacy" className="transition-colors hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier">
              Privacy Policy
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
});
