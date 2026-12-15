export interface HoldoutMetric {
  label: string;
  value: string;
  detail: string;
}

export const HOLDOUT_METRICS: ReadonlyArray<HoldoutMetric> = [
  {
    label: "Real snow stakes",
    value: "733 mountain sensors",
    detail: "Checked daily against live snow-depth stations across the US, Europe, and Japan.",
  },
  {
    label: "Storms tested",
    value: "164,000+ storms",
    detail: "Trained on years of real winter storms to tell light powder from heavy wet snow.",
  },
  {
    label: "Honest snow ranges",
    value: "8 in 10 storms on target",
    detail: "Real totals land inside our range 80% of the time—more than 2× closer than raw NOAA forecasts.",
  },
  {
    label: "Global coverage",
    value: "5 mountain regions",
    detail: "Calibrated from the Wasatch and Rockies to the Alps, Nordics, and Hokkaido.",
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
    model: "Cirque-2.4-Edge-CONUS",
    dataset: "Unseen Winter 2025–26 (11,654 storms, 506 stations, 169 days)",
    crpsCm: 2.70,
    maeCm: 4.29,
    coverage80pct: 0.798,
    heavyStormCovPct: 40.6,
    noaaNbmCrpsCm: 6.26,
    emosCrpsCm: 3.00,
    hrrrKucheraCrpsCm: 5.61,
  },
  globalV4: {
    model: "Cirque-2.3-Edge-Global",
    dataset: "CirqueBench-Global-v5 (15,074 holdout storms, 286 stations via ARCO-ERA5)",
    crpsCm: 3.15,
    maeCm: 4.76,
    coverage80pct: 0.812,
    rawEra5CrpsCm: 5.75,
  },
} as const;
