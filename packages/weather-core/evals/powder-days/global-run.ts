/**
 * Scores storms outside the US against measured new snow, and rewrites the committed cases.
 *
 *   bun evals/powder-days/global-run.ts
 *
 * Open-Meteo's free daily quota covers one run. Readings: Japan Meteorological Agency, MeteoSwiss
 * (opendata.swiss) and GeoSphere Austria (CC BY 4.0).
 */
import { gzipSync } from "node:zlib";
import { BIG_DAY_CM, type PowderDayCase, readServedGlobalWeights, runPowderDayCase } from "./eval";
import { collectGlobalDays } from "./global-stations";

const WINDOWS = [
  ["2025-01-01", "2025-03-15"],
  ["2024-02-01", "2024-03-31"],
] as const;
const QUIET_DAY_SAMPLE = 25;

const weights = await readServedGlobalWeights();
const all: PowderDayCase[] = [];
for (const [start, end] of WINDOWS) all.push(...(await collectGlobalDays(start, end)));
const cases: PowderDayCase[] = [];
for (const [index, day] of all.entries()) {
  const { forecastCm } = await runPowderDayCase(day, weights);
  if (day.observedCm >= BIG_DAY_CM || forecastCm >= 10 || index % QUIET_DAY_SAMPLE === 0) cases.push(day);
}
await Bun.write(new URL("./global-cases.json.gz", import.meta.url), gzipSync(JSON.stringify(cases), { level: 9 }));
console.log(`Kept ${cases.length} of ${all.length} station days`);
