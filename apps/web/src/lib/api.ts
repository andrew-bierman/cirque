import type { CirqueApiApp } from "@cirque/api/rpc";
import {
  type AccuracyScorecard,
  type AlertsResponse,
  type CompareResortItem,
  type DashboardResponse,
  type ForecastResponse,
  type LiveVerificationSummary,
  type ObservationsResponse,
  RESORTS_CATALOG,
  type Resort,
  type SearchLocationResult,
  type TrackRecordResponse,
  UNAVAILABLE_SLUGS_HEADER,
} from "@cirque/contracts";
import { treaty } from "@elysiajs/eden";
import {
  getFixtureAccuracy,
  getFixtureAlerts,
  getFixtureCompare,
  getFixtureDashboard,
  getFixtureForecast,
  getFixtureObservations,
  getFixturePointForecast,
  getFixtureSearchLocations,
} from "./fixtures";

export class ApiError extends Error {
  readonly status: number;
  readonly url: string;
  readonly isNetworkError: boolean;

  constructor(message: string, options: { status: number; url: string; isNetworkError?: boolean }) {
    super(message);
    this.name = "ApiError";
    this.status = options.status;
    this.url = options.url;
    this.isNetworkError = Boolean(options.isNetworkError);
  }
}

export interface FetchClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  allowFixtureFallback?: boolean;
  isProd?: boolean;
  signal?: AbortSignal;
  /**
   * Coalesce concurrent identical GET requests sharing the same URL and fetch implementation.
   * Defaults to `true` in browser runtimes and `false` during SSR so server isolates never
   * share in-flight I/O across requests.
   */
  coalesce?: boolean;
}

export interface ApiResult<T> {
  data: T;
  fromFallback: boolean;
  /** Requested resorts the API has no current forecast for. */
  unavailableSlugs?: string[];
}

/** Marks a bundled forecast so no screen can take it for a real one. */
function asSample(forecast: ForecastResponse): ForecastResponse {
  return { ...forecast, provenance: { ...forecast.provenance, cacheStatus: "fallback" } };
}

export const DEFAULT_PRODUCTION_API_URL = "https://api.cirque.ski";

export interface ApiEnvOptions {
  envApiUrl?: string;
  processEnvApiUrl?: string;
  isProd?: boolean;
}

export function isProductionRuntime(): boolean {
  const env = (import.meta as { env?: Record<string, string | boolean | undefined> }).env;
  return Boolean(env?.PROD);
}

export function getEnvApiBaseUrl(options: ApiEnvOptions = {}): string {
  const env = (import.meta as { env?: Record<string, string | boolean | undefined> }).env;
  const isProd = options.isProd ?? isProductionRuntime();

  const viteRaw =
    options.envApiUrl !== undefined
      ? options.envApiUrl
      : typeof env?.VITE_API_URL === "string"
        ? env.VITE_API_URL
        : "";
  const normalizedVite = viteRaw.trim().replace(/\/+$/, "");
  if (normalizedVite) {
    return normalizedVite;
  }

  if (isProd) {
    const processRaw =
      options.processEnvApiUrl !== undefined
        ? options.processEnvApiUrl
        : typeof process !== "undefined" && typeof process.env?.VITE_API_URL === "string"
          ? process.env.VITE_API_URL
          : "";
    const normalizedProcess = processRaw.trim().replace(/\/+$/, "");
    if (normalizedProcess) {
      return normalizedProcess;
    }
    return DEFAULT_PRODUCTION_API_URL;
  }

  return "";
}

/** Returns true only during SSR when an upstream API base URL is configured. */
export function shouldRunSsrLoader(): boolean {
  return typeof window === "undefined" && Boolean(getEnvApiBaseUrl());
}

/** Bounded, no-fixture-fallback fetch options for SSR route loaders. */
export function getSsrLoaderFetchOptions(timeoutMs = 2500): FetchClientOptions {
  const signal =
    typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  return {
    signal,
    allowFixtureFallback: false,
  };
}

export function buildApiUrl(path: string, baseUrl = getEnvApiBaseUrl()): string {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return normalizedBase ? `${normalizedBase}${normalizedPath}` : normalizedPath;
}

export function createCirqueRpcClient(
  baseUrl = getEnvApiBaseUrl(),
  options?: { fetchImpl?: typeof fetch },
) {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, "");
  return treaty<CirqueApiApp>(normalizedBase, {
    keepDomain: normalizedBase === "",
    parseDate: false,
    fetcher: options?.fetchImpl,
  });
}

function normalizeApiErrorMessage(rawMessage: string, status: number): string {
  const trimmed = rawMessage.trim();
  if (
    status === 406 &&
    /only html requests are supported here/i.test(trimmed)
  ) {
    return "Cirque weather API is unreachable from this host.";
  }
  return trimmed;
}

async function extractErrorMessage(res: Response): Promise<string> {
  const fallback = res.statusText || `Request failed with status ${res.status}`;
  try {
    const body = (await res.json()) as { error?: unknown; message?: unknown };
    if (typeof body?.message === "string" && body.message.trim()) {
      return normalizeApiErrorMessage(body.message, res.status);
    }
    if (typeof body?.error === "string" && body.error.trim()) {
      return normalizeApiErrorMessage(body.error, res.status);
    }
  } catch {
    // Non-JSON error body; fall through to statusText.
  }
  return fallback;
}

const MAX_ETAG_CACHE_ENTRIES = 64;

interface EtagCacheEntry {
  etag: string;
  data: unknown;
  unavailableSlugs?: string[];
}

interface RawJsonResponse<T> {
  data: T;
  unavailableSlugs?: string[];
}

interface InFlightJsonEntry {
  controller: AbortController;
  promise: Promise<RawJsonResponse<unknown>>;
  activeCallers: number;
}

let apiEtagCaches = new WeakMap<object, Map<string, EtagCacheEntry>>();
let apiInFlightGets = new WeakMap<object, Map<string, InFlightJsonEntry>>();

export function clearApiClientCache(): void {
  apiEtagCaches = new WeakMap();
  apiInFlightGets = new WeakMap();
}

function getScopedStore<T>(store: WeakMap<object, Map<string, T>>, scope: object): Map<string, T> {
  let map = store.get(scope);
  if (!map) {
    map = new Map();
    store.set(scope, map);
  }
  return map;
}

function setBoundedEtagEntry(cache: Map<string, EtagCacheEntry>, url: string, entry: EtagCacheEntry): void {
  cache.delete(url);
  while (cache.size >= MAX_ETAG_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
  cache.set(url, entry);
}

function hasNoStoreDirective(cacheControl: string | null): boolean {
  if (!cacheControl) return false;
  return cacheControl
    .toLowerCase()
    .split(",")
    .some((part) => part.trim() === "no-store");
}

function parseUnavailableSlugs(headers: Headers): string[] | undefined {
  const slugs = headers.get(UNAVAILABLE_SLUGS_HEADER)?.split(",").filter(Boolean);
  return slugs?.length ? slugs : undefined;
}

function abortErrorFromSignal(signal: AbortSignal): DOMException {
  if (signal.reason instanceof DOMException && signal.reason.name === "AbortError") {
    return signal.reason;
  }
  return new DOMException("The operation was aborted.", "AbortError");
}

async function executeRawJsonFetch<T>(
  url: string,
  fetchFn: typeof fetch,
  etagCache: Map<string, EtagCacheEntry>,
  signal: AbortSignal | undefined,
): Promise<RawJsonResponse<T>> {
  const cached = etagCache.get(url);
  const headers: Record<string, string> = cached
    ? { Accept: "application/json", "If-None-Match": cached.etag }
    : { Accept: "application/json" };

  let response: Response;
  try {
    response = await fetchFn(url, {
      headers,
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    const reason = err instanceof Error ? err.message : "Network request failed";
    throw new ApiError(reason, { status: 0, url, isNetworkError: true });
  }

  if (response.status === 304) {
    void response.body?.cancel()?.catch(() => {});
    if (!cached) {
      throw new ApiError("Received 304 Not Modified without a cached response", {
        status: 304,
        url,
        isNetworkError: false,
      });
    }
    const refreshedEtag = response.headers.get("ETag")?.trim() || cached.etag;
    const refreshedSlugs =
      response.headers.get(UNAVAILABLE_SLUGS_HEADER) !== null
        ? parseUnavailableSlugs(response.headers)
        : cached.unavailableSlugs;
    if (hasNoStoreDirective(response.headers.get("Cache-Control"))) {
      etagCache.delete(url);
    } else {
      setBoundedEtagEntry(etagCache, url, {
        etag: refreshedEtag,
        data: cached.data,
        unavailableSlugs: refreshedSlugs,
      });
    }
    return {
      data: cached.data as T,
      ...(refreshedSlugs?.length ? { unavailableSlugs: refreshedSlugs } : {}),
    };
  }

  if (!response.ok) {
    const message = await extractErrorMessage(response);
    throw new ApiError(message, {
      status: response.status,
      url,
      isNetworkError: false,
    });
  }

  const data = (await response.json()) as T;
  const unavailableSlugs = parseUnavailableSlugs(response.headers);
  const etag = response.headers.get("ETag")?.trim();
  const noStore = hasNoStoreDirective(response.headers.get("Cache-Control"));
  if (etag && !noStore) {
    setBoundedEtagEntry(etagCache, url, { etag, data, unavailableSlugs });
  } else if (noStore) {
    etagCache.delete(url);
  }

  return { data, ...(unavailableSlugs?.length ? { unavailableSlugs } : {}) };
}

function awaitCoalescedJsonFetch<T>(
  url: string,
  fetchFn: typeof fetch,
  etagCache: Map<string, EtagCacheEntry>,
  callerSignal: AbortSignal | undefined,
): Promise<RawJsonResponse<T>> {
  if (callerSignal?.aborted) {
    return Promise.reject(abortErrorFromSignal(callerSignal));
  }

  const inFlight = getScopedStore(apiInFlightGets, fetchFn);
  let entry = inFlight.get(url);
  if (!entry) {
    const controller = new AbortController();
    const created: InFlightJsonEntry = {
      controller,
      promise: Promise.resolve({ data: undefined }),
      activeCallers: 0,
    };
    created.promise = executeRawJsonFetch<unknown>(url, fetchFn, etagCache, controller.signal).finally(
      () => {
        if (inFlight.get(url) === created) {
          inFlight.delete(url);
        }
      },
    );
    inFlight.set(url, created);
    entry = created;
  }

  entry.activeCallers += 1;

  return new Promise<RawJsonResponse<T>>((resolve, reject) => {
    let settled = false;

    const release = (): boolean => {
      if (settled) {
        return false;
      }
      settled = true;
      callerSignal?.removeEventListener("abort", onAbort);
      entry.activeCallers = Math.max(0, entry.activeCallers - 1);
      return true;
    };

    const onAbort = () => {
      if (!release()) {
        return;
      }
      if (entry.activeCallers === 0) {
        if (inFlight.get(url) === entry) {
          inFlight.delete(url);
        }
        entry.controller.abort();
      }
      reject(abortErrorFromSignal(callerSignal!));
    };

    callerSignal?.addEventListener("abort", onAbort, { once: true });

    entry.promise.then(
      (result) => {
        if (!release()) {
          return;
        }
        resolve(result as RawJsonResponse<T>);
      },
      (err) => {
        if (!release()) {
          return;
        }
        reject(err);
      },
    );
  });
}

export async function requestJson<T>(
  path: string,
  options: FetchClientOptions & { fallback?: () => T } = {},
): Promise<ApiResult<T>> {
  const isProd = options.isProd ?? isProductionRuntime();
  const baseUrl =
    options.baseUrl !== undefined ? options.baseUrl : getEnvApiBaseUrl({ isProd });
  const url = buildApiUrl(path, baseUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const canFallback = options.allowFixtureFallback ?? !isProd;
  const etagCache = getScopedStore(apiEtagCaches, fetchFn);
  // In the browser, coalesce concurrent GETs even when callers pass an AbortSignal (e.g. TanStack
  // Query). Outside the browser (Cloudflare Workers SSR), never coalesce on the global fetch so
  // concurrent SSR requests never share cross-request I/O.
  const shouldCoalesce =
    options.coalesce ??
    (typeof window !== "undefined" ||
      (options.signal === undefined && options.fetchImpl !== undefined));

  try {
    const raw = shouldCoalesce
      ? await awaitCoalescedJsonFetch<T>(url, fetchFn, etagCache, options.signal)
      : await executeRawJsonFetch<T>(url, fetchFn, etagCache, options.signal);
    return {
      data: raw.data,
      fromFallback: false,
      ...(raw.unavailableSlugs?.length ? { unavailableSlugs: [...raw.unavailableSlugs] } : {}),
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    if (err instanceof ApiError && err.isNetworkError && canFallback && options.fallback) {
      return { data: options.fallback(), fromFallback: true };
    }
    throw err;
  }
}

export async function fetchResorts(options?: FetchClientOptions): Promise<ApiResult<Resort[]>> {
  const result = await requestJson<Resort[] | { resorts: Resort[] }>("/v1/resorts", {
    ...options,
    fallback: () => RESORTS_CATALOG,
  });
  const resorts = Array.isArray(result.data) ? result.data : result.data.resorts;
  return { data: resorts, fromFallback: result.fromFallback };
}

export async function fetchForecast(
  slug: string,
  options?: FetchClientOptions,
): Promise<ApiResult<ForecastResponse>> {
  return requestJson<ForecastResponse>(`/v1/resorts/${encodeURIComponent(slug)}/forecast`, {
    ...options,
    fallback: () => asSample(getFixtureForecast(slug)),
  });
}

export async function fetchObservations(
  slug: string,
  options?: FetchClientOptions,
): Promise<ApiResult<ObservationsResponse>> {
  return requestJson<ObservationsResponse>(`/v1/resorts/${encodeURIComponent(slug)}/observations`, {
    ...options,
    fallback: () => getFixtureObservations(slug),
  });
}

export async function fetchCompare(
  options?: FetchClientOptions,
): Promise<ApiResult<CompareResortItem[]>> {
  const result = await requestJson<
    CompareResortItem[] | { resorts?: CompareResortItem[]; items?: CompareResortItem[] }
  >("/v1/compare", {
    ...options,
    fallback: () => getFixtureCompare(),
  });
  const list = Array.isArray(result.data)
    ? result.data
    : (result.data.resorts ?? result.data.items ?? []);
  return { ...result, data: list };
}

export async function fetchDashboard(
  options?: FetchClientOptions,
): Promise<ApiResult<DashboardResponse>> {
  return requestJson<DashboardResponse>("/v1/dashboard?limit=100", {
    ...options,
    fallback: () => getFixtureDashboard(),
  });
}

export async function fetchAccuracy(
  region?: string,
  options?: FetchClientOptions,
): Promise<ApiResult<AccuracyScorecard>> {
  const query = region ? `?region=${encodeURIComponent(region)}` : "";
  return requestJson<AccuracyScorecard>(`/v1/accuracy${query}`, {
    ...options,
    fallback: () => getFixtureAccuracy(),
  });
}

export async function fetchLiveVerificationSummary(
  options?: FetchClientOptions,
): Promise<ApiResult<LiveVerificationSummary>> {
  return requestJson<LiveVerificationSummary>("/v1/accuracy/live-summary", options);
}

export async function searchLocations(
  query: string,
  options?: FetchClientOptions,
): Promise<SearchLocationResult[]> {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }
  const result = await requestJson<SearchLocationResult[] | { results: SearchLocationResult[] }>(
    `/v1/resorts/search?q=${encodeURIComponent(trimmed)}`,
    {
      ...options,
      fallback: () => getFixtureSearchLocations(trimmed),
    },
  );
  return Array.isArray(result.data) ? result.data : (result.data.results ?? []);
}

export async function fetchPointForecast(
  loc: SearchLocationResult,
  options?: FetchClientOptions,
): Promise<ForecastResponse> {
  const params = new URLSearchParams({
    lat: String(loc.latitude),
    lon: String(loc.longitude),
    elevationM: String(Math.round(loc.elevationM)),
    name: loc.name,
    timezone: loc.timezone,
  });
  const result = await requestJson<ForecastResponse>(`/v1/forecast/point?${params.toString()}`, {
    ...options,
    fallback: () => asSample(getFixturePointForecast(loc)),
  });
  return result.data;
}

export async function fetchAlerts(
  slug: string,
  options?: FetchClientOptions,
): Promise<AlertsResponse> {
  const result = await requestJson<AlertsResponse>(
    `/v1/resorts/${encodeURIComponent(slug)}/alerts`,
    {
      ...options,
      fallback: () => getFixtureAlerts(slug),
    },
  );
  return result.data;
}

/** Has no sample data on purpose: an invented track record would be worse than none. */
export async function fetchTrackRecord(
  slug: string,
  options?: FetchClientOptions,
): Promise<TrackRecordResponse> {
  const result = await requestJson<TrackRecordResponse>(
    `/v1/resorts/${encodeURIComponent(slug)}/track-record`,
    options,
  );
  return result.data;
}

export interface TravelCorridorObservation {
  segment: string;
  condition: string;
  weather: string | null;
  restriction: string | null;
  updatedAt: string | null;
}

export interface TravelCorridorResponse {
  corridor: { id: string; name: string; provider: string; roadway: string };
  checkedAt: string;
  road: {
    status: "reported" | "unknown";
    observations: TravelCorridorObservation[];
    source: { url: string; updatedAt: string | null };
    reason?: string;
  };
  traction: {
    status: "required" | "not_required" | "unknown";
    publishedOrder: { devicesRequired: boolean; type: string; direction: string | null } | null;
    scope?: "sampled_checkpoints_only";
    source: { url: string; updatedAt: string | null };
    reason?: string;
  };
  closure: {
    status: "closed" | "directional" | "unknown";
    events: { id: number; scope: string; direction: string | null; updatedAt: string | null }[];
    source: { url: string; updatedAt: string | null };
    reason?: string;
  };
  alerts: {
    status: "reported" | "unknown";
    items: { id: number; message: string; updatedAt: string }[];
    source: { url: string; updatedAt: string | null };
    reason?: string;
  };
}

export async function fetchTravelCorridor(
  corridorId: string,
  options?: FetchClientOptions,
): Promise<TravelCorridorResponse> {
  const result = await requestJson<TravelCorridorResponse>(
    `/v1/travel/corridors/${encodeURIComponent(corridorId)}`,
    options,
  );
  return result.data;
}
