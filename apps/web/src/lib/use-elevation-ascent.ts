import { useEffect, useRef, useState } from "react";

export type ElevationStageKey = "base" | "mid" | "summit";

export interface ElevationStageChapter {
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

export const ELEVATION_CHAPTERS: ReadonlyArray<ElevationStageChapter> = [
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

/** Tracks scroll-driven elevation ascent progress, reduced-motion state, and parallax offsets. */
export function useElevationAscent() {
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

  const useScrollStage = isDesktopViewport && !prefersReducedMotion;
  const activeStageKey = useScrollStage
    ? getActiveStageKey(stageProgress)
    : manualStageKey;

  const activeChapter =
    ELEVATION_CHAPTERS.find((c) => c.key === activeStageKey) ?? ELEVATION_CHAPTERS[0];

  const effectiveProgress = useScrollStage ? stageProgress : activeChapter.targetProgress;

  const currentElevationFt = Math.round(
    BASE_ELEVATION_FT + effectiveProgress * (SUMMIT_ELEVATION_FT - BASE_ELEVATION_FT),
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
    activeStageKey,
    currentElevationFt,
    handleSelectStage,
    summitParallaxY,
    midParallaxY,
    baseParallaxY,
    contourDashOffset,
    beaconY,
    railScale,
  };
}
