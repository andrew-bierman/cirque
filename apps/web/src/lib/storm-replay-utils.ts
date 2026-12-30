export interface StormReplayMetrics {
  rawGfsCm: number;
  rawEcmwfCm: number;
  rawHrrrCm: number;
  cirqueMlCm: number;
  actualSnotelCm: number;
}

export interface StormReplayBarEntry {
  key: "gfs" | "ecmwf" | "hrrr" | "cirque" | "actual";
  label: string;
  cm: number;
  pct: number;
  deltaCm: number;
  tone: "muted" | "glacier" | "alpine";
}

/** Computes proportional comparison bar widths and signed errors vs Actual SNOTEL. */
export function buildStormComparisonBars(storm: StormReplayMetrics): StormReplayBarEntry[] {
  const maxCm = Math.max(
    1,
    storm.rawGfsCm,
    storm.rawEcmwfCm,
    storm.rawHrrrCm,
    storm.cirqueMlCm,
    storm.actualSnotelCm,
  );
  const toPct = (cm: number) => Math.max(0, Math.min(100, Math.round((cm / maxCm) * 100)));

  return [
    {
      key: "actual",
      label: "Actual SNOTEL",
      cm: storm.actualSnotelCm,
      pct: toPct(storm.actualSnotelCm),
      deltaCm: 0,
      tone: "alpine",
    },
    {
      key: "cirque",
      label: "Cirque ML",
      cm: storm.cirqueMlCm,
      pct: toPct(storm.cirqueMlCm),
      deltaCm: storm.cirqueMlCm - storm.actualSnotelCm,
      tone: "glacier",
    },
    {
      key: "hrrr",
      label: "Raw HRRR",
      cm: storm.rawHrrrCm,
      pct: toPct(storm.rawHrrrCm),
      deltaCm: storm.rawHrrrCm - storm.actualSnotelCm,
      tone: "muted",
    },
    {
      key: "ecmwf",
      label: "Raw ECMWF",
      cm: storm.rawEcmwfCm,
      pct: toPct(storm.rawEcmwfCm),
      deltaCm: storm.rawEcmwfCm - storm.actualSnotelCm,
      tone: "muted",
    },
    {
      key: "gfs",
      label: "Raw GFS",
      cm: storm.rawGfsCm,
      pct: toPct(storm.rawGfsCm),
      deltaCm: storm.rawGfsCm - storm.actualSnotelCm,
      tone: "muted",
    },
  ];
}

/** Extracts unique storm types in original display order. */
export function extractStormTypes<T extends { stormType: string }>(
  storms: readonly T[],
): string[] {
  const seen = new Set<string>();
  const types: string[] = [];
  for (const storm of storms) {
    if (!seen.has(storm.stormType)) {
      seen.add(storm.stormType);
      types.push(storm.stormType);
    }
  }
  return types;
}

/** Filters historical storm benchmarks by storm type (null returns all). */
export function filterHistoricalStorms<T extends { stormType: string }>(
  storms: readonly T[],
  stormType: string | null,
): T[] {
  if (!stormType) return [...storms];
  return storms.filter((storm) => storm.stormType === stormType);
}
