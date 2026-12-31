/**
 * Promotes a candidate only after a sealed holdout is spent on it.
 *
 *   bun evals/promotion/run.ts --candidate <weights.json.gz> --holdout <id>
 */
import { existsSync } from "node:fs";
import { type CirqueEdgeModelWeights, selectEdgeModelKey } from "../../src/index";
import { collectPowderDays } from "../powder-days/collect";
import { type PowderDayResult, readGzipJson, runPowderDayCase } from "../powder-days/eval";
import { type Forecast, type GateRow, judgePromotion } from "./gate";
import {
  type HoldoutLogEntry,
  type ServedModels,
  appendLog,
  checkHoldoutUse,
  parseLog,
  readHoldouts,
  servedWeightsUrl,
  weightsSha256,
} from "./holdout";

const LOG_URL = new URL("./holdout-log.jsonl", import.meta.url);

const args = process.argv.slice(2);
const flag = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const candidatePath = flag("--candidate");
const holdoutId = flag("--holdout");
if (!candidatePath || !holdoutId) {
  console.error("Usage: bun evals/promotion/run.ts --candidate <weights.json.gz> --holdout <id>");
  process.exit(1);
}

const servedModels = (await Bun.file(
  new URL("./served-models.json", import.meta.url),
).json()) as ServedModels;
const incumbentUrl = servedWeightsUrl(servedModels, selectEdgeModelKey("US", 24));
if (!existsSync(incumbentUrl)) {
  console.error(`Missing incumbent weights: ${incumbentUrl.pathname}`);
  process.exit(1);
}

const holdouts = await readHoldouts();
const logText = (await Bun.file(LOG_URL).exists()) ? await Bun.file(LOG_URL).text() : "";
const log = parseLog(logText);
const candidate = await readGzipJson<CirqueEdgeModelWeights>(candidatePath);
const incumbent = await readGzipJson<CirqueEdgeModelWeights>(incumbentUrl);
const candidateSha256 = weightsSha256(candidatePath);
const incumbentSha256 = weightsSha256(incumbentUrl);
const today = new Date().toISOString().slice(0, 10);

const refusal = checkHoldoutUse(holdouts, log, holdoutId!, candidateSha256, today);
if (refusal) {
  console.error(`REFUSED: ${refusal}`);
  process.exit(1);
}

const holdout = holdouts.find((entry) => entry.id === holdoutId)!;
const base = {
  holdout: holdoutId!,
  candidate: candidate.version,
  candidateSha256,
  incumbent: incumbent.version,
  incumbentSha256,
};
const append = async (entry: HoldoutLogEntry) => {
  const current = (await Bun.file(LOG_URL).exists()) ? await Bun.file(LOG_URL).text() : "";
  await Bun.write(LOG_URL, appendLog(current, entry));
};

// A look counts even if collection or scoring crashes.
await append({ at: new Date().toISOString(), ...base, event: "opened" });

const cases = [];
for (const [start, end] of holdout.ranges) {
  cases.push(...(await collectPowderDays(start, end)));
}

const toForecast = ({ p10Cm, forecastCm, p90Cm, score }: PowderDayResult): Forecast => ({
  p10Cm,
  p50Cm: forecastCm,
  p90Cm,
  score,
});

const rows: GateRow[] = [];
for (const day of cases) {
  const incumbentResult = await runPowderDayCase(day, incumbent);
  const candidateResult = await runPowderDayCase(day, candidate);
  rows.push({
    date: day.date,
    resort: day.resort,
    observedCm: day.observedCm,
    incumbent: toForecast(incumbentResult),
    candidate: toForecast(candidateResult),
  });
}

const judged = judgePromotion(rows);
await append({
  at: new Date().toISOString(),
  ...base,
  event: "result",
  passed: judged.passed,
  metrics: judged.metrics,
  problems: judged.problems,
});

console.log(JSON.stringify(judged.metrics, null, 2));
for (const problem of judged.problems) console.error(`FAIL: ${problem}`);
if (!judged.passed) process.exit(1);
console.log("Promotion gate passed");
