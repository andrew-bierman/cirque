import { AtmosphericChart } from "@/components/atmospheric-chart";
import { ElevationProfileChart } from "@/components/elevation-profile-chart";
import { ModelComparison } from "@/components/model-comparison";
import {
  STORM_SLAB_SNOW_THRESHOLD_CM,
  STORM_SLAB_WIND_THRESHOLD_KPH,
  WIND_RISK_VARIANT,
  getStormSlabAdvisory,
} from "@/components/resort-header";
import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { SnowfallChart } from "@/components/snowfall-chart";
import { SnowpackCard } from "@/components/snowpack-card";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ForecastHorizon } from "@/lib/hourly";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSnowRange,
  formatSwe,
  formatWind,
  getSnowQualityMeta,
} from "@/lib/units";
import type {
  BandForecast,
  ElevationBandKey,
  ForecastResponse,
  ObservationsResponse,
  WeatherAlert,
} from "@cirque/contracts";
import { AlertTriangle, CheckCircle2, ShieldAlert, Wind } from "lucide-react";
import { useMemo, useState } from "react";

export interface ForecastTelemetryTabsProps {
  forecast: ForecastResponse;
  band: BandForecast;
  selectedBand: ElevationBandKey;
  unit: UnitSystem;
  observations?: ObservationsResponse;
  observationsLoading: boolean;
  alerts: WeatherAlert[];
  horizon?: ForecastHorizon;
  onHorizonChange?: (horizon: ForecastHorizon) => void;
}

type TelemetryTabKey = "models" | "snowpack" | "wind" | "physics";

const TELEMETRY_TABS: ReadonlyArray<{
  value: TelemetryTabKey;
  label: string;
  description: string;
}> = [
  {
    value: "models",
    label: "Model Spread",
    description: "HRRR, ECMWF, NBM, and GFS spread alongside calibrated p10–p90 trajectory",
  },
  {
    value: "snowpack",
    label: "Snowpack & SNOTEL",
    description: "Automated NRCS ground-truth stations, SWE density, and extended 7-day accumulation",
  },
  {
    value: "wind",
    label: "Wind & Advisories",
    description: "48h ridge gusts, storm-slab loading checks, and active winter weather advisories",
  },
  {
    value: "physics",
    label: "Upper-Air Physics",
    description: "Freezing level, snow line, wind chill, and base-to-summit orographic crystal ratios",
  },
];

export function ForecastTelemetryTabs({
  forecast,
  band,
  selectedBand,
  unit,
  observations,
  observationsLoading,
  alerts,
  horizon,
  onHorizonChange,
}: ForecastTelemetryTabsProps) {
  const [activeTab, setActiveTab] = useState<TelemetryTabKey>("models");
  const activeTabMeta = TELEMETRY_TABS.find((t) => t.value === activeTab) ?? TELEMETRY_TABS[0];

  const slabAdvisory = useMemo(() => getStormSlabAdvisory(band), [band]);

  const { totalSwe48hMm, peakGust48hKph, minFreezeM, maxFreezeM } = useMemo(() => {
    const hourly48h = band.hourly.slice(0, 48);
    if (hourly48h.length === 0) {
      return {
        totalSwe48hMm: 0,
        peakGust48hKph: band.currentWindKph,
        minFreezeM: band.elevationM,
        maxFreezeM: band.elevationM,
      };
    }
    let sweSum = 0;
    let maxGust = band.currentWindKph;
    let minFreeze = hourly48h[0].freezingLevelM;
    let maxFreeze = hourly48h[0].freezingLevelM;
    for (const h of hourly48h) {
      sweSum += h.precipMm;
      if (h.windGustKph > maxGust) maxGust = h.windGustKph;
      if (h.freezingLevelM < minFreeze) minFreeze = h.freezingLevelM;
      if (h.freezingLevelM > maxFreeze) maxFreeze = h.freezingLevelM;
    }
    return {
      totalSwe48hMm: sweSum,
      peakGust48hKph: maxGust,
      minFreezeM: minFreeze,
      maxFreezeM: maxFreeze,
    };
  }, [band.currentWindKph, band.elevationM, band.hourly]);

  const currentHour = band.hourly[0];
  const snowLineM = currentHour?.snowLineM ?? band.daily[0]?.snowLineMinM ?? forecast.bands.base.elevationM;
  const freezingLevelM = currentHour?.freezingLevelM ?? minFreezeM;

  const snowLineRelation =
    snowLineM <= forecast.bands.base.elevationM
      ? "All-mountain snow down to base"
      : snowLineM <= forecast.bands.mid.elevationM
        ? "Rain/snow mix near base; snow above mid"
        : snowLineM <= forecast.bands.summit.elevationM
          ? "Snow confined to upper mountain"
          : "Snow line above summit elevation";

  const extendedDays = band.daily.slice(2, 7);
  const extendedSnowCm = extendedDays.reduce((sum, d) => sum + d.snow.p50Cm, 0);
  const bestExtendedDay = extendedDays.reduce(
    (best, d) => (d.snow.p50Cm > (best?.snow.p50Cm ?? -1) ? d : best),
    extendedDays[0],
  );

  return (
    <Card className="rounded-3xl">
      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as TelemetryTabKey)}>
        <CardHeader className="flex flex-col gap-4 border-b border-border/70 pb-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <CardTitle>Meteorological Telemetry</CardTitle>
            <CardDescription>{activeTabMeta.description}</CardDescription>
          </div>

          <TabsList className="grid w-full grid-cols-2 gap-1 rounded-2xl p-1 sm:inline-flex sm:w-auto sm:rounded-full">
            {TELEMETRY_TABS.map((tab) => (
              <TabsTrigger
                key={tab.value}
                value={tab.value}
                className="rounded-xl px-3 py-1.5 text-xs font-medium sm:rounded-full sm:px-3.5"
              >
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </CardHeader>

        <CardContent className="pt-6">
          <TabsContent value="models" className="space-y-8">
            <ModelComparison models={forecast.models} unit={unit} embedded />
            <div className="border-t border-border/70 pt-6">
              <SnowfallChart
                band={band}
                timezone={forecast.timezone}
                unit={unit}
                embedded
                horizon={horizon}
                onHorizonChange={onHorizonChange}
              />
            </div>
          </TabsContent>

          <TabsContent value="snowpack" className="space-y-8">
            <SnowpackCard
              observations={observations}
              isLoading={observationsLoading}
              unit={unit}
              embedded
            />

            <div className="space-y-4 border-t border-border/70 pt-6">
              <div>
                <h3 className="text-sm font-semibold text-ink">
                  Modeled Snowpack, SWE &amp; Extended Outlook
                </h3>
                <p className="text-xs text-ink-muted">
                  Elevation-band liquid equivalent and 7-day accumulation profile
                </p>
              </div>

              <dl className="grid gap-4 rounded-2xl border border-border/70 bg-surface-subtle/40 p-4 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <dt className="text-xs text-ink-muted">48h Liquid SWE</dt>
                  <dd className="mt-1 text-xl font-light text-ink tabular-nums">
                    {formatSwe(totalSwe48hMm, unit)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-muted">24h Avg Crystal Ratio</dt>
                  <dd className="mt-1 text-xl font-light text-ink tabular-nums">
                    {formatSlr(band.avgSlr24h)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-muted">Base → Summit (48h)</dt>
                  <dd className="mt-1 text-xl font-light text-ink tabular-nums">
                    {formatSnow(forecast.bands.base.snow48h.p50Cm, unit)} →{" "}
                    {formatSnow(forecast.bands.summit.snow48h.p50Cm, unit)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-muted">Days 3–7 Addition</dt>
                  <dd className="mt-1 text-xl font-light text-ink tabular-nums">
                    {formatSnow(extendedSnowCm, unit)}
                  </dd>
                </div>
              </dl>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
                <span>
                  Selected band ({band.band}): {formatSnowRange(band.snow48h, unit)} expected over
                  48h ({getSnowQualityMeta(band.snowQuality).label.toLowerCase()}).
                </span>
                {bestExtendedDay && bestExtendedDay.snow.p50Cm >= 2 && (
                  <span className="text-ink-muted tabular-nums">
                    Extended peak: {bestExtendedDay.dayName} (
                    {formatSnow(bestExtendedDay.snow.p50Cm, unit)})
                  </span>
                )}
              </div>
            </div>
          </TabsContent>

          <TabsContent value="wind" className="space-y-8">
            <AtmosphericChart
              band={band}
              timezone={forecast.timezone}
              unit={unit}
              embedded
              lockedMode="wind"
            />

            <div className="grid gap-6 border-t border-border/70 pt-6 lg:grid-cols-2">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink">
                    <Wind className="h-4 w-4 text-alpine" aria-hidden="true" />
                    Ridge Wind &amp; Storm-Slab Status
                  </h3>
                  <Badge variant={WIND_RISK_VARIANT[forecast.briefing.windHoldRisk]} className="capitalize">
                    Hold risk: {forecast.briefing.windHoldRisk}
                  </Badge>
                </div>

                <dl className="divide-y divide-border/60 rounded-2xl border border-border/70 bg-surface-subtle/40 px-4">
                  <div className="flex items-baseline justify-between gap-4 py-3 text-xs">
                    <dt className="text-ink-muted">Current / Peak 48h Gust</dt>
                    <dd className="font-medium text-ink tabular-nums">
                      {formatWind(band.currentWindKph, unit)} / {formatWind(peakGust48hKph, unit)}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 py-3 text-xs">
                    <dt className="text-ink-muted">24h Max Sustained Wind</dt>
                    <dd className="font-medium text-ink tabular-nums">
                      {formatWind(slabAdvisory.maxWind24hKph, unit)} (threshold{" "}
                      {formatWind(STORM_SLAB_WIND_THRESHOLD_KPH, unit)})
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 py-3 text-xs">
                    <dt className="text-ink-muted">Storm-Slab Loading</dt>
                    <dd className="inline-flex items-center gap-1.5 font-medium text-ink tabular-nums">
                      {slabAdvisory.active ? (
                        <Badge variant="amber">Active</Badge>
                      ) : (
                        <Badge variant="alpine">Below threshold</Badge>
                      )}
                      <span>
                        {formatSnow(slabAdvisory.snow24hCm, unit)} /{" "}
                        {formatSnow(STORM_SLAB_SNOW_THRESHOLD_CM, unit)}
                      </span>
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="space-y-3">
                <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink">
                  <ShieldAlert className="h-4 w-4 text-amber" aria-hidden="true" />
                  Weather &amp; Avalanche Advisories
                </h3>

                {alerts.length === 0 ? (
                  <div className="flex items-center gap-2.5 rounded-2xl border border-border/70 bg-surface-subtle/40 px-4 py-5 text-xs text-ink-secondary">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-alpine" aria-hidden="true" />
                    <span>No active NWS winter weather advisories for this forecast zone.</span>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {alerts.map((alert) => (
                      <div
                        key={alert.id}
                        className="space-y-1.5 rounded-2xl border border-amber/30 bg-amber/10 p-4 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber" aria-hidden="true" />
                          <span className="font-semibold text-ink">{alert.event}</span>
                          <Badge variant="amber" className="capitalize">
                            {alert.severity}
                          </Badge>
                          <span className="text-ink-muted">{alert.source}</span>
                        </div>
                        <p className="font-medium text-ink-secondary">{alert.headline}</p>
                        {alert.description && (
                          <p className="text-ink-muted leading-relaxed whitespace-pre-line">
                            {alert.description}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </TabsContent>

          <TabsContent value="physics" className="space-y-8">
            <AtmosphericChart
              band={band}
              timezone={forecast.timezone}
              unit={unit}
              embedded
              lockedMode="temp"
            />

            <div className="border-t border-border/70 pt-6">
              <ElevationProfileChart
                forecast={forecast}
                selectedBand={selectedBand}
                unit={unit}
                embedded
              />
            </div>

            <dl className="grid gap-4 border-t border-border/70 pt-6 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-2xl border border-border/70 bg-surface-subtle/40 p-4">
                <dt className="text-xs text-ink-muted">Current Snow Line</dt>
                <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
                  {formatElevation(snowLineM, unit)}
                </dd>
                <p className="mt-1 text-xs text-ink-muted">{snowLineRelation}</p>
              </div>
              <div className="rounded-2xl border border-border/70 bg-surface-subtle/40 p-4">
                <dt className="text-xs text-ink-muted">Freezing Level (48h)</dt>
                <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
                  {formatElevation(freezingLevelM, unit)}
                </dd>
                <p className="mt-1 text-xs text-ink-muted tabular-nums">
                  Range: {formatElevation(minFreezeM, unit)}–{formatElevation(maxFreezeM, unit)}
                </p>
              </div>
              <div className="rounded-2xl border border-border/70 bg-surface-subtle/40 p-4">
                <dt className="text-xs text-ink-muted">24h Crystal Ratio (SLR)</dt>
                <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
                  {formatSlr(band.avgSlr24h)}
                </dd>
                <div className="mt-1.5">
                  <SnowQualityBadge quality={band.snowQuality} compact />
                </div>
              </div>
              <div className="rounded-2xl border border-border/70 bg-surface-subtle/40 p-4">
                <dt className="text-xs text-ink-muted">Orographic Gain (48h)</dt>
                <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
                  +
                  {formatSnow(
                    Math.max(
                      0,
                      forecast.bands.summit.snow48h.p50Cm - forecast.bands.base.snow48h.p50Cm,
                    ),
                    unit,
                  )}
                </dd>
                <p className="mt-1 text-xs text-ink-muted">Summit gain over base</p>
              </div>
            </dl>
          </TabsContent>
        </CardContent>
      </Tabs>
    </Card>
  );
}
