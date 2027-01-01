import { describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { getOrFetchForecast } from "../src/pipeline/service";
import { clearCalibrationMemoryCache } from "../src/storage/calibration";
import { clearInMemoryCaches } from "../src/storage/cache";
import { scoreClosedLedgerEntries } from "../src/services/ledger-scorer";

function buildMockOpenMeteoPayload(startIso = "2026-12-29T00:00", hours = 72) {
  const startMs = Date.parse(`${startIso}Z`);
  const time = Array.from({ length: hours }, (_, i) =>
    new Date(startMs + i * 3600_000).toISOString().slice(0, 16),
  );
  const hourly: Record<string, Array<number | string>> = { time };
  for (const modelId of [
    "ecmwf_ifs025",
    "ncep_hrrr_conus",
    "ncep_nbm_conus",
    "gfs_global",
    "gem_seamless",
    "icon_seamless",
  ]) {
    hourly[`temperature_2m_${modelId}`] = Array.from({ length: hours }, () => -6);
    hourly[`relative_humidity_2m_${modelId}`] = Array.from({ length: hours }, () => 85);
    hourly[`precipitation_${modelId}`] = Array.from({ length: hours }, () => 1.2);
    hourly[`precipitation_probability_${modelId}`] = Array.from({ length: hours }, () => 80);
    hourly[`cloud_cover_${modelId}`] = Array.from({ length: hours }, () => 90);
    hourly[`visibility_${modelId}`] = Array.from({ length: hours }, () => 1200);
    hourly[`wind_speed_10m_${modelId}`] = Array.from({ length: hours }, () => 20);
    hourly[`wind_gusts_10m_${modelId}`] = Array.from({ length: hours }, () => 35);
    hourly[`wind_direction_10m_${modelId}`] = Array.from({ length: hours }, () => 280);
    hourly[`freezing_level_height_${modelId}`] = Array.from({ length: hours }, () => 2100);
    hourly[`temperature_850hPa_${modelId}`] = Array.from({ length: hours }, () => -4);
    hourly[`temperature_700hPa_${modelId}`] = Array.from({ length: hours }, () => -14);
  }
  return {
    elevation: 2800,
    utc_offset_seconds: 0,
    timezone: "UTC",
    hourly,
  };
}

describe("pipeline parallel calibration and ledger-scorer hot paths", () => {
  it("starts Open-Meteo fetch concurrently with D1 calibration query instead of waiting serially", async () => {
    clearInMemoryCaches();
    clearCalibrationMemoryCache();
    const alta = getResortBySlug("alta")!;

    let releaseCalibration!: () => void;
    const calibrationGate = new Promise<void>((resolve) => {
      releaseCalibration = resolve;
    });
    let fetchStartedBeforeCalibrationDone = false;
    let calibrationFinished = false;

    const mockDb = {
      prepare: (sql: string) => ({
        bind: (..._args: unknown[]) => ({
          all: async () => {
            if (sql.includes("verification_scores")) {
              await calibrationGate;
              calibrationFinished = true;
            }
            return { results: [], success: true, meta: {} };
          },
          raw: async () => {
            if (sql.includes("verification_scores")) {
              await calibrationGate;
              calibrationFinished = true;
            }
            return [];
          },
          run: async () => ({ results: [], success: true, meta: {} }),
          first: async () => null,
        }),
      }),
    } as unknown as D1Database;

    const fetchFn: FetcherLike = async () => {
      fetchStartedBeforeCalibrationDone = !calibrationFinished;
      releaseCalibration();
      return new Response(JSON.stringify(buildMockOpenMeteoPayload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const forecast = await getOrFetchForecast(alta, { DB: mockDb }, {
      refresh: true,
      fetchFn,
      recordRun: false,
      persistToR2: false,
    });

    expect(fetchStartedBeforeCalibrationDone).toBe(true);
    expect(forecast.resortSlug).toBe("alta");
    expect(forecast.bands.mid.snow24h.p50Cm).toBeGreaterThan(0);
  });

  it("scores multi-chunk (>10) non-SNOTEL ledger rows via binary-searched Open-Meteo snowfall", async () => {
    const chamonix = getResortBySlug("chamonix")!;
    const now = new Date("2026-12-29T12:00:00Z");

    // 12 closed 24h windows (> SCORES_PER_INSERT = 10) to exercise parallel chunked saves + binary search
    const rows = Array.from({ length: 12 }, (_, idx) => {
      const endMs = Date.parse("2026-12-29T06:00:00Z") - idx * 6 * 3600_000;
      const startMs = endMs - 24 * 3600_000;
      return [
        `chamonix:run-${idx}:24h:mid`,
        chamonix.slug,
        new Date(startMs).toISOString(),
        new Date(startMs).toISOString(),
        new Date(endMs).toISOString(),
        24,
        "mid",
        8,
        12,
        18,
        JSON.stringify({ ecmwf_ifs: 11, dwd_icon: 14 }),
        "cirque-3.0-global",
        new Date(startMs).toISOString(),
      ];
    });

    let insertBatches = 0;
    const insertedRows: unknown[] = [];
    const mockDb = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          raw: async () => (sql.includes("from \"forecast_ledger\"") ? rows : []),
          all: async () => ({ results: [], success: true, meta: {} }),
          run: async () => {
            if (sql.includes("insert into \"verification_scores\"")) {
              insertBatches += 1;
              insertedRows.push(...args);
            }
            return { results: [], success: true, meta: {} };
          },
          first: async () => null,
        }),
      }),
    } as unknown as D1Database;

    const seriesStartMs = Date.parse("2026-12-20T00:00:00Z");
    const totalHours = 240;
    const time = Array.from({ length: totalHours }, (_, i) =>
      new Date(seriesStartMs + i * 3600_000).toISOString().slice(0, 16),
    );
    const snowfall = Array.from({ length: totalHours }, () => 0.5);

    const fetchImpl: FetcherLike = async () =>
      new Response(JSON.stringify({ hourly: { time, snowfall } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    const res = await scoreClosedLedgerEntries({ DB: mockDb }, { now, fetchImpl });
    expect(res).toEqual({ scored: 12, skipped: 0 });
    expect(insertBatches).toBe(2); // 10 + 2 chunked inserts
    expect(insertedRows.length).toBe(12 * 10);
  });
});
