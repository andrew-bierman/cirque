import type { ForecastResponse, Resort } from "@cirque/contracts";
import {
  type ForecastEnvConfig,
  type RawModelSeries,
  assembleForecastResponse,
  selectModelsForResort,
} from "./forecast";
import { clamp, roundTo } from "./physics";

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/**
 * Deterministic made-up forecast for tests that need a schema-valid sample. Never serve it:
 * it lives outside the package index so app code cannot reach it by accident.
 */
export function buildFallbackForecast(
  resort: Resort,
  env: ForecastEnvConfig,
  now: Date = new Date(),
): ForecastResponse {
  const dateSeed = now.toISOString().slice(0, 10);
  const seed = hashSeed(`${resort.slug}:${dateSeed}`);
  const activeSpecs = selectModelsForResort(resort);
  const baseDateUtc = new Date(`${dateSeed}T00:00:00Z`);

  const times: string[] = [];
  for (let h = 0; h < 168; h++) {
    const dt = new Date(baseDateUtc.getTime() + h * 3600 * 1000);
    times.push(dt.toISOString().slice(0, 16));
  }

  // Latitude-calibrated cool-season baseline temperature at mid elevation
  const latFactor = clamp((Math.abs(resort.latitude) - 38) * 0.25, -1, 3);
  const midElevM = resort.bands.mid.elevationM;
  const baseGridTemp = -3.2 - latFactor - ((midElevM - 2200) / 1000) * 4.5;
  const stormWavePhase = (seed % 36) / 6;

  const syntheticModels: RawModelSeries[] = activeSpecs.map((spec, modelIdx) => {
    const modelBias = (modelIdx - 1.5) * 0.14;
    const tempC: Array<number | null> = [];
    const rhPct: Array<number | null> = [];
    const precipMm: Array<number | null> = [];
    const precipProbPct: Array<number | null> = [];
    const cloudCoverPct: Array<number | null> = [];
    const visibilityM: Array<number | null> = [];
    const windKph: Array<number | null> = [];
    const windGustKph: Array<number | null> = [];
    const windDirDeg: Array<number | null> = [];
    const freezingLevelM: Array<number | null> = [];

    const maxHours = spec.openMeteoId === "ncep_hrrr_conus" ? 48 : 168;
    for (let h = 0; h < 168; h++) {
      if (h >= maxHours) {
        tempC.push(null);
        rhPct.push(null);
        precipMm.push(null);
        precipProbPct.push(null);
        cloudCoverPct.push(null);
        visibilityM.push(null);
        windKph.push(null);
        windGustKph.push(null);
        windDirDeg.push(null);
        freezingLevelM.push(null);
        continue;
      }

      const diurnal = Math.sin(((h - 6) * Math.PI) / 12) * 2.1;
      const stormEnvelope = Math.max(0, Math.sin(h / 14 + stormWavePhase) - 0.15);
      const t = roundTo(baseGridTemp + diurnal - stormEnvelope * 1.8 + modelBias * 0.8, 1);
      const p = roundTo(Math.max(0, stormEnvelope * (1.35 + modelBias)), 2);
      const w = roundTo(16 + stormEnvelope * 18 + (seed % 7), 1);

      tempC.push(t);
      rhPct.push(Math.round(clamp(68 + stormEnvelope * 26, 45, 98)));
      precipMm.push(p);
      precipProbPct.push(Math.round(clamp(20 + stormEnvelope * 75, 10, 95)));
      cloudCoverPct.push(Math.round(clamp(30 + stormEnvelope * 68, 15, 100)));
      visibilityM.push(p > 0.3 ? 1100 : 18000);
      windKph.push(w);
      windGustKph.push(roundTo(w * 1.55, 1));
      windDirDeg.push(285 + ((seed + h) % 35));
      freezingLevelM.push(Math.round(Math.max(200, midElevM + t / 0.0065)));
    }

    return {
      spec,
      tempC,
      rhPct,
      precipMm,
      precipProbPct,
      cloudCoverPct,
      visibilityM,
      windKph,
      windGustKph,
      windDirDeg,
      freezingLevelM,
    };
  });

  return assembleForecastResponse({
    resort,
    env,
    times,
    models: syntheticModels,
    gridElevM: midElevM,
    now,
    cacheStatus: "fallback",
    dataSources:
      resort.stations.length > 0
        ? ["Cirque Fallback Climatology", "USDA NRCS SNOTEL"]
        : ["Cirque Fallback Climatology"],
  });
}
