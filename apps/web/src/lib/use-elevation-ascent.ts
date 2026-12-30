import { type UnitSystem, fToC, formatElevation } from "@/lib/units";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";

export type ElevationStageKey = "base" | "mid" | "summit";

export interface ElevationStageChapter {
  key: ElevationStageKey;
  pillLabel: string;
  bandTitle: string;
  elevationLabel: string;
  elevationFt: number;
  elevationM: number;
  targetProgress: number;
  title: string;
  description: string;
  specs: ReadonlyArray<{ label: string; value: string }>;
  links?: ReadonlyArray<{ label: string; to: "/map" | "/accuracy" }>;
}

export interface AscentVisualMetrics {
  summitParallaxY: number;
  midParallaxY: number;
  baseParallaxY: number;
  contourDashOffset: number;
  beaconY: number;
  railScale: number;
}

export interface ElevationAscentDomRefs {
  altitudeReadoutRef: RefObject<HTMLSpanElement | null>;
  summitLayerRef: RefObject<SVGGElement | null>;
  midLayerRef: RefObject<SVGGElement | null>;
  baseLayerRef: RefObject<SVGGElement | null>;
  contourPrimaryRef: RefObject<SVGPathElement | null>;
  contourSecondaryRef: RefObject<SVGPathElement | null>;
  beaconLayerRef: RefObject<SVGGElement | null>;
  railBarRef: RefObject<HTMLDivElement | null>;
}

export const BASE_ELEVATION_FT = 8530;
export const BASE_ELEVATION_M = 2600;
export const MID_ELEVATION_FT = 9662;
export const MID_ELEVATION_M = 2945;
export const SUMMIT_ELEVATION_FT = 11068;
export const SUMMIT_ELEVATION_M = 3374;
const FREEZING_LEVEL_FT = 7940;
const FREEZING_LEVEL_M = 2420;
const WET_BULB_F = 33.2;
const STICKY_TOP_OFFSET_PX = 64;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function getActiveStageKey(progress: number): ElevationStageKey {
  if (progress >= 0.72) return "summit";
  if (progress >= 0.34) return "mid";
  return "base";
}

export function computeAscentVisualMetrics(
  progress: number,
  prefersReducedMotion: boolean,
): AscentVisualMetrics {
  const clamped = clamp01(progress);
  return {
    summitParallaxY: prefersReducedMotion ? 0 : -clamped * 18,
    midParallaxY: prefersReducedMotion ? 0 : -clamped * 10,
    baseParallaxY: prefersReducedMotion ? 0 : -clamped * 4,
    contourDashOffset: prefersReducedMotion ? 0 : Math.round((1 - clamped) * 260),
    beaconY: 304 - clamped * 198,
    railScale: 0.05 + clamped * 0.95,
  };
}

export function getNextAscentStageIndex(
  currentIndex: number,
  key: string,
  count: number,
): number | null {
  if (count <= 0) return null;
  if (key === "ArrowRight" || key === "ArrowDown") return (currentIndex + 1) % count;
  if (key === "ArrowLeft" || key === "ArrowUp") return (currentIndex - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

function formatWetBulbBoundary(unit: UnitSystem): string {
  if (unit === "imperial") {
    return `Wet-bulb ${WET_BULB_F.toFixed(1)} °F`;
  }
  return `Wet-bulb ${fToC(WET_BULB_F).toFixed(1)} °C`;
}

function buildElevationChapters(unit: UnitSystem): ReadonlyArray<ElevationStageChapter> {
  return [
    {
      key: "base",
      pillLabel: "Base",
      bandTitle: "Base",
      elevationLabel: formatElevation(BASE_ELEVATION_M, unit, BASE_ELEVATION_FT),
      elevationFt: BASE_ELEVATION_FT,
      elevationM: BASE_ELEVATION_M,
      targetProgress: 0,
      title: "Know the Rain–Snow Line Before Lifts Spin",
      description:
        "Valley temperatures often lie during wet storms. Cirque tracks humidity and cooling down to the base so you know whether it's snowing to the parking lot or turning to rain.",
      specs: [
        { label: "Phase boundary", value: formatWetBulbBoundary(unit) },
        {
          label: "Freezing level",
          value: formatElevation(FREEZING_LEVEL_M, unit, FREEZING_LEVEL_FT),
        },
        { label: "Base crystal density", value: "11:1 SLR" },
      ],
    },
    {
      key: "mid",
      pillLabel: "Mid",
      bandTitle: "Mid-Mountain",
      elevationLabel: formatElevation(MID_ELEVATION_M, unit, MID_ELEVATION_FT),
      elevationFt: MID_ELEVATION_FT,
      elevationM: MID_ELEVATION_M,
      targetProgress: 0.446,
      title: "Honest Ranges & Real Snow Quality",
      description:
        "Instead of one brittle guess, Cirque blends 5 weather models to show the likely snow range and whether the storm will fall as light blower powder or heavy coastal snow.",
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
      elevationLabel: formatElevation(SUMMIT_ELEVATION_M, unit, SUMMIT_ELEVATION_FT),
      elevationFt: SUMMIT_ELEVATION_FT,
      elevationM: SUMMIT_ELEVATION_M,
      targetProgress: 1,
      title: "Ridge Winds, 3D Terrain & Live Proof",
      description:
        "Check upper-mountain wind-hold risk, slope steepness, and aspect on a 3D winter map—scored every day against real mountain snow stakes.",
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
}

const ELEVATION_CHAPTERS_BY_UNIT: Record<UnitSystem, ReadonlyArray<ElevationStageChapter>> = {
  imperial: buildElevationChapters("imperial"),
  metric: buildElevationChapters("metric"),
};

const ELEVATION_RANGE_BY_UNIT: Record<UnitSystem, string> = {
  imperial: `${formatElevation(BASE_ELEVATION_M, "imperial", BASE_ELEVATION_FT)} → ${formatElevation(SUMMIT_ELEVATION_M, "imperial", SUMMIT_ELEVATION_FT)}`,
  metric: `${formatElevation(BASE_ELEVATION_M, "metric", BASE_ELEVATION_FT)} → ${formatElevation(SUMMIT_ELEVATION_M, "metric", SUMMIT_ELEVATION_FT)}`,
};

export function getElevationChapters(unit: UnitSystem): ReadonlyArray<ElevationStageChapter> {
  return ELEVATION_CHAPTERS_BY_UNIT[unit];
}

export function formatAscentElevation(progress: number, unit: UnitSystem): string {
  const clamped = clamp01(progress);
  const elevationFt = Math.round(
    BASE_ELEVATION_FT + clamped * (SUMMIT_ELEVATION_FT - BASE_ELEVATION_FT),
  );
  const elevationM = Math.round(
    BASE_ELEVATION_M + clamped * (SUMMIT_ELEVATION_M - BASE_ELEVATION_M),
  );
  return formatElevation(elevationM, unit, elevationFt);
}

export function formatAscentElevationRange(unit: UnitSystem): string {
  return ELEVATION_RANGE_BY_UNIT[unit];
}

function measureSectionProgress(el: HTMLElement): number {
  const rect = el.getBoundingClientRect();
  const viewportSpan = Math.max(1, window.innerHeight - STICKY_TOP_OFFSET_PX);
  const travel = Math.max(1, rect.height - viewportSpan);
  return clamp01((STICKY_TOP_OFFSET_PX - rect.top) / travel);
}

function applyAscentDomStyles(
  domRefs: ElevationAscentDomRefs,
  progress: number,
  unit: UnitSystem,
  prefersReducedMotion: boolean,
): void {
  const metrics = computeAscentVisualMetrics(progress, prefersReducedMotion);
  if (domRefs.altitudeReadoutRef.current) {
    const label = formatAscentElevation(progress, unit);
    if (domRefs.altitudeReadoutRef.current.textContent !== label) {
      domRefs.altitudeReadoutRef.current.textContent = label;
    }
  }
  if (domRefs.summitLayerRef.current) {
    domRefs.summitLayerRef.current.style.transform = `translate3d(0, ${metrics.summitParallaxY.toFixed(2)}px, 0)`;
  }
  if (domRefs.midLayerRef.current) {
    domRefs.midLayerRef.current.style.transform = `translate3d(0, ${metrics.midParallaxY.toFixed(2)}px, 0)`;
  }
  if (domRefs.baseLayerRef.current) {
    domRefs.baseLayerRef.current.style.transform = `translate3d(0, ${metrics.baseParallaxY.toFixed(2)}px, 0)`;
  }
  if (domRefs.contourPrimaryRef.current) {
    domRefs.contourPrimaryRef.current.setAttribute(
      "stroke-dashoffset",
      String(metrics.contourDashOffset),
    );
  }
  if (domRefs.contourSecondaryRef.current) {
    domRefs.contourSecondaryRef.current.setAttribute(
      "stroke-dashoffset",
      String(Math.round(metrics.contourDashOffset * 0.75)),
    );
  }
  if (domRefs.beaconLayerRef.current) {
    domRefs.beaconLayerRef.current.style.transform = `translate3d(0, ${metrics.beaconY.toFixed(1)}px, 0)`;
  }
  if (domRefs.railBarRef.current) {
    domRefs.railBarRef.current.style.transform = `scaleX(${metrics.railScale.toFixed(4)})`;
  }
}

/**
 * Tracks scroll-driven elevation ascent progress, reduced-motion state, and parallax offsets.
 * Continuous 60fps scroll transforms and altitude text update directly via DOM refs so React
 * only re-renders on the two discrete stage boundary crossings (`base` <-> `mid` <-> `summit`).
 */
export function useElevationAscent(unit: UnitSystem = "imperial") {
  const [scrollStageKey, setScrollStageKey] = useState<ElevationStageKey>("base");
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [isDesktopViewport, setIsDesktopViewport] = useState(true);
  const [manualStageKey, setManualStageKey] = useState<ElevationStageKey>("base");
  const stageSectionRef = useRef<HTMLElement | null>(null);
  const altitudeReadoutRef = useRef<HTMLSpanElement | null>(null);
  const summitLayerRef = useRef<SVGGElement | null>(null);
  const midLayerRef = useRef<SVGGElement | null>(null);
  const baseLayerRef = useRef<SVGGElement | null>(null);
  const contourPrimaryRef = useRef<SVGPathElement | null>(null);
  const contourSecondaryRef = useRef<SVGPathElement | null>(null);
  const beaconLayerRef = useRef<SVGGElement | null>(null);
  const railBarRef = useRef<HTMLDivElement | null>(null);

  const domRefs = useMemo<ElevationAscentDomRefs>(
    () => ({
      altitudeReadoutRef,
      summitLayerRef,
      midLayerRef,
      baseLayerRef,
      contourPrimaryRef,
      contourSecondaryRef,
      beaconLayerRef,
      railBarRef,
    }),
    [],
  );

  const scrollProgressRef = useRef(0);
  const unitRef = useRef<UnitSystem>(unit);
  const reducedMotionRef = useRef(prefersReducedMotion);
  const desktopRef = useRef(isDesktopViewport);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    unitRef.current = unit;
    reducedMotionRef.current = prefersReducedMotion;
    desktopRef.current = isDesktopViewport;
  }, [unit, prefersReducedMotion, isDesktopViewport]);

  useEffect(() => {
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const desktopQuery = window.matchMedia("(min-width: 768px)");

    const updateProgress = () => {
      rafRef.current = null;
      const el = stageSectionRef.current;
      if (!el) return;
      const next = measureSectionProgress(el);
      const prev = scrollProgressRef.current;
      if (Math.abs(next - prev) >= 0.002) {
        scrollProgressRef.current = next;
      }
      const nextKey = getActiveStageKey(scrollProgressRef.current);
      setScrollStageKey((cur) => (cur === nextKey ? cur : nextKey));
      if (desktopRef.current && !reducedMotionRef.current) {
        applyAscentDomStyles(domRefs, scrollProgressRef.current, unitRef.current, false);
      }
    };

    const scheduleUpdate = () => {
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(updateProgress);
    };

    const handleMediaChange = () => {
      reducedMotionRef.current = motionQuery.matches;
      desktopRef.current = desktopQuery.matches;
      setPrefersReducedMotion(motionQuery.matches);
      setIsDesktopViewport(desktopQuery.matches);
      scheduleUpdate();
    };

    handleMediaChange();
    motionQuery.addEventListener("change", handleMediaChange);
    desktopQuery.addEventListener("change", handleMediaChange);
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate, { passive: true });

    return () => {
      motionQuery.removeEventListener("change", handleMediaChange);
      desktopQuery.removeEventListener("change", handleMediaChange);
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [domRefs]);

  const chapters = getElevationChapters(unit);
  const useScrollStage = isDesktopViewport && !prefersReducedMotion;
  const activeStageKey = useScrollStage ? scrollStageKey : manualStageKey;
  const activeChapter = chapters.find((c) => c.key === activeStageKey) ?? chapters[0]!;
  const fallbackProgress = activeChapter.targetProgress;

  useEffect(() => {
    const progress = useScrollStage ? scrollProgressRef.current : fallbackProgress;
    applyAscentDomStyles(domRefs, progress, unit, prefersReducedMotion);
  }, [domRefs, useScrollStage, fallbackProgress, unit, prefersReducedMotion, activeStageKey]);

  const currentElevationLabel = formatAscentElevation(fallbackProgress, unit);
  const elevationRangeLabel = formatAscentElevationRange(unit);

  const handleSelectStage = useCallback((stage: ElevationStageChapter) => {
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
      behavior: reducedMotionRef.current ? "auto" : "smooth",
    });
  }, []);

  const visual = computeAscentVisualMetrics(fallbackProgress, prefersReducedMotion);

  return {
    stageSectionRef,
    domRefs,
    chapters,
    activeStageKey,
    currentElevationLabel,
    elevationRangeLabel,
    handleSelectStage,
    summitParallaxY: visual.summitParallaxY,
    midParallaxY: visual.midParallaxY,
    baseParallaxY: visual.baseParallaxY,
    contourDashOffset: visual.contourDashOffset,
    beaconY: visual.beaconY,
    railScale: visual.railScale,
  };
}
