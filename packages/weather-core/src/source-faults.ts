import type { RawModelSeries } from "./forecast-models";

const DAY_HOURS = 24;
const MIN_HOURS = 12;
/** Days checked. Further out, sources disagree for honest reasons. */
const CHECK_DAYS = 3;
/**
 * A day's mean temperature this far from every other source is a fault, not weather. Over two
 * winters at 80 US stations that happened on 3 of about 23,000 ordinary station days, and on all
 * 1,040 during the 13 days in November 2024 when NBM ran 20-30 degrees too warm.
 */
const MAX_TEMP_GAP_C = 10;
/** One source may say at most this much more than the wettest of the others, per day. */
const MAX_PRECIP_RATIO = 3;
const MIN_PRECIP_EXCESS_MM = 25;
/** A source with nothing at all over the checked days is ignored when all others have this much. */
const OTHERS_WET_MM = 10;

type Series = Array<number | null>;

function sumOver(
  series: Series,
  start: number,
  length = DAY_HOURS,
): { sum: number; hours: number } {
  let sum = 0;
  let hours = 0;
  const end = Math.min(series.length, start + length);
  for (let i = start; i < end; i++) {
    const value = series[i];
    if (value === null || value === undefined) continue;
    sum += value;
    hours += 1;
  }
  return { sum, hours };
}

/** Two ids can serve one model's numbers; they must not vouch for each other. */
const isSameSource = (a: RawModelSeries, b: RawModelSeries) =>
  [0, 1, 2, 3, 4, 5, 6, 7].every(
    (i) =>
      a.tempC[i * 3] === b.tempC[i * 3] &&
      a.precipMm[i * 3] === b.precipMm[i * 3],
  );

function hasFaultyTemperature(
  model: RawModelSeries,
  others: RawModelSeries[],
): boolean {
  for (let day = 0; day < CHECK_DAYS; day++) {
    const own = sumOver(model.tempC, day * DAY_HOURS);
    if (own.hours < MIN_HOURS) continue;
    const gaps = others
      .map((other) => sumOver(other.tempC, day * DAY_HOURS))
      .filter(({ hours }) => hours >= MIN_HOURS)
      .map(({ sum, hours }) => own.sum / own.hours - sum / hours);
    // With only one other source there is no telling which of the two is wrong.
    if (gaps.length < 2) continue;
    if (
      gaps.every((gap) => gap > MAX_TEMP_GAP_C) ||
      gaps.every((gap) => gap < -MAX_TEMP_GAP_C)
    ) {
      return true;
    }
  }
  return false;
}

/** Replaces temperature and humidity with the other sources' mean, hour by hour. */
function withTemperatureFrom(
  model: RawModelSeries,
  others: RawModelSeries[],
): RawModelSeries {
  const meanOf = (pick: (source: RawModelSeries) => Series): Series =>
    model.tempC.map((_, i) => {
      let sum = 0;
      let count = 0;
      for (const other of others) {
        const value = pick(other)[i];
        if (value === null || value === undefined) continue;
        sum += value;
        count += 1;
      }
      return count > 0 ? sum / count : null;
    });
  return {
    ...model,
    tempC: meanOf((source) => source.tempC),
    rhPct: meanOf((source) => source.rhPct),
  };
}

function withPlausiblePrecip(
  model: RawModelSeries,
  others: RawModelSeries[],
): RawModelSeries {
  const totalsOver = (start: number, length: number) =>
    others
      .map((other) => sumOver(other.precipMm, start, length))
      .filter(({ hours }) => hours >= MIN_HOURS)
      .map(({ sum }) => sum);

  const checked = CHECK_DAYS * DAY_HOURS;
  const own = sumOver(model.precipMm, 0, checked);
  const all = totalsOver(0, checked);
  if (
    own.hours >= MIN_HOURS &&
    own.sum === 0 &&
    all.length >= 2 &&
    Math.min(...all) >= OTHERS_WET_MM
  ) {
    return {
      ...model,
      precipMm: model.precipMm.map((mm, i) => (i < checked ? null : mm)),
    };
  }

  let precipMm: Series | undefined;
  for (let start = 0; start < checked; start += DAY_HOURS) {
    const { sum, hours } = sumOver(model.precipMm, start);
    const totals = totalsOver(start, DAY_HOURS);
    if (hours < MIN_HOURS || totals.length < 2) continue;
    const wettest = Math.max(...totals);
    const limit = Math.max(
      wettest * MAX_PRECIP_RATIO,
      wettest + MIN_PRECIP_EXCESS_MM,
    );
    if (sum <= limit) continue;
    precipMm ??= [...model.precipMm];
    for (let i = start; i < Math.min(precipMm.length, start + DAY_HOURS); i++) {
      const value = precipMm[i];
      if (value !== null && value !== undefined)
        precipMm[i] = (value * limit) / sum;
    }
  }
  return precipMm ? { ...model, precipMm } : model;
}

/**
 * Stops one broken weather source from zeroing or inflating a forecast. A source is only ever
 * judged against two or more others that all disagree with it the same way.
 */
export function repairFaultySources(
  models: RawModelSeries[],
): RawModelSeries[] {
  if (models.length < 3) return models;
  const others = models.map((model) => {
    const distinct: RawModelSeries[] = [];
    for (const other of models) {
      if (other === model || isSameSource(other, model)) continue;
      if (!distinct.some((seen) => isSameSource(seen, other)))
        distinct.push(other);
    }
    return distinct;
  });
  const faulty = models.map((model, i) =>
    hasFaultyTemperature(model, others[i]!),
  );
  return models.map((model, i) => {
    const healthy = others[i]!.filter(
      (other) => !faulty[models.indexOf(other)],
    );
    const repaired =
      faulty[i] && healthy.length > 0
        ? withTemperatureFrom(model, healthy)
        : model;
    return withPlausiblePrecip(repaired, others[i]!);
  });
}
