import { EditorialChrome, type EditorialFooterLink } from "@/components/EditorialChrome";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchCompare } from "@/lib/api";
import { unitAtom } from "@/lib/store";
import { formatSnow } from "@/lib/units";
import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useAtomValue } from "jotai";
import { ArrowRight, ArrowUpRight, Compass, Mountain } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

const GITHUB_URL = "https://github.com/andrew-bierman/cirque";

const QUICK_JUMP_RESORTS: ReadonlyArray<{ label: string; slug: string }> = [
  { label: "Alta", slug: "alta" },
  { label: "Jackson Hole", slug: "jackson-hole" },
  { label: "Mt. Superior", slug: "mt-superior" },
  { label: "Chamonix", slug: "chamonix" },
  { label: "Niseko", slug: "niseko" },
];

const LANDING_FOOTER_LINKS: ReadonlyArray<EditorialFooterLink> = [
  { label: "Dashboard", to: "/dashboard" },
  { label: "Open Forecast", to: "/forecast/$slug", params: { slug: "alta" } },
  { label: "3D Map", to: "/map" },
  { label: "Accuracy", to: "/accuracy" },
  { label: "Privacy Policy", to: "/privacy" },
  { label: "GitHub", href: GITHUB_URL, external: true },
];

type ElevationStageKey = "base" | "mid" | "summit";

interface ElevationStageChapter {
  key: ElevationStageKey;
  pillLabel: string;
  bandTitle: string;
  elevationLabel: string;
  elevationFt: number;
  targetProgress: number;
  title: string;
  description: string;
  specs: ReadonlyArray<{ label: string; value: string }>;
  links?: ReadonlyArray<{ label: string; to: "/map" | "/accuracy" }>;
}

const ELEVATION_CHAPTERS: ReadonlyArray<ElevationStageChapter> = [
  {
    key: "base",
    pillLabel: "Base",
    bandTitle: "Base",
    elevationLabel: "8,530 ft",
    elevationFt: 8530,
    targetProgress: 0,
    title: "Live Snow Line & Wet-Bulb Physics",
    description:
      "Valley air temperatures mislead during saturated storms. Cirque computes wet-bulb temperature and lapse rates down to base elevation to find the rain-snow line before lifts open.",
    specs: [
      { label: "Phase boundary", value: "Wet-bulb 33.2 °F" },
      { label: "Freezing level", value: "7,940 ft" },
      { label: "Base crystal density", value: "11:1 SLR" },
    ],
  },
  {
    key: "mid",
    pillLabel: "Mid",
    bandTitle: "Mid-Mountain",
    elevationLabel: "9,662 ft",
    elevationFt: 9662,
    targetProgress: 0.446,
    title: "Multi-Model Consensus & Learned SLR",
    description:
      "Cirque blends ECMWF IFS, NOAA HRRR, NBM, DWD ICON, and GFS into calibrated p10/p50/p90 bands, adjusting snow-to-liquid ratio by elevation from wet coastal snow to dry powder.",
    specs: [
      { label: "NWP ensemble", value: "5 global & mesoscale feeds" },
      { label: "Spread calibration", value: "p10 / p50 / p90" },
      { label: "Learned SLR", value: "14:1 – 18:1" },
    ],
  },
  {
    key: "summit",
    pillLabel: "Summit",
    bandTitle: "Summit",
    elevationLabel: "11,068 ft",
    elevationFt: 11068,
    targetProgress: 1,
    title: "FATMAP-Style Winter 3D & Provable SNOTEL Accuracy",
    description:
      "Inspect summit ridge gusts, 30°–45° avalanche terrain shading, and snow-line contours on a 3D winter map, scored continuously against SNOTEL and mountain weather stations.",
    specs: [
      { label: "3D winter terrain", value: "Slope angle & aspect" },
      { label: "Live contour overlay", value: "Dynamic snow line" },
      { label: "Verification", value: "Continuous SNOTEL MAE" },
    ],
    links: [
      { label: "Explore 3D Map", to: "/map" },
      { label: "Accuracy Scorecard", to: "/accuracy" },
    ],
  },
];

const BASE_ELEVATION_FT = 8530;
const SUMMIT_ELEVATION_FT = 11068;
const STICKY_TOP_OFFSET_PX = 64;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function getActiveStageKey(progress: number): ElevationStageKey {
  if (progress >= 0.72) return "summit";
  if (progress >= 0.34) return "mid";
  return "base";
}

interface TelemetryChapterContentProps {
  chapter: ElevationStageChapter;
  isInteractive: boolean;
}

function TelemetryChapterContent({
  chapter,
  isInteractive,
}: TelemetryChapterContentProps) {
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

/** Apple-style sticky scroll-driven Elevation Ascent landing page. */
export function LandingPage() {
  const storedUnit = useAtomValue(unitAtom);
  const [isHydrated, setIsHydrated] = useState(false);
  const unit = isHydrated ? storedUnit : "imperial";
  const [stageProgress, setStageProgress] = useState(0);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [isDesktopViewport, setIsDesktopViewport] = useState(true);
  const [manualStageKey, setManualStageKey] =
    useState<ElevationStageKey>("base");
  const stageSectionRef = useRef<HTMLElement | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    setIsHydrated(true);
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const desktopQuery = window.matchMedia("(min-width: 768px)");
    const handleMediaChange = () => {
      setPrefersReducedMotion(motionQuery.matches);
      setIsDesktopViewport(desktopQuery.matches);
    };
    handleMediaChange();
    motionQuery.addEventListener("change", handleMediaChange);
    desktopQuery.addEventListener("change", handleMediaChange);

    const updateProgress = () => {
      rafRef.current = null;
      const el = stageSectionRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const viewportSpan = Math.max(1, window.innerHeight - STICKY_TOP_OFFSET_PX);
      const travel = Math.max(1, rect.height - viewportSpan);
      const next = clamp01((STICKY_TOP_OFFSET_PX - rect.top) / travel);
      setStageProgress((prev) => (Math.abs(next - prev) >= 0.002 ? next : prev));
    };

    const scheduleUpdate = () => {
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(updateProgress);
    };

    updateProgress();
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate, { passive: true });

    return () => {
      motionQuery.removeEventListener("change", handleMediaChange);
      desktopQuery.removeEventListener("change", handleMediaChange);
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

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

  const useScrollStage = isDesktopViewport && !prefersReducedMotion;
  const activeStageKey = useScrollStage
    ? getActiveStageKey(stageProgress)
    : manualStageKey;

  const activeChapter =
    ELEVATION_CHAPTERS.find((c) => c.key === activeStageKey) ??
    ELEVATION_CHAPTERS[0];

  const effectiveProgress = useScrollStage
    ? stageProgress
    : activeChapter.targetProgress;

  const currentElevationFt = Math.round(
    BASE_ELEVATION_FT +
      effectiveProgress * (SUMMIT_ELEVATION_FT - BASE_ELEVATION_FT),
  );

  const handleSelectStage = (stage: ElevationStageChapter) => {
    setManualStageKey(stage.key);
    const el = stageSectionRef.current;
    if (!el || window.innerWidth < 768) {
      return;
    }
    const rect = el.getBoundingClientRect();
    const viewportSpan = Math.max(1, window.innerHeight - STICKY_TOP_OFFSET_PX);
    const travel = Math.max(1, rect.height - viewportSpan);
    const targetScrollY =
      window.scrollY +
      rect.top -
      STICKY_TOP_OFFSET_PX +
      stage.targetProgress * travel;

    window.scrollTo({
      top: Math.max(0, targetScrollY),
      behavior: prefersReducedMotion ? "auto" : "smooth",
    });
  };

  // Mountain SVG parallax & contour animation values
  const summitParallaxY = prefersReducedMotion ? 0 : -effectiveProgress * 18;
  const midParallaxY = prefersReducedMotion ? 0 : -effectiveProgress * 10;
  const baseParallaxY = prefersReducedMotion ? 0 : -effectiveProgress * 4;
  const contourDashOffset = prefersReducedMotion
    ? 0
    : Math.round((1 - effectiveProgress) * 260);
  const beaconY = 304 - effectiveProgress * 198;
  const railScale = 0.05 + effectiveProgress * 0.95;

  return (
    <EditorialChrome footerLinks={LANDING_FOOTER_LINKS}>
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          opacity: prefersReducedMotion ? 0.28 : 0.18 + effectiveProgress * 0.65,
          transform: prefersReducedMotion
            ? "translate3d(0, 0, 0)"
            : `translate3d(0, ${(-effectiveProgress * 22).toFixed(1)}px, 0)`,
          backgroundImage:
            "radial-gradient(115% 65% at 50% 0%, rgba(14, 165, 233, 0.16) 0%, rgba(30, 64, 175, 0.07) 52%, transparent 84%)",
        }}
      />

      <main className="relative z-10 mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
        {/* 1. Above-the-fold Hero */}
        <section
          aria-labelledby="landing-hero-title"
          className="space-y-6 pb-10 sm:pb-14"
        >
          <h1
            id="landing-hero-title"
            className="max-w-4xl text-4xl font-semibold tracking-tight text-ink sm:text-6xl sm:leading-[1.04]"
          >
            Mountain snow forecasts, calibrated by elevation.
          </h1>

          <p className="max-w-[65ch] text-base leading-relaxed text-ink-secondary sm:text-xl">
            Cirque combines multi-model NWP consensus with learned snow-liquid
            ratios across Base, Mid, and Summit elevations. Free, open-source,
            and verified against SNOTEL for alpine skiing and backcountry travel.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              to="/forecast/$slug"
              params={{ slug: "alta" }}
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
                className="cirque-glass-pill inline-flex h-8 items-center px-3.5 text-xs font-medium text-ink transition-colors hover:border-glacier/50 hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
              >
                {resort.label}
              </Link>
            ))}
          </nav>
        </section>

        {/* 2. Sticky Scroll-Driven Elevation Ascent Stage */}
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
                  data-testid="ascent-altitude-readout"
                  className="text-sm font-semibold text-glacier tabular-nums"
                >
                  {currentElevationFt.toLocaleString("en-US")} ft
                </span>
                <span className="text-xs text-ink-muted tabular-nums">
                  8,530 ft → 11,068 ft
                </span>
              </div>

              <div
                role="group"
                aria-label="Elevation ascent stages"
                className="inline-flex flex-wrap items-center gap-1.5 rounded-full border border-border-strong/80 bg-surface-subtle/80 p-1"
              >
                {ELEVATION_CHAPTERS.map((stage) => {
                  const isActive = stage.key === activeStageKey;
                  return (
                    <button
                      key={stage.key}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => handleSelectStage(stage)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                        isActive
                          ? "bg-surface text-ink shadow-xs"
                          : "text-ink-muted hover:text-ink",
                      )}
                    >
                      <span>{stage.pillLabel}</span>
                      <span className="hidden sm:inline">{stage.elevationLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="relative overflow-hidden rounded-3xl border border-border bg-surface/85 p-4 shadow-sm sm:p-6">
              <div className="grid gap-5 md:grid-cols-12 md:items-center md:gap-6">
                {/* Layered Alpine Mountain Silhouette SVG */}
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

                    {/* Elevation band reference lines */}
                    <g className="text-ink-muted" fontSize="11" fontWeight="500">
                      <line
                        x1="20"
                        y1="104"
                        x2="700"
                        y2="104"
                        stroke="var(--cirque-border-strong)"
                        strokeDasharray="4 6"
                      />
                      <text x="24" y="96" fill="currentColor">
                        Summit 11,068 ft
                      </text>

                      <line
                        x1="20"
                        y1="212"
                        x2="700"
                        y2="212"
                        stroke="var(--cirque-border-strong)"
                        strokeDasharray="4 6"
                      />
                      <text x="24" y="204" fill="currentColor">
                        Mid 9,662 ft
                      </text>

                      <line
                        x1="20"
                        y1="304"
                        x2="700"
                        y2="304"
                        stroke="var(--cirque-border-strong)"
                        strokeDasharray="4 6"
                      />
                      <text x="24" y="296" fill="currentColor">
                        Base 8,530 ft
                      </text>
                    </g>

                    {/* Summit Ridge (furthest back) */}
                    <g
                      style={{
                        transform: `translate3d(0, ${summitParallaxY.toFixed(2)}px, 0)`,
                      }}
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

                    {/* Animated elevation contour lines */}
                    <g fill="none" stroke="var(--cirque-glacier)">
                      <path
                        d="M 48 278 Q 210 218 372 178 T 690 210"
                        strokeWidth="1.5"
                        strokeOpacity="0.55"
                        strokeDasharray="680"
                        strokeDashoffset={contourDashOffset}
                      />
                      <path
                        d="M 78 318 Q 260 258 430 226 T 684 252"
                        strokeWidth="1.25"
                        strokeOpacity="0.42"
                        strokeDasharray="660"
                        strokeDashoffset={Math.round(contourDashOffset * 0.75)}
                      />
                    </g>

                    {/* Mid-Mountain Ridge */}
                    <g
                      style={{
                        transform: `translate3d(0, ${midParallaxY.toFixed(2)}px, 0)`,
                      }}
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

                    {/* Base Ridge (foreground) */}
                    <g
                      style={{
                        transform: `translate3d(0, ${baseParallaxY.toFixed(2)}px, 0)`,
                      }}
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

                    {/* Live Ascending Snow-Line Beacon */}
                    <g
                      style={{
                        transform: `translate3d(0, ${beaconY.toFixed(1)}px, 0)`,
                      }}
                    >
                      <line
                        x1="20"
                        y1="0"
                        x2="700"
                        y2="0"
                        stroke="var(--cirque-glacier)"
                        strokeWidth="1.5"
                        strokeOpacity="0.7"
                      />
                      <circle
                        cx="408"
                        cy="0"
                        r="5.5"
                        fill="var(--cirque-surface)"
                        stroke="var(--cirque-glacier)"
                        strokeWidth="2.5"
                      />
                    </g>
                  </svg>

                  {/* Bottom Ascent Progress Bar */}
                  <div className="border-t border-border/60 px-4 py-2.5">
                    <div
                      className="h-1 w-full overflow-hidden rounded-full bg-border-strong/50"
                      aria-hidden="true"
                    >
                      <div
                        className="h-full w-full origin-left rounded-full bg-glacier"
                        style={{
                          transform: `scaleX(${railScale.toFixed(4)})`,
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* Desktop: Glassmorphic Apple Telemetry Card transitioning across 3 chapters */}
                <div className="cirque-glass hidden p-6 md:col-span-5 md:grid">
                  {ELEVATION_CHAPTERS.map((chapter) => {
                    const isActive = chapter.key === activeStageKey;
                    return (
                      <div
                        key={chapter.key}
                        aria-hidden={!isActive}
                        className={cn(
                          "[grid-area:1/1] transition-all duration-300 ease-out",
                          isActive
                            ? "opacity-100 translate-y-0"
                            : "pointer-events-none opacity-0 translate-y-2",
                        )}
                      >
                        <TelemetryChapterContent
                          chapter={chapter}
                          isInteractive={isActive}
                        />
                      </div>
                    );
                  })}
                </div>

                {/* Mobile: Clean Stacked Cards */}
                <div className="flex flex-col gap-4 md:hidden">
                  {ELEVATION_CHAPTERS.map((chapter) => (
                    <div
                      key={chapter.key}
                      className="cirque-liquid-card p-5"
                    >
                      <TelemetryChapterContent
                        chapter={chapter}
                        isInteractive={true}
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 3. Live 48-Hour Storm Leaders */}
        <section
          aria-labelledby="storm-leaders-heading"
          className="pt-8 pb-12 sm:pt-12 sm:pb-16"
        >
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <h2
              id="storm-leaders-heading"
              className="text-lg font-semibold tracking-tight text-ink sm:text-xl"
            >
              Live 48-hour storm leaders
            </h2>
            <Link
              to="/compare"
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
                    to="/forecast/$slug"
                    params={{ slug: item.slug }}
                    className="group flex flex-col justify-between gap-5 p-5 transition-colors hover:bg-surface-subtle/50 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-glacier sm:p-6"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-base font-semibold tracking-tight text-ink transition-colors group-hover:text-glacier">
                          {item.name}
                        </p>
                        <p className="truncate text-xs text-ink-muted">
                          {item.region}
                        </p>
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
                <span>Storm rankings are unavailable right now.</span>
                <Link
                  to="/compare"
                  className="font-medium text-glacier underline-offset-4 hover:underline"
                >
                  Open comparison table
                </Link>
              </div>
            )}
          </Card>
        </section>

        {/* 4. Open-Source Telemetry & Power-User CTA */}
        <section
          aria-labelledby="opensource-telemetry-heading"
          className="border-t border-border py-10 sm:py-12"
        >
          <div className="grid gap-6 md:grid-cols-12 md:items-center md:gap-8">
            <div className="space-y-3 md:col-span-7">
              <h2
                id="opensource-telemetry-heading"
                className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl"
              >
                Open-source telemetry and SNOTEL verification.
              </h2>
              <p className="max-w-[65ch] text-sm leading-relaxed text-ink-secondary sm:text-base">
                GPL v3 forecast pipeline combining multi-model NWP consensus,
                elevation-band downscaling, and chronological SNOTEL holdout
                benchmarks.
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
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-10 items-center gap-1.5 rounded-full border border-border-strong bg-surface px-4 text-sm font-medium text-ink transition-colors hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                >
                  GitHub (GPL v3)
                  <ArrowUpRight className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
                </a>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-ink-secondary md:justify-end">
                <Link
                  to="/forecast/$slug"
                  params={{ slug: "alta" }}
                  className="transition-colors hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                >
                  Forecast
                </Link>
                <Link
                  to="/map"
                  className="transition-colors hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                >
                  3D Map
                </Link>
                <Link
                  to="/accuracy"
                  className="transition-colors hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                >
                  SNOTEL Accuracy
                </Link>
                <Link
                  to="/privacy"
                  className="transition-colors hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                >
                  Privacy Policy
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>
    </EditorialChrome>
  );
}

export default LandingPage;
