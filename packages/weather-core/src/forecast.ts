import {
  type CompareResortItem,
  CompareResortItemSchema,
  type ForecastResponse,
  ForecastResponseSchema,
  type ModelBreakdown,
  type Resort,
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
import { computeModelAgreementPct, buildBriefing } from "./forecast-summaries";
export {
  SNOWFALL_PHYSICS_BLEND_START_MM,
  SNOWFALL_PHYSICS_BLEND_END_MM,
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
    edgeModels,
    calibration,
  } = params;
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

  return ForecastResponseSchema.parse({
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
      mlModelVersion:
        env.ML_MODEL_VERSION ??
        (edgeModels?.shortHorizon.mlp
          ? edgeModels.shortHorizon.version
          : SLR_MODEL_WEIGHTS.version),
      modelsUsed: modelBreakdowns.map((m) => m.modelId),
      dataSources,
      cacheStatus,
    },
  });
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
  url.searchParams.set(
    "hourly",
    [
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
    ].join(","),
  );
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
        : env.FORECAST_BUCKET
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

    const stringTimes = rawTimes.map((t) => String(t));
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
    const hoursWithData = times
      .slice(0, 24)
      .filter((_, i) =>
        parsedModels.some(
          (m) => Number.isFinite(m.tempC[i]) && Number.isFinite(m.precipMm[i]),
        ),
      );
    if (hoursWithData.length < MIN_FIRST_DAY_HOURS_WITH_DATA) {
      throw new ForecastUnavailableError(resort.slug, "no_model_data");
    }

    // Renormalize weights across models that actually returned valid data
    const weightTotal = parsedModels.reduce(
      (sum, m) => sum + m.spec.baseWeight,
      0,
    );
    const normalizedModels = parsedModels.map((m) => ({
      ...m,
      spec: {
        ...m.spec,
        baseWeight: m.spec.baseWeight / weightTotal,
      },
    }));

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
      models: normalizedModels,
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
  return CompareResortItemSchema.parse({
    slug: resort.slug,
    name: resort.name,
    region: resort.region,
    country: resort.country,
    midElevationM: resort.bands.mid.elevationM,
    snow24h: mid.snow24h,
    snow48h: mid.snow48h,
    snow7d: mid.snow7d,
    avgSlr24h: mid.avgSlr24h,
    snowQuality: mid.snowQuality,
    powderScore: mid.powderScore,
    confidencePct: forecast.briefing.modelAgreementPct,
    currentTempC: mid.currentTempC,
    windHoldRisk: forecast.briefing.windHoldRisk,
    generatedAt: forecast.provenance.generatedAt,
    ...(forecast.provenance.cacheStatus === "stale" ? { stale: true } : {}),
  });
}
