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
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { BandForecast, ElevationBandKey, ForecastResponse, Resort } from "@cirque/contracts";
import { Compass, Layers, Sparkles, Wind } from "lucide-react";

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

export function ResortHeader({
  resort,
  forecast,
  selectedBand,
  onSelectBand,
  unit,
}: ResortHeaderProps) {
  const bandForecast: BandForecast = forecast.bands[selectedBand];
  const activeBandMeta = resort.bands[selectedBand];

  return (
    <section className="space-y-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium tracking-wider text-ink-muted uppercase">
              {forecast.region}
            </span>
            <span className="text-ink-muted/40">•</span>
            <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
              <Compass className="h-3.5 w-3.5" aria-hidden="true" />
              {resort.primaryAspect} aspect
            </span>
            <span className="text-ink-muted/40">•</span>
            <span className="text-xs text-ink-muted">
              {activeBandMeta.label} (
              {formatElevation(bandForecast.elevationM, unit, bandForecast.elevationFt)})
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
            <SnowQualityBadge quality={bandForecast.snowQuality} className="px-3 py-1" />
          </div>
        </div>

        {/* Base / Mid / Summit Segmented Control */}
        <fieldset
          aria-label="Elevation band"
          className="m-0 inline-grid grid-cols-3 rounded-2xl border border-border bg-surface-subtle p-1 shadow-2xs"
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
                  "flex flex-col items-center rounded-xl px-3.5 py-2 text-center transition-all cursor-pointer",
                  active ? "bg-surface text-ink shadow-xs" : "text-ink-muted hover:text-ink",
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

      {/* Hero Snowfall Windows + Storm Briefing */}
      <div className="grid gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardContent className="pt-6">
            <div className="grid grid-cols-3 gap-4 sm:gap-6">
              <div className="space-y-1">
                <p className="text-xs font-medium text-ink-muted uppercase tracking-wider">
                  24h Snow
                </p>
                <p className="text-3xl font-semibold tracking-tight text-ink tabular-nums sm:text-4xl">
                  {formatSnow(bandForecast.snow24h.p50Cm, unit)}
                </p>
                <p className="text-xs text-ink-muted tabular-nums">
                  p10–p90: {formatSnowInterval(bandForecast.snow24h, unit)}
                </p>
              </div>

              <div className="space-y-1 border-l border-border pl-4 sm:pl-6">
                <p className="text-xs font-medium text-ink-muted uppercase tracking-wider">
                  48h Snow
                </p>
                <p className="text-3xl font-semibold tracking-tight text-ink tabular-nums sm:text-4xl">
                  {formatSnow(bandForecast.snow48h.p50Cm, unit)}
                </p>
                <p className="text-xs text-ink-muted tabular-nums">
                  p10–p90: {formatSnowInterval(bandForecast.snow48h, unit)}
                </p>
              </div>

              <div className="space-y-1 border-l border-border pl-4 sm:pl-6">
                <p className="text-xs font-medium text-ink-muted uppercase tracking-wider">
                  7d Total
                </p>
                <p className="text-3xl font-semibold tracking-tight text-ink tabular-nums sm:text-4xl">
                  {formatSnow(bandForecast.snow7d.p50Cm, unit)}
                </p>
                <p className="text-xs text-ink-muted tabular-nums">
                  p10–p90: {formatSnowInterval(bandForecast.snow7d, unit)}
                </p>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border pt-4 text-xs text-ink-secondary">
              <span className="tabular-nums">
                <strong className="font-medium text-ink">Overnight:</strong>{" "}
                {formatSnow(bandForecast.snowOvernightCm, unit)}
              </span>
              <span className="tabular-nums">
                <strong className="font-medium text-ink">Temp:</strong>{" "}
                {formatTemp(bandForecast.currentTempC, unit)}
              </span>
              <span className="tabular-nums">
                <strong className="font-medium text-ink">Wind:</strong>{" "}
                {formatWind(bandForecast.currentWindKph, unit)}
              </span>
              <span className="tabular-nums">
                <strong className="font-medium text-ink">24h SLR:</strong>{" "}
                {formatSlr(bandForecast.avgSlr24h)}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-5">
          <CardContent className="flex h-full flex-col justify-between gap-4 pt-6">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-ink-muted uppercase">
                  <Layers className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
                  Storm Briefing
                </span>
                {forecast.briefing.powderDayAlert && (
                  <Badge variant="glacier">Powder Day Alert</Badge>
                )}
              </div>
              <p className="text-base font-medium leading-snug text-ink">
                {forecast.briefing.headline}
              </p>
              <p className="text-xs leading-relaxed text-ink-muted">
                {forecast.briefing.snowQualityNote}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs">
              <div className="text-ink-secondary">
                <span className="text-ink-muted">Peak window: </span>
                <span className="font-medium text-ink">{forecast.briefing.bestWindow}</span>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={WIND_RISK_VARIANT[forecast.briefing.windHoldRisk]}>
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
    </section>
  );
}
