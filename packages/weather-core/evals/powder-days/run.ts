/**
 * Scores the forecast against hand-measured snowfall.
 *
 *   bun evals/powder-days/run.ts              the committed cases, as CI runs them
 *   bun evals/powder-days/run.ts --days 60    storms from the last 60 days
 *   bun evals/powder-days/run.ts --rebuild    refetch and rewrite the committed cases
 */
import { gzipSync } from "node:zlib";
import { collectPowderDays } from "./collect";
import {
  MIN_BIG_DAYS,
  type PowderDayCase,
  type PowderDayResult,
  checkPowderDays,
  readGzipJson,
  readServedWeights,
  runPowderDayCase,
  summarizePowderDays,
} from "./eval";

const CASES_URL = new URL("./cases.json.gz", import.meta.url);
const WINTERS = [
  ["2024-11-15", "2025-04-10"],
  ["2025-11-15", "2026-04-10"],
  ["2026-11-15", "2026-12-29"],
] as const;
/** Keeps every day that was or was forecast to be big, and one in this many of the rest. */
const QUIET_DAY_SAMPLE = 12;

const weights = await readServedWeights();
const args = process.argv.slice(2);
const daysFlag = args.indexOf("--days");
let cases: PowderDayCase[];

if (args.includes("--rebuild")) {
  const all: PowderDayCase[] = [];
  for (const [start, end] of WINTERS) all.push(...(await collectPowderDays(start, end)));
  cases = [];
  for (const [index, day] of all.entries()) {
    const { forecastCm } = await runPowderDayCase(day, weights);
    if (day.observedCm >= 12 || forecastCm >= 12 || index % QUIET_DAY_SAMPLE === 0) cases.push(day);
  }
  await Bun.write(CASES_URL, gzipSync(JSON.stringify(cases), { level: 9 }));
  console.log(`Kept ${cases.length} of ${all.length} station days`);
} else if (daysFlag >= 0) {
  const days = Number(args[daysFlag + 1]);
  if (!Number.isInteger(days) || days < 1) throw new Error("--days needs a whole number of days");
  const date = (daysAgo: number) =>
    new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
  // Observers often report a day late.
  cases = await collectPowderDays(date(days + 2), date(2));
  if (cases.length === 0) throw new Error("No station returned any measurements");
} else {
  cases = await readGzipJson<PowderDayCase[]>(CASES_URL);
}

const results: PowderDayResult[] = [];
for (const day of cases) results.push(await runPowderDayCase(day, weights));

const row = (name: string, group: typeof results) => {
  const { forecastBig, observedBig, dry } = summarizePowderDays(group);
  return {
    resort: name,
    days: group.length,
    "big forecasts": forecastBig.days,
    "forecast cm": forecastBig.forecastCm.toFixed(1),
    "then fell cm": forecastBig.observedCm.toFixed(1),
    "big days": observedBig.days,
    "fell cm": observedBig.observedCm.toFixed(1),
    "was forecast cm": observedBig.forecastCm.toFixed(1),
    "mean score": observedBig.meanScore.toFixed(1),
    "scored < 4": `${Math.round(observedBig.lowScoreShare * 100)}%`,
    "dry-day cm": dry.forecastCm.toFixed(1),
  };
};
const resorts = [...new Set(results.map((result) => result.resort))];
console.table([
  row("all", results),
  ...resorts.map((slug) => row(slug, results.filter((result) => result.resort === slug))),
]);

const report = summarizePowderDays(results);
const problems = checkPowderDays(report);
for (const problem of problems) console.error(`FAIL: ${problem}`);
if (problems.length > 0) process.exit(1);
console.log(
  report.observedBig.days < MIN_BIG_DAYS
    ? `Not judged: only ${report.observedBig.days} big days, needs ${MIN_BIG_DAYS}`
    : "Powder-day backtest passed",
);
