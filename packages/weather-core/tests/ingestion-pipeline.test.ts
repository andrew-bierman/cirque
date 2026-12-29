import { describe, expect, it } from "bun:test";
import {
  type BandForecast,
  type ForecastResponse,
  ForecastResponseSchema,
  type SnowRange,
  getResortBySlug,
} from "@cirque/contracts";
import {
  type CirqueEdgeModelWeights,
  DEFAULT_CIRQUE_EDGE_MODEL,
  type FetcherLike,
  ForecastUnavailableError,
  fetchResortObservations,
  fetchSnotelHourlySeries,
  forecastToCompareItem,
  generateResortForecast,
} from "../src/index";

const alta = getResortBySlug("alta")!;
const NOW = new Date("2026-12-14T00:00:00Z");
const HOURS = 168;
const MODEL_IDS = [
  "ecmwf_ifs025",
  "ncep_hrrr_conus",
  "ncep_nbm_conus",
  "gfs_seamless",
] as const;

const FIELD_DEFAULTS = {
  temperature_2m: -8,
  relative_humidity_2m: 85,
  precipitation: 1,
  precipitation_probability: 80,
  cloud_cover: 90,
  visibility: 1000,
  wind_speed_10m: 16,
  wind_gusts_10m: 24,
  wind_direction_10m: 290,
  freezing_level_height: 1600,
};
type Field = keyof typeof FIELD_DEFAULTS;
type Hourly = Record<string, unknown>;

function hourlyTimes(startIso: string, count: number): string[] {
  const start = Date.parse(startIso);
  return Array.from({ length: count }, (_, h) =>
    new Date(start + h * 3600_000).toISOString().slice(0, 16),
  );
}

/** A healthy, fully populated Alta payload: every model identical, 1 mm/h of cold snow. */
function healthyHourly(
  times = hourlyTimes("2026-12-14T00:00:00Z", HOURS),
): Hourly {
  const hourly: Hourly = { time: times };
  for (const id of MODEL_IDS) {
    for (const [field, value] of Object.entries(FIELD_DEFAULTS)) {
      hourly[`${field}_${id}`] = times.map(() => value);
    }
  }
  return hourly;
}

function setField(
  hourly: Hourly,
  field: Field,
  valueAt: (hour: number) => unknown,
  ids: readonly string[] = MODEL_IDS,
): Hourly {
  const count = (hourly.time as string[]).length;
  for (const id of ids) {
    hourly[`${field}_${id}`] = Array.from({ length: count }, (_, h) =>
      valueAt(h),
    );
  }
  return hourly;
}

function respondWith(body: string, status = 200): FetcherLike {
  return async () => new Response(body, { status });
}

function forecastFor(
  hourly: Hourly,
  options: {
    now?: Date;
    utcOffsetSeconds?: number;
    edgeModels?: Parameters<typeof generateResortForecast>[2] extends infer O
      ? O extends { edgeModels?: infer E }
        ? E
        : never
      : never;
  } = {},
): Promise<ForecastResponse> {
  return generateResortForecast(
    alta,
    {},
    {
      now: options.now ?? NOW,
      edgeModels: options.edgeModels,
      fetchFn: respondWith(
        JSON.stringify({
          elevation: alta.bands.mid.elevationM,
          utc_offset_seconds: options.utcOffsetSeconds ?? 0,
          hourly,
        }),
      ),
    },
  );
}

function expectOrdered(range: SnowRange): void {
  expect(range.p10Cm).toBeGreaterThanOrEqual(0);
  expect(range.p10Cm).toBeLessThanOrEqual(range.p50Cm);
  expect(range.p50Cm).toBeLessThanOrEqual(range.p90Cm);
}

function expectAllNumbersFinite(value: unknown, path = "$"): void {
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error(`non-finite number at ${path}`);
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      expectAllNumbersFinite(child, `${path}.${key}`);
    }
  }
}

function expectSoundForecast(forecast: ForecastResponse): void {
  expect(ForecastResponseSchema.safeParse(forecast).success).toBe(true);
  expectAllNumbersFinite(forecast);
  for (const band of Object.values(forecast.bands) as BandForecast[]) {
    for (const range of [
      band.snow24h,
      band.snow48h,
      band.snow7d,
      ...band.daily.map((d) => d.snow),
    ]) {
      expectOrdered(range);
    }
    for (const day of band.daily) {
      expect(day.overnightSnowCm).toBeLessThanOrEqual(day.snow.p50Cm);
    }
  }
}

/** MLP whose p90 grows with precipSpreadMm (feature 3); p50 follows precip (feature 1). */
const spreadSensitiveWeights: CirqueEdgeModelWeights = {
  ...DEFAULT_CIRQUE_EDGE_MODEL,
  version: "spread-sensitive-test",
  mlp: {
    inputMean: Array.from({ length: 14 }, () => 0),
    inputStd: Array.from({ length: 14 }, () => 1),
    conformalOffsetCm: 0.2,
    layers: [
      {
        weight: [
          Array.from({ length: 14 }, (_, i) => (i === 3 ? 2.5 : 0)),
          Array.from({ length: 14 }, (_, i) => (i === 1 ? 0.1 : 0)),
        ],
        bias: [0, 0],
      },
      {
        weight: [
          [0, 0.5],
          [0, 0.8],
          [3, 1],
        ],
        bias: [0.5, 1, 1.5],
      },
    ],
  },
};

describe("partial model outages", () => {
  it("does not count a model with temperature but no precipitation as a dry vote", async () => {
    const healthy = await forecastFor(healthyHourly());
    const outage = await forecastFor(
      setField(healthyHourly(), "precipitation", () => null, [
        "ncep_hrrr_conus",
      ]),
    );

    // The three remaining models are unanimous, so blend, spread and agreement are unchanged.
    expect(outage.bands.mid.snow24h).toEqual(healthy.bands.mid.snow24h);
    expect(outage.bands.mid.snow48h).toEqual(healthy.bands.mid.snow48h);
    expect(outage.bands.mid.snow7d).toEqual(healthy.bands.mid.snow7d);
    expect(outage.bands.mid.hourly[0]?.precipMm).toBe(
      healthy.bands.mid.hourly[0]!.precipMm,
    );
    expect(outage.briefing.modelAgreementPct).toBe(
      healthy.briefing.modelAgreementPct,
    );
    expectSoundForecast(outage);
  });

  it("still treats a reported 0 mm as a genuine dry vote", async () => {
    const healthy = await forecastFor(healthyHourly());
    const dryVote = await forecastFor(
      setField(healthyHourly(), "precipitation", () => 0, ["ncep_hrrr_conus"]),
    );
    expect(dryVote.bands.mid.snow24h.p50Cm).toBeLessThan(
      healthy.bands.mid.snow24h.p50Cm,
    );
    expect(dryVote.briefing.modelAgreementPct).toBeLessThan(
      healthy.briefing.modelAgreementPct,
    );
  });

  it("drops fully dead models and renormalizes the survivors' weights to 1", async () => {
    const hourly = healthyHourly();
    setField(hourly, "temperature_2m", () => null, ["ncep_hrrr_conus"]);
    hourly.temperature_2m_ncep_nbm_conus = [];
    const forecast = await forecastFor(hourly);

    expect(forecast.provenance.cacheStatus).toBe("live");
    expect(forecast.provenance.modelsUsed).toEqual(["ecmwf_ifs", "noaa_gfs"]);
    expect(forecast.models.reduce((sum, m) => sum + m.weight, 0)).toBeCloseTo(
      1,
      2,
    );
    expectSoundForecast(forecast);
  });

  it("tolerates uneven and empty per-variable arrays", async () => {
    const hourly = healthyHourly();
    for (const key of Object.keys(hourly)) {
      if (key.endsWith("_ncep_hrrr_conus"))
        hourly[key] = (hourly[key] as unknown[]).slice(0, 30);
    }
    hourly.wind_speed_10m_gfs_seamless = [];
    hourly.relative_humidity_2m_gfs_seamless = [70];
    delete hourly.freezing_level_height_gfs_seamless;

    const forecast = await forecastFor(hourly);
    expect(forecast.provenance.cacheStatus).toBe("live");
    expect(forecast.bands.mid.hourly).toHaveLength(HOURS);
    expectSoundForecast(forecast);
  });
});

describe("hours missing from every model", () => {
  const gapBetween = (start: number, end: number) => (h: number) =>
    h >= start && h < end ? null : -8;

  it("keeps 24h/48h windows on the clock instead of pulling in later snow", async () => {
    // 18 dry hours, a 6-hour gap in every model, then the storm starts at hour 24.
    const hourly = setField(healthyHourly(), "temperature_2m", gapBetween(18, 24));
    setField(hourly, "precipitation", (h) => (h >= 24 ? 2 : 0));
    setField(hourly, "wind_gusts_10m", (h) => (h >= 24 ? 110 : 20));
    const { bands, briefing } = await forecastFor(hourly);

    expect(bands.mid.hourly[18]?.time).toBe("2026-12-15T00:00");
    expect(bands.mid.snow24h).toEqual({ p10Cm: 0, p50Cm: 0, p90Cm: 0 });
    expect(bands.mid.snowOvernightCm).toBe(0);
    expect(bands.mid.summerMetrics?.precip24hMm).toBe(0);
    expect(bands.mid.hourlyHighlights?.total24hSnowCm).toBe(0);
    expect(briefing.windHoldRisk).toBe("low");

    const secondDay = bands.mid.hourly
      .filter((p) => p.time.startsWith("2026-12-15"))
      .reduce((sum, p) => sum + p.snowfallCm, 0);
    expect(bands.mid.snow48h.p50Cm).toBeCloseTo(secondDay, 1);
  });

  it("reads ensemble spread from the same hours as the ML window after a gap", async () => {
    // Models agree everywhere except hours 6..11, which no model has a temperature for.
    const hourly = setField(healthyHourly(), "temperature_2m", gapBetween(6, 12));
    const disagreeing = setField(
      { ...hourly },
      "precipitation",
      (h) => (h >= 6 && h < 12 ? 9 : 1),
      ["gfs_seamless"],
    );
    const edgeModels = {
      shortHorizon: spreadSensitiveWeights,
      multiHorizon: spreadSensitiveWeights,
    };
    const agreed = await forecastFor(hourly, { edgeModels });
    const actual = await forecastFor(disagreeing, { edgeModels });
    expect(actual.bands.mid.daily.map((d) => d.snow)).toEqual(
      agreed.bands.mid.daily.map((d) => d.snow),
    );
    expect(actual.bands.mid.snow24h).toEqual(agreed.bands.mid.snow24h);
  });

  it.each(["temperature_2m", "precipitation"] as const)(
    "is unavailable rather than dry when the first 24h has no %s",
    async (field) => {
      const hourly = setField(healthyHourly(), field, (h) =>
        h < 24 ? null : FIELD_DEFAULTS[field],
      );
      await expect(forecastFor(hourly)).rejects.toMatchObject({
        name: "ForecastUnavailableError",
        reason: "no_model_data",
      });
    },
  );

  it.each(["temperature_2m", "precipitation"] as const)(
    "needs %s for 18 of the first 24 hours before it states a 24h total",
    async (field) => {
      const withGapFrom = (start: number) =>
        setField(healthyHourly(), field, (h) =>
          h >= start && h < 24 ? null : FIELD_DEFAULTS[field],
        );
      expect((await forecastFor(withGapFrom(18))).provenance.cacheStatus).toBe("live");
      await expect(forecastFor(withGapFrom(17))).rejects.toMatchObject({
        reason: "no_model_data",
      });
    },
  );

  it("counts hours that different models cover between them", async () => {
    const hourly = setField(healthyHourly(), "precipitation", (h) => (h < 12 ? 1 : null));
    setField(hourly, "precipitation", (h) => (h < 12 ? null : 1), ["gfs_seamless"]);
    expect((await forecastFor(hourly)).provenance.cacheStatus).toBe("live");
  });
});

describe("malformed upstream values", () => {
  it("treats non-numeric samples as missing instead of discarding the live forecast", async () => {
    for (const field of Object.keys(FIELD_DEFAULTS) as Field[]) {
      const hourly = setField(
        healthyHourly(),
        field,
        (h) => (h === 3 ? "n/a" : FIELD_DEFAULTS[field]),
        ["gfs_seamless"],
      );
      const forecast = await forecastFor(hourly);
      expect(`${field}: ${forecast.provenance.cacheStatus}`).toBe(
        `${field}: live`,
      );
      expectSoundForecast(forecast);
    }
  });

  it("never emits Infinity from a JSON number that overflows", async () => {
    for (const field of Object.keys(FIELD_DEFAULTS) as Field[]) {
      const hourly = setField(healthyHourly(), field, (h) =>
        h === 3 ? "OVERFLOW" : FIELD_DEFAULTS[field],
      );
      const forecast = await generateResortForecast(
        alta,
        {},
        {
          now: NOW,
          fetchFn: respondWith(
            JSON.stringify({ elevation: 2600, hourly }).replaceAll(
              '"OVERFLOW"',
              "1e999",
            ),
          ),
        },
      );
      expect(forecast.provenance.cacheStatus).toBe("live");
      expectSoundForecast(forecast);
    }
  });

  it("treats a finite-but-absurd sample as missing instead of letting it overflow", async () => {
    // 1e308 survives JSON parsing, then overflows to Infinity once the physics scales it
    for (const field of Object.keys(FIELD_DEFAULTS) as Field[]) {
      const hourly = setField(
        healthyHourly(),
        field,
        (h) => (h === 3 ? 1e308 : FIELD_DEFAULTS[field]),
        ["gfs_seamless"],
      );
      const forecast = await forecastFor(hourly);
      expect(`${field}: ${forecast.provenance.cacheStatus}`).toBe(
        `${field}: live`,
      );
      expectSoundForecast(forecast);
    }

    // Every field the physics scales must read exactly as if that hour had not been reported
    const withSample = (field: string, sample: number | null) => {
      const hourly = healthyHourly();
      const baseline = FIELD_DEFAULTS[field as Field] ?? -6;
      hourly[`${field}_gfs_seamless`] = (hourly.time as string[]).map((_, h) =>
        h === 3 ? sample : baseline,
      );
      return forecastFor(hourly);
    };
    for (const field of [
      "temperature_2m",
      "precipitation",
      "wind_speed_10m",
      "wind_gusts_10m",
      "temperature_850hPa",
      "temperature_700hPa",
    ]) {
      expect(await withSample(field, 1e308)).toEqual(
        await withSample(field, null),
      );
    }
  });

  it("never turns negative precipitation into negative snow", async () => {
    const forecast = await forecastFor(
      setField(healthyHourly(), "precipitation", () => -5),
    );
    expect(forecast.bands.summit.snow7d).toEqual({
      p10Cm: 0,
      p50Cm: 0,
      p90Cm: 0,
    });
    expectSoundForecast(forecast);
  });
});

describe("total upstream failure", () => {
  const cases: Array<[string, FetcherLike]> = [
    ["HTTP 429", respondWith("{}", 429)],
    ["truncated JSON", respondWith('{"hourly":{"time":["2026-')],
    ["a JSON null body", respondWith("null")],
    ["no hourly block", respondWith('{"error":true,"reason":"no data"}')],
    ["empty time array", respondWith('{"hourly":{"time":[]}}')],
    [
      "every model all-null",
      respondWith(
        JSON.stringify({
          hourly: setField(healthyHourly(), "temperature_2m", () => null),
        }),
      ),
    ],
    [
      "a network error",
      async () => {
        throw new TypeError("network down");
      },
    ],
  ];
  for (const [name, fetchFn] of cases) {
    it(`is unavailable instead of invented on ${name}`, async () => {
      const failure = await generateResortForecast(
        alta,
        {},
        { fetchFn, now: NOW },
      ).then(
        () => "served a forecast",
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ForecastUnavailableError);
      expect((failure as ForecastUnavailableError).resortSlug).toBe("alta");
    });
  }

  it("retries transient HTTP 429 responses and succeeds when a retry returns 200", async () => {
    let attempts = 0;
    const fetchFn: FetcherLike = async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: true, reason: "Too many concurrent requests" }), {
          status: 429,
          headers: { "Retry-After": "0" },
        });
      }
      return new Response(JSON.stringify({ hourly: healthyHourly(), utc_offset_seconds: -25200 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const forecast = await generateResortForecast(alta, {}, { fetchFn, now: NOW });
    expect(attempts).toBe(2);
    expect(forecast.resortSlug).toBe("alta");
    expect(forecast.provenance.cacheStatus).toBe("live");
  });

  it("keeps the live physics forecast when only the edge-model lookup rejects", async () => {
    const withoutMl = await forecastFor(healthyHourly());
    const rejected = await forecastFor(healthyHourly(), {
      edgeModels: Promise.reject(new Error("R2 unavailable")),
    });
    expect(rejected).toEqual(withoutMl);
    expect(rejected.provenance.cacheStatus).toBe("live");
  });
});

describe("window boundaries", () => {
  it("puts snow in 24h, 48h and 7d windows by exact hour", async () => {
    const snowAt = async (hour: number) => {
      const { bands } = await forecastFor(
        setField(
          healthyHourly(hourlyTimes("2026-12-14T00:00:00Z", 192)),
          "precipitation",
          (h) => (h === hour ? 5 : 0),
        ),
      );
      return [bands.mid.snow24h, bands.mid.snow48h, bands.mid.snow7d].map(
        (r) => r.p50Cm > 0,
      );
    };
    expect(await snowAt(23)).toEqual([true, true, true]);
    expect(await snowAt(24)).toEqual([false, true, true]);
    expect(await snowAt(47)).toEqual([false, true, true]);
    expect(await snowAt(48)).toEqual([false, false, true]);
    expect(await snowAt(167)).toEqual([false, false, true]);
    expect(await snowAt(168)).toEqual([false, false, false]);
  });

  it("counts local 18:00-07:59 as overnight, not UTC", async () => {
    const overnightAt = async (localHour: number) => {
      const { bands } = await forecastFor(
        setField(healthyHourly(), "precipitation", (h) =>
          h === localHour ? 5 : 0,
        ),
        { now: new Date("2026-12-14T07:00:00Z"), utcOffsetSeconds: -7 * 3600 },
      );
      return bands.mid.snowOvernightCm > 0;
    };
    expect(await overnightAt(7)).toBe(true);
    expect(await overnightAt(8)).toBe(false);
    expect(await overnightAt(17)).toBe(false);
    expect(await overnightAt(18)).toBe(true);
  });

  it("keeps overnight snow within the ML 24h total it is part of", async () => {
    const edgeModels = {
      shortHorizon: spreadSensitiveWeights,
      multiHorizon: spreadSensitiveWeights,
    };
    // Snow falls only overnight, so the overnight share is the whole total
    const { bands } = await forecastFor(
      setField(healthyHourly(), "precipitation", (h) => (h % 24 < 8 ? 6 : 0)),
      { edgeModels },
    );
    for (const band of Object.values(bands) as BandForecast[]) {
      expect(band.snow24h.p50Cm).toBeGreaterThan(0);
      expect(band.snowOvernightCm).toBe(band.snow24h.p50Cm);
    }
  });

  it("covers 168 hours in the ML 7d total when the forecast starts late in the day", async () => {
    const edgeModels = {
      shortHorizon: spreadSensitiveWeights,
      multiHorizon: spreadSensitiveWeights,
    };
    // Starting at 20:00, hours 148..167 fall on an eighth calendar date
    const snow7dAt = async (snowHour: number) => {
      const times = hourlyTimes("2026-12-14T20:00:00Z", 240);
      const hourly = setField(healthyHourly(times), "precipitation", (h) =>
        h === snowHour ? 10 : 0,
      );
      const { bands } = await forecastFor(hourly, {
        now: new Date("2026-12-14T20:00:00Z"),
        edgeModels,
      });
      return bands.mid.snow7d.p50Cm;
    };
    const midweek = await snow7dAt(100);
    expect(midweek).toBeGreaterThan(0);
    expect(await snow7dAt(160)).toBe(midweek);
    expect(await snow7dAt(168)).toBe(0);
  });

  it("groups 25h and 23h DST days by local date without losing or double counting snow", async () => {
    const wallClock = (startUtc: string) =>
      Array.from({ length: HOURS }, (_, h) =>
        new Date(Date.parse(startUtc) + h * 3600_000)
          .toLocaleString("sv-SE", { timeZone: "America/Denver" })
          .slice(0, 16)
          .replace(" ", "T"),
      );
    for (const [start, offsetHours, date, hoursInDay] of [
      ["2026-11-01T06:00:00Z", -6, "2026-11-01", 25],
      ["2027-03-14T07:00:00Z", -7, "2027-03-14", 23],
    ] as const) {
      const { bands } = await forecastFor(healthyHourly(wallClock(start)), {
        now: new Date(start),
        utcOffsetSeconds: offsetHours * 3600,
      });
      const day = bands.mid.daily[0]!;
      const points = bands.mid.hourly.filter((p) => p.time.startsWith(date));
      expect(day.date).toBe(date);
      expect(points).toHaveLength(hoursInDay);
      expect(day.precipMm).toBeCloseTo(hoursInDay, 1);
      expect(new Set(bands.mid.daily.map((d) => d.date)).size).toBe(
        bands.mid.daily.length,
      );
      // The 24h window stays 24 elapsed hours, whatever the calendar day length.
      expect(bands.mid.summerMetrics?.precip24hMm).toBeCloseTo(24, 1);
    }
  });
});

describe("band assembly", () => {
  it("cools and wets monotonically from base to summit in a precipitating column", async () => {
    const forecast = await forecastFor(healthyHourly());
    const { base, mid, summit } = forecast.bands;
    for (let h = 0; h < HOURS; h++) {
      expect(base.hourly[h]!.tempC).toBeGreaterThan(mid.hourly[h]!.tempC);
      expect(mid.hourly[h]!.tempC).toBeGreaterThan(summit.hourly[h]!.tempC);
      expect(base.hourly[h]!.precipMm).toBeLessThan(mid.hourly[h]!.precipMm);
      expect(mid.hourly[h]!.precipMm).toBeLessThan(summit.hourly[h]!.precipMm);
    }
    expect(forecastToCompareItem(forecast, alta).snow24h).toEqual(mid.snow24h);
  });
});

describe("SNOTEL ingestion", () => {
  const stations = alta.stations.filter((s) => s.network === "SNOTEL");
  const element = (
    elementCode: string,
    storedUnitCode: string,
    values: unknown[],
  ) => ({
    stationElement: { elementCode, storedUnitCode },
    values,
  });
  const goodData = () => [
    element("SNWD", "in", [
      { date: "2026-12-13 00:00", value: 40 },
      { date: "2026-12-14 00:00", value: 44 },
    ]),
    element("WTEQ", "in", [{ date: "2026-12-14 00:00", value: 12 }]),
    element("TOBS", "degF", [{ date: "2026-12-14 00:00", value: 14 }]),
  ];
  const observe = (payload: unknown) =>
    fetchResortObservations(alta, {
      fetchFn: respondWith(JSON.stringify(payload)),
      now: NOW,
    });
  const healthyPayload = () =>
    stations.map((s) => ({
      stationTriplet: s.stationId,
      data: goodData() as unknown[],
    }));

  it("skips malformed rows without replacing real telemetry by synthetic values", async () => {
    const expected = await observe(healthyPayload());
    expect(expected.live).toBe(true);

    const badRow = healthyPayload();
    (badRow[0]!.data[0] as { values: unknown[] }).values.push(
      null,
      { date: 20261214, value: 99 },
      { value: 99 },
      { date: "not a date", value: 99 },
      { date: "2026-12-14 00:00", value: "99" },
      { date: "2026-12-14 00:00" },
    );
    const badElement = healthyPayload();
    badElement[0]!.data.unshift(null, {}, { stationElement: null });
    const badStation = [null, {}, ...healthyPayload()];

    for (const payload of [badRow, badElement, badStation]) {
      expect(await observe(payload)).toEqual(expected);
      const series = await fetchSnotelHourlySeries(alta, {
        beginDate: NOW,
        endDate: NOW,
        fetchFn: respondWith(JSON.stringify(payload)),
      });
      expect(series?.map((s) => s.snwdCm.length)).toEqual(
        stations.map(() => 2),
      );
    }
  });

  it("drops a finite-but-absurd reading whose unit conversion would overflow", async () => {
    const depthOnly = await observeOnly([
      element("SNWD", "in", [{ date: "2026-12-14 00:00", value: 44 }]),
    ]);
    const noData = await observeOnly([]);

    for (const [code, unit] of [
      ["SNWD", "in"],
      ["SNWD", "cm"],
    ] as const) {
      const absurd = await observeOnly([
        element(code, unit, [{ date: "2026-12-14 00:00", value: 1e308 }]),
      ]);
      expectAllNumbersFinite(absurd);
      expect(absurd).toEqual(noData);
    }

    for (const [code, unit] of [
      ["WTEQ", "in"],
      ["WTEQ", "mm"],
      ["TOBS", "degF"],
      ["TOBS", "degC"],
    ] as const) {
      const absurd = await observeOnly([
        element("SNWD", "in", [{ date: "2026-12-14 00:00", value: 44 }]),
        element(code, unit, [{ date: "2026-12-14 00:00", value: 1e308 }]),
      ]);
      expectAllNumbersFinite(absurd);
      expect(absurd).toEqual(depthOnly);
    }
  });

  it("ignores -99.9 / -9999 / null sentinels in every element", async () => {
    const payload = healthyPayload();
    for (const series of payload[0]!.data as Array<{ values: unknown[] }>) {
      for (const [i, value] of [-99.9, -9999, null].entries()) {
        series.values.push({ date: `2026-12-14 0${i + 1}:00`, value });
      }
    }
    expect(await observe(payload)).toEqual(await observe(healthyPayload()));
  });

  it("names a sentinel-only station as unavailable and never reports negative new snow", async () => {
    const payload = healthyPayload();
    payload[0]!.data = [
      element("SNWD", "in", [{ date: "2026-12-14 00:00", value: -99.9 }]),
    ];
    payload[1]!.data = [
      element("SNWD", "in", [
        { date: "2026-12-11 00:00", value: 60 },
        { date: "2026-12-13 00:00", value: 50 },
        { date: "2026-12-14 00:00", value: 45 },
      ]),
    ];
    const { live, observations } = await observe(payload);
    expect(live).toBe(true);
    expect(observations.unavailableStations).toEqual([
      { stationId: stations[0]!.stationId, stationName: stations[0]!.name },
    ]);
    expect(observations.stations).toHaveLength(1);
    expect(observations.stations[0]).toMatchObject({
      snow24hCm: 0,
      snow72hCm: 0,
    });
    expectAllNumbersFinite(observations);
  });

  const station = stations[0]!;
  const observeOnly = async (data: unknown[]) => {
    const { observations } = await observe([
      { stationTriplet: station.stationId, data },
    ]);
    return observations;
  };

  it("marks each value the station did not report instead of guessing it", async () => {
    // Depth now, but nothing 24 h or 72 h ago, no temperature, and a water reading from yesterday
    const observations = await observeOnly([
      element("SNWD", "in", [{ date: "2026-12-14 00:00", value: 44 }]),
      element("WTEQ", "in", [{ date: "2026-12-13 00:00", value: 12 }]),
    ]);
    expect(observations.stations[0]).toMatchObject({
      snowDepthCm: 111.8,
      missing: ["sweMm", "snow24hCm", "snow72hCm", "tempC"],
    });
    expect(observations.stations[0]).not.toHaveProperty("densityPct");
  });

  it("uses readings from the time of the last depth when that sensor falls behind", async () => {
    const hourly = (value: (hoursAgo: number) => number, latestHoursAgo: number) =>
      Array.from({ length: 24 }, (_, i) => {
        const hoursAgo = latestHoursAgo + i;
        return {
          date: new Date(NOW.getTime() - hoursAgo * 3600_000).toISOString(),
          value: value(hoursAgo),
        };
      });
    const observations = await observeOnly([
      element("SNWD", "in", hourly(() => 40, 8)),
      element("WTEQ", "in", hourly((h) => (h === 8 ? 12 : 20), 0)),
      element("TOBS", "degF", hourly((h) => (h === 8 ? 14 : 32), 0)),
    ]);
    expect(observations.stations[0]).toMatchObject({ sweMm: 304.8, tempC: -10 });
    expect(observations.stations[0]?.missing).not.toContain("tempC");
    expect(observations.stations[0]?.missing).not.toContain("sweMm");
  });

  it("omits `missing` when every value was reported", async () => {
    const observations = await observeOnly([
      element("SNWD", "in", [
        { date: "2026-12-11 00:00", value: 30 },
        { date: "2026-12-13 00:00", value: 40 },
        { date: "2026-12-14 00:00", value: 44 },
      ]),
      element("WTEQ", "in", [{ date: "2026-12-14 00:00", value: 12 }]),
      element("TOBS", "degF", [{ date: "2026-12-14 00:00", value: 14 }]),
    ]);
    expect(observations.stations[0]).not.toHaveProperty("missing");
  });

  it.each([
    ["last reported depth 30 h ago", { SNWD: 30 }],
    ["reports only temperature", { TOBS: 0 }],
  ])("lists a station as unavailable when it %s", async (_, hoursAgo) => {
    const data = Object.entries(hoursAgo).map(([code, hours]) =>
      element(code, "in", [
        {
          date: new Date(NOW.getTime() - hours * 3600_000).toISOString(),
          value: 40,
        },
      ]),
    );
    const observations = await observeOnly(data);
    expect(observations.stations).toEqual([]);
    expect(observations.unavailableStations).toContainEqual({
      stationId: station.stationId,
      stationName: station.name,
    });
  });
});
