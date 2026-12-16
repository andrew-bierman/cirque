import { CIRQUE_BENCHMARKS, CIRQUE_BENCHMARK_SUMMARY } from "@cirque/contracts";

export interface HoldoutMetric {
  label: string;
  value: string;
  detail: string;
}

export { CIRQUE_BENCHMARKS, CIRQUE_BENCHMARK_SUMMARY };

export const HOLDOUT_METRICS: ReadonlyArray<HoldoutMetric> = [
  {
    label: "Real snow stakes",
    value: `${CIRQUE_BENCHMARK_SUMMARY.totalStations} mountain sensors`,
    detail: `Trained and evaluated across ${CIRQUE_BENCHMARKS.conus2026Unseen.stations} US SNOTEL and ${CIRQUE_BENCHMARKS.globalV4.stations} global GHCN-Daily mountain stations.`,
  },
  {
    label: "Storms tested",
    value: `${CIRQUE_BENCHMARK_SUMMARY.totalStormRows.toLocaleString("en-US")} storms`,
    detail: `Chronological holdout across ${CIRQUE_BENCHMARK_SUMMARY.totalHoldoutStormsV3.toLocaleString("en-US")} Cirque-3.0 evaluation storms with zero future leakage.`,
  },
  {
    label: "Live verification ledger",
    value: "Continuous D1 scoring",
    detail: "Every 24h and 48h forecast is archived and scored against live SNOTEL observations on the accuracy ledger.",
  },
  {
    label: "Global coverage",
    value: `${CIRQUE_BENCHMARK_SUMMARY.macroRegions} mountain regions`,
    detail: "Calibrated from the Wasatch and Rockies to the Alps, Nordics, Japan, and the Southern Hemisphere.",
  },
];
