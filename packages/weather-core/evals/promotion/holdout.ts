import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { selectEdgeModelKey } from "../../src/index";
import type { GateMetrics } from "./gate";

export interface Holdout {
  id: string;
  ranges: Array<[string, string]>;
  status: "sealed" | "spent";
  onlyCandidateSha256?: string;
  note: string;
}

export interface HoldoutLogEntry {
  at: string;
  holdout: string;
  candidate: string;
  candidateSha256: string;
  incumbent: string;
  incumbentSha256: string;
  event: "opened" | "result";
  passed?: boolean;
  metrics?: Record<string, unknown> | GateMetrics;
  problems?: string[];
}

export interface ServedModelEntry {
  promotion: "grandfathered" | { holdout: string; candidateSha256: string };
}

export type ServedModels = Record<string, ServedModelEntry>;

export const MAX_HOLDOUT_USES = 3;

const HOLDOUTS_URL = new URL("./holdouts.json", import.meta.url);
const LOG_URL = new URL("./holdout-log.jsonl", import.meta.url);

/** Models served before the gate existed. Never add to this list. */
export const GRANDFATHERED: readonly string[] = [
  "models/cirque-3.0-conus.json",
  "models/cirque-3.1-conus-mh.json",
  "models/cirque-3.2-global-residual.json",
];

export function parseLog(log: string): HoldoutLogEntry[] {
  return log
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as HoldoutLogEntry);
}

export function appendLog(log: string, entry: HoldoutLogEntry): string {
  const prefix = log === "" || log.endsWith("\n") ? log : `${log}\n`;
  return `${prefix}${JSON.stringify(entry)}\n`;
}

export function weightsSha256(path: string | URL): string {
  const compressed = new Uint8Array(readFileSync(path));
  const bytes = gunzipSync(compressed);
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

export async function readHoldouts(): Promise<Holdout[]> {
  return (await Bun.file(HOLDOUTS_URL).json()) as Holdout[];
}

export async function readHoldoutLog(): Promise<HoldoutLogEntry[]> {
  const file = Bun.file(LOG_URL);
  return (await file.exists()) ? parseLog(await file.text()) : [];
}

const dayString = (today: string | Date) =>
  today instanceof Date ? today.toISOString().slice(0, 10) : today;

export function checkHoldoutUse(
  holdouts: Holdout[],
  log: HoldoutLogEntry[],
  holdoutId: string,
  candidateSha: string,
  today: string | Date,
): string | null {
  const holdout = holdouts.find((entry) => entry.id === holdoutId);
  if (!holdout) return `Unknown holdout ${holdoutId}`;
  if (holdout.status === "spent") return `Holdout ${holdoutId} is spent`;
  const last = holdout.ranges[holdout.ranges.length - 1];
  const end = last?.[1];
  if (!end) return `Holdout ${holdoutId} has no ranges`;
  if (dayString(today) <= end) {
    return `Holdout ${holdoutId} has not ended: last range ends ${end}`;
  }
  if (holdout.onlyCandidateSha256 && holdout.onlyCandidateSha256 !== candidateSha) {
    return `Holdout ${holdoutId} is reserved for candidate ${holdout.onlyCandidateSha256}`;
  }
  const opened = log.filter(
    (entry) => entry.holdout === holdoutId && entry.event === "opened",
  );
  if (opened.some((entry) => entry.candidateSha256 === candidateSha)) {
    return `Candidate ${candidateSha} already opened holdout ${holdoutId}`;
  }
  const distinct = new Set(opened.map((entry) => entry.candidateSha256));
  if (distinct.size >= MAX_HOLDOUT_USES) {
    return `Holdout ${holdoutId} already opened by ${distinct.size} candidates (max ${MAX_HOLDOUT_USES})`;
  }
  return null;
}

/** Committed copy of the weights behind a served key. */
export function servedWeightsUrl(models: ServedModels, key: string): URL {
  const entry = models[key];
  if (!entry) throw new Error(`${key} is not in served-models.json`);
  const name = `${key.split("/").at(-1)}.gz`;
  return entry.promotion === "grandfathered"
    ? new URL(`../powder-days/${name}`, import.meta.url)
    : new URL(`./weights/${name}`, import.meta.url);
}

/** What is wrong with the served-model list, or nothing. */
export function checkServedModels(models: ServedModels, log: HoldoutLogEntry[]): string[] {
  const problems: string[] = [];
  for (const country of ["US", "CH"]) {
    for (const horizon of [24, 48]) {
      const key = selectEdgeModelKey(country, horizon);
      if (!(key in models)) problems.push(`Served model key missing: ${key}`);
    }
  }
  for (const [key, { promotion }] of Object.entries(models)) {
    if (promotion === "grandfathered") {
      if (!GRANDFATHERED.includes(key)) problems.push(`${key}: cannot be grandfathered`);
      continue;
    }
    const { holdout, candidateSha256 } = promotion;
    const passed = log.some(
      (entry) =>
        entry.event === "result" &&
        entry.passed === true &&
        entry.holdout === holdout &&
        entry.candidateSha256 === candidateSha256,
    );
    if (!passed) problems.push(`${key}: no passing result on ${holdout} for ${candidateSha256}`);
    const weights = servedWeightsUrl(models, key);
    if (!existsSync(weights) || weightsSha256(weights) !== candidateSha256) {
      problems.push(`${key}: committed weights are missing or are not the graded ones`);
    }
  }
  return problems;
}
