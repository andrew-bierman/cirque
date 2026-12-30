import type { AlertsSource } from "@/lib/data-source";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSwe,
  formatWind,
} from "@/lib/units";
import type { BandForecast, ForecastResponse, ObservationsResponse } from "@cirque/contracts";

export type TelemetryTabKey = "models" | "snowpack" | "wind" | "physics";

export type TelemetryGlanceTone = "default" | "glacier" | "alpine" | "amber" | "rose";

export interface TelemetryGlanceItem {
  tab: TelemetryTabKey;
  label: string;
  primary: string;
  secondary: string;
  tone: TelemetryGlanceTone;
}

function summarizeModelsGlance(
  forecast: ForecastResponse,
  unit: UnitSystem,
): TelemetryGlanceItem {
  const models = forecast.models;
  if (models.length === 0) {
    return {
      tab: "models",
      label: "Models",
      primary: "Consensus",
      secondary: "Ensemble view",
      tone: "default",
    };
  }
  let minCm = Number.POSITIVE_INFINITY;
  let maxCm = Number.NEGATIVE_INFINITY;
  for (const model of models) {
    const val = model.snow48hCm;
    if (!Number.isFinite(val)) continue;
    if (val < minCm) minCm = val;
    if (val > maxCm) maxCm = val;
  }
  const hasRange = Number.isFinite(minCm) && Number.isFinite(maxCm);
  const spreadText = hasRange
    ? `${formatSnow(minCm, unit)}–${formatSnow(maxCm, unit)} 48h`
    : "48h spread";
  const agreementPct = Math.round(forecast.briefing.modelAgreementPct);
  const tone: TelemetryGlanceTone =
    agreementPct >= 80 ? "alpine" : agreementPct < 60 ? "amber" : "glacier";

  return {
    tab: "models",
    label: "Models",
    primary: `${models.length} NWP · ${agreementPct}% agree`,
    secondary: spreadText,
    tone,
  };
}

function summarizeSnowpackGlance(
  observations: ObservationsResponse | undefined,
  observationsLoading: boolean,
  observationsError: boolean,
  totalSwe48hMm: number,
  unit: UnitSystem,
): TelemetryGlanceItem {
  const primary = `${formatSwe(totalSwe48hMm, unit)} SWE`;
  if (observationsLoading) {
    return {
      tab: "snowpack",
      label: "Snowpack",
      primary,
      secondary: "Checking SNOTEL…",
      tone: "default",
    };
  }
  if (observationsError) {
    return {
      tab: "snowpack",
      label: "Snowpack",
      primary,
      secondary: "SNOTEL feed offline",
      tone: "amber",
    };
  }
  const liveCount = observations?.stations.length ?? 0;
  const missingCount = observations?.unavailableStations?.length ?? 0;
  if (liveCount > 0) {
    return {
      tab: "snowpack",
      label: "Snowpack",
      primary,
      secondary: `${liveCount} live ${liveCount === 1 ? "station" : "stations"}`,
      tone: "alpine",
    };
  }
  if (missingCount > 0) {
    return {
      tab: "snowpack",
      label: "Snowpack",
      primary,
      secondary: "Stations silent",
      tone: "amber",
    };
  }
  return {
    tab: "snowpack",
    label: "Snowpack",
    primary,
    secondary: "48h modeled SWE",
    tone: "default",
  };
}

function summarizeWindGlance(
  forecast: ForecastResponse,
  alerts: AlertsSource,
  peakGust48hKph: number,
  unit: UnitSystem,
): TelemetryGlanceItem {
  const primary = `${formatWind(peakGust48hKph, unit)} gust`;
  if (alerts.alerts.length > 0) {
    const count = alerts.alerts.length;
    return {
      tab: "wind",
      label: "Wind & Alerts",
      primary,
      secondary: `${count} active ${count === 1 ? "advisory" : "advisories"}`,
      tone: "rose",
    };
  }
  if (alerts.state === "loading") {
    return {
      tab: "wind",
      label: "Wind & Alerts",
      primary,
      secondary: "Checking NWS…",
      tone: "default",
    };
  }
  if (alerts.state === "unavailable") {
    return {
      tab: "wind",
      label: "Wind & Alerts",
      primary,
      secondary: "NWS feed offline",
      tone: "amber",
    };
  }
  if (alerts.state === "not_covered" || alerts.state === "not_offered") {
    return {
      tab: "wind",
      label: "Wind & Alerts",
      primary,
      secondary: `Hold risk: ${forecast.briefing.windHoldRisk}`,
      tone: forecast.briefing.windHoldRisk === "high" ? "amber" : "default",
    };
  }
  return {
    tab: "wind",
    label: "Wind & Alerts",
    primary,
    secondary: `Hold: ${forecast.briefing.windHoldRisk} · 0 NWS`,
    tone: forecast.briefing.windHoldRisk === "high" ? "amber" : "alpine",
  };
}

function summarizePhysicsGlance(
  forecast: ForecastResponse,
  band: BandForecast,
  unit: UnitSystem,
): TelemetryGlanceItem {
  const snowLineM =
    band.hourly[0]?.snowLineM ?? band.daily[0]?.snowLineMinM ?? forecast.bands.base.elevationM;
  const primary = formatElevation(snowLineM, unit);
  const secondary = `Snow line · ${formatSlr(band.avgSlr24h)} SLR`;
  const tone: TelemetryGlanceTone =
    snowLineM <= forecast.bands.base.elevationM ? "glacier" : "default";

  return {
    tab: "physics",
    label: "Upper-Air",
    primary,
    secondary,
    tone,
  };
}

/** Builds fail-closed at-a-glance metrics for the four meteorological telemetry tabs. */
export function buildTelemetryGlance({
  forecast,
  band,
  unit,
  observations,
  observationsLoading,
  observationsError,
  alerts,
  totalSwe48hMm,
  peakGust48hKph,
}: {
  forecast: ForecastResponse;
  band: BandForecast;
  unit: UnitSystem;
  observations?: ObservationsResponse;
  observationsLoading: boolean;
  observationsError: boolean;
  alerts: AlertsSource;
  totalSwe48hMm: number;
  peakGust48hKph: number;
}): TelemetryGlanceItem[] {
  return [
    summarizeModelsGlance(forecast, unit),
    summarizeSnowpackGlance(
      observations,
      observationsLoading,
      observationsError,
      totalSwe48hMm,
      unit,
    ),
    summarizeWindGlance(forecast, alerts, peakGust48hKph, unit),
    summarizePhysicsGlance(forecast, band, unit),
  ];
}
