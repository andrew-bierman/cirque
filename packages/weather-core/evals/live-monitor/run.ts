/**
 * Compares what production served with hand-measured snowfall.
 *
 *   bun evals/live-monitor/run.ts --days 10 --report live-monitor.md
 */
import { getResortBySlug } from "@cirque/contracts";
import { STATIONS, fetchStationSnowfall } from "../powder-days/collect";
import { type LedgerRow, type MatchedDay, type SnowObservation, findAlerts, matchDays } from "./monitor";

const LEDGER_URL = "https://api.cirque.ski/v1/accuracy/ledger";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const args = process.argv.slice(2);
const daysFlag = args.indexOf("--days");
const reportFlag = args.indexOf("--report");
const days = daysFlag >= 0 ? Number(args[daysFlag + 1]) : 10;
if (!Number.isInteger(days) || days < 1) throw new Error("--days needs a whole number of days");
const reportPath = reportFlag >= 0 ? args[reportFlag + 1] : undefined;
if (reportFlag >= 0 && !reportPath) throw new Error("--report needs a file path");
const countsOnly = args.includes("--counts-only");

const date = (daysAgo: number) =>
  new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
const startDate = date(days);
// Observers often report a day late.
const endDate = date(1);

async function fetchLedger(slug: string): Promise<LedgerRow[]> {
  const url = new URL(LEDGER_URL);
  url.searchParams.set("resort", slug);
  url.searchParams.set("limit", "500");
  const response = await fetch(url);
  if (!response.ok) throw new Error(`ledger returned ${response.status}`);
  const body = (await response.json()) as { entries?: LedgerRow[] };
  if (!Array.isArray(body.entries)) throw new Error("ledger response has no entries");
  return body.entries;
}

const allMatched: MatchedDay[] = [];
const rows: Array<Record<string, string | number>> = [];
let stationDays = 0;

for (const { resort: slug, sid, observedHour } of STATIONS) {
  const resort = getResortBySlug(slug);
  if (!resort) {
    console.error(`${slug}: unknown resort`);
    continue;
  }

  let entries: LedgerRow[] = [];
  try {
    entries = await fetchLedger(slug);
  } catch (error) {
    console.error(`${slug}: ledger fetch failed: ${error instanceof Error ? error.message : error}`);
  }

  let observations: SnowObservation[] = [];
  try {
    const station = await fetchStationSnowfall(sid, startDate, endDate);
    observations = station
      ? station.days.map((day) => ({ resort: slug, date: day.date, observedCm: day.observedCm }))
      : [];
  } catch (error) {
    console.error(`${slug}: ACIS fetch failed: ${error instanceof Error ? error.message : error}`);
  }

  const matched = matchDays(observations, entries, observedHour, resort.timezone);
  stationDays += observations.length;
  allMatched.push(...matched);

  if (countsOnly) {
    rows.push({ resort: slug, "station days": observations.length, matched: matched.length });
  } else {
    const mean = (pick: (day: MatchedDay) => number) =>
      matched.length === 0
        ? "-"
        : (matched.reduce((total, day) => total + pick(day), 0) / matched.length).toFixed(1);
    rows.push({
      resort: slug,
      "station days": observations.length,
      matched: matched.length,
      "observed cm": mean((day) => day.observedCm),
      "forecast p50 cm": mean((day) => day.cirqueP50Cm),
    });
  }
}

console.table(rows);
if (countsOnly) process.exit(0);

const alerts = findAlerts(allMatched, stationDays);
for (const alert of alerts) console.log(`ALERT: ${alert}`);
if (alerts.length === 0) {
  console.log(`Live monitor passed (${allMatched.length}/${stationDays} station days matched)`);
  process.exit(0);
}
if (reportPath) {
  const markdown = [
    "# Live forecast monitor alert",
    "",
    `Window: ${startDate} to ${endDate}`,
    "",
    ...alerts.map((alert) => `- ${alert}`),
    "",
  ].join("\n");
  await Bun.write(reportPath, markdown);
}
process.exit(1);
