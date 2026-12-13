import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  WIND_RISK_VARIANT,
  formatBriefingHeadline,
} from "@/lib/resort-header-utils";
import { cn } from "@/lib/utils";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSnowInterval,
  formatTemp,
  formatWind,
} from "@/lib/units";
import type {
  BandForecast,
  ElevationBand,
  ElevationBandKey,
  ForecastResponse,
  ObservationsResponse,
  Resort,
  SnotelObservation,
} from "@cirque/contracts";
import { Radio, Snowflake, Wind } from "lucide-react";

const BAND_ORDER: ElevationBandKey[] = ["base", "mid", "summit"];

function pickPrimaryObservation(observations?: ObservationsResponse): SnotelObservation | null {
  const stations = observations?.stations ?? [];
  if (stations.length === 0) return null;
  const withRecent = stations.filter((s) => s.snow24hCm > 0);
  if (withRecent.length > 0) {
    return [...withRecent].sort((a, b) => b.snow24hCm - a.snow24hCm || b.snowDepthCm - a.snowDepthCm)[0] ?? null;
  }
  const withDepth = stations.filter((s) => s.snowDepthCm > 0);
  if (withDepth.length > 0) {
    return [...withDepth].sort((a, b) => b.snowDepthCm - a.snowDepthCm)[0] ?? null;
  }
  return null;
}

export function ResortHeroCard({
  resort,
  selectedBand,
  onSelectBand,
  forecast,
  observations,
  bandForecast,
  activeBandMeta,
  unit,
  snowLineM,
  powderTier,
}: {
  resort: Resort;
  selectedBand: ElevationBandKey;
  onSelectBand: (band: ElevationBandKey) => void;
  forecast: ForecastResponse;
  observations?: ObservationsResponse;
  bandForecast: BandForecast;
  activeBandMeta: ElevationBand;
  unit: UnitSystem;
  snowLineM: number;
  powderTier: string;
}) {
  const today = bandForecast.daily[0];
  const primaryObs = pickPrimaryObservation(observations);

  return (
    <Card className="rounded-3xl">
      <div className="flex flex-col gap-2.5 border-b border-border/70 px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <span className="text-xs font-medium text-ink-muted">Elevation Band</span>
        <fieldset
          aria-label="Elevation band"
          className="cirque-glass-pill m-0 grid w-full grid-cols-3 p-1 sm:inline-grid sm:w-auto"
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
                  "flex flex-col items-center justify-center gap-0.5 rounded-full px-2.5 py-1 text-center transition-all cursor-pointer sm:flex-row sm:gap-1.5 sm:px-3.5",
                  active
                    ? "bg-surface text-ink shadow-xs dark:bg-surface-elevated"
                    : "text-ink-muted hover:text-ink",
                )}
              >
                <span className="text-xs font-semibold capitalize">{bandKey}</span>
                <span className="text-[11px] text-ink-muted tabular-nums">
                  {formatElevation(bandInfo.elevationM, unit, bandInfo.elevationFt)}
                </span>
              </button>
            );
          })}
        </fieldset>
      </div>
      <div className="grid divide-y divide-border/70 md:grid-cols-12 md:divide-x md:divide-y-0">
        {/* Current Conditions */}
        <div className="flex flex-col justify-between gap-4 p-5 sm:p-6 md:col-span-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-muted">Current Conditions</span>
            <SnowQualityBadge quality={bandForecast.snowQuality} compact />
          </div>

          <div className="flex items-baseline justify-between gap-3 md:justify-start md:gap-4">
            <span className="text-5xl font-light tracking-tight text-ink tabular-nums md:text-4xl lg:text-6xl">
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
        <div className="flex flex-col justify-between gap-4 p-5 sm:p-6 md:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted">
              <Snowflake className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
              24h Expected Snow
            </span>
            {forecast.briefing.powderDayAlert && <Badge variant="glacier">Powder Day</Badge>}
          </div>

          <div className="space-y-1">
            <p className="text-5xl font-light tracking-tight text-ink tabular-nums md:text-4xl lg:text-6xl">
              {formatSnow(bandForecast.snow24h.p50Cm, unit)}
            </p>
            <p className="text-xs text-ink-muted tabular-nums">
              {formatSnowInterval(bandForecast.snow24h, unit)} expected range (p10–p90)
            </p>
          </div>

          <p className="text-xs text-ink-secondary tabular-nums">
            48h:{" "}
            <strong className="font-medium text-ink">
              {formatSnow(bandForecast.snow48h.p50Cm, unit)}
            </strong>{" "}
            <span className="text-ink-muted">({formatSnowInterval(bandForecast.snow48h, unit)})</span>
            <span className="mx-2 text-ink-muted/50" aria-hidden="true">
              •
            </span>
            7d:{" "}
            <strong className="font-medium text-ink">
              {formatSnow(bandForecast.snow7d.p50Cm, unit)}
            </strong>
          </p>
        </div>

        {/* Powder Score */}
        <div className="flex flex-col justify-between gap-4 p-5 sm:p-6 md:col-span-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-muted">Powder Score</span>
            <span className="text-xs font-medium text-glacier">{powderTier}</span>
          </div>

          <div className="space-y-2.5">
            <p className="text-5xl font-light tracking-tight text-ink tabular-nums md:text-4xl lg:text-6xl">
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
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <p className="font-medium text-ink-secondary">
            {formatBriefingHeadline(bandForecast, activeBandMeta.label, unit)}
          </p>
          {primaryObs && (
            <span
              data-testid="hero-observed-snotel"
              className="inline-flex items-center gap-1.5 rounded-full border border-alpine/30 bg-alpine/10 px-2.5 py-0.5 text-[11px] font-medium text-ink tabular-nums"
            >
              <Radio className="h-3 w-3 shrink-0 text-alpine" aria-hidden="true" />
              <span>
                {primaryObs.snow24hCm > 0
                  ? `Last 24h: ${formatSnow(primaryObs.snow24hCm, unit)} observed`
                  : "Observed"}
                {primaryObs.snowDepthCm > 0
                  ? ` · Base depth ${formatSnow(primaryObs.snowDepthCm, unit)}`
                  : ""}
                {` (${primaryObs.stationName} SNOTEL)`}
              </span>
            </span>
          )}
        </div>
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
  );
}
