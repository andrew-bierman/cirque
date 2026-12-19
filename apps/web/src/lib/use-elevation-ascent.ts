import { type UnitSystem, fToC, formatElevation } from "@/lib/units";
import { useEffect, useMemo, useRef, useState } from "react";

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

function getActiveStageKey(progress: number): ElevationStageKey {
  if (progress >= 0.72) return "summit";
  if (progress >= 0.34) return "mid";
  return "base";
}

function formatWetBulbBoundary(unit: UnitSystem): string {
  if (unit === "imperial") {
    return `Wet-bulb ${WET_BULB_F.toFixed(1)} °F`;
  }
  return `Wet-bulb ${fToC(WET_BULB_F).toFixed(1)} °C`;
}

export function getElevationChapters(unit: UnitSystem): ReadonlyArray<ElevationStageChapter> {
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
  return `${formatElevation(BASE_ELEVATION_M, unit, BASE_ELEVATION_FT)} → ${formatElevation(SUMMIT_ELEVATION_M, unit, SUMMIT_ELEVATION_FT)}`;
}

/** Tracks scroll-driven elevation ascent progress, reduced-motion state, and parallax offsets. */
export function useElevationAscent(unit: UnitSystem = "imperial") {
  const [stageProgress, setStageProgress] = useState(0);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [isDesktopViewport, setIsDesktopViewport] = useState(true);
  const [manualStageKey, setManualStageKey] = useState<ElevationStageKey>("base");
  const stageSectionRef = useRef<HTMLElement | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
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

  const chapters = useMemo(() => getElevationChapters(unit), [unit]);

  const useScrollStage = isDesktopViewport && !prefersReducedMotion;
  const activeStageKey = useScrollStage
    ? getActiveStageKey(stageProgress)
    : manualStageKey;

  const activeChapter =
    chapters.find((c) => c.key === activeStageKey) ?? chapters[0];

  const effectiveProgress = useScrollStage ? stageProgress : activeChapter.targetProgress;

  const currentElevationLabel = formatAscentElevation(effectiveProgress, unit);
  const elevationRangeLabel = formatAscentElevationRange(unit);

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

  const summitParallaxY = prefersReducedMotion ? 0 : -effectiveProgress * 18;
  const midParallaxY = prefersReducedMotion ? 0 : -effectiveProgress * 10;
  const baseParallaxY = prefersReducedMotion ? 0 : -effectiveProgress * 4;
  const contourDashOffset = prefersReducedMotion
    ? 0
    : Math.round((1 - effectiveProgress) * 260);
  const beaconY = 304 - effectiveProgress * 198;
  const railScale = 0.05 + effectiveProgress * 0.95;

  return {
    stageSectionRef,
    chapters,
    activeStageKey,
    currentElevationLabel,
    elevationRangeLabel,
    handleSelectStage,
    summitParallaxY,
    midParallaxY,
    baseParallaxY,
    contourDashOffset,
    beaconY,
    railScale,
  };
}
