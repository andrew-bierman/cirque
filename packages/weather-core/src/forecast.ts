import {
  type BandForecast,
  type CompareResortItem,
  CompareResortItemSchema,
  type DailySummary,
  type ForecastResponse,
  ForecastResponseSchema,
  type HourlyHighlights,
  type HourlyPoint,
  type ModelBreakdown,
  type Resort,
  type SnowRange,
  type SummerMetrics,
} from "@cirque/contracts";
import { type OnlineCalibrationProfile } from "./calibration";
import { type RegionalEdgeModels, loadEdgeModelsForCountry } from "./edge-ml";
import type { FetcherLike } from "./fetch-types";
import { SLR_MODEL_WEIGHTS, roundTo } from "./physics";
import { hasSnotelStation } from "./snotel";
import { buildBandForecast } from "./forecast-band";
import {
  type ForecastEnvConfig,
  ForecastUnavailableError,
  resolveEngineVersion,
  OPEN_METEO_URL,
  fetchOpenMeteoWithRetry,
  buildHorizonWeightMaps,
  type OpenMeteoPayload,
  type RawModelSeries,
  selectModelsForResort,
  getNumericSeries,
  MIN_FIRST_DAY_HOURS_WITH_DATA,
  hasAnyFiniteValue,
  findAnchorHourIndex,
} from "./forecast-models";
import { repairFaultySources } from "./source-faults";
import { computeModelAgreementPct, buildBriefing } from "./forecast-summaries";
export {
  SNOWFALL_PHYSICS_BLEND_START_MM,
  SNOWFALL_PHYSICS_BLEND_END_MM,
  liftStormSnowRange,
  snowfallMlBlendWeight,
} from "./forecast-band";
export {
  type OpenMeteoModelSpec,
  type ForecastEnvConfig,
  type ForecastUnavailableReason,
  ForecastUnavailableError,
  EUROPEAN_COUNTRIES,
  MODEL_SPECS,
  type RawModelSeries,
  selectModelsForResort,
  weightedCircularMeanDeg,
  findAnchorHourIndex,
} from "./forecast-models";
export { computeHourlyHighlights } from "./forecast-summaries";

const OPEN_METEO_HOURLY_FIELDS = [
  "temperature_2m",
  "relative_humidity_2m",
  "apparent_temperature",
  "precipitation",
  "snowfall",
  "precipitation_probability",
  "cloud_cover",
  "visibility",
  "wind_speed_10m",
  "wind_gusts_10m",
  "wind_direction_10m",
  "freezing_level_height",
  "temperature_850hPa",
  "temperature_700hPa",
].join(",");

const VALID_SNOW_QUALITIES = new Set<string>([
  "blower",
  "dry_powder",
  "packed_powder",
  "wet_heavy",
  "wind_affected",
  "mixed_rain_snow",
  "dry",
]);

const VALID_BAND_KEYS = new Set<string>(["base", "mid", "summit"]);
const VALID_RISK_LEVELS = new Set<string>(["low", "moderate", "high"]);
const VALID_CACHE_STATUSES = new Set<string>(["live", "hit", "stale", "fallback"]);
const VALID_TRAIL_CONDITIONS = new Set<string>([
  "Dry Alpine",
  "Wet / Muddy",
  "High-Alpine Snowpack",
  "Stormy",
]);

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isNonNegFinite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function isBoundedFinite(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
}

function isValidSnowRange(r: SnowRange | undefined): boolean {
  return Boolean(r && isNonNegFinite(r.p10Cm) && isNonNegFinite(r.p50Cm) && isNonNegFinite(r.p90Cm));
}

function isValidHourlyPoint(pt: HourlyPoint): boolean {
  return (
    typeof pt.time === "string" &&
    isFiniteNum(pt.tempC) &&
    isFiniteNum(pt.apparentTempC) &&
    isNonNegFinite(pt.precipMm) &&
    isNonNegFinite(pt.snowfallCm) &&
    isNonNegFinite(pt.snowP10Cm) &&
    isNonNegFinite(pt.snowP90Cm) &&
    isNonNegFinite(pt.slr) &&
    isNonNegFinite(pt.windKph) &&
    isNonNegFinite(pt.windGustKph) &&
    isBoundedFinite(pt.windDirDeg, 0, 360) &&
    isFiniteNum(pt.freezingLevelM) &&
    isFiniteNum(pt.snowLineM) &&
    isBoundedFinite(pt.precipProbPct, 0, 100) &&
    isBoundedFinite(pt.cloudCoverPct, 0, 100) &&
    isNonNegFinite(pt.visibilityM) &&
    VALID_SNOW_QUALITIES.has(pt.snowQuality)
  );
}

function isValidDailySummary(day: DailySummary): boolean {
  return (
    typeof day.date === "string" &&
    typeof day.dayName === "string" &&
    isValidSnowRange(day.snow) &&
    isNonNegFinite(day.overnightSnowCm) &&
    isNonNegFinite(day.daytimeSnowCm) &&
    isNonNegFinite(day.precipMm) &&
    isFiniteNum(day.tempMinC) &&
    isFiniteNum(day.tempMaxC) &&
    isNonNegFinite(day.windMaxKph) &&
    isNonNegFinite(day.gustMaxKph) &&
    isNonNegFinite(day.avgSlr) &&
    isFiniteNum(day.snowLineMinM) &&
    isFiniteNum(day.snowLineMaxM) &&
    VALID_SNOW_QUALITIES.has(day.snowQuality) &&
    isBoundedFinite(day.confidencePct, 0, 100) &&
    isBoundedFinite(day.powderScore, 0, 10) &&
    typeof day.summary === "string"
  );
}

function isValidHourlyHighlights(h: HourlyHighlights | undefined): boolean {
  if (h === undefined) return true;
  if (
    h.peakSnowHour !== null &&
    !(
      typeof h.peakSnowHour.time === "string" &&
      isNonNegFinite(h.peakSnowHour.snowfallCm) &&
      isNonNegFinite(h.peakSnowHour.slr)
    )
  ) {
    return false;
  }
  if (
    h.peakGustHour !== null &&
    !(
      typeof h.peakGustHour.time === "string" &&
      isNonNegFinite(h.peakGustHour.windGustKph) &&
      isNonNegFinite(h.peakGustHour.windKph)
    )
  ) {
    return false;
  }
  return (
    isFiniteNum(h.minTempC) &&
    isFiniteNum(h.maxTempC) &&
    (h.minSnowLineM === null || isFiniteNum(h.minSnowLineM)) &&
    (h.maxSnowLineM === null || isFiniteNum(h.maxSnowLineM)) &&
    isNonNegFinite(h.total24hSnowCm) &&
    isNonNegFinite(h.total72hSnowCm) &&
    isNonNegFinite(h.total7dSnowCm)
  );
}

function isValidSummerMetrics(s: SummerMetrics | undefined): boolean {
  if (s === undefined) return true;
  return (
    isBoundedFinite(s.trailScore, 0, 10) &&
    VALID_RISK_LEVELS.has(s.lightningRisk) &&
    typeof s.convectiveWindow === "string" &&
    VALID_TRAIL_CONDITIONS.has(s.trailCondition) &&
    isNonNegFinite(s.precip24hMm) &&
    isNonNegFinite(s.peakGust24hKph)
  );
}

function isValidBandForecast(b: BandForecast): boolean {
  if (
    !VALID_BAND_KEYS.has(b.band) ||
    !isFiniteNum(b.elevationM) ||
    !isFiniteNum(b.elevationFt) ||
    !isNonNegFinite(b.snowOvernightCm) ||
    !isValidSnowRange(b.snow24h) ||
    !isValidSnowRange(b.snow48h) ||
    !isValidSnowRange(b.snow7d) ||
    !isFiniteNum(b.currentTempC) ||
    !isNonNegFinite(b.currentWindKph) ||
    !isNonNegFinite(b.avgSlr24h) ||
    !VALID_SNOW_QUALITIES.has(b.snowQuality) ||
    !isBoundedFinite(b.powderScore, 0, 10) ||
    !isValidHourlyHighlights(b.hourlyHighlights) ||
    (b.microclimateNote !== undefined && typeof b.microclimateNote !== "string") ||
    !isValidSummerMetrics(b.summerMetrics)
  ) {
    return false;
  }
  for (let i = 0; i < b.hourly.length; i++) {
    if (!isValidHourlyPoint(b.hourly[i]!)) return false;
  }
  for (let i = 0; i < b.daily.length; i++) {
    if (!isValidDailySummary(b.daily[i]!)) return false;
  }
  return true;
}

function isValidAssembledForecast(f: ForecastResponse): boolean {
  if (
    typeof f.resortSlug !== "string" ||
    typeof f.resortName !== "string" ||
    typeof f.region !== "string" ||
    typeof f.timezone !== "string" ||
    typeof f.briefing.headline !== "string" ||
    typeof f.briefing.powderDayAlert !== "boolean" ||
    typeof f.briefing.bestWindow !== "string" ||
    typeof f.briefing.snowQualityNote !== "string" ||
    !VALID_RISK_LEVELS.has(f.briefing.windHoldRisk) ||
    !isBoundedFinite(f.briefing.modelAgreementPct, 0, 100) ||
    !isValidBandForecast(f.bands.base) ||
    !isValidBandForecast(f.bands.mid) ||
    !isValidBandForecast(f.bands.summit) ||
    typeof f.provenance.generatedAt !== "string" ||
    typeof f.provenance.engineVersion !== "string" ||
    typeof f.provenance.mlModelVersion !== "string" ||
    !VALID_CACHE_STATUSES.has(f.provenance.cacheStatus)
  ) {
    return false;
  }
  for (let i = 0; i < f.models.length; i++) {
    const m = f.models[i]!;
    if (
      typeof m.modelId !== "string" ||
      typeof m.displayName !== "string" ||
      typeof m.provider !== "string" ||
      !isFiniteNum(m.resolutionKm) ||
      !isBoundedFinite(m.weight, 0, 1) ||
      !isNonNegFinite(m.snow24hCm) ||
      !isNonNegFinite(m.snow48hCm) ||
      !isNonNegFinite(m.snow7dCm) ||
      typeof m.initializedAt !== "string"
    ) {
      return false;
    }
  }
  for (let i = 0; i < f.provenance.modelsUsed.length; i++) {
    if (typeof f.provenance.modelsUsed[i] !== "string") return false;
  }
  for (let i = 0; i < f.provenance.dataSources.length; i++) {
    if (typeof f.provenance.dataSources[i] !== "string") return false;
  }
  return true;
}

function isValidCompareItem(item: CompareResortItem): boolean {
  return (
    typeof item.slug === "string" &&
    typeof item.name === "string" &&
    typeof item.region === "string" &&
    typeof item.country === "string" &&
    isFiniteNum(item.midElevationM) &&
    isValidSnowRange(item.snow24h) &&
    isValidSnowRange(item.snow48h) &&
    isValidSnowRange(item.snow7d) &&
    isFiniteNum(item.avgSlr24h) &&
    VALID_SNOW_QUALITIES.has(item.snowQuality) &&
    isFiniteNum(item.powderScore) &&
    isFiniteNum(item.confidencePct) &&
    isFiniteNum(item.currentTempC) &&
    VALID_RISK_LEVELS.has(item.windHoldRisk) &&
    (item.generatedAt === undefined || typeof item.generatedAt === "string") &&
    (item.stale === undefined || typeof item.stale === "boolean")
  );
}

/**
 * Whether the trained snowfall layer adjusts this resort's forecast. It is off in the US: on
 * 106,150 day-ahead station-days of hand-measured snowfall (Jan-Apr 2024 and winter 2024-25)
 * and on two earlier winters scored once, the blended weather-model total was at least as close
 * without it (`apps/engine/experiments/forecast-accuracy/README.md`). Nothing comparable has been
 * measured outside the US, so the global model stays on there.
 */
export function usesTrainedSnowLayer(country: string): boolean {
  return !(typeof country === "string" && country.trim().toUpperCase() === "US");
}

/** Turns parsed model series into a forecast. Exported for `testing.ts`; app code calls `generateResortForecast`. */
export function assembleForecastResponse(params: {
  resort: Resort;
  env: ForecastEnvConfig;
  times: string[];
  models: RawModelSeries[];
  gridElevM: number;
  now: Date;
  cacheStatus: "live" | "fallback";
  dataSources: string[];
  edgeModels?: RegionalEdgeModels;
  calibration?: OnlineCalibrationProfile;
}): ForecastResponse {
  const {
    resort,
    env,
    times,
    models,
    gridElevM,
    now,
    cacheStatus,
    dataSources,
    calibration,
  } = params;
  const edgeModels = usesTrainedSnowLayer(resort.country)
    ? params.edgeModels
    : undefined;
  const weightsByBucket = buildHorizonWeightMaps(models, calibration);
  const canReuseMidTotals = models.every(
    (m) => Math.min(48, m.tempC.length) <= times.length,
  );
  const precomputedAgreementPct = canReuseMidTotals
    ? undefined
    : computeModelAgreementPct(
        models,
        weightsByBucket,
        resort.bands.mid,
        gridElevM,
        48,
      );

  // Mid first: the other bands take its snow line and 48h model agreement without re-running mid physics
  const mid = buildBandForecast({
    band: resort.bands.mid,
    times,
    models,
    weightsByBucket,
    gridElevM,
    modelAgreementPct: precomputedAgreementPct,
    edgeModels,
    calibration,
  });
  const modelAgreementPct = mid.modelAgreementPct;
  const base = buildBandForecast({
    band: resort.bands.base,
    times,
    models,
    weightsByBucket,
    gridElevM,
    modelAgreementPct,
    edgeModels,
    calibration,
    mountainSnowLineM: mid.snowLineBySourceHour,
  });
  const summit = buildBandForecast({
    band: resort.bands.summit,
    times,
    models,
    weightsByBucket,
    gridElevM,
    modelAgreementPct,
    edgeModels,
    calibration,
    mountainSnowLineM: mid.snowLineBySourceHour,
  });

  const initializedAt = `${now.toISOString().slice(0, 13)}:00:00Z`;
  const modelBreakdowns: ModelBreakdown[] = models.map((m) => {
    const totals = mid.perModelTotals.get(m.spec.modelId) ?? {
      snow24hCm: 0,
      snow48hCm: 0,
      snow7dCm: 0,
    };
    const effectiveWeight =
      weightsByBucket.short.get(m.spec.modelId) ?? m.spec.baseWeight;
    return {
      modelId: m.spec.modelId,
      displayName: m.spec.displayName,
      provider: m.spec.provider,
      resolutionKm: m.spec.resolutionKm,
      weight: roundTo(effectiveWeight, 3),
      snow24hCm: roundTo(totals.snow24hCm, 1),
      snow48hCm: roundTo(totals.snow48hCm, 1),
      snow7dCm: roundTo(totals.snow7dCm, 1),
      initializedAt,
    };
  });

  const briefing = buildBriefing({
    resort,
    mid: mid.forecast,
    summit: summit.forecast,
    hours24: mid.hours24,
    hours48: mid.hours48,
    modelAgreementPct,
  });

  const assembled: ForecastResponse = {
    resortSlug: resort.slug,
    resortName: resort.name,
    region: resort.region,
    timezone: resort.timezone,
    briefing,
    bands: {
      base: base.forecast,
      mid: mid.forecast,
      summit: summit.forecast,
    },
    models: modelBreakdowns,
    provenance: {
      generatedAt: now.toISOString(),
      engineVersion: resolveEngineVersion(env),
      // Where the trained layer is off, say so instead of naming a model that did not run.
      mlModelVersion: usesTrainedSnowLayer(resort.country)
        ? (env.ML_MODEL_VERSION ??
          (edgeModels?.shortHorizon.mlp
            ? edgeModels.shortHorizon.version
            : SLR_MODEL_WEIGHTS.version))
        : SLR_MODEL_WEIGHTS.version,
      modelsUsed: modelBreakdowns.map((m) => m.modelId),
      dataSources,
      cacheStatus,
    },
  };
  // Fast zero-clone structural verification bypasses 20k+ Zod field parses on valid assemblies;
  // falls back to ForecastResponseSchema.parse to preserve exact ZodError semantics on anomalies.
  return isValidAssembledForecast(assembled) ? assembled : ForecastResponseSchema.parse(assembled);
}

/**
 * Builds a forecast from live weather models. Rejects with `ForecastUnavailableError` when the
 * models cannot be reached or return nothing usable.
 */
export async function generateResortForecast(
  resort: Resort,
  env: ForecastEnvConfig,
  options?: {
    fetchFn?: FetcherLike;
    now?: Date;
    edgeModels?: RegionalEdgeModels | Promise<RegionalEdgeModels | undefined>;
    calibration?: OnlineCalibrationProfile | Promise<OnlineCalibrationProfile | undefined>;
  },
): Promise<ForecastResponse> {
  const now = options?.now ?? new Date();
  const fetchFn: FetcherLike = options?.fetchFn ?? fetch;
  const candidateModels = selectModelsForResort(resort);

  const url = new URL(OPEN_METEO_URL);
  url.searchParams.set("latitude", String(resort.latitude));
  url.searchParams.set("longitude", String(resort.longitude));
  url.searchParams.set("hourly", OPEN_METEO_HOURLY_FIELDS);
  url.searchParams.set(
    "models",
    candidateModels.map((m) => m.openMeteoId).join(","),
  );
  url.searchParams.set("forecast_days", "15");
  url.searchParams.set("timezone", resort.timezone);
  url.searchParams.set("wind_speed_unit", "kmh");
  url.searchParams.set("precipitation_unit", "mm");

  let response: Response;
  let loadedEdgeModels: RegionalEdgeModels | undefined;
  let loadedCalibration: OnlineCalibrationProfile | undefined;
  try {
    [response, loadedEdgeModels, loadedCalibration] = await Promise.all([
      fetchOpenMeteoWithRetry(fetchFn, url.toString()),
      options?.edgeModels !== undefined
        ? // ML is an enhancement: a failed lookup must not discard live weather
          Promise.resolve(options.edgeModels).catch(() => undefined)
        : env.FORECAST_BUCKET && usesTrainedSnowLayer(resort.country)
          ? loadEdgeModelsForCountry(env.FORECAST_BUCKET, resort.country)
          : Promise.resolve(undefined),
      options?.calibration !== undefined
        ? // Online calibration is an enhancement: a failed D1 lookup must not discard live weather
          Promise.resolve(options.calibration).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
  } catch (error) {
    throw new ForecastUnavailableError(resort.slug, "upstream_unreachable", {
      cause: error,
    });
  }

  if (!response.ok) {
    throw new ForecastUnavailableError(resort.slug, "upstream_status", {
      cause: new Error(`HTTP ${response.status}`),
    });
  }

  try {
    const payload = (await response.json()) as OpenMeteoPayload;
    const hourly = payload?.hourly;
    const rawTimes = hourly?.time;
    if (!hourly || !Array.isArray(rawTimes) || rawTimes.length === 0) {
      throw new ForecastUnavailableError(resort.slug, "no_model_data");
    }

    let allStrings = true;
    for (let i = 0; i < rawTimes.length; i++) {
      if (typeof rawTimes[i] !== "string") {
        allStrings = false;
        break;
      }
    }
    const stringTimes = allStrings ? (rawTimes as string[]) : rawTimes.map((t) => String(t));
    const utcOffsetSeconds =
      typeof payload.utc_offset_seconds === "number" &&
      Number.isFinite(payload.utc_offset_seconds)
        ? payload.utc_offset_seconds
        : 0;
    const anchorIdx = findAnchorHourIndex(stringTimes, now, utcOffsetSeconds);
    const times = stringTimes.slice(anchorIdx, anchorIdx + 360);

    const parsedModels: RawModelSeries[] = [];
    for (const spec of candidateModels) {
      const tempC = getNumericSeries(
        hourly,
        "temperature_2m",
        spec.openMeteoId,
        stringTimes.length,
        anchorIdx,
        360,
      );
      if (!hasAnyFiniteValue(tempC)) continue;

      parsedModels.push({
        spec,
        tempC,
        rhPct: getNumericSeries(
          hourly,
          "relative_humidity_2m",
          spec.openMeteoId,
          stringTimes.length,
          anchorIdx,
          360,
        ),
        precipMm: getNumericSeries(
          hourly,
          "precipitation",
          spec.openMeteoId,
          stringTimes.length,
          anchorIdx,
          360,
        ),
        precipProbPct: getNumericSeries(
          hourly,
          "precipitation_probability",
          spec.openMeteoId,
          stringTimes.length,
          anchorIdx,
          360,
        ),
        cloudCoverPct: getNumericSeries(
          hourly,
          "cloud_cover",
          spec.openMeteoId,
          stringTimes.length,
          anchorIdx,
          360,
        ),
        visibilityM: getNumericSeries(
          hourly,
          "visibility",
          spec.openMeteoId,
          stringTimes.length,
          anchorIdx,
          360,
        ),
        windKph: getNumericSeries(
          hourly,
          "wind_speed_10m",
          spec.openMeteoId,
          stringTimes.length,
          anchorIdx,
          360,
        ),
        windGustKph: getNumericSeries(
          hourly,
          "wind_gusts_10m",
          spec.openMeteoId,
          stringTimes.length,
          anchorIdx,
          360,
        ),
        windDirDeg: getNumericSeries(
          hourly,
          "wind_direction_10m",
          spec.openMeteoId,
          stringTimes.length,
          anchorIdx,
          360,
        ),
        freezingLevelM: getNumericSeries(
          hourly,
          "freezing_level_height",
          spec.openMeteoId,
          stringTimes.length,
          anchorIdx,
          360,
        ),
        temp850mbC: getNumericSeries(
          hourly,
          "temperature_850hPa",
          spec.openMeteoId,
          stringTimes.length,
          anchorIdx,
          360,
        ),
        temp700mbC: getNumericSeries(
          hourly,
          "temperature_700hPa",
          spec.openMeteoId,
          stringTimes.length,
          anchorIdx,
          360,
        ),
      });
    }

    // Missing hours add up as dry, so a mostly empty first day would claim "0 cm in 24h" with
    // no data behind it
    const firstDayLen = Math.min(24, times.length);
    let hoursWithDataCount = 0;
    for (let i = 0; i < firstDayLen; i++) {
      for (let mIdx = 0; mIdx < parsedModels.length; mIdx++) {
        const m = parsedModels[mIdx]!;
        if (Number.isFinite(m.tempC[i]) && Number.isFinite(m.precipMm[i])) {
          hoursWithDataCount += 1;
          break;
        }
      }
      if (hoursWithDataCount >= MIN_FIRST_DAY_HOURS_WITH_DATA) break;
    }
    if (hoursWithDataCount < MIN_FIRST_DAY_HOURS_WITH_DATA) {
      throw new ForecastUnavailableError(resort.slug, "no_model_data");
    }

    // Renormalize weights across models that actually returned valid data
    let weightTotal = 0;
    for (let mIdx = 0; mIdx < parsedModels.length; mIdx++) {
      weightTotal += parsedModels[mIdx]!.spec.baseWeight;
    }
    const normalizedModels = new Array<RawModelSeries>(parsedModels.length);
    for (let mIdx = 0; mIdx < parsedModels.length; mIdx++) {
      const m = parsedModels[mIdx]!;
      normalizedModels[mIdx] = {
        ...m,
        spec: {
          ...m.spec,
          baseWeight: m.spec.baseWeight / weightTotal,
        },
      };
    }

    const gridElevM =
      typeof payload.elevation === "number" &&
      Number.isFinite(payload.elevation)
        ? payload.elevation
        : resort.bands.mid.elevationM;

    const dataSources = ["Open-Meteo"];
    if (hasSnotelStation(resort)) {
      dataSources.push("USDA NRCS SNOTEL");
    }
    if (resort.nwsGridId) {
      dataSources.push("NOAA NWS");
    }

    return assembleForecastResponse({
      // Point forecasts request "auto"; report the zone Open-Meteo resolved it to
      resort:
        resort.timezone === "auto"
          ? { ...resort, timezone: payload.timezone || "UTC" }
          : resort,
      env,
      times,
      models: repairFaultySources(normalizedModels),
      gridElevM,
      now,
      cacheStatus: "live",
      dataSources,
      edgeModels: loadedEdgeModels,
      calibration: loadedCalibration,
    });
  } catch (error) {
    if (error instanceof ForecastUnavailableError) throw error;
    throw new ForecastUnavailableError(resort.slug, "invalid_payload", {
      cause: error,
    });
  }
}

export function forecastToCompareItem(
  forecast: ForecastResponse,
  resort: Resort,
): CompareResortItem {
  const mid = forecast.bands.mid;
  const item: CompareResortItem = {
    slug: resort.slug,
    name: resort.name,
    region: resort.region,
    country: resort.country,
    midElevationM: resort.bands.mid.elevationM,
    snow24h: {
      p10Cm: mid.snow24h.p10Cm,
      p50Cm: mid.snow24h.p50Cm,
      p90Cm: mid.snow24h.p90Cm,
    },
    snow48h: {
      p10Cm: mid.snow48h.p10Cm,
      p50Cm: mid.snow48h.p50Cm,
      p90Cm: mid.snow48h.p90Cm,
    },
    snow7d: {
      p10Cm: mid.snow7d.p10Cm,
      p50Cm: mid.snow7d.p50Cm,
      p90Cm: mid.snow7d.p90Cm,
    },
    avgSlr24h: mid.avgSlr24h,
    snowQuality: mid.snowQuality,
    powderScore: mid.powderScore,
    confidencePct: forecast.briefing.modelAgreementPct,
    currentTempC: mid.currentTempC,
    windHoldRisk: forecast.briefing.windHoldRisk,
    generatedAt: forecast.provenance.generatedAt,
    ...(forecast.provenance.cacheStatus === "stale" ? { stale: true } : {}),
  };
  return isValidCompareItem(item) ? item : CompareResortItemSchema.parse(item);
}
