import { Database, type SQLQueryBindings } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { ForecastResponseSchema, getResortBySlug } from "@cirque/contracts";
import { estimateNewSnowCm } from "@cirque/weather-core";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { getOrFetchForecast } from "../src/pipeline/service";
import { DEFAULT_CIRQUE_EDGE_MODEL } from "../src/services/edge-ml";
import { scoreClosedLedgerEntries } from "../src/services/ledger-scorer";
import {
  clearInMemoryCaches,
  getLiveVerificationSummary,
  getResortCalibrationProfile,
  loadResortCalibrationProfiles,
  runD1WalkForwardBacktest,
} from "../src/storage/cache";
import type { Env } from "../src/types";

function createMockD1(): { db: D1Database; sqlite: Database; queryCount: () => number } {
  const sqlite = new Database(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  sqlite.exec(
    readFileSync(new URL("../migrations/0002_verification_ledger.sql", import.meta.url), "utf8"),
  );
  let queries = 0;

  const db = {
    prepare: (sql: string) => {
      const bindArgs = (args: unknown[]) => {
        const bindings = args as SQLQueryBindings[];
        return {
          raw: async () => {
            queries += 1;
            return sqlite.query(sql).values(...bindings);
          },
          all: async () => {
            queries += 1;
            return { results: sqlite.query(sql).all(...bindings) };
          },
          first: async (col?: string) => {
            queries += 1;
            const row = sqlite.query(sql).get(...bindings) as Record<string, unknown> | null;
            if (!row) return null;
            return col ? (row[col] ?? null) : row;
          },
          run: async () => {
            queries += 1;
            const result = sqlite.query(sql).run(...bindings);
            return { success: true, meta: { changes: result.changes } };
          },
        };
      };
      return { bind: (...args: unknown[]) => bindArgs(args), ...bindArgs([]) };
    },
  } as unknown as D1Database;

  return { db, sqlite, queryCount: () => queries };
}

function seedVerifiedStormHistory(
  sqlite: Database,
  resortSlug: string,
  count: number,
  options?: { nowMs?: number; biasFactor?: number },
): void {
  const nowMs = options?.nowMs ?? Date.now();
  const biasFactor = options?.biasFactor ?? 0.78;
  const obsPattern = [14, 24, 10, 32, 18, 8, 28, 20, 12, 30, 16, 22];

  const insertLedger = sqlite.query(
    `INSERT INTO forecast_ledger (
      id, resort_slug, issued_at, target_window_start, target_window_end,
      horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
      model_totals_json, edge_model_version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertScore = sqlite.query(
    `INSERT INTO verification_scores (
      id, ledger_id, resort_slug, observed_snow_cm, observed_swe_mm,
      cirque_error_cm, crps_cm, within_p10_p90, raw_model_errors_json, scored_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  for (let i = 0; i < count; i++) {
    const daysAgo = count - i + 1;
    const windowEndMs = nowMs - daysAgo * 24 * 3600_000;
    const windowStartMs = windowEndMs - 24 * 3600_000;
    const issuedAt = new Date(windowStartMs).toISOString();
    const targetWindowEnd = new Date(windowEndMs).toISOString();
    const scoredAt = new Date(windowEndMs + 3 * 3600_000).toISOString();

    const obs = obsPattern[i % obsPattern.length]!;
    const p50 = Math.round(obs * biasFactor * 10) / 10;
    const p10 = Math.max(0, Math.round(p50 * 0.88 * 10) / 10);
    const p90 = Math.round(p50 * 1.12 * 10) / 10;
    const sign = i % 2 === 0 ? 1 : -1;
    const rawErrors = {
      noaa_hrrr: Math.round(sign * 0.05 * obs * 10) / 10,
      noaa_nbm: Math.round(sign * 0.15 * obs * 10) / 10,
      ecmwf_ifs: Math.round(sign * 0.3 * obs * 10) / 10,
      noaa_gfs: Math.round(sign * 0.55 * obs * 10) / 10,
    };
    const id = `${resortSlug}:${issuedAt}:24h:mid`;

    insertLedger.run(
      id,
      resortSlug,
      issuedAt,
      issuedAt,
      targetWindowEnd,
      24,
      "mid",
      p10,
      p50,
      p90,
      JSON.stringify(
        Object.fromEntries(Object.entries(rawErrors).map(([k, err]) => [k, obs + err])),
      ),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );
    insertScore.run(
      `score:${id}`,
      id,
      resortSlug,
      obs,
      250,
      Math.round((p50 - obs) * 100) / 100,
      1.2,
      obs >= p10 && obs <= p90 ? 1 : 0,
      JSON.stringify(rawErrors),
      scoredAt,
    );
  }
}

beforeEach(() => clearInMemoryCaches());
afterEach(() => clearInMemoryCaches());

describe("D1 rolling calibration and hindcast backtesting pipeline", () => {
  it("loads active station-only calibration profiles once per D1 binding and skips model-analysis resorts", async () => {
    const { db, sqlite, queryCount } = createMockD1();
    const nowMs = Date.now();
    seedVerifiedStormHistory(sqlite, "alta", 16, { nowMs, biasFactor: 0.78 });
    seedVerifiedStormHistory(sqlite, "chamonix", 16, { nowMs, biasFactor: 0.78 });

    const env = { DB: db } as Env;
    const profiles = await loadResortCalibrationProfiles(env);
    expect(queryCount()).toBe(1);

    // Alta has SNOTEL stations -> active online calibration profile
    const altaProfile = profiles.get("alta");
    expect(altaProfile).toBeDefined();
    if (!altaProfile) throw new Error("Expected active Alta calibration profile");
    expect(altaProfile.horizons.short.active).toBe(true);
    expect(altaProfile.horizons.short.biasMultiplier).toBeGreaterThan(1.05);
    expect(altaProfile.horizons.short.modelSkillMultipliers.noaa_hrrr).toBeGreaterThan(
      altaProfile.horizons.short.modelSkillMultipliers.noaa_gfs ?? 0,
    );

    // Chamonix has no SNOTEL station -> never calibrated against Open-Meteo model_analysis
    expect(profiles.has("chamonix")).toBe(false);

    // Subsequent single-resort lookup hits the per-DB isolate cache with 0 extra D1 queries
    const cachedAlta = await getResortCalibrationProfile(env, "alta");
    expect(cachedAlta).toEqual(altaProfile);
    expect(queryCount()).toBe(1);

    // Separate D1 instance never inherits another DB's cached profile
    const other = createMockD1();
    expect(await getResortCalibrationProfile({ DB: other.db } as Env, "alta")).toBeUndefined();
  });

  it("never treats a row scored before a resort had a station as measured snow", async () => {
    const { db, sqlite } = createMockD1();
    seedVerifiedStormHistory(sqlite, "palisades-tahoe", 16, { biasFactor: 0.78 });
    sqlite.run("UPDATE verification_scores SET observed_swe_mm = NULL");

    const profiles = await loadResortCalibrationProfiles({ DB: db } as Env);
    expect(profiles.has("palisades-tahoe")).toBe(false);
  });

  it("wires active D1 SNOTEL calibration into getOrFetchForecast for SNOTEL resorts", async () => {
    const { db, sqlite } = createMockD1();
    seedVerifiedStormHistory(sqlite, "alta", 16, { biasFactor: 0.78 });
    const alta = getResortBySlug("alta")!;

    const now = new Date();
    const times = Array.from({ length: 72 }, (_, h) =>
      new Date(now.getTime() + h * 3600_000).toISOString().slice(0, 16),
    );
    const fetchFn: FetcherLike = async () =>
      Response.json({
        elevation: alta.bands.mid.elevationM,
        utc_offset_seconds: 0,
        hourly: {
          time: times,
          temperature_2m_ecmwf_ifs025: times.map(() => -7),
          relative_humidity_2m_ecmwf_ifs025: times.map(() => 86),
          precipitation_ecmwf_ifs025: times.map(() => 0.8),
          wind_speed_10m_ecmwf_ifs025: times.map(() => 18),
          temperature_2m_ncep_hrrr_conus: times.map((_, h) => (h < 48 ? -7 : null)),
          relative_humidity_2m_ncep_hrrr_conus: times.map((_, h) => (h < 48 ? 86 : null)),
          precipitation_ncep_hrrr_conus: times.map((_, h) => (h < 48 ? 1.0 : null)),
          wind_speed_10m_ncep_hrrr_conus: times.map((_, h) => (h < 48 ? 18 : null)),
          temperature_2m_ncep_nbm_conus: times.map(() => -7),
          relative_humidity_2m_ncep_nbm_conus: times.map(() => 86),
          precipitation_ncep_nbm_conus: times.map(() => 0.9),
          wind_speed_10m_ncep_nbm_conus: times.map(() => 18),
          temperature_2m_gfs_seamless: times.map(() => -7),
          relative_humidity_2m_gfs_seamless: times.map(() => 86),
          precipitation_gfs_seamless: times.map(() => 0.6),
          wind_speed_10m_gfs_seamless: times.map(() => 18),
        },
      });

    const uncalibrated = await getOrFetchForecast(alta, {}, { refresh: true, fetchFn });
    clearInMemoryCaches();
    const calibrated = await getOrFetchForecast(alta, { DB: db }, { refresh: true, fetchFn });

    expect(ForecastResponseSchema.safeParse(calibrated).success).toBe(true);
    expect(calibrated.bands.mid.snow24h.p50Cm).toBeGreaterThan(uncalibrated.bands.mid.snow24h.p50Cm);
  });

  it("runs walk-forward hindcast backtest directly over D1 ledger and scores", async () => {
    const { db, sqlite } = createMockD1();
    seedVerifiedStormHistory(sqlite, "alta", 20, { biasFactor: 0.78 });

    const backtest = await runD1WalkForwardBacktest({ DB: db } as Env);
    expect(backtest.evaluatedCount).toBe(20);
    expect(backtest.calibratedWindowCount).toBeGreaterThan(10);
    expect(backtest.comparison).not.toBeNull();
    expect(backtest.comparison!.deltaMaeCm).toBeLessThan(0);
    expect(backtest.comparison!.deltaCrpsCm).toBeLessThan(0);
    expect(backtest.comparison!.coverageAfter).toBeGreaterThan(
      backtest.comparison!.coverageBefore,
    );
  });

  it("despikes isolated ultrasonic SNOTEL depth glitches during scoreClosedLedgerEntries", async () => {
    const { db, sqlite } = createMockD1();
    const windowStart = "2026-12-09T00:00:00.000Z";
    const windowEnd = "2026-12-10T00:00:00.000Z";
    const ledgerId = "alta:2026-12-09T00:00:00.000Z:24h:mid";

    sqlite
      .query(
        `INSERT INTO forecast_ledger (
          id, resort_slug, issued_at, target_window_start, target_window_end,
          horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
          model_totals_json, edge_model_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ledgerId,
        "alta",
        windowStart,
        windowStart,
        windowEnd,
        24,
        "mid",
        6,
        10,
        15,
        JSON.stringify({ ecmwf_ifs: 11 }),
        DEFAULT_CIRQUE_EDGE_MODEL.version,
      );

    // AWDB UTC-8 local timestamps for Snowbird (766:UT:SNTL):
    // 2026-12-09 00:00Z = 2026-12-08 16:00 local (140 cm)
    // 2026-12-09 23:00Z = 2026-12-09 15:00 local (148 cm)
    // 2026-12-10 00:00Z = 2026-12-09 16:00 local (230 cm <-- ultrasonic glitch spike!)
    // 2026-12-10 01:00Z = 2026-12-09 17:00 local (149 cm)
    const fetchImpl: FetcherLike = async () =>
      Response.json([
        {
          stationTriplet: "766:UT:SNTL",
          data: [
            {
              stationElement: { elementCode: "SNWD", storedUnitCode: "cm" },
              values: [
                { date: "2026-12-08 16:00", value: 140 },
                { date: "2026-12-09 15:00", value: 148 },
                { date: "2026-12-09 16:00", value: 230 },
                { date: "2026-12-09 17:00", value: 149 },
              ],
            },
            {
              stationElement: { elementCode: "WTEQ", storedUnitCode: "mm" },
              values: [{ date: "2026-12-09 16:00", value: 260 }],
            },
          ],
        },
      ]);

    const res = await scoreClosedLedgerEntries(
      { DB: db } as Env,
      { now: new Date("2026-12-11T12:00:00.000Z"), fetchImpl },
    );
    expect(res).toEqual({ scored: 1, skipped: 0 });
    const score = sqlite
      .query("SELECT observed_snow_cm, cirque_error_cm FROM verification_scores WHERE ledger_id = ?")
      .get(ledgerId) as { observed_snow_cm: number; cirque_error_cm: number } | null;
    // Spike 230 cm rejected; nearest clean boundary reading is 148 cm (+8 cm, NOT +90 cm!)
    expect(score).toEqual({ observed_snow_cm: 8, cirque_error_cm: 2 });
  });

  it("computes continuous Brier 12-inch probability at threshold === p10 in getLiveVerificationSummary", async () => {
    const { db, sqlite } = createMockD1();
    const id = "alta:2026-12-09T00:00:00.000Z:24h:mid";
    sqlite
      .query(
        `INSERT INTO forecast_ledger (
          id, resort_slug, issued_at, target_window_start, target_window_end,
          horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
          model_totals_json, edge_model_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        "alta",
        "2026-12-09T00:00:00.000Z",
        "2026-12-09T00:00:00.000Z",
        "2026-12-10T00:00:00.000Z",
        24,
        "mid",
        30.48,
        40,
        50,
        JSON.stringify({ ecmwf_ifs: 38 }),
        DEFAULT_CIRQUE_EDGE_MODEL.version,
      );
    sqlite
      .query(
        `INSERT INTO verification_scores (
          id, ledger_id, resort_slug, observed_snow_cm, observed_swe_mm,
          cirque_error_cm, crps_cm, within_p10_p90, raw_model_errors_json, scored_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `score:${id}`,
        id,
        "alta",
        35,
        300,
        5,
        1.0,
        1,
        JSON.stringify({ ecmwf_ifs: 3 }),
        "2026-12-11T00:00:00.000Z",
      );

    const summary = await getLiveVerificationSummary({ DB: db } as Env);
    const cirque = summary.models.find((m) => m.modelId === "cirque");
    // At threshold === p10 (30.48 cm), P(Y >= p10) is 0.90 -> (0.90 - 1)^2 = 0.01 (not 0.0025 from 0.95)
    expect(cirque?.brier12in).toBe(0.01);
  });
});

describe("calibration history", () => {
  const HOUR = 3600_000;
  const forecast = { ecmwf_ifs: 1, noaa_hrrr: 13, noaa_nbm: 10, noaa_gfs: 13 };

  function insertChecked(
    sqlite: Database,
    endMs: number,
    row: { p50: number; depthCm: number; sweTotalMm: number },
  ) {
    const start = new Date(endMs - 24 * HOUR).toISOString();
    const id = `alta:${start}:24h:mid`;
    sqlite
      .query(
        `INSERT INTO forecast_ledger (id, resort_slug, issued_at, target_window_start,
          target_window_end, horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
          model_totals_json, edge_model_version)
         VALUES (?, 'alta', ?, ?, ?, 24, 'mid', 0, ?, 40, '{}', 'test')`,
      )
      .run(id, start, start, new Date(endMs).toISOString(), row.p50);
    const errors = Object.fromEntries(
      Object.entries(forecast).map(([model, cm]) => [model, cm - row.depthCm]),
    );
    sqlite
      .query(
        `INSERT INTO verification_scores (id, ledger_id, resort_slug, observed_snow_cm,
          observed_swe_mm, cirque_error_cm, crps_cm, within_p10_p90, raw_model_errors_json, scored_at)
         VALUES (?, ?, 'alta', ?, ?, 0, 1, 1, ?, ?)`,
      )
      .run(
        `score:${id}`,
        id,
        row.depthCm,
        row.sweTotalMm,
        JSON.stringify(errors),
        new Date(endMs + HOUR).toISOString(),
      );
  }

  /** Midnight UTC keeps each two-hourly batch inside one calendar day. */
  const today = () => Math.floor(Date.now() / (24 * HOUR)) * 24 * HOUR;

  it("one dry spell checked every two hours does not outvote earlier storms", async () => {
    const { db, sqlite } = createMockD1();
    for (let day = 20; day > 2; day--) {
      for (let hour = 0; hour < 24; hour += 2) {
        insertChecked(sqlite, today() - day * 24 * HOUR + hour * HOUR, {
          p50: 12,
          depthCm: 18,
          sweTotalMm: 300,
        });
      }
    }
    for (let hour = 0; hour < 48; hour += 2) {
      insertChecked(sqlite, today() - 48 * HOUR + hour * HOUR, {
        p50: 6,
        depthCm: 0,
        sweTotalMm: 300,
      });
    }
    const profile = (await loadResortCalibrationProfiles({ DB: db } as Env)).get("alta")!;
    expect(profile.horizons.short.sampleCount).toBe(20);
    expect(profile.horizons.short.biasMultiplier).toBeGreaterThan(1);
  });

  it("counts snow that settled as it fell, using the station's water gain", async () => {
    const { db, sqlite } = createMockD1();
    for (let day = 14; day > 0; day--) {
      // 15 mm of new water a day, but the pack settles as fast as it builds.
      insertChecked(sqlite, today() - day * 24 * HOUR, {
        p50: 12,
        depthCm: 0,
        sweTotalMm: 300 + (14 - day) * 15,
      });
    }
    const { short } = (await loadResortCalibrationProfiles({ DB: db } as Env)).get("alta")!.horizons;
    expect(short.biasMultiplier).toBeGreaterThan(0.9);
    expect(short.modelRmseCm.noaa_hrrr!).toBeLessThan(short.modelRmseCm.ecmwf_ifs!);
  });

  it("does not count rain soaking into the pack as new snow", () => {
    expect(estimateNewSnowCm(0, 30, 0)).toBe(0);
    expect(estimateNewSnowCm(0, 30, 5)).toBe(5);
    expect(estimateNewSnowCm(20, 15, 5)).toBe(20);
    expect(estimateNewSnowCm(4, null, 20)).toBe(4);
  });
});
