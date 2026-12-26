import { AtmosphericChart } from "@/components/atmospheric-chart";
import { ElevationProfileChart } from "@/components/elevation-profile-chart";
import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { SnowpackCard } from "@/components/snowpack-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getAlertSeverityTone, isSevereAlertSeverity } from "@/lib/alert-severity";
import { type AlertsSource, formatTimeWithAge } from "@/lib/data-source";
import {
  STORM_SLAB_SNOW_THRESHOLD_CM,
  STORM_SLAB_WIND_THRESHOLD_KPH,
  WIND_RISK_VARIANT,
  getStormSlabAdvisory,
} from "@/lib/resort-header-utils";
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
import { cn } from "@/lib/utils";
import type {
  BandForecast,
  ElevationBandKey,
  ForecastResponse,
  ObservationsResponse,
} from "@cirque/contracts";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Wind,
} from "lucide-react";

export function SnowpackTelemetryPanel({
  forecast,
  band,
  unit,
  observations,
  observationsLoading,
  observationsError = false,
  onRetryObservations,
  now,
  totalSwe48hMm,
}: {
  forecast: ForecastResponse;
  band: BandForecast;
  unit: UnitSystem;
  observations?: ObservationsResponse;
  observationsLoading: boolean;
  observationsError?: boolean;
  onRetryObservations?: () => void;
  now: number | null;
  totalSwe48hMm: number;
}) {
  const extendedDays = band.daily.slice(2, 7);
  const extendedSnowCm = extendedDays.reduce((sum, d) => sum + d.snow.p50Cm, 0);
  const bestExtendedDay = extendedDays.reduce(
    (best, d) => (d.snow.p50Cm > (best?.snow.p50Cm ?? -1) ? d : best),
    extendedDays[0],
  );

  return (
    <div className="space-y-8">
      <SnowpackCard
        observations={observations}
        isLoading={observationsLoading}
        isError={observationsError}
        onRetry={onRetryObservations}
        timezone={forecast.timezone}
        now={now}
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
            Selected band ({band.band}): {formatSnowRange(band.snow48h, unit)} expected over 48h (
            {getSnowQualityMeta(band.snowQuality).label.toLowerCase()}).
          </span>
          {bestExtendedDay && bestExtendedDay.snow.p50Cm >= 2 && (
            <span className="text-ink-muted tabular-nums">
              Extended peak: {bestExtendedDay.dayName} (
              {formatSnow(bestExtendedDay.snow.p50Cm, unit)})
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export function WindTelemetryPanel({
  forecast,
  band,
  unit,
  alerts: source,
  now,
  onRetryAlerts,
  peakGust48hKph,
}: {
  forecast: ForecastResponse;
  band: BandForecast;
  unit: UnitSystem;
  alerts: AlertsSource;
  now: number | null;
  onRetryAlerts?: () => void;
  peakGust48hKph: number;
}) {
  const slabAdvisory = getStormSlabAdvisory(band);
  const { alerts, state, lastCheckedAt } = source;
  const lastChecked = lastCheckedAt
    ? `Last checked ${formatTimeWithAge(lastCheckedAt, forecast.timezone, now)}`
    : null;
  const hasSevereAlert = alerts.some((alert) => isSevereAlertSeverity(alert.severity));

  return (
    <div className="space-y-8">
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
            <ShieldAlert
              className={cn("h-4 w-4", hasSevereAlert ? "text-rose" : "text-amber")}
              aria-hidden="true"
            />
            Weather &amp; Avalanche Advisories
          </h3>

          {alerts.length > 0 ? null : state === "loading" ? (
            <div
              role="status"
              aria-busy="true"
              aria-label="Loading weather advisories"
              className="flex items-center gap-2.5 rounded-2xl border border-border/70 bg-surface-subtle/40 px-4 py-5 text-xs text-ink-muted"
            >
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-ink-muted" aria-hidden="true" />
              <span>Checking NWS advisories…</span>
            </div>
          ) : state === "unavailable" ? (
            <div
              role="group"
              aria-label="Alerts unavailable"
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/70 bg-surface-subtle/40 px-4 py-4 text-xs text-ink-secondary"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber" aria-hidden="true" />
                <div>
                  <p className="font-semibold text-ink">Alerts unavailable</p>
                  <p className="text-ink-muted">
                    Could not reach the NWS advisory feed, so active advisories may not be shown.
                    {lastChecked && ` ${lastChecked}`}
                  </p>
                </div>
              </div>
              {onRetryAlerts && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="Retry loading alerts"
                  onClick={onRetryAlerts}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Retry
                </Button>
              )}
            </div>
          ) : state === "not_covered" || state === "not_offered" ? (
            <div className="flex items-center gap-2.5 rounded-2xl border border-border/70 bg-surface-subtle/40 px-4 py-5 text-xs text-ink-muted">
              <Info className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
              <span>
                {state === "not_covered"
                  ? "The US National Weather Service does not cover this mountain. Check the local weather service for alerts."
                  : "NWS advisories are not available for this location."}
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 rounded-2xl border border-border/70 bg-surface-subtle/40 px-4 py-5 text-xs text-ink-secondary">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-alpine" aria-hidden="true" />
              <span>No active NWS winter weather advisories for this forecast zone.</span>
            </div>
          )}

          {alerts.length > 0 && (
            <div className="space-y-3">
              {lastChecked && (
                <p className="text-xs text-ink-secondary tabular-nums">
                  Alerts could not be updated. {lastChecked}
                </p>
              )}
              {alerts.map((alert) => {
                const severe = isSevereAlertSeverity(alert.severity);
                return (
                  <div
                    key={alert.id}
                    className={cn(
                      "space-y-1.5 rounded-2xl border p-4 text-xs",
                      severe ? "border-rose/30 bg-rose/10" : "border-amber/30 bg-amber/10",
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <AlertTriangle
                        className={cn("h-3.5 w-3.5", severe ? "text-rose" : "text-amber")}
                        aria-hidden="true"
                      />
                      <span className="font-semibold text-ink">{alert.event}</span>
                      <Badge
                        variant={getAlertSeverityTone(alert.severity)}
                        className="bg-surface/85 capitalize"
                      >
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
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function PhysicsTelemetryPanel({
  forecast,
  band,
  selectedBand,
  unit,
  minFreezeM,
  maxFreezeM,
}: {
  forecast: ForecastResponse;
  band: BandForecast;
  selectedBand: ElevationBandKey;
  unit: UnitSystem;
  minFreezeM: number;
  maxFreezeM: number;
}) {
  const currentHour = band.hourly[0];
  const snowLineM =
    currentHour?.snowLineM ?? band.daily[0]?.snowLineMinM ?? forecast.bands.base.elevationM;
  const freezingLevelM = currentHour?.freezingLevelM ?? minFreezeM;

  const snowLineRelation =
    snowLineM <= forecast.bands.base.elevationM
      ? "All-mountain snow down to base"
      : snowLineM <= forecast.bands.mid.elevationM
        ? "Rain/snow mix near base; snow above mid"
        : snowLineM <= forecast.bands.summit.elevationM
          ? "Snow confined to upper mountain"
          : "Snow line above summit elevation";

  return (
    <div className="space-y-8">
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
          <dd className="mt-1 text-xs text-ink-muted">{snowLineRelation}</dd>
        </div>
        <div className="rounded-2xl border border-border/70 bg-surface-subtle/40 p-4">
          <dt className="text-xs text-ink-muted">Freezing Level (48h)</dt>
          <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
            {formatElevation(freezingLevelM, unit)}
          </dd>
          <dd className="mt-1 text-xs text-ink-muted tabular-nums">
            Range: {formatElevation(minFreezeM, unit)}–{formatElevation(maxFreezeM, unit)}
          </dd>
        </div>
        <div className="rounded-2xl border border-border/70 bg-surface-subtle/40 p-4">
          <dt className="text-xs text-ink-muted">24h Crystal Ratio (SLR)</dt>
          <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
            {formatSlr(band.avgSlr24h)}
          </dd>
          <dd className="mt-1.5">
            <SnowQualityBadge quality={band.snowQuality} compact />
          </dd>
        </div>
        <div className="rounded-2xl border border-border/70 bg-surface-subtle/40 p-4">
          <dt className="text-xs text-ink-muted">Orographic Gain (48h)</dt>
          <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">
            +
            {formatSnow(
              Math.max(0, forecast.bands.summit.snow48h.p50Cm - forecast.bands.base.snow48h.p50Cm),
              unit,
            )}
          </dd>
          <dd className="mt-1 text-xs text-ink-muted">Summit gain over base</dd>
        </div>
      </dl>
    </div>
  );
}
