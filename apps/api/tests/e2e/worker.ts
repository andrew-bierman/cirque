import { RESORTS_CATALOG, type TrackRecordDay } from "@cirque/contracts";
import { createApp } from "../../src/app";
import { createDb } from "../../src/db/client";
import { forecastLedger, verificationScores } from "../../src/db/schema";
import type { FetcherLike } from "../../src/pipeline/fetch-types";
import { clearTrackRecordCache } from "../../src/routes/track-record";
import { CACHE_KINDS, buildCacheUrl, clearInMemoryCaches } from "../../src/storage/cache";
import { clearLedgerMemoryCaches, invalidateLedgerCaches } from "../../src/storage/ledger";
import type { Env } from "../../src/types";

/**
 * The real API app for local end-to-end tests. Only the network is swapped: every outgoing request
 * goes to the local feed stub, which answers for known hosts and records any other.
 */
interface E2eEnv extends Env {
  DB: D1Database;
  FORECAST_BUCKET: R2Bucket;
  FEED_STUB_URL: string;
}

const HOUR_MS = 3_600_000;
/** The day after the newest day in the track record fixture. */
const TRACK_RECORD_NOW = Date.parse("2027-01-11T18:00:00.000Z");

function createStubbedFetch(stubUrl: string): FetcherLike {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return realFetch(`${stubUrl}/feed/${url.host}${url.pathname}${url.search}`, init);
  };
}

const realFetch = globalThis.fetch.bind(globalThis);
let app: ReturnType<typeof createApp> | undefined;

function getApp(env: E2eEnv): ReturnType<typeof createApp> {
  if (!app) {
    const fetchFn = createStubbedFetch(env.FEED_STUB_URL);
    // Code that ignores the injected fetcher must not reach the internet either
    globalThis.fetch = fetchFn as typeof fetch;
    app = createApp({ fetchFn, now: () => TRACK_RECORD_NOW });
  }
  return app;
}

// The browser types this project shares with the site do not know the Worker default cache
const edgeCache = (caches as unknown as { default: Cache }).default;

async function clearCaches(): Promise<void> {
  clearInMemoryCaches();
  clearLedgerMemoryCaches();
  clearTrackRecordCache();
  await Promise.all(
    CACHE_KINDS.flatMap((kind) =>
      RESORTS_CATALOG.map(({ slug }) =>
        edgeCache.delete(buildCacheUrl(kind, slug)),
      ),
    ),
  );
}

async function listKeys(bucket: R2Bucket): Promise<string[]> {
  return (await bucket.list()).objects.map(({ key }) => key);
}

interface StoredCopy {
  storedAt: number;
  expiresAt?: number;
  data: {
    updatedAt?: string;
    provenance?: { generatedAt: string };
    stations?: Array<{ observedAt: string }>;
  };
}

/** Moves every stored copy `hours` into the past, as if that much time had gone by. */
async function ageStoredCopies(bucket: R2Bucket, hours: number): Promise<void> {
  const earlier = (iso: string) => new Date(Date.parse(iso) - hours * HOUR_MS).toISOString();
  for (const key of await listKeys(bucket)) {
    const object = await bucket.get(key);
    if (!object || !/^(forecasts|observations|alerts)\//.test(key)) continue;
    const copy = (await object.json()) as StoredCopy;
    copy.storedAt -= hours * HOUR_MS;
    if (copy.expiresAt) copy.expiresAt -= hours * HOUR_MS;
    const { data } = copy;
    if (data.updatedAt) data.updatedAt = earlier(data.updatedAt);
    if (data.provenance) data.provenance.generatedAt = earlier(data.provenance.generatedAt);
    for (const station of data.stations ?? []) station.observedAt = earlier(station.observedAt);
    await bucket.put(key, JSON.stringify(copy));
  }
}

/** Local tables only: this Worker has no account and no real database ID. */
async function clearTrackRecords(env: E2eEnv): Promise<void> {
  const db = createDb(env.DB);
  await db.delete(verificationScores);
  await db.delete(forecastLedger);
  invalidateLedgerCaches(env.DB);
}

/** Stores forecasts as if they had been archived and then scored. */
async function saveCheckedForecasts(
  env: E2eEnv,
  resortSlug: string,
  forecasts: TrackRecordDay[],
): Promise<void> {
  const db = createDb(env.DB);
  for (const { issuedAt, p10Cm, p50Cm, p90Cm, observedCm } of forecasts) {
    const id = `${resortSlug}:${issuedAt}:24h:mid`;
    await db.insert(forecastLedger).values({
      id,
      resortSlug,
      issuedAt,
      targetWindowStart: issuedAt,
      targetWindowEnd: new Date(Date.parse(issuedAt) + 24 * HOUR_MS).toISOString(),
      horizonHours: 24,
      cirqueP10Cm: p10Cm,
      cirqueP50Cm: p50Cm,
      cirqueP90Cm: p90Cm,
      modelTotalsJson: "{}",
      edgeModelVersion: "e2e",
    });
    await db.insert(verificationScores).values({
      id: `score:${id}`,
      ledgerId: id,
      resortSlug,
      observedSnowCm: observedCm,
      observedSweMm: 250,
      cirqueErrorCm: p50Cm - observedCm,
      crpsCm: 0,
      withinP10P90: observedCm >= p10Cm && observedCm <= p90Cm ? 1 : 0,
      rawModelErrorsJson: "{}",
    });
  }
  invalidateLedgerCaches(env.DB);
}

export default {
  async fetch(request: Request, env: E2eEnv, ctx: ExecutionContext): Promise<Response> {
    const api = getApp(env);
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/__e2e/age") {
      await ageStoredCopies(env.FORECAST_BUCKET, Number(url.searchParams.get("hours")));
      await clearCaches();
      return Response.json({ ok: true });
    }
    if (request.method === "POST" && url.pathname === "/__e2e/reset") {
      const keys = await listKeys(env.FORECAST_BUCKET);
      if (keys.length > 0) await env.FORECAST_BUCKET.delete(keys);
      await clearCaches();
      await clearTrackRecords(env);
      return Response.json({ ok: true });
    }
    if (request.method === "POST" && url.pathname === "/__e2e/track-record") {
      const slug = url.searchParams.get("slug") ?? "";
      await saveCheckedForecasts(env, slug, (await request.json()) as TrackRecordDay[]);
      return Response.json({ ok: true });
    }
    // Each request counts as a new visitor, so a long run never meets the per-visitor rate limit
    const visitor = new Request(request);
    visitor.headers.set("cf-connecting-ip", crypto.randomUUID());
    return api.fetch(visitor, env, ctx);
  },
};
