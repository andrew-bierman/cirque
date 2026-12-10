import { SnowQualityBadge } from "@/components/SnowQualityBadge";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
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
  Compass,
  Layers,
  Mountain,
  Snowflake,
  Sparkles,
  Wind,
} from "lucide-react";

export interface ResortHeaderProps {
  resort: Resort;
  forecast: ForecastResponse;
  selectedBand: ElevationBandKey;
  onSelectBand: (band: ElevationBandKey) => void;
  unit: UnitSystem;
}

const BAND_ORDER: ElevationBandKey[] = ["base", "mid", "summit"];

const WIND_RISK_VARIANT = {
  low: "alpine",
  moderate: "amber",
  high: "rose",
} as const;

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
}: ResortHeaderProps) {
  const bandForecast: BandForecast = forecast.bands[selectedBand];
  const activeBandMeta = resort.bands[selectedBand];
  const today = bandForecast.daily[0];
  const currentHour = bandForecast.hourly[0];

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
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
              {forecast.region}
            </span>
            <span className="text-ink-muted/40">•</span>
            <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
              <Compass className="h-3.5 w-3.5" aria-hidden="true" />
              {resort.primaryAspect} aspect
            </span>
            <span className="text-ink-muted/40">•</span>
            <span className="text-xs text-ink-muted tabular-nums">
              {activeBandMeta.label} (
              {formatElevation(
                bandForecast.elevationM,
                unit,
                bandForecast.elevationFt,
              )}
              )
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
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
          </div>
        </div>

        {/* Crisp iOS-style Base / Mid / Summit Pill Segmented Control */}
        <fieldset
          aria-label="Elevation band"
          className="m-0 inline-grid grid-cols-3 rounded-full border border-border/80 bg-surface-subtle/85 p-1 backdrop-blur-md shadow-2xs"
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
                  "flex flex-col items-center rounded-full px-4 py-1.5 text-center transition-all cursor-pointer",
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

      {/* Apple Weather Hero + Storm Briefing */}
      <div className="grid gap-4 lg:grid-cols-12">
        <Card className="rounded-3xl lg:col-span-7">
          <CardContent className="space-y-6 pt-6">
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border/70 pb-5">
              <div className="flex items-baseline gap-4">
                <span className="text-5xl font-light tracking-tight text-ink tabular-nums sm:text-6xl">
                  {formatTemp(bandForecast.currentTempC, unit)}
                </span>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-ink">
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

              <div className="flex items-center gap-3 text-right">
                <div>
                  <p className="text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
                    Overnight
                  </p>
                  <p className="text-2xl font-light tracking-tight text-glacier tabular-nums">
                    {formatSnow(bandForecast.snowOvernightCm, unit)}
                  </p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-4 sm:gap-6">
              <div className="space-y-1">
                <p className="text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
                  24h Snow
                </p>
                <p className="text-3xl font-light tracking-tight text-ink tabular-nums sm:text-4xl">
                  {formatSnow(bandForecast.snow24h.p50Cm, unit)}
                </p>
                <p className="text-xs text-ink-muted tabular-nums">
                  p10–p90: {formatSnowInterval(bandForecast.snow24h, unit)}
                </p>
              </div>

              <div className="space-y-1 border-l border-border/70 pl-4 sm:pl-6">
                <p className="text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
                  48h Snow
                </p>
                <p className="text-3xl font-light tracking-tight text-ink tabular-nums sm:text-4xl">
                  {formatSnow(bandForecast.snow48h.p50Cm, unit)}
                </p>
                <p className="text-xs text-ink-muted tabular-nums">
                  p10–p90: {formatSnowInterval(bandForecast.snow48h, unit)}
                </p>
              </div>

              <div className="space-y-1 border-l border-border/70 pl-4 sm:pl-6">
                <p className="text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
                  7d Total
                </p>
                <p className="text-3xl font-light tracking-tight text-ink tabular-nums sm:text-4xl">
                  {formatSnow(bandForecast.snow7d.p50Cm, unit)}
                </p>
                <p className="text-xs text-ink-muted tabular-nums">
                  p10–p90: {formatSnowInterval(bandForecast.snow7d, unit)}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="rounded-3xl lg:col-span-5">
          <CardContent className="flex h-full flex-col justify-between gap-4 pt-6">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
                  <Layers
                    className="h-3.5 w-3.5 text-glacier"
                    aria-hidden="true"
                  />
                  Storm Briefing
                </span>
                {forecast.briefing.powderDayAlert && (
                  <Badge variant="glacier">Powder Day Alert</Badge>
                )}
              </div>
              <p className="text-base font-medium leading-snug text-ink">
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
              <div className="flex items-center gap-2">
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
          </CardContent>
        </Card>
      </div>

      {/* 4-Tile Apple Weather Bento Grid */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="rounded-2xl">
          <CardContent className="flex h-full flex-col justify-between gap-2.5 pt-4 pb-4">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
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
          </CardContent>
        </Card>

        <Card className="rounded-2xl">
          <CardContent className="flex h-full flex-col justify-between gap-2.5 pt-4 pb-4">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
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
          </CardContent>
        </Card>

        <Card className="rounded-2xl">
          <CardContent className="flex h-full flex-col justify-between gap-2.5 pt-4 pb-4">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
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
          </CardContent>
        </Card>

        <Card className="rounded-2xl">
          <CardContent className="flex h-full flex-col justify-between gap-2.5 pt-4 pb-4">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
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
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
