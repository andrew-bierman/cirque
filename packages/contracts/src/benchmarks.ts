/**
 * Canonical benchmark metrics derived from `apps/engine/experiments/`:
 * - `scientific_benchmark_conus_c30.json` & `datasets/snotel_hrrr_3km_2026_backfill.json`
 * - `scientific_benchmark_global_v6_c30.json` & `global_mountain_era5_v5.json`
 * - `runs/run-20261213-055514-hrrr3km-p6.json` (`snotel_hrrr_3km_v3`)
 */
export const CIRQUE_BENCHMARKS = {
  conus2025: {
    model: "Cirque-2.0-Edge-CONUS",
    dataset: "CirqueBench-CONUS-v3 (487 SNOTEL stations, 15,933 holdout storms)",
    stations: 487,
    totalRows: 79_421,
    holdoutStorms: 15_933,
    crpsCm: 2.61,
    maeCm: 4.13,
    coverage80pct: 0.806,
    emosCrpsCm: 2.79,
    hrrrKucheraCrpsCm: 5.47,
  },
  conus2026Unseen: {
    model: "Cirque-3.0-Edge-CONUS",
    dataset: "Unseen Winter 2025–26 (11,654 storms, 506 stations, 169 days)",
    stations: 506,
    totalRows: 11_654,
    holdoutStorms: 11_654,
    days: 169,
    crpsCm: 2.7,
    maeCm: 4.29,
    coverage80pct: 0.804,
    heavyStormCovPct: 40.4,
    noaaNbmCrpsCm: 6.26,
    emosCrpsCm: 3.0,
    hrrrKucheraCrpsCm: 5.61,
  },
  globalV4: {
    model: "Cirque-3.0-Edge-Global",
    dataset: "CirqueBench-Global-v5 (15,074 holdout storms, 286 stations via ARCO-ERA5)",
    stations: 286,
    totalRows: 106_275,
    holdoutStorms: 15_074,
    crpsCm: 3.15,
    maeCm: 4.75,
    coverage80pct: 0.816,
    rawEra5CrpsCm: 5.75,
  },
} as const;

export const CIRQUE_BENCHMARK_SUMMARY = {
  totalStations:
    CIRQUE_BENCHMARKS.conus2026Unseen.stations + CIRQUE_BENCHMARKS.globalV4.stations, // 792
  totalStormRows:
    CIRQUE_BENCHMARKS.conus2025.totalRows +
    CIRQUE_BENCHMARKS.conus2026Unseen.totalRows +
    CIRQUE_BENCHMARKS.globalV4.totalRows, // 197,350
  totalHoldoutStormsV3:
    CIRQUE_BENCHMARKS.conus2026Unseen.holdoutStorms + CIRQUE_BENCHMARKS.globalV4.holdoutStorms, // 26,728
  macroRegions: 5,
} as const;
