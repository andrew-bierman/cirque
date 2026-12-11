import { SnowQualityBadge } from "@/components/SnowQualityBadge";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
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
  Compass,
  Layers,
  Mountain,
  Share2,
  Snowflake,
  Sparkles,
  Wind,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

export interface ResortHeaderProps {
  resort: Resort;
  forecast: ForecastResponse;
  selectedBand: ElevationBandKey;
  onSelectBand: (band: ElevationBandKey) => void;
  unit: UnitSystem;
  isSaved?: boolean;
  onToggleSave?: () => void;
}

const BAND_ORDER: ElevationBandKey[] = ["base", "mid", "summit"];

const WIND_RISK_VARIANT = {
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
    ? `${formatSnow(bandForecast.snow24h.p50Cm, unit)} of ${qualityText} targeting ${bandLabel} over the next 24h.`
    : `Dry alpine conditions at ${bandLabel} with ${formatSnow(bandForecast.snow7d.p50Cm, unit)} in the 7-day outlook.`;
}

export function formatBriefingSnowQualityNote(
  bandForecast: BandForecast,
  snowLineM: number,
  windHoldRisk: ForecastResponse["briefing"]["windHoldRisk"],
  unit: UnitSystem,
  options?: { includeSnowLine?: boolean },
): string {
  const qualityLabel =
    bandForecast.snowQuality === "dry"
      ? "snow"
      : getSnowQualityMeta(bandForecast.snowQuality).label.toLowerCase();
  const slrPrefix =
    bandForecast.avgSlr24h >= 8
      ? `${formatSlr(bandForecast.avgSlr24h)} SLR ${qualityLabel}`
      : bandForecast.snowQuality === "dry"
        ? "Settled pack with dry surface snow"
        : `Settled ${qualityLabel} surface`;
  if (options?.includeSnowLine === false) {
    return `${slrPrefix} with ${windHoldRisk} ridge wind hold risk.`;
  }
  return `${slrPrefix}; snow line near ${formatElevation(snowLineM, unit)} with ${windHoldRisk} ridge wind hold risk.`;
}

export function ResortHeader({
  resort,
  forecast,
  selectedBand,
  onSelectBand,
  unit,
  isSaved = false,
  onToggleSave,
}: ResortHeaderProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
  const freezingLevelM = currentHour?.freezingLevelM;
  const snowLineContext =
    snowLineM <= forecast.bands.base.elevationM
      ? "Below base — all-mountain snow"
      : snowLineM <= forecast.bands.mid.elevationM
        ? "Between base & mid-mountain"
        : snowLineM <= forecast.bands.summit.elevationM
          ? "Upper mountain snow only"
          : "Above summit elevation";

  const maxGustKph = Math.max(
    bandForecast.currentWindKph,
    currentHour?.windGustKph ?? 0,
    today?.gustMaxKph ?? 0,
  );

  const slrNote =
    bandForecast.avgSlr24h >= 15
      ? "Ultra-dry blower crystals"
      : bandForecast.avgSlr24h >= 11
        ? "Light alpine powder"
        : bandForecast.avgSlr24h >= 8
          ? "Cohesive base-building snow"
          : bandForecast.avgSlr24h > 0
            ? "Dense maritime moisture"
            : "Minimal fresh accumulation";

  const powderTier =
    bandForecast.powderScore >= 9
      ? "Epic Powder"
      : bandForecast.powderScore >= 8
        ? "Powder Day"
        : bandForecast.powderScore >= 6.5
          ? "Great Riding"
          : "Steady Conditions";

  return (
    <section className="space-y-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            <h1 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
              {forecast.resortName}
            </h1>
            <Badge
              variant={bandForecast.powderScore >= 8 ? "glacier" : "secondary"}
              className="px-3 py-1 text-xs font-semibold tabular-nums"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Powder Score {bandForecast.powderScore.toFixed(1)} / 10
            </Badge>
            <SnowQualityBadge
              quality={bandForecast.snowQuality}
              className="px-3 py-1"
            />
            {onToggleSave && (
              <button
                type="button"
                onClick={onToggleSave}
                aria-pressed={isSaved}
                title="Saved locally on this device"
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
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
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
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
            Backcountry: evaluate leeward wind-loaded slopes carefully.
          </span>
        </div>
      )}

      {/* Unified Hero Surface */}
      <Card className="rounded-3xl">
        <div className="grid divide-y divide-border/70 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          {/* Primary Temp + Accumulation */}
          <div className="space-y-6 p-5 sm:p-6 lg:col-span-7">
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border/70 pb-5">
              <div className="flex items-baseline gap-4">
                <span className="text-5xl font-light tracking-tight text-ink tabular-nums sm:text-6xl">
                  {formatTemp(bandForecast.currentTempC, unit)}
                </span>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-ink tabular-nums">
                    {activeBandMeta.label} •{" "}
                    {formatElevation(
                      bandForecast.elevationM,
                      unit,
                      bandForecast.elevationFt,
                    )}
                  </p>
                  {today && (
                    <p className="text-xs text-ink-muted tabular-nums">
                      H: {formatTemp(today.tempMaxC, unit)} &nbsp; L:{" "}
                      {formatTemp(today.tempMinC, unit)}
                    </p>
                  )}
                </div>
              </div>

              <div className="text-right">
                <p className="text-xs font-medium text-ink-muted">Overnight</p>
                <p className="text-2xl font-light tracking-tight text-glacier tabular-nums">
                  {formatSnow(bandForecast.snowOvernightCm, unit)}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 divide-x divide-border/70">
              <div className="space-y-1 pr-3 sm:pr-5">
                <p className="text-xs font-medium text-ink-muted">24h Snow</p>
                <p className="text-2xl font-light tracking-tight text-ink tabular-nums sm:text-4xl">
                  {formatSnow(bandForecast.snow24h.p50Cm, unit)}
                </p>
                <p className="text-xs text-ink-muted tabular-nums">
                  {formatSnowInterval(bandForecast.snow24h, unit)}
                </p>
              </div>

              <div className="space-y-1 px-3 sm:px-5">
                <p className="text-xs font-medium text-ink-muted">48h Snow</p>
                <p className="text-2xl font-light tracking-tight text-ink tabular-nums sm:text-4xl">
                  {formatSnow(bandForecast.snow48h.p50Cm, unit)}
                </p>
                <p className="text-xs text-ink-muted tabular-nums">
                  {formatSnowInterval(bandForecast.snow48h, unit)}
                </p>
              </div>

              <div className="space-y-1 pl-3 sm:pl-5">
                <p className="text-xs font-medium text-ink-muted">7d Total</p>
                <p className="text-2xl font-light tracking-tight text-ink tabular-nums sm:text-4xl">
                  {formatSnow(bandForecast.snow7d.p50Cm, unit)}
                </p>
                <p className="text-xs text-ink-muted tabular-nums">
                  {formatSnowInterval(bandForecast.snow7d, unit)}
                </p>
              </div>
            </div>
          </div>

          {/* Storm Briefing */}
          <div className="flex flex-col justify-between gap-4 p-5 sm:p-6 lg:col-span-5">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-1.5 text-[15px] font-semibold tracking-tight text-ink">
                  <Layers
                    className="h-4 w-4 text-glacier"
                    aria-hidden="true"
                  />
                  Storm Briefing
                </h2>
                {forecast.briefing.powderDayAlert && (
                  <Badge variant="glacier">Powder Day Alert</Badge>
                )}
              </div>
              <p className="text-sm font-medium leading-snug text-ink sm:text-base">
                {formatBriefingHeadline(
                  bandForecast,
                  activeBandMeta.label,
                  unit,
                )}
              </p>
              <p className="text-xs leading-relaxed text-ink-muted">
                {formatBriefingSnowQualityNote(
                  bandForecast,
                  snowLineM,
                  forecast.briefing.windHoldRisk,
                  unit,
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3 text-xs">
              <div className="text-ink-secondary">
                <span className="text-ink-muted">Peak window: </span>
                <span className="font-medium text-ink">
                  {forecast.briefing.bestWindow}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={WIND_RISK_VARIANT[forecast.briefing.windHoldRisk]}
                >
                  <Wind className="h-3 w-3" aria-hidden="true" />
                  Wind hold: {forecast.briefing.windHoldRisk}
                </Badge>
                <Badge variant="outline" className="tabular-nums">
                  {forecast.briefing.modelAgreementPct}% agreement
                </Badge>
              </div>
            </div>
          </div>
        </div>

        {/* Hairline-divided Secondary Metrics Strip */}
        <div className="grid grid-cols-2 border-t border-border/70 lg:grid-cols-4">
          <div className="flex flex-col justify-between gap-2 p-4 sm:px-6 sm:py-4">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink-muted">
              <Mountain
                className="h-3.5 w-3.5 text-glacier"
                aria-hidden="true"
              />
              <span>Snow Line</span>
            </div>
            <p className="text-2xl font-light tracking-tight text-ink tabular-nums sm:text-3xl">
              {formatElevation(snowLineM, unit)}
            </p>
            <div className="space-y-0.5 text-xs text-ink-muted">
              <p className="text-ink-secondary">{snowLineContext}</p>
              {freezingLevelM !== undefined && (
                <p className="tabular-nums">
                  Freezing lvl: {formatElevation(freezingLevelM, unit)}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-col justify-between gap-2 border-l border-border/70 p-4 sm:px-6 sm:py-4">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink-muted">
              <Wind className="h-3.5 w-3.5 text-alpine" aria-hidden="true" />
              <span>Wind &amp; Gusts</span>
            </div>
            <p className="text-2xl font-light tracking-tight text-ink tabular-nums sm:text-3xl">
              {formatWind(bandForecast.currentWindKph, unit)}
            </p>
            <div className="space-y-0.5 text-xs text-ink-muted">
              <p className="text-ink-secondary tabular-nums">
                Gusts up to {formatWind(maxGustKph, unit)}
              </p>
              <p className="capitalize">
                Hold risk: {forecast.briefing.windHoldRisk}
              </p>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-2 border-t border-border/70 p-4 sm:px-6 sm:py-4 lg:border-t-0 lg:border-l">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink-muted">
              <Snowflake
                className="h-3.5 w-3.5 text-powder"
                aria-hidden="true"
              />
              <span>SLR &amp; Snow Quality</span>
            </div>
            <p className="text-2xl font-light tracking-tight text-ink tabular-nums sm:text-3xl">
              {formatSlr(bandForecast.avgSlr24h)}
            </p>
            <div className="flex flex-col items-start gap-1 text-xs text-ink-muted">
              <SnowQualityBadge quality={bandForecast.snowQuality} compact />
              <p>{slrNote}</p>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-2 border-t border-l border-border/70 p-4 sm:px-6 sm:py-4 lg:border-t-0">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink-muted">
              <Sparkles className="h-3.5 w-3.5 text-amber" aria-hidden="true" />
              <span>Powder Score</span>
            </div>
            <p className="text-2xl font-light tracking-tight text-ink tabular-nums sm:text-3xl">
              {bandForecast.powderScore.toFixed(1)}
              <span className="ml-1 text-sm font-normal text-ink-muted">
                / 10
              </span>
            </p>
            <div className="space-y-1.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-glacier via-cyan-400 to-powder"
                  style={{
                    width: `${Math.min(100, Math.max(4, bandForecast.powderScore * 10))}%`,
                  }}
                />
              </div>
              <p className="text-xs text-ink-secondary tabular-nums">
                {powderTier} • {forecast.briefing.modelAgreementPct}% consensus
              </p>
            </div>
          </div>
        </div>
      </Card>
    </section>
  );
}
