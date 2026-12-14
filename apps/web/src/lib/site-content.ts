export interface HoldoutMetric {
  label: string;
  value: string;
  detail: string;
}

export const HOLDOUT_METRICS: ReadonlyArray<HoldoutMetric> = [
  {
    label: "Mountain stations",
    value: "506 SNOTEL + 227 Global",
    detail: "Live USDA NRCS snowpack sensors and global GHCN-Daily mountain stations.",
  },
  {
    label: "Storm history",
    value: "164,407 storms",
    detail: "Out-of-time winter storms used to calibrate snowfall totals and snow quality.",
  },
  {
    label: "US mountain accuracy",
    value: "2.71 cm CONUS CRPS",
    detail: "Full-season 2025–26 holdout vs 6.26 cm operational NOAA NBM 2.5 km.",
  },
  {
    label: "Global accuracy",
    value: "3.36 cm Global CRPS",
    detail: "227 global mountain stations via Google Cloud ARCO-ERA5 (81.7% 80% coverage).",
  },
];

export const CIRQUE_BENCHMARKS = {
  conus2025: {
    model: "Cirque-2.0-Edge-CONUS",
    dataset: "CirqueBench-CONUS-v3 (487 SNOTEL stations, 15,933 holdout storms)",
    crpsCm: 2.61,
    maeCm: 4.13,
    coverage80pct: 0.806,
    emosCrpsCm: 2.79,
    hrrrKucheraCrpsCm: 5.47,
  },
  conus2026Unseen: {
    model: "Cirque-2.0-Edge-CONUS",
    dataset: "Unseen Winter 2025–26 (11,654 storms, 506 stations, 169 days)",
    crpsCm: 2.71,
    maeCm: 4.31,
    coverage80pct: 0.806,
    heavyStormCovPct: 41.7,
    noaaNbmCrpsCm: 6.26,
    emosCrpsCm: 3.00,
    hrrrKucheraCrpsCm: 5.61,
  },
  globalV4: {
    model: "Cirque-2.1-Edge-Global",
    dataset: "CirqueBench-Global-v4 (11,886 holdout storms, 227 stations via ARCO-ERA5)",
    crpsCm: 3.36,
    maeCm: 5.05,
    coverage80pct: 0.817,
    rawEra5CrpsCm: 5.75,
  },
} as const;
