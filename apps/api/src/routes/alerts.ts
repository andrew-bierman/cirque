import { perRequest } from "@cirque/weather-core";
import {
  type AlertSeverity,
  type AlertsResponse,
  type AlertsStatus,
  type WeatherAlert,
  getResortBySlug,
} from "@cirque/contracts";
import { Elysia, t } from "elysia";
import { coalesceInFlight } from "../pipeline/service";
import { getCachedAlerts, getSavedAlerts, putCachedAlerts } from "../storage/cache";
import type { RuntimeDeps } from "../types";
import {
  errorResponse,
  markImmutableJsonPayload,
  respondWithConditionalJson,
} from "./http-cache";
import { getRequestRuntime, getWaitUntil } from "./runtime";

const NWS_ALERTS_URL = "https://api.weather.gov/alerts/active";
const NWS_USER_AGENT = "CirqueWeather/0.1 (open-source)";
const NWS_TIMEOUT_MS = 5000;
/** How long the last answer keeps being shown, as "could not be checked", while NWS is down. */
const MAX_SAVED_ALERTS_AGE_MS = 12 * 3600_000;
const inFlightAlerts = perRequest(() => new WeakMap<
  object,
  Map<string, Promise<{ payload: AlertsResponse; cacheable: boolean }>>
>());

interface NwsFeature {
  id?: unknown;
  properties?: {
    id?: unknown;
    event?: unknown;
    severity?: unknown;
    headline?: unknown;
    description?: unknown;
    onset?: unknown;
    effective?: unknown;
    sent?: unknown;
    expires?: unknown;
    ends?: unknown;
    senderName?: unknown;
  };
}

interface NwsAlertsPayload {
  features?: NwsFeature[];
}

const VALID_ALERT_SEVERITIES = new Set<AlertSeverity>([
  "extreme",
  "severe",
  "moderate",
  "minor",
  "unknown",
]);

function normalizeSeverity(raw: unknown): AlertSeverity {
  if (typeof raw !== "string") return "unknown";
  const normalized = raw.trim().toLowerCase() as AlertSeverity;
  return VALID_ALERT_SEVERITIES.has(normalized) ? normalized : "unknown";
}

/** An unreadable timestamp would otherwise produce an alert that can never expire. */
function parseableTimestamp(value: string, fallback: string): string {
  if (value === fallback) return fallback;
  return Number.isFinite(Date.parse(value)) ? value : fallback;
}

export function mapNwsFeatures(features: NwsFeature[], fallbackTimestamp: string): WeatherAlert[] {
  const alerts: WeatherAlert[] = [];
  const defaultExpiry = new Date(Date.parse(fallbackTimestamp) + 6 * 3600 * 1000).toISOString();

  for (let i = 0; i < features.length; i++) {
    const feature = features[i];
    const props = feature?.properties;
    if (!props) continue;

    const event = typeof props.event === "string" && props.event ? props.event : "Weather Alert";
    const id =
      typeof props.id === "string" && props.id
        ? props.id
        : typeof feature.id === "string" && feature.id
          ? feature.id
          : `nws-alert-${i}`;

    const startsAt =
      typeof props.onset === "string" && props.onset
        ? props.onset
        : typeof props.effective === "string" && props.effective
          ? props.effective
          : typeof props.sent === "string" && props.sent
            ? props.sent
            : fallbackTimestamp;

    // Prefer CAP `ends` (when the hazard ends) over `expires` (when the bulletin text updates).
    const expiresAt =
      typeof props.ends === "string" && props.ends
        ? props.ends
        : typeof props.expires === "string" && props.expires
          ? props.expires
          : defaultExpiry;

    alerts.push({
      id,
      event,
      severity: normalizeSeverity(props.severity),
      headline: typeof props.headline === "string" && props.headline ? props.headline : event,
      description: typeof props.description === "string" ? props.description : "",
      startsAt: parseableTimestamp(startsAt, fallbackTimestamp),
      expiresAt: parseableTimestamp(expiresAt, defaultExpiry),
      source:
        typeof props.senderName === "string" && props.senderName
          ? props.senderName
          : "NOAA National Weather Service",
    });
  }

  return alerts;
}

interface AlertExpiryIndex {
  expiresMs: number[];
  earliestExpiryMs: number;
}

const alertExpiryIndex = new WeakMap<WeatherAlert[], AlertExpiryIndex>();

function getAlertExpiryIndex(alerts: WeatherAlert[]): AlertExpiryIndex {
  let indexed = alertExpiryIndex.get(alerts);
  if (indexed) return indexed;

  const expiresMs = new Array<number>(alerts.length);
  let earliestExpiryMs = Number.POSITIVE_INFINITY;
  for (let i = 0; i < alerts.length; i += 1) {
    const parsed = Date.parse(alerts[i]!.expiresAt);
    expiresMs[i] = parsed;
    if (!Number.isFinite(parsed)) {
      earliestExpiryMs = Number.NEGATIVE_INFINITY;
    } else if (parsed < earliestExpiryMs) {
      earliestExpiryMs = parsed;
    }
  }
  indexed = { expiresMs, earliestExpiryMs };
  alertExpiryIndex.set(alerts, indexed);
  return indexed;
}

function withoutExpired(alerts: WeatherAlert[], nowMs: number): WeatherAlert[] {
  if (alerts.length === 0) return alerts;
  const { expiresMs, earliestExpiryMs } = getAlertExpiryIndex(alerts);
  if (earliestExpiryMs > nowMs) return alerts;

  let filtered: WeatherAlert[] | null = null;
  for (let i = 0; i < alerts.length; i += 1) {
    const expiresAt = expiresMs[i]!;
    // An expiry that cannot be read is treated as past: it must never be listed as active forever.
    const isActive = Number.isFinite(expiresAt) && expiresAt > nowMs;
    if (!isActive) {
      if (filtered === null) {
        filtered = alerts.slice(0, i);
      }
    } else if (filtered !== null) {
      filtered.push(alerts[i]!);
    }
  }
  return filtered ?? alerts;
}

export const ALERTS_CACHE_CONTROL = "public, max-age=120, stale-while-revalidate=300";

/**
 * Creates the resort weather alerts router (`GET /v1/resorts/:slug/alerts`).
 */
export function createAlertsRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/resorts", aot: false }).get(
    "/:slug/alerts",
    async ({ params, query, request, set }) => {
      const resort = getResortBySlug(params.slug);
      if (!resort) {
        return errorResponse(set, 404, { error: "Resort not found", slug: params.slug });
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const answer = (
        alertsStatus: AlertsStatus,
        known?: Pick<AlertsResponse, "alerts" | "updatedAt"> & Partial<Pick<AlertsResponse, "status" | "resortSlug" | "resortName">>,
      ): AlertsResponse => {
        if (!known) {
          return {
            resortSlug: resort.slug,
            resortName: resort.name,
            alerts: [],
            updatedAt: nowIso,
            status: alertsStatus,
          };
        }
        const activeAlerts = withoutExpired(known.alerts, nowMs);
        if (
          known.status === alertsStatus &&
          activeAlerts === known.alerts &&
          known.resortSlug === resort.slug &&
          known.resortName === resort.name
        ) {
          return known as AlertsResponse;
        }
        return {
          resortSlug: resort.slug,
          resortName: resort.name,
          alerts: activeAlerts,
          updatedAt: known.updatedAt,
          status: alertsStatus,
        };
      };

      if (resort.country !== "US") {
        set.headers["Cache-Control"] = ALERTS_CACHE_CONTROL;
        return answer("not_covered");
      }

      const { env } = getRequestRuntime();
      const waitUntil = getWaitUntil();
      const refresh = query.refresh === "true" || query.refresh === true;
      if (!refresh) {
        const cached = await getCachedAlerts(env, resort.slug, { waitUntil });
        if (cached) {
          const payload = answer("current", cached);
          if (payload === cached) {
            markImmutableJsonPayload(payload);
          }
          return respondWithConditionalJson({
            request,
            set,
            payload,
            cacheControl: ALERTS_CACHE_CONTROL,
          });
        }
      }

      const unavailableResponse = async (): Promise<{
        payload: AlertsResponse;
        cacheable: boolean;
      }> => {
        // Never drop a warning we know about just because NWS cannot be reached
        const cached = await getCachedAlerts(env, resort.slug, { waitUntil });
        if (cached) return { payload: answer("current", cached), cacheable: false };
        const saved = await getSavedAlerts(env, resort.slug);
        if (!saved) return { payload: answer("unavailable"), cacheable: false };
        const { updatedAt } = saved;
        const isRecent = nowMs - Date.parse(updatedAt) <= MAX_SAVED_ALERTS_AGE_MS;
        return {
          payload: answer("unavailable", { updatedAt, alerts: isRecent ? saved.alerts : [] }),
          cacheable: false,
        };
      };

      const fetchFn = deps?.fetchFn ?? fetch;
      const url = `${NWS_ALERTS_URL}?point=${resort.latitude},${resort.longitude}`;

      const loadAlerts = async (): Promise<{
        payload: AlertsResponse;
        cacheable: boolean;
      }> => {
        try {
          const response = await fetchFn(url, {
            headers: {
              "User-Agent": NWS_USER_AGENT,
              Accept: "application/geo+json, application/json",
            },
            signal: AbortSignal.timeout(NWS_TIMEOUT_MS),
          });

          if (!response.ok) {
            return await unavailableResponse();
          }

          const payload = (await response.json()) as NwsAlertsPayload;
          if (!Array.isArray(payload?.features)) {
            return await unavailableResponse();
          }
          const alertsResponse = answer("current", {
            alerts: mapNwsFeatures(payload.features, nowIso),
            updatedAt: nowIso,
          });
          markImmutableJsonPayload(alertsResponse);

          const persistTask = putCachedAlerts(env, resort.slug, alertsResponse);
          if (waitUntil) {
            waitUntil(persistTask);
          } else {
            await persistTask;
          }

          return { payload: alertsResponse, cacheable: true };
        } catch {
          return await unavailableResponse();
        }
      };

      const result = refresh
        ? await loadAlerts()
        : await coalesceInFlight(inFlightAlerts(), deps?.fetchFn, resort.slug, loadAlerts);

      if (!result.cacheable) {
        set.headers["Cache-Control"] = "no-store";
        return result.payload;
      }

      return respondWithConditionalJson({
        request,
        set,
        payload: result.payload,
        cacheControl: ALERTS_CACHE_CONTROL,
      });
    },
    {
      params: t.Object({
        slug: t.String(),
      }),
      query: t.Object({
        refresh: t.Optional(t.Union([t.String(), t.Boolean()])),
      }),
      detail: {
        summary: "Weather alerts",
        description:
          "Only `status: \"current\"` with an empty list means no alerts. `unavailable`: the National Weather Service could not be checked; unexpired alerts from the last 12 hours stay listed and `updatedAt` is when it was last reached. `not_covered`: no service covers the resort.",
      },
    },
  );
}
