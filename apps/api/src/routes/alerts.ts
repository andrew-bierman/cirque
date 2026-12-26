import {
  type AlertSeverity,
  AlertSeveritySchema,
  type AlertsResponse,
  AlertsResponseSchema,
  type WeatherAlert,
  WeatherAlertSchema,
  getResortBySlug,
} from "@cirque/contracts";
import { Elysia, status, t } from "elysia";
import { getCachedAlerts, putCachedAlerts } from "../storage/cache";
import type { RuntimeDeps } from "../types";
import { getRequestRuntime, getWaitUntil } from "./runtime";

const NWS_ALERTS_URL = "https://api.weather.gov/alerts/active";
const NWS_USER_AGENT = "CirqueWeather/0.1 (open-source)";
const NWS_TIMEOUT_MS = 5000;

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

function normalizeSeverity(raw: unknown): AlertSeverity {
  if (typeof raw !== "string") return "unknown";
  const parsed = AlertSeveritySchema.safeParse(raw.trim().toLowerCase());
  return parsed.success ? parsed.data : "unknown";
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

    const parsed = WeatherAlertSchema.safeParse({
      id,
      event,
      severity: normalizeSeverity(props.severity),
      headline: typeof props.headline === "string" && props.headline ? props.headline : event,
      description: typeof props.description === "string" ? props.description : "",
      startsAt,
      expiresAt,
      source:
        typeof props.senderName === "string" && props.senderName
          ? props.senderName
          : "NOAA National Weather Service",
    });

    if (parsed.success) {
      alerts.push(parsed.data);
    }
  }

  return alerts;
}

export const ALERTS_CACHE_CONTROL = "public, max-age=120, stale-while-revalidate=300";

/**
 * Creates the resort weather alerts router (`GET /v1/resorts/:slug/alerts`).
 */
export function createAlertsRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/resorts", aot: false }).get(
    "/:slug/alerts",
    async ({ params, query, set }) => {
      const resort = getResortBySlug(params.slug);
      if (!resort) {
        return status(404, { error: "Resort not found", slug: params.slug });
      }

      const nowIso = new Date().toISOString();
      const emptyResponse = (): AlertsResponse =>
        AlertsResponseSchema.parse({
          resortSlug: resort.slug,
          resortName: resort.name,
          alerts: [],
          updatedAt: nowIso,
        });

      if (resort.country !== "US") {
        set.headers["Cache-Control"] = ALERTS_CACHE_CONTROL;
        return emptyResponse();
      }

      const { env } = getRequestRuntime();
      const refresh = query.refresh === "true" || query.refresh === true;
      if (!refresh) {
        const cached = await getCachedAlerts(env, resort.slug);
        if (cached) {
          set.headers["Cache-Control"] = ALERTS_CACHE_CONTROL;
          return cached;
        }
      }

      const unavailableResponse = async (): Promise<AlertsResponse> => {
        set.headers["Cache-Control"] = "no-store";
        // Never report "no alerts" over a still-valid cached warning
        return (await getCachedAlerts(env, resort.slug)) ?? emptyResponse();
      };

      const fetchFn = deps?.fetchFn ?? fetch;
      const url = `${NWS_ALERTS_URL}?point=${resort.latitude},${resort.longitude}`;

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
        const features = Array.isArray(payload?.features) ? payload.features : [];
        const alertsResponse = AlertsResponseSchema.parse({
          resortSlug: resort.slug,
          resortName: resort.name,
          alerts: mapNwsFeatures(features, nowIso),
          updatedAt: nowIso,
        });

        const persistTask = putCachedAlerts(env, resort.slug, alertsResponse);
        const waitUntil = getWaitUntil();
        if (waitUntil) {
          waitUntil(persistTask);
        } else {
          await persistTask;
        }

        set.headers["Cache-Control"] = ALERTS_CACHE_CONTROL;
        return alertsResponse;
      } catch {
        return await unavailableResponse();
      }
    },
    {
      params: t.Object({
        slug: t.String(),
      }),
      query: t.Object({
        refresh: t.Optional(t.Union([t.String(), t.Boolean()])),
      }),
    },
  );
}
