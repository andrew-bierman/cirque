import { describe, expect, it } from "bun:test";
import { type RawModelSeries, MODEL_SPECS } from "../src/forecast-models";
import { repairFaultySources } from "../src/source-faults";
import {
  type PowderDayCase,
  readGzipJson,
  readServedWeights,
  runPowderDayCase,
} from "../evals/powder-days/eval";

const HOURS = 168;
const source = (
  id: string,
  tempC: number,
  mmPerDay: number,
): RawModelSeries => {
  const fill = (value: number | null) =>
    new Array<number | null>(HOURS).fill(value);
  return {
    spec: MODEL_SPECS.find((spec) => spec.openMeteoId === id)!,
    tempC: fill(tempC),
    rhPct: fill(90),
    precipMm: fill(mmPerDay / 24),
    precipProbPct: fill(null),
    cloudCoverPct: fill(null),
    visibilityM: fill(null),
    windKph: fill(10),
    windGustKph: fill(20),
    windDirDeg: fill(290),
    freezingLevelM: fill(null),
  };
};
const sources = (temps: number[], mm = [20, 22, 18]) =>
  ["ecmwf_ifs025", "ncep_hrrr_conus", "ncep_nbm_conus"].map((id, i) =>
    source(id, temps[i]!, mm[i]!),
  );
const dayMm = (model: RawModelSeries, day = 0) =>
  model.precipMm
    .slice(day * 24, day * 24 + 24)
    .reduce<number>((sum, mm) => sum + (mm ?? 0), 0);

describe("repairFaultySources", () => {
  it("leaves sources that disagree by ordinary amounts alone", () => {
    const models = sources([-5, -8, 1], [12, 30, 5]);
    const repaired = repairFaultySources(models);
    repaired.forEach((model, i) => expect(model).toBe(models[i]!));
  });

  it("replaces a broken temperature with the other sources' and keeps its precipitation", () => {
    const repaired = repairFaultySources(sources([-5, -7, 17]));
    expect(repaired[2]!.tempC[0]).toBe(-6);
    expect(dayMm(repaired[2]!)).toBeCloseTo(18);
    expect(repaired[0]!.tempC[0]).toBe(-5);
  });

  it("does not let one model under two names outvote a healthy source", () => {
    const warm = source("ncep_hrrr_conus", 16, 20);
    const models = [
      source("ecmwf_ifs025", -5, 20),
      source("ncep_nbm_conus", -6, 20),
      warm,
      {
        ...warm,
        spec: MODEL_SPECS.find((spec) => spec.openMeteoId === "gfs_seamless")!,
      },
    ];
    expect(repairFaultySources(models).map((model) => model.tempC[0])).toEqual([
      -5, -6, -5.5, -5.5,
    ]);
  });

  it("does not guess which of two sources is wrong", () => {
    const models = sources([-5, 17, 0]).slice(0, 2);
    expect(repairFaultySources(models)).toBe(models);
  });

  it("caps one source's runaway precipitation and ignores one stuck at zero, for three days", () => {
    const wet = repairFaultySources(sources([-5, -5, -5], [10, 400, 12]))[1]!;
    expect(dayMm(wet)).toBeCloseTo(37);
    expect(dayMm(wet, 3)).toBeCloseTo(400);
    const dry = repairFaultySources(sources([-5, -5, -5], [20, 0, 15]))[1]!;
    expect(dry.precipMm[0]).toBeNull();
    expect(dry.precipMm[80]).toBe(0);
    const barelyWet = sources([-5, -5, -5], [20, 0.4, 15]);
    expect(repairFaultySources(barelyWet)[1]).toBe(barelyWet[1]!);
  });
});

describe("a broken source in a real storm", () => {
  it("does not take Alta's November 27, 2024 storm down to a few centimetres", async () => {
    const weights = await readServedWeights();
    const cases = await readGzipJson<PowderDayCase[]>(
      new URL("../evals/powder-days/cases.json.gz", import.meta.url),
    );
    const day = cases.find(
      ({ resort, date }) => resort === "alta" && date === "2024-11-27",
    )!;
    // NBM really did run 20-30 degrees too warm that week. 30.5 cm fell; this was 5.4 cm.
    expect((await runPowderDayCase(day, weights)).forecastCm).toBeGreaterThan(
      10,
    );
  });

  it("cannot zero a storm whichever source breaks", async () => {
    const weights = await readServedWeights();
    const cases = await readGzipJson<PowderDayCase[]>(
      new URL("../evals/powder-days/cases.json.gz", import.meta.url),
    );
    const day = cases.find(
      ({ resort, date, observedCm }) =>
        resort === "alta" && date > "2024-12-15" && observedCm >= 25,
    )!;
    const normal = (await runPowderDayCase(day, weights)).forecastCm;
    expect(normal).toBeGreaterThan(10);
    for (const id of ["ecmwf_ifs025", "ncep_nbm_conus"]) {
      for (const [field, change] of [
        ["temperature_2m", (value: number) => value + 25],
        ["precipitation", () => 0],
        ["precipitation", (value: number) => value * 25.4],
      ] as const) {
        const key = `${field}_${id}`;
        const hourly = {
          ...day.forecast.hourly,
          [key]: day.forecast.hourly[key]!.map((value) =>
            typeof value === "number" ? change(value) : value,
          ),
        };
        const broken = await runPowderDayCase(
          { ...day, forecast: { ...day.forecast, hourly } },
          weights,
        );
        // This stored day has three sources. With one silent, the other two give 55% of normal.
        expect(broken.forecastCm / normal).toBeGreaterThan(0.5);
        expect(broken.forecastCm / normal).toBeLessThan(2);
      }
    }
  });
});
