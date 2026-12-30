import { type UnitSystem, formatSnow, getSnowQualityMeta } from "@/lib/units";
import type { BandForecast } from "@cirque/contracts";

export const WIND_RISK_VARIANT = {
  low: "alpine",
  moderate: "amber",
  high: "rose",
} as const;

export const STORM_SLAB_SNOW_THRESHOLD_CM = 30;
export const STORM_SLAB_WIND_THRESHOLD_KPH = 40;

export interface StormSlabAdvisory {
  active: boolean;
  snow24hCm: number;
  maxWind24hKph: number;
}

export function getStormSlabAdvisory(
  bandForecast: BandForecast,
): StormSlabAdvisory {
  const snow24hCm = bandForecast.snow24h.p50Cm;
  const hourly = bandForecast.hourly;
  const limit = hourly.length < 24 ? hourly.length : 24;
  let maxHourlyWindKph = 0;
  for (let i = 0; i < limit; i += 1) {
    const windKph = hourly[i]!.windKph;
    if (windKph > maxHourlyWindKph) {
      maxHourlyWindKph = windKph;
    }
  }
  const maxWind24hKph = Math.max(
    bandForecast.currentWindKph,
    maxHourlyWindKph,
    bandForecast.daily[0]?.windMaxKph ?? 0,
  );

  return {
    active:
      snow24hCm >= STORM_SLAB_SNOW_THRESHOLD_CM &&
      maxWind24hKph >= STORM_SLAB_WIND_THRESHOLD_KPH,
    snow24hCm,
    maxWind24hKph,
  };
}

export async function copyForecastUrl(url: string): Promise<boolean> {
  if (!url) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(url);
      return true;
    } catch {
      // Fall back to execCommand below when Clipboard API is unavailable or blocked.
    }
  }
  if (typeof document !== "undefined") {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = url;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      textarea.style.pointerEvents = "none";
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }
  return false;
}

export function formatBriefingHeadline(
  bandForecast: BandForecast,
  bandLabel: string,
  unit: UnitSystem,
): string {
  const qualityText =
    bandForecast.snowQuality === "dry"
      ? "snow"
      : getSnowQualityMeta(bandForecast.snowQuality).label.toLowerCase();
  return bandForecast.snow24h.p50Cm >= 2
    ? `${formatSnow(bandForecast.snow24h.p50Cm, unit)} of ${qualityText} forecast at ${bandLabel} over the next 24h.`
    : `Dry conditions at ${bandLabel} with ${formatSnow(bandForecast.snow7d.p50Cm, unit)} in the 7-day outlook.`;
}
