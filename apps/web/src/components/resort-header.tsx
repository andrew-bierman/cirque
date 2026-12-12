import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { SavedMountain } from "@/lib/store";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSnowInterval,
  formatTemp,
  formatWind,
  getSnowQualityMeta,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type {
  BandForecast,
  ElevationBandKey,
  ForecastResponse,
  Resort,
} from "@cirque/contracts";
import {
  AlertTriangle,
  Bookmark,
  Check,
  ChevronDown,
  Compass,
  Share2,
  Snowflake,
  Wind,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

export interface ResortHeaderProps {
  resort: Resort;
  forecast: ForecastResponse;
  selectedBand: ElevationBandKey;
  onSelectBand: (band: ElevationBandKey) => void;
  unit: UnitSystem;
  isSaved?: boolean;
  onToggleSave?: () => void;
  resorts?: Resort[];
  selectedSlug?: string;
  onSelectResort?: (slug: string) => void;
  savedMountains?: SavedMountain[];
  onSelectSavedMountain?: (mountain: SavedMountain) => void;
  activePointId?: string;
  pointLocationName?: string;
}

const POINT_SENTINEL = "__point__";

const BAND_ORDER: ElevationBandKey[] = ["base", "mid", "summit"];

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
  const hourly24h = bandForecast.hourly.slice(0, 24);
  const maxHourlyWindKph = hourly24h.reduce(
    (max, point) => Math.max(max, point.windKph),
    0,
  );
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

export function ResortHeader({
  resort,
  forecast,
  selectedBand,
  onSelectBand,
  unit,
  isSaved = false,
  onToggleSave,
  resorts = [],
  selectedSlug = resort.slug,
  onSelectResort,
  savedMountains = [],
  onSelectSavedMountain,
  activePointId,
  pointLocationName,
}: ResortHeaderProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { resortOptions, backcountryOptions } = useMemo(() => {
    const resortList: Resort[] = [];
    const backcountryList: Resort[] = [];
    for (const item of resorts) {
      if (item.region.toLowerCase().includes("backcountry")) {
        backcountryList.push(item);
      } else {
        resortList.push(item);
      }
    }
    return { resortOptions: resortList, backcountryOptions: backcountryList };
  }, [resorts]);

  const matchedSavedPoint = useMemo(() => {
    if (!pointLocationName || !activePointId) {
      return undefined;
    }
    return savedMountains.find(
      (m): m is Extract<SavedMountain, { kind: "point" }> =>
        m.kind === "point" && m.id === activePointId,
    );
  }, [activePointId, pointLocationName, savedMountains]);

  const selectorValue = matchedSavedPoint
    ? `saved-point:${matchedSavedPoint.id}`
    : pointLocationName
      ? POINT_SENTINEL
      : selectedSlug;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleShare = async () => {
    const href = typeof window !== "undefined" ? window.location.href : "";
    const ok = await copyForecastUrl(href);
    if (!ok) {
      return;
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 2000);
  };

  const bandForecast: BandForecast = forecast.bands[selectedBand];
  const activeBandMeta = resort.bands[selectedBand];
  const today = bandForecast.daily[0];
  const currentHour = bandForecast.hourly[0];
  const slabAdvisory = getStormSlabAdvisory(bandForecast);

  const snowLineM =
    currentHour?.snowLineM ??
    today?.snowLineMinM ??
    forecast.bands.base.elevationM;

  const powderTier =
    bandForecast.powderScore >= 9
      ? "Deep Powder"
      : bandForecast.powderScore >= 8
        ? "Powder Day"
        : bandForecast.powderScore >= 6.5
          ? "Good Riding"
          : "Steady";

  return (
    <section className="space-y-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
              {forecast.resortName}
            </h1>
            <div className="flex flex-wrap items-center gap-1.5">
              {resorts.length > 0 && onSelectResort && (
                <div className="relative inline-flex items-center">
                  <span
                    aria-hidden="true"
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border-strong/75 bg-surface-subtle/80 px-3 text-xs font-medium text-ink-secondary transition-colors duration-150 hover:bg-surface hover:text-ink dark:border-border dark:bg-surface-subtle/85 dark:hover:border-glacier/40 dark:hover:bg-surface-elevated"
                  >
                    <span>Switch</span>
                    <ChevronDown className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                  </span>
                  <select
                    aria-label="Select resort or backcountry peak"
                    value={selectorValue}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (value === POINT_SENTINEL) return;
                      if (value.startsWith("saved-point:")) {
                        const pointId = value.slice("saved-point:".length);
                        const found = savedMountains.find(
                          (m): m is Extract<SavedMountain, { kind: "point" }> =>
                            m.kind === "point" && m.id === pointId,
                        );
                        if (found && onSelectSavedMountain) {
                          onSelectSavedMountain(found);
                        }
                        return;
                      }
                      onSelectResort(value);
                    }}
                    className="absolute inset-0 h-full w-full cursor-pointer rounded-full opacity-0 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                  >
                    {pointLocationName && !matchedSavedPoint && (
                      <option value={POINT_SENTINEL} disabled>
                        Point: {pointLocationName}
                      </option>
                    )}
                    {savedMountains.length > 0 && (
                      <optgroup label="Saved (this device)">
                        {savedMountains.map((m) =>
                          m.kind === "curated" ? (
                            <option key={`saved-${m.slug}`} value={m.slug}>
                              {m.name} ({m.country})
                            </option>
                          ) : (
                            <option key={`saved-point-${m.id}`} value={`saved-point:${m.id}`}>
                              {m.name}
                              {m.country ? ` (${m.country})` : ""}
                            </option>
                          ),
                        )}
                      </optgroup>
                    )}
                    <optgroup label="Resorts">
                      {resortOptions.map((r) => (
                        <option key={r.slug} value={r.slug}>
                          {r.name} ({r.country})
                        </option>
                      ))}
                    </optgroup>
                    {backcountryOptions.length > 0 && (
                      <optgroup label="Backcountry">
                        {backcountryOptions.map((r) => (
                          <option key={r.slug} value={r.slug}>
                            {r.name} ({r.country})
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
              )}
              {onToggleSave && (
                <button
                  type="button"
                  onClick={onToggleSave}
                  aria-pressed={isSaved}
                  title="Saved locally on this device"
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                    isSaved
                      ? "border-glacier/40 bg-glacier-soft text-glacier"
                      : "border-border-strong/75 bg-surface-subtle/80 text-ink-secondary hover:bg-surface hover:text-ink",
                  )}
                >
                  <Bookmark
                    className={cn("h-3.5 w-3.5", isSaved && "fill-current")}
                    aria-hidden="true"
                  />
                  <span>{isSaved ? "Saved" : "Save"}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleShare}
                title="Copy forecast link"
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                  copied
                    ? "border-glacier/40 bg-glacier-soft text-glacier"
                    : "border-border-strong/75 bg-surface-subtle/80 text-ink-secondary hover:bg-surface hover:text-ink",
                )}
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copied ? "Copied" : "Share"}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <span className="font-medium text-ink-secondary">{forecast.region}</span>
            <span className="text-ink-muted/40" aria-hidden="true">•</span>
            <span className="inline-flex items-center gap-1">
              <Compass className="h-3.5 w-3.5" aria-hidden="true" />
              {resort.primaryAspect} aspect
            </span>
            <span className="text-ink-muted/40" aria-hidden="true">•</span>
            <span className="tabular-nums">
              {activeBandMeta.label} (
              {formatElevation(
                bandForecast.elevationM,
                unit,
                bandForecast.elevationFt,
              )}
              )
            </span>
          </div>
        </div>

        {/* Base / Mid / Summit Pill Segmented Control */}
        <fieldset
          aria-label="Elevation band"
          className="cirque-glass-pill m-0 inline-grid grid-cols-3 p-1"
        >
          {BAND_ORDER.map((bandKey) => {
            const bandInfo = resort.bands[bandKey];
            const active = selectedBand === bandKey;
            return (
              <button
                key={bandKey}
                type="button"
                onClick={() => onSelectBand(bandKey)}
                aria-pressed={active}
                className={cn(
                  "flex flex-col items-center rounded-full px-3.5 py-1.5 text-center transition-all cursor-pointer sm:px-4",
                  active
                    ? "bg-surface text-ink shadow-sm dark:bg-surface-elevated"
                    : "text-ink-muted hover:text-ink",
                )}
              >
                <span className="text-xs font-semibold capitalize">
                  {bandKey}
                </span>
                <span className="text-[11px] text-ink-muted tabular-nums">
                  {formatElevation(
                    bandInfo.elevationM,
                    unit,
                    bandInfo.elevationFt,
                  )}
                </span>
              </button>
            );
          })}
        </fieldset>
      </div>

      {slabAdvisory.active && (
        <div
          role="status"
          data-testid="wind-slab-advisory"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-amber/35 bg-amber/10 px-4 py-2.5 text-xs shadow-2xs backdrop-blur-sm"
        >
          <div className="flex items-start gap-2.5 sm:items-center">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber sm:mt-0"
              aria-hidden="true"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="amber" className="font-semibold">
                Wind-Slab Advisory
              </Badge>
              <span className="font-medium text-ink tabular-nums">
                Rapid storm-slab loading ({formatSnow(slabAdvisory.snow24hCm, unit)} / 24h) + ridge wind transport ({formatWind(slabAdvisory.maxWind24hKph, unit)} sustained).
              </span>
            </div>
          </div>
          <span className="text-[11px] font-medium text-ink-secondary">
            Evaluate leeward wind-loaded slopes carefully.
          </span>
        </div>
      )}

      {/* Calm Apple Weather-style Hero Surface */}
      <Card className="rounded-3xl">
        <div className="grid divide-y divide-border/70 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          {/* Current Conditions */}
          <div className="flex flex-col justify-between gap-4 p-5 sm:p-6 lg:col-span-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-muted">Current Conditions</span>
              <SnowQualityBadge quality={bandForecast.snowQuality} compact />
            </div>

            <div className="flex items-baseline gap-4">
              <span className="text-5xl font-light tracking-tight text-ink tabular-nums sm:text-6xl">
                {formatTemp(bandForecast.currentTempC, unit)}
              </span>
              <div className="space-y-1 text-xs text-ink-secondary tabular-nums">
                {today && (
                  <p className="font-medium text-ink">
                    H: {formatTemp(today.tempMaxC, unit)} &nbsp; L:{" "}
                    {formatTemp(today.tempMinC, unit)}
                  </p>
                )}
                <p className="text-ink-muted">
                  Wind {formatWind(bandForecast.currentWindKph, unit)}
                </p>
              </div>
            </div>

            <p className="text-xs text-ink-muted tabular-nums">
              Overnight {formatSnow(bandForecast.snowOvernightCm, unit)} • Snow line{" "}
              {formatElevation(snowLineM, unit)}
            </p>
          </div>

          {/* 24h Expected Snowfall (Primary Focal Point) */}
          <div className="flex flex-col justify-between gap-4 p-5 sm:p-6 lg:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted">
                <Snowflake className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
                24h Expected Snow
              </span>
              {forecast.briefing.powderDayAlert && (
                <Badge variant="glacier">Powder Day</Badge>
              )}
            </div>

            <div className="space-y-1">
              <p className="text-5xl font-light tracking-tight text-ink tabular-nums sm:text-6xl">
                {formatSnow(bandForecast.snow24h.p50Cm, unit)}
              </p>
              <p className="text-xs text-ink-muted tabular-nums">
                {formatSnowInterval(bandForecast.snow24h, unit)} expected range (p10–p90)
              </p>
            </div>

            <p className="text-xs text-ink-secondary tabular-nums">
              48h: <strong className="font-medium text-ink">{formatSnow(bandForecast.snow48h.p50Cm, unit)}</strong>{" "}
              <span className="text-ink-muted">({formatSnowInterval(bandForecast.snow48h, unit)})</span>
              <span className="mx-2 text-ink-muted/50" aria-hidden="true">•</span>
              7d: <strong className="font-medium text-ink">{formatSnow(bandForecast.snow7d.p50Cm, unit)}</strong>
            </p>
          </div>

          {/* Powder Score */}
          <div className="flex flex-col justify-between gap-4 p-5 sm:p-6 lg:col-span-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-muted">Powder Score</span>
              <span className="text-xs font-medium text-glacier">{powderTier}</span>
            </div>

            <div className="space-y-2.5">
              <p className="text-5xl font-light tracking-tight text-ink tabular-nums sm:text-6xl">
                {bandForecast.powderScore.toFixed(1)}
                <span className="ml-1 text-base font-normal text-ink-muted">/ 10</span>
              </p>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-glacier via-cyan-400 to-powder"
                  style={{
                    width: `${Math.min(100, Math.max(4, bandForecast.powderScore * 10))}%`,
                  }}
                />
              </div>
            </div>

            <p className="text-xs text-ink-muted tabular-nums">
              {formatSlr(bandForecast.avgSlr24h)} SLR • {forecast.briefing.modelAgreementPct}% agreement
            </p>
          </div>
        </div>

        {/* Quiet Briefing Line */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 px-5 py-3.5 text-xs sm:px-6">
          <p className="font-medium text-ink-secondary">
            {formatBriefingHeadline(bandForecast, activeBandMeta.label, unit)}
          </p>
          <div className="flex flex-wrap items-center gap-2.5 text-ink-muted">
            <span>
              Peak: <strong className="font-medium text-ink">{forecast.briefing.bestWindow}</strong>
            </span>
            <Badge variant={WIND_RISK_VARIANT[forecast.briefing.windHoldRisk]} className="capitalize">
              <Wind className="h-3 w-3" aria-hidden="true" />
              Wind hold: {forecast.briefing.windHoldRisk}
            </Badge>
          </div>
        </div>
      </Card>
    </section>
  );
}
