import { gunzipSync } from "node:zlib";
import { getResortBySlug } from "@cirque/contracts";
import { type CirqueEdgeModelWeights, generateResortForecast } from "../../src/index";

/** One hand-measured day at one station, with the forecasts issued at least a day before it. */
export interface PowderDayCase {
  resort: string;
  station: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  /** Local date the observer recorded the measurement. */
  date: string;
  observedCm: number;
  /** Start of the 24 hours measured. */
  startUtc: string;
  forecast: { hourly: Record<string, Array<number | string | null>> } & Record<string, unknown>;
}

export interface PowderDayResult {
  resort: string;
  date: string;
  observedCm: number;
  forecastCm: number;
  p10Cm: number;
  p90Cm: number;
  score: number;
}

export interface PowderDayReport {
  /** Days forecast to be big. Fair to the forecast: a good one averages what then falls. */
  forecastBig: { days: number; observedCm: number; forecastCm: number; ratio: number };
  /** Days that were big. Any forecast averages low here; it catches storms being missed. */
  observedBig: {
    days: number;
    observedCm: number;
    forecastCm: number;
    ratio: number;
    meanScore: number;
    lowScoreShare: number;
    p90Coverage: number;
  };
  dry: { days: number; forecastCm: number; maxScore: number };
}

export const BIG_DAY_CM = 15;
export const LOW_SCORE = 4;

export async function readGzipJson<T>(path: string | URL): Promise<T> {
  const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
  return JSON.parse(new TextDecoder().decode(gunzipSync(bytes))) as T;
}

/** The trained weights production serves for the first 48 hours in the US. */
export const readServedWeights = () =>
  readGzipJson<CirqueEdgeModelWeights>(new URL("./cirque-3.0-conus.json.gz", import.meta.url));

/** The trained weights production serves outside the US. */
export const readServedGlobalWeights = () =>
  readGzipJson<CirqueEdgeModelWeights>(
    new URL("./cirque-3.2-global-residual.json.gz", import.meta.url),
  );

export async function runPowderDayCase(
  day: PowderDayCase,
  weights: CirqueEdgeModelWeights,
  // hourlyCm is the same 24 hours added up from the hourly rows.
): Promise<PowderDayResult & { hourlyCm: number }> {
  const resort = getResortBySlug(day.resort);
  if (!resort) throw new Error(`Unknown resort ${day.resort}`);
  const body = JSON.stringify(day.forecast);
  const response = await generateResortForecast(
    {
      ...resort,
      latitude: day.latitude,
      longitude: day.longitude,
      bands: { ...resort.bands, mid: { ...resort.bands.mid, elevationM: day.elevationM } },
    },
    {},
    {
      now: new Date(day.startUtc),
      fetchFn: async () => new Response(body),
      edgeModels: { shortHorizon: weights, multiHorizon: weights },
    },
  );
  const { snow24h, powderScore, hourly } = response.bands.mid;
  return {
    resort: day.resort,
    date: day.date,
    observedCm: day.observedCm,
    forecastCm: snow24h.p50Cm,
    p10Cm: snow24h.p10Cm,
    p90Cm: snow24h.p90Cm,
    score: powderScore,
    hourlyCm: hourly.slice(0, 24).reduce((sum, hour) => sum + hour.snowfallCm, 0),
  };
}

const mean = (values: number[]) =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

export function summarizePowderDays(results: PowderDayResult[]): PowderDayReport {
  const totals = (days: PowderDayResult[]) => {
    const observedCm = mean(days.map((day) => day.observedCm));
    const forecastCm = mean(days.map((day) => day.forecastCm));
    return { days: days.length, observedCm, forecastCm, ratio: forecastCm / observedCm };
  };
  const observedBig = results.filter((day) => day.observedCm >= BIG_DAY_CM);
  const dry = results.filter((day) => day.observedCm === 0 && day.forecastCm < 5);
  return {
    forecastBig: totals(results.filter((day) => day.forecastCm >= BIG_DAY_CM)),
    observedBig: {
      ...totals(observedBig),
      meanScore: mean(observedBig.map((day) => day.score)),
      lowScoreShare: mean(observedBig.map((day) => Number(day.score < LOW_SCORE))),
      p90Coverage: mean(observedBig.map((day) => Number(day.p90Cm >= day.observedCm))),
    },
    dry: {
      days: dry.length,
      forecastCm: mean(dry.map((day) => day.forecastCm)),
      maxScore: Math.max(0, ...dry.map((day) => day.score)),
    },
  };
}

/** Fewest big days worth judging. */
export const MIN_BIG_DAYS = 10;

/** Returns what is wrong, or an empty list. Groups with too few days to judge are skipped. */
export function checkPowderDays(report: PowderDayReport, minDays = MIN_BIG_DAYS): string[] {
  const { forecastBig, observedBig } = report;
  const problems: string[] = [];
  const pct = (share: number) => `${Math.round(share * 100)}%`;
  if (forecastBig.days >= minDays && (forecastBig.ratio < 0.8 || forecastBig.ratio > 1.25)) {
    problems.push(`big forecasts average ${pct(forecastBig.ratio)} of the snow that fell`);
  }
  if (observedBig.days >= minDays) {
    if (observedBig.ratio < 0.55) {
      problems.push(`observed big days were forecast at ${pct(observedBig.ratio)} of what fell`);
    }
    if (observedBig.meanScore < 4.8) {
      problems.push(`observed big days score only ${observedBig.meanScore.toFixed(1)} on average`);
    }
    if (observedBig.lowScoreShare > 0.4) {
      problems.push(`${pct(observedBig.lowScoreShare)} of observed big days score below ${LOW_SCORE}`);
    }
    if (observedBig.p90Coverage < 0.45) {
      problems.push(`the high-end forecast covers only ${pct(observedBig.p90Coverage)} of big days`);
    }
  }
  return problems;
}
