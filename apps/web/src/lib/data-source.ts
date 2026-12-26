import type {
  AlertsResponse,
  CompareResortItem,
  ForecastResponse,
  ObservationsResponse,
  Resort,
  SnotelObservation,
  StationReadingField,
  WeatherAlert,
} from "@cirque/contracts";
import { formatResortTime } from "./hourly";

/**
 * Turns API answers into what a screen may say about them: how old a number is, and whether it is
 * known at all. Components use these helpers instead of reading status fields themselves.
 *
 * `now` is null while the server renders and until the page hydrates, so both render the same text.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The API refreshes a forecast at least this often, so an older one is out of date. */
const FORECAST_FRESH_MS = 3 * HOUR_MS;
/** The API never serves a forecast older than this, and neither does a page that cannot refresh. */
const FORECAST_MAX_AGE_MS = 12 * HOUR_MS;
const READING_MAX_AGE_MS = DAY_MS;
/** An "all clear" only stands for this long after the alert service was last checked. */
const ALERTS_FRESH_MS = HOUR_MS;

export const UNKNOWN_VALUE = "—";

function getAgeMs(iso: string, now: number): number {
  return Math.max(0, now - Date.parse(iso));
}

function formatDuration(ageMs: number): string {
  if (ageMs < HOUR_MS) return `${Math.max(1, Math.floor(ageMs / MINUTE_MS))} min`;
  if (ageMs < 2 * DAY_MS) return `${Math.floor(ageMs / HOUR_MS)} h`;
  return `${Math.floor(ageMs / DAY_MS)} days`;
}

/** "2:00 AM MST (5 h ago)", in resort time. */
export function formatTimeWithAge(iso: string, timezone: string, now: number | null): string {
  if (Number.isNaN(Date.parse(iso))) return "at an unknown time";
  const isOverADay = now !== null && getAgeMs(iso, now) >= DAY_MS;
  const options: Intl.DateTimeFormatOptions = {
    ...(isOverADay ? { month: "short", day: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  };
  let time: string;
  try {
    time = formatResortTime(iso, timezone, options);
  } catch {
    // A map point can ask for "auto" instead of a real time zone
    time = formatResortTime(iso, "UTC", options);
  }
  return now === null ? time : `${time} (${formatDuration(getAgeMs(iso, now))} ago)`;
}

export type ForecastState = "current" | "old" | "sample";

export interface ForecastSource {
  state: ForecastState;
  /** "Made 2:00 AM MST (5 h ago)" */
  madeLabel: string;
  /** The sentence a banner shows. Null when the forecast is current. */
  warning: string | null;
}

export function describeForecast(forecast: ForecastResponse, now: number | null): ForecastSource {
  const { cacheStatus, generatedAt } = forecast.provenance;
  if (cacheStatus === "fallback") {
    return {
      state: "sample",
      madeLabel: "Sample data, not a forecast",
      warning: "The weather API could not be reached. These are sample numbers, not a forecast.",
    };
  }
  const madeLabel = `Made ${formatTimeWithAge(generatedAt, forecast.timezone, now)}`;
  if (cacheStatus === "stale") {
    return {
      state: "old",
      madeLabel,
      warning: `Weather models could not be reached. ${madeLabel}`,
    };
  }
  if (now !== null && getAgeMs(generatedAt, now) > FORECAST_FRESH_MS) {
    return { state: "old", madeLabel, warning: `This forecast is out of date. ${madeLabel}` };
  }
  return { state: "current", madeLabel, warning: null };
}

/** True when a forecast saved in this browser is too old to stand in for one that failed to load. */
export function isTooOldToShow(forecast: ForecastResponse, now: number | null): boolean {
  return now !== null && getAgeMs(forecast.provenance.generatedAt, now) > FORECAST_MAX_AGE_MS;
}

/** A short age for one ranking row, or null when its forecast is current or its age is unknown. */
export function getOldRankingLabel(item: CompareResortItem, now: number | null): string | null {
  if (!item.generatedAt || now === null) return item.stale ? "Old forecast" : null;
  const ageMs = getAgeMs(item.generatedAt, now);
  return item.stale || ageMs > FORECAST_FRESH_MS ? `${formatDuration(ageMs)} old` : null;
}

/** "Forecasts made 12 min to 2 h ago". Null when no row says when it was made. */
export function formatRankingAge(
  items: readonly CompareResortItem[],
  now: number | null,
): string | null {
  if (now === null) return null;
  const ages = items.flatMap(({ generatedAt }) =>
    generatedAt ? [getAgeMs(generatedAt, now)] : [],
  );
  if (ages.length === 0) return null;
  const newest = formatDuration(Math.min(...ages));
  const oldest = formatDuration(Math.max(...ages));
  return newest === oldest
    ? `Forecasts made ${newest} ago`
    : `Forecasts made ${newest} to ${oldest} ago`;
}

/** Resorts the API could not forecast, leaving out any that `shown` still has a forecast for. */
export function getUnavailableResorts(
  resorts: readonly Resort[],
  unavailableSlugs: readonly string[],
  shown: readonly CompareResortItem[],
): Resort[] {
  const unavailable = new Set(unavailableSlugs);
  const shownSlugs = new Set(shown.map(({ slug }) => slug));
  return resorts.filter(({ slug }) => unavailable.has(slug) && !shownSlugs.has(slug));
}

/**
 * - `current`: the list is complete, so an empty one means no alerts
 * - `unavailable`: the alert service could not be checked
 * - `not_covered`: no alert service covers this resort
 * - `not_offered`: Cirque does not look up alerts here (forecasts for a point on the map)
 */
export type AlertsState = "loading" | "current" | "unavailable" | "not_covered" | "not_offered";

export interface AlertsSource {
  state: AlertsState;
  alerts: WeatherAlert[];
  /** When the alert service last answered. Null when it is current or was never reached. */
  lastCheckedAt: string | null;
}

export const NO_ALERTS_OFFERED: AlertsSource = {
  state: "not_offered",
  alerts: [],
  lastCheckedAt: null,
};

export function describeAlerts(
  answer: AlertsResponse | undefined,
  request: { isError: boolean; isFetching?: boolean; receivedAt: number },
  now: number,
): AlertsSource {
  if (!answer) {
    return {
      state: request.isError ? "unavailable" : "loading",
      alerts: [],
      lastCheckedAt: null,
    };
  }
  const alerts = answer.alerts.filter(({ expiresAt }) => !(Date.parse(expiresAt) <= now));
  if (answer.status === "not_covered") return { state: "not_covered", alerts, lastCheckedAt: null };

  const isFresh = getAgeMs(answer.updatedAt, now) <= ALERTS_FRESH_MS;
  if (answer.status === "current" && isFresh && !request.isError) {
    return { state: "current", alerts, lastCheckedAt: null };
  }
  // A page brought back after an hour is asking again, which is not an outage
  if (answer.status === "current" && request.isFetching && !request.isError && alerts.length === 0) {
    return { state: "loading", alerts, lastCheckedAt: null };
  }
  // With no earlier check to report, the API stamps the answer with the time it was sent
  const wasCheckedBefore =
    answer.status === "current" ||
    alerts.length > 0 ||
    request.receivedAt - Date.parse(answer.updatedAt) > 5 * MINUTE_MS;
  return {
    state: "unavailable",
    alerts,
    lastCheckedAt: wasCheckedBefore ? answer.updatedAt : null,
  };
}

/** "Last checked 2:00 AM MST (5 h ago)", or null when there is no earlier check to report. */
export function formatLastChecked(
  { lastCheckedAt }: AlertsSource,
  timezone: string,
  now: number | null,
): string | null {
  return lastCheckedAt && `Last checked ${formatTimeWithAge(lastCheckedAt, timezone, now)}`;
}

/** Moves stations whose last reading is over a day old to `unavailableStations`. */
export function keepRecentReadings(
  observations: ObservationsResponse | undefined,
  now: number,
): ObservationsResponse | undefined {
  if (!observations) return undefined;
  const isRecent = ({ observedAt }: SnotelObservation) =>
    getAgeMs(observedAt, now) <= READING_MAX_AGE_MS;
  const silent = observations.stations.filter((station) => !isRecent(station));
  if (silent.length === 0) return observations;
  return {
    ...observations,
    stations: observations.stations.filter(isRecent),
    unavailableStations: [
      ...(observations.unavailableStations ?? []),
      ...silent.map(({ stationId, stationName }) => ({ stationId, stationName })),
    ],
  };
}

export function isReadingMissing(station: SnotelObservation, field: StationReadingField): boolean {
  return station.missing?.includes(field) ?? false;
}

/** Formats one station value, or a dash when the station did not report it. */
export function formatReading(
  station: SnotelObservation,
  field: StationReadingField,
  format: (value: number) => string,
): string {
  return isReadingMissing(station, field) ? UNKNOWN_VALUE : format(station[field]);
}
