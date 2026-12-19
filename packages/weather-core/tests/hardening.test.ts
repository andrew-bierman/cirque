import { describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import {
  type CirqueEdgeModelWeights,
  DEFAULT_CIRQUE_EDGE_MODEL,
  type FetcherLike,
  type QuantileMlpWeights,
  evaluateQuantileMlp,
  findAnchorHourIndex,
  generateResortForecast,
} from "../src/index";

describe("@cirque/weather-core hardening (#406)", () => {
  it("anchors naive Open-Meteo local timestamps accurately using utc_offset_seconds", async () => {
    // 2026-12-14T17:00:00Z is 10:00 local in America/Denver (UTC-7 = -25200s)
    // and 02:00 next day in Asia/Tokyo (UTC+9 = +32400s).
    const now = new Date("2026-12-14T17:00:00Z");

    const denverTimes = Array.from({ length: 72 }, (_, h) => {
      const dt = new Date(Date.UTC(2026, 11, 14, h, 0, 0));
      return dt.toISOString().slice(0, 16);
    });
    // Index 10 is "2026-12-14T10:00" local = 17:00Z
    expect(findAnchorHourIndex(denverTimes, now, -25200)).toBe(10);

    // Tokyo (UTC+9): "2026-12-15T02:00" local = 2026-12-14T17:00Z -> index 26
    expect(findAnchorHourIndex(denverTimes, now, 32400)).toBe(26);

    // Missing / default offset (0) treats naive timestamps as UTC -> index 17
    expect(findAnchorHourIndex(denverTimes, now)).toBe(17);
    expect(findAnchorHourIndex(denverTimes, now, Number.NaN)).toBe(17);

    // Explicit timezone suffixes bypass utcOffsetSeconds
    const explicitTimes = Array.from({ length: 72 }, (_, h) => {
      const dt = new Date(Date.UTC(2026, 11, 14, h, 0, 0));
      return dt.toISOString();
    });
    expect(findAnchorHourIndex(explicitTimes, now, -25200)).toBe(17);

    // End-to-end through generateResortForecast with Open-Meteo payload
    const alta = getResortBySlug("alta")!;
    const fill = (v: number) => Array.from({ length: 72 }, () => v);
    const mockFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify({
          elevation: alta.bands.mid.elevationM,
          utc_offset_seconds: -25200,
          hourly: {
            time: denverTimes,
            temperature_2m_ecmwf_ifs025: fill(-5),
            relative_humidity_2m_ecmwf_ifs025: fill(80),
            precipitation_ecmwf_ifs025: fill(0),
            wind_speed_10m_ecmwf_ifs025: fill(15),
            wind_gusts_10m_ecmwf_ifs025: fill(25),
            wind_direction_10m_ecmwf_ifs025: fill(290),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const forecast = await generateResortForecast(alta, {}, { fetchFn: mockFetch, now });
    expect(forecast.bands.mid.hourly[0]?.time).toBe("2026-12-14T10:00");
  });

  it("computes non-inverted freezing-level fallback from gridElevM + rawTemp / 0.0065", async () => {
    const alta = getResortBySlug("alta")!;
    const now = new Date("2026-12-14T00:00:00Z");
    const times = Array.from({ length: 24 }, (_, h) =>
      new Date(now.getTime() + h * 3600_000).toISOString().slice(0, 16),
    );
    const fill = (v: number | null) => Array.from({ length: 24 }, () => v);

    // Warm grid temp (+6.5 C at 2000m) -> freezing level must be HIGHER (~3000m), not lower (~1000m)
    const warmFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify({
          elevation: 2000,
          hourly: {
            time: times,
            temperature_2m_ecmwf_ifs025: fill(6.5),
            relative_humidity_2m_ecmwf_ifs025: fill(70),
            precipitation_ecmwf_ifs025: fill(0),
            wind_speed_10m_ecmwf_ifs025: fill(10),
            wind_gusts_10m_ecmwf_ifs025: fill(15),
            wind_direction_10m_ecmwf_ifs025: fill(270),
            freezing_level_height_ecmwf_ifs025: fill(null),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const warmForecast = await generateResortForecast(alta, {}, { fetchFn: warmFetch, now });
    // All bands share the same grid-derived freezing level (~3000 m)
    expect(warmForecast.bands.base.hourly[0]?.freezingLevelM).toBe(3000);
    expect(warmForecast.bands.mid.hourly[0]?.freezingLevelM).toBe(3000);
    expect(warmForecast.bands.summit.hourly[0]?.freezingLevelM).toBe(3000);

    // Cold grid temp (-6.5 C at 2000m) -> freezing level must be LOWER (~1000m), not higher (~3000m)
    const coldFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify({
          elevation: 2000,
          hourly: {
            time: times,
            temperature_2m_ecmwf_ifs025: fill(-6.5),
            relative_humidity_2m_ecmwf_ifs025: fill(70),
            precipitation_ecmwf_ifs025: fill(0),
            wind_speed_10m_ecmwf_ifs025: fill(10),
            wind_gusts_10m_ecmwf_ifs025: fill(15),
            wind_direction_10m_ecmwf_ifs025: fill(270),
            freezing_level_height_ecmwf_ifs025: fill(null),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const coldForecast = await generateResortForecast(alta, {}, { fetchFn: coldFetch, now });
    expect(coldForecast.bands.mid.hourly[0]?.freezingLevelM).toBe(1000);

    // Extreme cold at low grid elevation clamps freezing level at 0m (never negative)
    const extremeColdFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify({
          elevation: 300,
          hourly: {
            time: times,
            temperature_2m_ecmwf_ifs025: fill(-20),
            relative_humidity_2m_ecmwf_ifs025: fill(70),
            precipitation_ecmwf_ifs025: fill(0),
            wind_speed_10m_ecmwf_ifs025: fill(10),
            wind_gusts_10m_ecmwf_ifs025: fill(15),
            wind_direction_10m_ecmwf_ifs025: fill(270),
            freezing_level_height_ecmwf_ifs025: fill(null),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const extremeForecast = await generateResortForecast(
      alta,
      {},
      { fetchFn: extremeColdFetch, now },
    );
    expect(extremeForecast.bands.mid.hourly[0]?.freezingLevelM).toBe(0);
  });

  it("excludes post-48h null HRRR hours from ML precip spread and 7d spread while preserving modelBreakdowns", async () => {
    const alta = getResortBySlug("alta")!;
    const now = new Date("2026-12-14T00:00:00Z");
    const totalHours = 168;
    const times = Array.from({ length: totalHours }, (_, h) =>
      new Date(now.getTime() + h * 3600_000).toISOString().slice(0, 16),
    );

    // Spread-sensitive MLP: feature index 3 is precipSpreadMm
    const spreadSensitiveMlp: QuantileMlpWeights = {
      inputMean: Array.from({ length: 14 }, () => 0),
      inputStd: Array.from({ length: 14 }, () => 1),
      conformalOffsetCm: 0.2,
      layers: [
        {
          weight: [
            Array.from({ length: 14 }, (_, i) => (i === 3 ? 2.5 : i === 1 ? 0.1 : 0)),
            Array.from({ length: 14 }, (_, i) => (i === 1 ? 0.1 : 0)),
          ],
          bias: [0, 0],
        },
        {
          weight: [
            [0.2, 0.5],
            [0.4, 0.8],
            [3.0, 0.5],
          ],
          bias: [0.5, 1.0, 1.5],
        },
      ],
    };
    const weights: CirqueEdgeModelWeights = {
      ...DEFAULT_CIRQUE_EDGE_MODEL,
      version: "cirque-3.0-test",
      mlp: spreadSensitiveMlp,
    };

    const buildPayload = (includeHrrr: boolean) => {
      const fullTemp = Array.from({ length: totalHours }, () => -8);
      const fullRh = Array.from({ length: totalHours }, () => 85);
      // Identical storm on Days 1-7 across full-horizon models (zero true spread)
      const fullPrecip = Array.from({ length: totalHours }, () => 1.0);
      const fullWind = Array.from({ length: totalHours }, () => 16);
      const fullGust = Array.from({ length: totalHours }, () => 24);
      const fullDir = Array.from({ length: totalHours }, () => 290);
      const fullFzl = Array.from({ length: totalHours }, () => 1600);

      const hourly: Record<string, unknown> = {
        time: times,
        temperature_2m_ecmwf_ifs025: fullTemp,
        relative_humidity_2m_ecmwf_ifs025: fullRh,
        precipitation_ecmwf_ifs025: fullPrecip,
        wind_speed_10m_ecmwf_ifs025: fullWind,
        wind_gusts_10m_ecmwf_ifs025: fullGust,
        wind_direction_10m_ecmwf_ifs025: fullDir,
        freezing_level_height_ecmwf_ifs025: fullFzl,
        temperature_2m_gfs_seamless: fullTemp,
        relative_humidity_2m_gfs_seamless: fullRh,
        precipitation_gfs_seamless: fullPrecip,
        wind_speed_10m_gfs_seamless: fullWind,
        wind_gusts_10m_gfs_seamless: fullGust,
        wind_direction_10m_gfs_seamless: fullDir,
        freezing_level_height_gfs_seamless: fullFzl,
      };

      if (includeHrrr) {
        hourly.temperature_2m_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
          h < 48 ? -8 : null,
        );
        hourly.relative_humidity_2m_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
          h < 48 ? 85 : null,
        );
        hourly.precipitation_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
          h < 48 ? 1.0 : null,
        );
        hourly.wind_speed_10m_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
          h < 48 ? 16 : null,
        );
        hourly.wind_gusts_10m_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
          h < 48 ? 24 : null,
        );
        hourly.wind_direction_10m_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
          h < 48 ? 290 : null,
        );
        hourly.freezing_level_height_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
          h < 48 ? 1600 : null,
        );
      }

      return { elevation: alta.bands.mid.elevationM, hourly };
    };

    const withHrrrFetch: FetcherLike = async () =>
      new Response(JSON.stringify(buildPayload(true)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    const withoutHrrrFetch: FetcherLike = async () =>
      new Response(JSON.stringify(buildPayload(false)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    const edgeModels = { shortHorizon: weights, multiHorizon: weights };
    const withHrrr = await generateResortForecast(
      alta,
      {},
      { fetchFn: withHrrrFetch, now, edgeModels },
    );
    const withoutHrrr = await generateResortForecast(
      alta,
      {},
      { fetchFn: withoutHrrrFetch, now, edgeModels },
    );

    // Day 3 (hours 48-72): HRRR has only nulls -> must not inject fake 0 mm spread into ML window
    expect(withHrrr.bands.mid.daily[2]?.snow).toEqual(withoutHrrr.bands.mid.daily[2]?.snow);
    expect(withHrrr.bands.mid.daily[4]?.snow).toEqual(withoutHrrr.bands.mid.daily[4]?.snow);

    // 7d spread must also exclude HRRR (< 50% coverage of 168h) -> identical 7d quantile range
    expect(withHrrr.bands.mid.snow7d).toEqual(withoutHrrr.bands.mid.snow7d);

    // Heuristic path (without MLP) must also exclude HRRR from 7d spread
    const heuristicWithHrrr = await generateResortForecast(
      alta,
      {},
      { fetchFn: withHrrrFetch, now },
    );
    const heuristicWithoutHrrr = await generateResortForecast(
      alta,
      {},
      { fetchFn: withoutHrrrFetch, now },
    );
    expect(heuristicWithHrrr.bands.mid.snow7d).toEqual(heuristicWithoutHrrr.bands.mid.snow7d);

    // HRRR still remains present in modelBreakdowns with snow7dCm === snow48hCm
    const hrrrBreakdown = withHrrr.models.find((m) => m.modelId === "noaa_hrrr");
    expect(hrrrBreakdown).toBeDefined();
    expect(hrrrBreakdown?.snow7dCm).toBe(hrrrBreakdown?.snow48hCm);
    expect(hrrrBreakdown?.snow48hCm).toBeGreaterThan(0);
  });

  it("never lets negative Mondrian conformal lower offsets push p50 upward", () => {
    const baseMlp: QuantileMlpWeights = {
      inputMean: Array.from({ length: 14 }, () => 0),
      inputStd: Array.from({ length: 14 }, () => 1),
      conformalOffsetCm: 0,
      layers: [
        {
          weight: [
            Array.from({ length: 14 }, (_, i) => (i === 1 ? 0.5 : 0)),
            Array.from({ length: 14 }, () => 0.1),
          ],
          bias: [0, 0],
          lnWeight: [1, 1],
          lnBias: [0, 0],
        },
        {
          weight: [
            [1, 0],
            [0.5, 0.5],
            [0.2, 0.8],
          ],
          bias: [1.0, 1.5, 2.0],
        },
      ],
    };

    const features = [8, 10, 12, 2, -6, -12, 0.8, 20, 0.4, 200, 24, 0.1, 0.9, 0.2];
    const baseline = evaluateQuantileMlp(features, baseMlp);

    const negativeLowerMlp: QuantileMlpWeights = {
      ...baseMlp,
      mondrianConformal: {
        featureIndex: 1,
        binEdges: [5],
        lowerOffsetsCm: [-15.0, -15.0],
        upperOffsetsCm: [-15.0, -15.0],
      },
    };
    const tightened = evaluateQuantileMlp(features, negativeLowerMlp);

    // Negative lower offset must clamp p10 up to p50 at most, NEVER pushing p50 upward
    expect(tightened.p50Cm).toBe(baseline.p50Cm);
    expect(tightened.p10Cm).toBe(baseline.p50Cm);
    expect(tightened.p90Cm).toBe(baseline.p50Cm);
    expect(tightened.p10Cm).toBeGreaterThanOrEqual(0);
    expect(tightened.p10Cm).toBeLessThanOrEqual(tightened.p50Cm);
    expect(tightened.p50Cm).toBeLessThanOrEqual(tightened.p90Cm);
  });

  it("excludes partial HRRR coverage on non-midnight local anchors from Day 2 and 48h quantiles", async () => {
    const alta = getResortBySlug("alta")!;
    // 10:00 MST (UTC-7 = -25200s) -> 2026-12-14T17:00:00Z, anchorIdx = 10
    const now = new Date("2026-12-14T17:00:00Z");
    const totalHours = 192;
    const times = Array.from({ length: totalHours }, (_, h) =>
      new Date(Date.UTC(2026, 11, 14, h, 0, 0)).toISOString().slice(0, 16),
    );

    const spreadSensitiveMlp: QuantileMlpWeights = {
      inputMean: Array.from({ length: 14 }, () => 0),
      inputStd: Array.from({ length: 14 }, () => 1),
      conformalOffsetCm: 0.2,
      layers: [
        {
          weight: [
            Array.from({ length: 14 }, (_, i) => (i === 3 ? 2.5 : i === 1 ? 0.1 : 0)),
            Array.from({ length: 14 }, (_, i) => (i === 1 ? 0.1 : 0)),
          ],
          bias: [0, 0],
        },
        {
          weight: [
            [0.2, 0.5],
            [0.4, 0.8],
            [3.0, 0.5],
          ],
          bias: [0.5, 1.0, 1.5],
        },
      ],
    };
    const weights: CirqueEdgeModelWeights = {
      ...DEFAULT_CIRQUE_EDGE_MODEL,
      version: "cirque-3.0-test",
      mlp: spreadSensitiveMlp,
    };

    // Day 0 post-anchor: hours 0..13 (10:00..23:00, 14h)
    // Day 1 post-anchor: hours 14..37 (24h)
    // Day 2 post-anchor: hours 38..61 (24h)
    // Give HRRR 54 raw hours (44 post-anchor hours): covers 6/24 (25% < 85%) of Day 2,
    // or 48 raw hours (38 post-anchor hours): covers 38/48 (79% < 85%) of 48h window.
    for (const hrrrRawHours of [48, 54]) {
      const buildPayload = (includeHrrr: boolean) => {
        const fullTemp = Array.from({ length: totalHours }, () => -8);
        const fullRh = Array.from({ length: totalHours }, () => 85);
        const fullPrecip = Array.from({ length: totalHours }, () => 1.0);
        const fullWind = Array.from({ length: totalHours }, () => 16);
        const fullGust = Array.from({ length: totalHours }, () => 24);
        const fullDir = Array.from({ length: totalHours }, () => 290);
        const fullFzl = Array.from({ length: totalHours }, () => 1600);

        const hourly: Record<string, unknown> = {
          time: times,
          temperature_2m_ecmwf_ifs025: fullTemp,
          relative_humidity_2m_ecmwf_ifs025: fullRh,
          precipitation_ecmwf_ifs025: fullPrecip,
          wind_speed_10m_ecmwf_ifs025: fullWind,
          wind_gusts_10m_ecmwf_ifs025: fullGust,
          wind_direction_10m_ecmwf_ifs025: fullDir,
          freezing_level_height_ecmwf_ifs025: fullFzl,
          temperature_2m_gfs_seamless: fullTemp,
          relative_humidity_2m_gfs_seamless: fullRh,
          precipitation_gfs_seamless: fullPrecip,
          wind_speed_10m_gfs_seamless: fullWind,
          wind_gusts_10m_gfs_seamless: fullGust,
          wind_direction_10m_gfs_seamless: fullDir,
          freezing_level_height_gfs_seamless: fullFzl,
        };

        if (includeHrrr) {
          hourly.temperature_2m_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
            h < hrrrRawHours ? -8 : null,
          );
          hourly.relative_humidity_2m_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
            h < hrrrRawHours ? 85 : null,
          );
          hourly.precipitation_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
            h < hrrrRawHours ? 1.0 : null,
          );
          hourly.wind_speed_10m_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
            h < hrrrRawHours ? 16 : null,
          );
          hourly.wind_gusts_10m_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
            h < hrrrRawHours ? 24 : null,
          );
          hourly.wind_direction_10m_ncep_hrrr_conus = Array.from({ length: totalHours }, (_, h) =>
            h < hrrrRawHours ? 290 : null,
          );
          hourly.freezing_level_height_ncep_hrrr_conus = Array.from(
            { length: totalHours },
            (_, h) => (h < hrrrRawHours ? 1600 : null),
          );
        }

        return {
          elevation: alta.bands.mid.elevationM,
          utc_offset_seconds: -25200,
          hourly,
        };
      };

      const withHrrrFetch: FetcherLike = async () =>
        new Response(JSON.stringify(buildPayload(true)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      const withoutHrrrFetch: FetcherLike = async () =>
        new Response(JSON.stringify(buildPayload(false)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });

      const edgeModels = { shortHorizon: weights, multiHorizon: weights };
      const mlWith = await generateResortForecast(
        alta,
        {},
        { fetchFn: withHrrrFetch, now, edgeModels },
      );
      const mlWithout = await generateResortForecast(
        alta,
        {},
        { fetchFn: withoutHrrrFetch, now, edgeModels },
      );
      expect(mlWith.bands.mid.hourly[0]?.time).toBe("2026-12-14T10:00");
      expect(mlWith.bands.mid.daily[2]?.snow).toEqual(mlWithout.bands.mid.daily[2]?.snow);
      if (hrrrRawHours === 48) {
        // 38/48 = 79.2% < 85% -> excluded from 48h spread in both ML and heuristic paths
        expect(mlWith.bands.mid.snow48h).toEqual(mlWithout.bands.mid.snow48h);
        const heurWith = await generateResortForecast(alta, {}, { fetchFn: withHrrrFetch, now });
        const heurWithout = await generateResortForecast(
          alta,
          {},
          { fetchFn: withoutHrrrFetch, now },
        );
        expect(heurWith.bands.mid.snow48h).toEqual(heurWithout.bands.mid.snow48h);
      }
    }
  });

  it("overlaps async edgeModels promise with Open-Meteo fetch in generateResortForecast", async () => {
    const alta = getResortBySlug("alta")!;
    const now = new Date("2026-12-14T00:00:00Z");
    const times = Array.from({ length: 24 }, (_, h) =>
      new Date(now.getTime() + h * 3600_000).toISOString().slice(0, 16),
    );
    const fill = (v: number) => Array.from({ length: 24 }, () => v);

    let resolveModels!: (value: {
      shortHorizon: CirqueEdgeModelWeights;
      multiHorizon: CirqueEdgeModelWeights;
    }) => void;
    const deferredModels = new Promise<{
      shortHorizon: CirqueEdgeModelWeights;
      multiHorizon: CirqueEdgeModelWeights;
    }>((resolve) => {
      resolveModels = resolve;
    });

    let fetchStartedWhileModelsPending = false;
    let modelsResolved = false;

    const mockFetch: FetcherLike = async () => {
      fetchStartedWhileModelsPending = !modelsResolved;
      resolveModels({
        shortHorizon: DEFAULT_CIRQUE_EDGE_MODEL,
        multiHorizon: DEFAULT_CIRQUE_EDGE_MODEL,
      });
      modelsResolved = true;
      return new Response(
        JSON.stringify({
          elevation: alta.bands.mid.elevationM,
          hourly: {
            time: times,
            temperature_2m_ecmwf_ifs025: fill(-6),
            relative_humidity_2m_ecmwf_ifs025: fill(80),
            precipitation_ecmwf_ifs025: fill(0.5),
            wind_speed_10m_ecmwf_ifs025: fill(16),
            wind_gusts_10m_ecmwf_ifs025: fill(24),
            wind_direction_10m_ecmwf_ifs025: fill(290),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const forecast = await generateResortForecast(
      alta,
      {},
      { fetchFn: mockFetch, now, edgeModels: deferredModels },
    );
    expect(fetchStartedWhileModelsPending).toBe(true);
    expect(forecast.provenance.cacheStatus).toBe("live");
  });
});
