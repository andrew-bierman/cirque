import {
  BIG_DAY_CM,
  type PowderDayResult,
  checkPowderDays,
  summarizePowderDays,
} from "../powder-days/eval";

export { BIG_DAY_CM };

export interface Forecast {
  p10Cm: number;
  p50Cm: number;
  p90Cm: number;
  score: number;
}

export interface GateRow {
  date: string;
  resort: string;
  observedCm: number;
  incumbent: Forecast;
  candidate: Forecast;
}

export const WEAK_RESORTS = ["jackson-hole", "aspen-snowmass", "jay-peak"];
export const WEAK_DAY_CM = 10;
export const MIN_BIG_DAYS = 30;
export const MIN_WEAK_DAYS = 10;
export const MIN_RESORTS = 6;
export const MIN_GAIN = 0.05;
export const HARM_TOLERANCE = 0.02;

const BOOTSTRAP_REPS = 2000;
const QUANTILES = [0.1, 0.5, 0.9] as const;

const loss = (forecast: number, observed: number, quantile: number) =>
  observed >= forecast
    ? quantile * (observed - forecast)
    : (1 - quantile) * (forecast - observed);

export function pinball(forecast: Forecast, observed: number): number {
  const values = [forecast.p10Cm, forecast.p50Cm, forecast.p90Cm];
  return values.reduce((sum, value, index) => sum + loss(value, observed, QUANTILES[index]!), 0) / QUANTILES.length;
}

const mean = (values: number[]) =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

const rowDelta = (row: GateRow) =>
  pinball(row.candidate, row.observedCm) - pinball(row.incumbent, row.observedCm);

const mulberry32 = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
};

export interface DeltaCi {
  mean: number;
  low: number;
  high: number;
}

/** Cluster bootstrap by date: storms hit several resorts and dates are the independent unit. */
export function bootstrapDeltaCi(rows: GateRow[], seed = 0x51a7e): DeltaCi {
  const byDate = new Map<string, { sum: number; count: number }>();
  for (const row of rows) {
    const cluster = byDate.get(row.date) ?? { sum: 0, count: 0 };
    cluster.sum += rowDelta(row);
    cluster.count += 1;
    byDate.set(row.date, cluster);
  }
  const clusters = [...byDate.values()];
  const diffs = rows.map(rowDelta);
  if (clusters.length === 0) return { mean: 0, low: 0, high: 0 };

  const random = mulberry32(seed);
  const samples: number[] = [];
  for (let rep = 0; rep < BOOTSTRAP_REPS; rep++) {
    let sum = 0;
    let count = 0;
    for (let draw = 0; draw < clusters.length; draw++) {
      const cluster = clusters[Math.floor(random() * clusters.length)]!;
      sum += cluster.sum;
      count += cluster.count;
    }
    samples.push(count === 0 ? 0 : sum / count);
  }
  samples.sort((a, b) => a - b);
  const at = (share: number) => samples[Math.min(samples.length - 1, Math.floor(share * samples.length))]!;
  return { mean: mean(diffs), low: at(0.025), high: at(0.975) };
}

export interface GateMetrics {
  days: number;
  dates: number;
  resorts: number;
  bigDays: number;
  weakDays: number;
  bigIncumbentPinball: number;
  bigCandidatePinball: number;
  bigGain: number;
  bigDelta: DeltaCi;
  allIncumbentPinball: number;
  allCandidatePinball: number;
  allDelta: DeltaCi;
  weakIncumbentPinball: number;
  weakCandidatePinball: number;
  dryDays: number;
  dryIncumbentP50: number;
  dryCandidateP50: number;
  dryScoreViolations: number;
}

export function judgePromotion(rows: GateRow[]): {
  passed: boolean;
  problems: string[];
  metrics: GateMetrics;
} {
  const problems: string[] = [];
  const pct = (value: number) => `${Math.round(value * 100)}%`;
  const num = (value: number) => value.toFixed(2);

  const bigRows = rows.filter((row) => row.observedCm >= BIG_DAY_CM);
  const weakRows = rows.filter(
    (row) => WEAK_RESORTS.includes(row.resort) && row.observedCm >= WEAK_DAY_CM,
  );
  const resorts = new Set(rows.map((row) => row.resort)).size;

  if (bigRows.length < MIN_BIG_DAYS) {
    problems.push(
      `only ${bigRows.length} observed big days (>=${BIG_DAY_CM} cm), need at least ${MIN_BIG_DAYS}`,
    );
  }
  if (weakRows.length < MIN_WEAK_DAYS) {
    problems.push(
      `only ${weakRows.length} weak-resort days (>=${WEAK_DAY_CM} cm), need at least ${MIN_WEAK_DAYS}`,
    );
  }
  if (resorts < MIN_RESORTS) {
    problems.push(`only ${resorts} resorts, need at least ${MIN_RESORTS}`);
  }

  const incumbentPinball = (group: GateRow[]) =>
    mean(group.map((row) => pinball(row.incumbent, row.observedCm)));
  const candidatePinball = (group: GateRow[]) =>
    mean(group.map((row) => pinball(row.candidate, row.observedCm)));

  const bigIncumbent = incumbentPinball(bigRows);
  const bigCandidate = candidatePinball(bigRows);
  const bigGain = bigIncumbent === 0 ? 0 : (bigIncumbent - bigCandidate) / bigIncumbent;
  const bigDelta = bootstrapDeltaCi(bigRows);
  if (bigRows.length > 0 && (bigGain < MIN_GAIN || bigDelta.high >= 0)) {
    problems.push(
      `big days: candidate pinball is ${pct(bigGain)} lower (needs ${pct(MIN_GAIN)}), difference CI upper ${num(bigDelta.high)} (needs < 0)`,
    );
  }

  const allIncumbent = incumbentPinball(rows);
  const allCandidate = candidatePinball(rows);
  const allDelta = bootstrapDeltaCi(rows);
  const harmLimit = HARM_TOLERANCE * allIncumbent;
  if (rows.length > 0 && allDelta.high > harmLimit) {
    problems.push(
      `all days: difference CI upper ${num(allDelta.high)} exceeds ${pct(HARM_TOLERANCE)} of incumbent loss (${num(harmLimit)})`,
    );
  }

  const weakIncumbent = incumbentPinball(weakRows);
  const weakCandidate = candidatePinball(weakRows);
  if (weakRows.length > 0 && weakCandidate > weakIncumbent * (1 + HARM_TOLERANCE)) {
    problems.push(
      `weak resorts: candidate pinball ${num(weakCandidate)} exceeds incumbent ${num(weakIncumbent)} by more than ${pct(HARM_TOLERANCE)}`,
    );
  }

  const dryRows = rows.filter(
    (row) => row.observedCm === 0 && row.incumbent.p50Cm < 5,
  );
  const dryIncumbentP50 = mean(dryRows.map((row) => row.incumbent.p50Cm));
  const dryCandidateP50 = mean(dryRows.map((row) => row.candidate.p50Cm));
  const dryScoreViolations = dryRows.filter(
    (row) => row.candidate.score >= 4 && row.incumbent.score < 4,
  ).length;
  if (dryRows.length > 0 && dryCandidateP50 > dryIncumbentP50 + 0.5) {
    problems.push(
      `dry days: candidate forecasts ${num(dryCandidateP50)} cm vs incumbent ${num(dryIncumbentP50)} cm (allowed +0.5 cm)`,
    );
  }
  if (dryScoreViolations > 0) {
    problems.push(
      `dry days: ${dryScoreViolations} day(s) score >= 4 for candidate while incumbent scores < 4`,
    );
  }

  const candidateResults: PowderDayResult[] = rows.map((row) => ({
    resort: row.resort,
    date: row.date,
    observedCm: row.observedCm,
    forecastCm: row.candidate.p50Cm,
    p10Cm: row.candidate.p10Cm,
    p90Cm: row.candidate.p90Cm,
    score: row.candidate.score,
  }));
  problems.push(...checkPowderDays(summarizePowderDays(candidateResults), 1));

  const metrics: GateMetrics = {
    days: rows.length,
    dates: new Set(rows.map((row) => row.date)).size,
    resorts,
    bigDays: bigRows.length,
    weakDays: weakRows.length,
    bigIncumbentPinball: bigIncumbent,
    bigCandidatePinball: bigCandidate,
    bigGain,
    bigDelta,
    allIncumbentPinball: allIncumbent,
    allCandidatePinball: allCandidate,
    allDelta,
    weakIncumbentPinball: weakIncumbent,
    weakCandidatePinball: weakCandidate,
    dryDays: dryRows.length,
    dryIncumbentP50,
    dryCandidateP50,
    dryScoreViolations,
  };
  return { passed: problems.length === 0, problems, metrics };
}
