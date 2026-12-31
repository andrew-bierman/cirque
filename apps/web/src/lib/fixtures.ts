import {
  type AccuracyScorecard,
  type AlertsResponse,
  type BandForecast,
  type CompareResortItem,
  type DailySummary,
  type DashboardResponse,
  type ElevationBandKey,
  type ForecastResponse,
  type HourlyPoint,
  type ModelBreakdown,
  type ObservationsResponse,
  RESORTS_CATALOG,
  type Resort,
  type SearchLocationResult,
  type SnowQuality,
  type WeatherAlert,
  getResortBySlug,
} from "@cirque/contracts";

const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

interface StormProfile {
  snow24hMidCm: number;
  snow48hMidCm: number;
  snow7dMidCm: number;
  tempMidC: number;
  windMidKph: number;
  slr: number;
  quality: SnowQuality;
  powderScore: number;
  headline: string;
  bestWindow: string;
  snowQualityNote: string;
  windHoldRisk: "low" | "moderate" | "high";
  agreementPct: number;
}

const RESORT_PROFILES: Record<string, StormProfile> = {
  alta: {
    snow24hMidCm: 36,
    snow48hMidCm: 58,
    snow7dMidCm: 84,
    tempMidC: -9,
    windMidKph: 26,
    slr: 17,
    quality: "blower",
    powderScore: 9.4,
    headline: "Cold NW flow delivering 14 in of light-density Wasatch blower overnight.",
    bestWindow: "Tonight 11 PM – Thu 10 AM (peak 2.2 cm/hr)",
    snowQualityNote:
      "17:1 crystal ratio from -12°C dendritic growth zone; low wind compaction below ridges.",
    windHoldRisk: "low",
    agreementPct: 89,
  },
  snowbird: {
    snow24hMidCm: 34,
    snow48hMidCm: 55,
    snow7dMidCm: 80,
    tempMidC: -8.5,
    windMidKph: 31,
    slr: 16,
    quality: "blower",
    powderScore: 9.2,
    headline:
      "Little Cottonwood orographic surge stacking deep dry powder through tomorrow morning.",
    bestWindow: "Tonight 10 PM – Thu 9 AM",
    snowQualityNote: "High SLR 16:1 at Mid-Gad; brisk ridgetop gusts near Hidden Peak.",
    windHoldRisk: "moderate",
    agreementPct: 87,
  },
  brighton: {
    snow24hMidCm: 29,
    snow48hMidCm: 48,
    snow7dMidCm: 71,
    tempMidC: -8,
    windMidKph: 22,
    slr: 16,
    quality: "dry_powder",
    powderScore: 8.7,
    headline: "Steady Big Cottonwood snowfall with sheltered trees holding soft 16:1 powder.",
    bestWindow: "Midnight – Thu 11 AM",
    snowQualityNote: "Well-sheltered Crest and Snake Creek glades stay protected from NW gusts.",
    windHoldRisk: "low",
    agreementPct: 86,
  },
  solitude: {
    snow24hMidCm: 27,
    snow48hMidCm: 45,
    snow7dMidCm: 66,
    tempMidC: -7.5,
    windMidKph: 24,
    slr: 15,
    quality: "dry_powder",
    powderScore: 8.4,
    headline: "Consistent overnight refill across Honeycomb Canyon with crisp morning turns.",
    bestWindow: "Thu 1 AM – Thu 10 AM",
    snowQualityNote: "Dry 15:1 snowpack surface with minimal sluffing on mid-angle terrain.",
    windHoldRisk: "low",
    agreementPct: 85,
  },
  "park-city": {
    snow24hMidCm: 19,
    snow48hMidCm: 33,
    snow7dMidCm: 49,
    tempMidC: -6,
    windMidKph: 21,
    slr: 14,
    quality: "dry_powder",
    powderScore: 7.4,
    headline: "Wasatch Back picks up a clean 7–8 in refresh with calm ridge winds.",
    bestWindow: "Thu 2 AM – Thu 9 AM",
    snowQualityNote: "Light 14:1 snowfall on Jupiter Peak and Ninety-Nine 90.",
    windHoldRisk: "low",
    agreementPct: 84,
  },
  "deer-valley": {
    snow24hMidCm: 17,
    snow48hMidCm: 30,
    snow7dMidCm: 44,
    tempMidC: -5.5,
    windMidKph: 19,
    slr: 14,
    quality: "dry_powder",
    powderScore: 7.1,
    headline: "Smooth overnight refresh favoring Daly Chutes and Empire Bowls.",
    bestWindow: "Thu 2 AM – Thu 9 AM",
    snowQualityNote: "Dry groomed-plus-powder conditions with low wind disruption.",
    windHoldRisk: "low",
    agreementPct: 84,
  },
  snowbasin: {
    snow24hMidCm: 23,
    snow48hMidCm: 39,
    snow7dMidCm: 56,
    tempMidC: -6.5,
    windMidKph: 29,
    slr: 14,
    quality: "dry_powder",
    powderScore: 7.8,
    headline:
      "Northern Wasatch trough brings steady accumulation and crisp visibility clearing late morning.",
    bestWindow: "Thu 12 AM – Thu 8 AM",
    snowQualityNote: "14:1 snow density; moderate gusts along Allen Peak tram ridge.",
    windHoldRisk: "moderate",
    agreementPct: 81,
  },
  "powder-mountain": {
    snow24hMidCm: 25,
    snow48hMidCm: 41,
    snow7dMidCm: 60,
    tempMidC: -7,
    windMidKph: 23,
    slr: 15,
    quality: "dry_powder",
    powderScore: 8.1,
    headline: "Broad cold-air storm deposits fresh 15:1 powder across Powder Country.",
    bestWindow: "Tonight 11 PM – Thu 9 AM",
    snowQualityNote: "Even distribution across Lightning Ridge and James Peak.",
    windHoldRisk: "low",
    agreementPct: 83,
  },
  "jackson-hole": {
    snow24hMidCm: 26,
    snow48hMidCm: 44,
    snow7dMidCm: 68,
    tempMidC: -10,
    windMidKph: 34,
    slr: 16,
    quality: "dry_powder",
    powderScore: 8.5,
    headline: "Cold Teton westerly surge brings 10 in mid-mountain with brisk tramway winds.",
    bestWindow: "Tonight 9 PM – Thu 7 AM",
    snowQualityNote: "Cold 16:1 snowpack; watch for wind-loading on east-facing bowls.",
    windHoldRisk: "moderate",
    agreementPct: 82,
  },
  "whistler-blackcomb": {
    snow24hMidCm: 31,
    snow48hMidCm: 54,
    snow7dMidCm: 92,
    tempMidC: -4,
    windMidKph: 38,
    slr: 11,
    quality: "packed_powder",
    powderScore: 7.9,
    headline: "Pacific frontal band slams alpine bowls while snow line hovers near 1,100 m.",
    bestWindow: "Thu 3 AM – Thu 2 PM",
    snowQualityNote: "Supportive 11:1 alpine snow above Roundhouse; denser near Village Base.",
    windHoldRisk: "high",
    agreementPct: 79,
  },
  revelstoke: {
    snow24hMidCm: 24,
    snow48hMidCm: 42,
    snow7dMidCm: 74,
    tempMidC: -7,
    windMidKph: 20,
    slr: 14,
    quality: "dry_powder",
    powderScore: 8.3,
    headline: "Columbia Mountain cold front refreshes North Bowl with calm valley winds.",
    bestWindow: "Thu 1 AM – Thu 11 AM",
    snowQualityNote: "Consistent 14:1 interior powder above 1,300 m.",
    windHoldRisk: "low",
    agreementPct: 85,
  },
  chamonix: {
    snow24hMidCm: 28,
    snow48hMidCm: 46,
    snow7dMidCm: 64,
    tempMidC: -6,
    windMidKph: 33,
    slr: 13,
    quality: "dry_powder",
    powderScore: 8.2,
    headline: "Mont-Blanc NW return flow drops 11 in at mid-station with clearing afternoon sun.",
    bestWindow: "Thu 4 AM – Thu 12 PM",
    snowQualityNote: "13:1 alpine powder above 1,800 m; exposed high ridges gusty.",
    windHoldRisk: "moderate",
    agreementPct: 80,
  },
  "st-anton": {
    snow24hMidCm: 21,
    snow48hMidCm: 36,
    snow7dMidCm: 52,
    tempMidC: -5,
    windMidKph: 25,
    slr: 12,
    quality: "packed_powder",
    powderScore: 7.5,
    headline: "Arlberg Nordstau delivers steady snowfall across Valluga and Rendl.",
    bestWindow: "Thu 5 AM – Thu 1 PM",
    snowQualityNote: "Cohesive 12:1 alpine snow with good storm coverage.",
    windHoldRisk: "low",
    agreementPct: 82,
  },
  niseko: {
    snow24hMidCm: 38,
    snow48hMidCm: 68,
    snow7dMidCm: 112,
    tempMidC: -8,
    windMidKph: 28,
    slr: 18,
    quality: "blower",
    powderScore: 9.6,
    headline: "Classic Sea of Japan cold-air outbreak locking in 15 in of ultra-dry Japow.",
    bestWindow: "All night through Thu 12 PM",
    snowQualityNote: "18:1 featherweight powder top-to-bottom under persistent Siberian NW flow.",
    windHoldRisk: "moderate",
    agreementPct: 91,
  },
};

function getProfile(slug: string): StormProfile {
  return (
    RESORT_PROFILES[slug] ?? {
      snow24hMidCm: 20,
      snow48hMidCm: 35,
      snow7dMidCm: 54,
      tempMidC: -6,
      windMidKph: 24,
      slr: 14,
      quality: "dry_powder",
      powderScore: 7.8,
      headline: "Cold frontal passage bringing fresh mountain snowfall.",
      bestWindow: "Overnight – Morning",
      snowQualityNote: "Consistent 14:1 dry snow across upper elevations.",
      windHoldRisk: "low",
      agreementPct: 82,
    }
  );
}

function buildHourly(
  resort: Resort,
  bandKey: ElevationBandKey,
  profile: StormProfile,
): HourlyPoint[] {
  const bandMult = bandKey === "base" ? 0.74 : bandKey === "mid" ? 1 : 1.24;
  const tempOffset = bandKey === "base" ? 2.6 : bandKey === "mid" ? 0 : -2.8;
  const windMult = bandKey === "base" ? 0.72 : bandKey === "mid" ? 1 : 1.32;
  const baseMidM = resort.bands.mid.elevationM;
  const snowLineBase = Math.max(200, baseMidM - 650);

  const initial48Curve = [
    0.2, 0.5, 0.9, 1.4, 2.0, 2.5, 2.8, 2.4, 2.1, 1.8, 1.5, 1.1, 0.8, 0.6, 0.4, 0.3, 0.2, 0.1, 0.1,
    0.2, 0.4, 0.6, 0.5, 0.3, 0.2, 0.4, 0.8, 1.2, 1.5, 1.3, 1.0, 0.7, 0.5, 0.3, 0.2, 0.1, 0.0, 0.0,
    0.1, 0.2, 0.3, 0.4, 0.3, 0.2, 0.1, 0.0, 0.0, 0.0,
  ];
  const dayStormWeights = [0.18, 0.06, 0.28, 0.34, 0.22];
  const extended120Curve = Array.from({ length: 120 }, (_, offset) => {
    const dayIdx = Math.floor(offset / 24);
    const hourOfDay = offset % 24;
    const baseWeight = dayStormWeights[dayIdx] ?? 0.1;
    const pulse = Math.max(0, Math.sin(((hourOfDay - 2) / 24) * Math.PI * 2) * 0.7 + 0.5);
    return Number((baseWeight * pulse * 2.2).toFixed(2));
  });
  const curve = [...initial48Curve, ...extended120Curve];
  const raw24Sum = initial48Curve.slice(0, 24).reduce((acc, v) => acc + v, 0);
  const scale = (profile.snow24hMidCm * bandMult) / raw24Sum;

  const anchor = Date.UTC(2026, 11, 10, 0, 0, 0);
  return curve.map((weight, idx) => {
    const dt = new Date(anchor + idx * 3600 * 1000);
    const snowCm = Number((weight * scale).toFixed(2));
    const p10 = Number((snowCm * 0.68).toFixed(2));
    const p90 = Number((snowCm * 1.38).toFixed(2));
    const diurnal = Math.sin(((idx - 8) / 24) * Math.PI * 2) * 1.8;
    const tempC = Number((profile.tempMidC + tempOffset + diurnal).toFixed(1));
    const windKph = Math.round(profile.windMidKph * windMult * (0.85 + (idx % 5) * 0.06));
    const windGustKph = Math.round(windKph * 1.42);
    const slr = Math.max(
      8,
      Math.round(profile.slr + (bandKey === "summit" ? 1 : bandKey === "base" ? -1.5 : 0)),
    );
    const precipMm = Number(((snowCm * 10) / slr).toFixed(2));
    const snowLineM = Math.round(snowLineBase + diurnal * 65);
    return {
      time: dt.toISOString(),
      tempC,
      apparentTempC: Number((tempC - Math.min(8, windKph * 0.16)).toFixed(1)),
      precipMm,
      snowfallCm: snowCm,
      snowP10Cm: p10,
      snowP90Cm: p90,
      slr,
      windKph,
      windGustKph,
      windDirDeg: 315,
      freezingLevelM: snowLineM + 260,
      snowLineM,
      precipProbPct: snowCm > 0.6 ? 90 : snowCm > 0.15 ? 65 : 25,
      cloudCoverPct: snowCm > 0.2 ? 92 : 45,
      visibilityM: snowCm > 1.2 ? 800 : snowCm > 0.3 ? 2400 : 12000,
      snowQuality: snowCm <= 0.05 ? "dry" : profile.quality,
    };
  });
}

function buildDaily(
  resort: Resort,
  bandKey: ElevationBandKey,
  profile: StormProfile,
): DailySummary[] {
  const bandMult = bandKey === "base" ? 0.74 : bandKey === "mid" ? 1 : 1.24;
  const tempOffset = bandKey === "base" ? 2.6 : bandKey === "mid" ? 0 : -2.8;
  const baseMidM = resort.bands.mid.elevationM;
  const snowLineBase = Math.max(200, baseMidM - 650);

  const dayNames = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const weights = [0.43, 0.26, 0.06, 0.02, 0.08, 0.09, 0.06, 0.0, 0.03, 0.04];
  const total7d = profile.snow7dMidCm * bandMult;

  const anchor = Date.UTC(2026, 11, 10);
  return weights.map((w, idx) => {
    const dt = new Date(anchor + idx * 86400 * 1000);
    const p50 = Math.round(total7d * w);
    const p10 = Math.round(p50 * 0.65);
    const p90 = Math.round(p50 * 1.42);
    const overnight = Math.round(p50 * 0.62);
    const daytime = Math.max(0, p50 - overnight);
    const slr = Math.max(8, profile.slr + (idx % 3 === 0 ? 1 : -1));
    const quality: SnowQuality =
      p50 <= 1 ? "dry" : idx === 0 ? profile.quality : p50 >= 12 ? "dry_powder" : "packed_powder";
    const confidencePct = Math.max(48, Math.round(92 - idx * 4.5));
    const powderScore = Number(
      Math.min(
        10,
        Math.max(1.5, (p50 / Math.max(1, profile.snow24hMidCm)) * profile.powderScore),
      ).toFixed(1),
    );
    return {
      date: dt.toISOString().slice(0, 10),
      dayName: idx === 0 ? "Today" : dayNames[idx],
      snow: { p10Cm: p10, p50Cm: p50, p90Cm: p90 },
      overnightSnowCm: overnight,
      daytimeSnowCm: daytime,
      precipMm: Number(((p50 * 10) / slr).toFixed(1)),
      tempMinC: Math.round(profile.tempMidC + tempOffset - 4),
      tempMaxC: Math.round(profile.tempMidC + tempOffset + 2),
      windMaxKph: Math.round(profile.windMidKph * (bandKey === "summit" ? 1.3 : 1)),
      gustMaxKph: Math.round(profile.windMidKph * (bandKey === "summit" ? 1.75 : 1.4)),
      avgSlr: slr,
      snowLineMinM: Math.max(0, snowLineBase - 120),
      snowLineMaxM: snowLineBase + 160,
      snowQuality: quality,
      confidencePct,
      powderScore: p50 === 0 ? 2.0 : powderScore,
      summary:
        p50 >= 18
          ? "Deep storm refill with high-ratio snow and cold ridge temps."
          : p50 >= 6
            ? "Light snow showers refreshing upper-mountain surfaces."
            : p50 > 0
              ? "Scattered flurries with partly sunny afternoon breaks."
              : "Crisp high-pressure alpine sunshine and calm winds.",
    };
  });
}

function buildBandForecast(
  resort: Resort,
  bandKey: ElevationBandKey,
  profile: StormProfile,
): BandForecast {
  const band = resort.bands[bandKey];
  const mult = bandKey === "base" ? 0.74 : bandKey === "mid" ? 1 : 1.24;
  const tempOffset = bandKey === "base" ? 2.6 : bandKey === "mid" ? 0 : -2.8;
  const s24 = Math.round(profile.snow24hMidCm * mult);
  const s48 = Math.round(profile.snow48hMidCm * mult);
  const s7d = Math.round(profile.snow7dMidCm * mult);

  return {
    band: bandKey,
    elevationM: band.elevationM,
    elevationFt: band.elevationFt,
    snowOvernightCm: Math.round(s24 * 0.64),
    snow24h: { p10Cm: Math.round(s24 * 0.68), p50Cm: s24, p90Cm: Math.round(s24 * 1.38) },
    snow48h: { p10Cm: Math.round(s48 * 0.64), p50Cm: s48, p90Cm: Math.round(s48 * 1.4) },
    snow7d: { p10Cm: Math.round(s7d * 0.58), p50Cm: s7d, p90Cm: Math.round(s7d * 1.45) },
    currentTempC: Number((profile.tempMidC + tempOffset).toFixed(1)),
    currentWindKph: Math.round(
      profile.windMidKph * (bandKey === "summit" ? 1.32 : bandKey === "base" ? 0.72 : 1),
    ),
    avgSlr24h: Math.max(8, profile.slr + (bandKey === "summit" ? 1 : bandKey === "base" ? -1 : 0)),
    snowQuality: profile.quality,
    powderScore: Number(
      Math.min(
        10,
        Math.max(
          1,
          profile.powderScore + (bandKey === "summit" ? 0.3 : bandKey === "base" ? -0.5 : 0),
        ),
      ).toFixed(1),
    ),
    powderScoreBreakdown: {
      summary:
        "Next 24 hours: held back by only moderate snow expected and dense, heavy snow. Forecasts disagree, and much more snow is possible.",
      factors: [],
    },
    hourly: buildHourly(resort, bandKey, profile),
    daily: buildDaily(resort, bandKey, profile),
  };
}

function buildModels(profile: StormProfile): ModelBreakdown[] {
  const init = "2026-12-10T00:00:00Z";
  return [
    {
      modelId: "cirque_ml_v1",
      displayName: "Cirque Consensus ML",
      provider: "Cirque Ensemble",
      resolutionKm: 2.5,
      weight: 1.0,
      snow24hCm: profile.snow24hMidCm,
      snow48hCm: profile.snow48hMidCm,
      snow7dCm: profile.snow7dMidCm,
      initializedAt: init,
    },
    {
      modelId: "ecmwf_ifs",
      displayName: "ECMWF IFS",
      provider: "ECMWF Open Data",
      resolutionKm: 9,
      weight: 0.34,
      snow24hCm: Math.round(profile.snow24hMidCm * 0.94),
      snow48hCm: Math.round(profile.snow48hMidCm * 0.96),
      snow7dCm: Math.round(profile.snow7dMidCm * 0.98),
      initializedAt: init,
    },
    {
      modelId: "noaa_hrrr",
      displayName: "NOAA HRRR",
      provider: "NOAA AWS",
      resolutionKm: 3,
      weight: 0.28,
      snow24hCm: Math.round(profile.snow24hMidCm * 1.08),
      snow48hCm: Math.round(profile.snow48hMidCm * 1.04),
      snow7dCm: Math.round(profile.snow48hMidCm * 1.04),
      initializedAt: init,
    },
    {
      modelId: "noaa_nbm",
      displayName: "NOAA NBM",
      provider: "NWS Blend",
      resolutionKm: 2.5,
      weight: 0.22,
      snow24hCm: Math.round(profile.snow24hMidCm * 0.97),
      snow48hCm: Math.round(profile.snow48hMidCm * 0.95),
      snow7dCm: Math.round(profile.snow7dMidCm * 0.92),
      initializedAt: init,
    },
    {
      modelId: "noaa_gfs",
      displayName: "NOAA GFS",
      provider: "NOAA NCEP",
      resolutionKm: 13,
      weight: 0.16,
      snow24hCm: Math.round(profile.snow24hMidCm * 0.81),
      snow48hCm: Math.round(profile.snow48hMidCm * 0.85),
      snow7dCm: Math.round(profile.snow7dMidCm * 0.89),
      initializedAt: init,
    },
  ];
}

export function getFixtureForecast(slug: string): ForecastResponse {
  const resort = getResortBySlug(slug) ?? RESORTS_CATALOG[0];
  const profile = getProfile(resort.slug);

  return {
    resortSlug: resort.slug,
    resortName: resort.name,
    region: resort.region,
    timezone: resort.timezone,
    briefing: {
      headline: profile.headline,
      powderDayAlert: profile.powderScore >= 8.0,
      bestWindow: profile.bestWindow,
      snowQualityNote: profile.snowQualityNote,
      windHoldRisk: profile.windHoldRisk,
      modelAgreementPct: profile.agreementPct,
    },
    bands: {
      base: buildBandForecast(resort, "base", profile),
      mid: buildBandForecast(resort, "mid", profile),
      summit: buildBandForecast(resort, "summit", profile),
    },
    models: buildModels(profile),
    provenance: {
      generatedAt: hoursFromNow(-0.5),
      engineVersion: "cirque-engine/0.1.0",
      mlModelVersion: "slr-lgbm-v1.2 + bias-rf-v1.1",
      modelsUsed: ["ecmwf_ifs", "noaa_hrrr", "noaa_nbm", "noaa_gfs"],
      dataSources: ["Open-Meteo", "USDA NRCS SNOTEL", "NWS Weather.gov"],
      cacheStatus: "hit",
    },
  };
}

export function getFixtureObservations(slug: string): ObservationsResponse {
  const resort = getResortBySlug(slug) ?? RESORTS_CATALOG[0];
  const profile = getProfile(resort.slug);

  const stations = resort.stations.map((st, idx) => ({
    stationId: st.stationId,
    stationName: st.name,
    network: st.network,
    elevationM: st.elevationM,
    observedAt: hoursFromNow(-1),
    snowDepthCm: Math.round(168 + idx * 24 + profile.snow7dMidCm * 0.4),
    sweMm: Math.round(395 + idx * 55),
    snow24hCm: Math.round(profile.snow24hMidCm * (0.45 + idx * 0.12)),
    snow72hCm: Math.round(profile.snow48hMidCm * 0.92),
    tempC: Number((profile.tempMidC + (idx === 0 ? 1.2 : -0.4)).toFixed(1)),
    densityPct: Math.round(100 / Math.max(6, profile.slr)),
  }));

  return {
    resortSlug: resort.slug,
    resortName: resort.name,
    stations,
    updatedAt: hoursFromNow(-1),
  };
}

export function getFixtureCompare(): CompareResortItem[] {
  return RESORTS_CATALOG.map((resort) => {
    const profile = getProfile(resort.slug);
    return {
      slug: resort.slug,
      name: resort.name,
      region: resort.region,
      country: resort.country,
      midElevationM: resort.bands.mid.elevationM,
      snow24h: {
        p10Cm: Math.round(profile.snow24hMidCm * 0.68),
        p50Cm: profile.snow24hMidCm,
        p90Cm: Math.round(profile.snow24hMidCm * 1.38),
      },
      snow48h: {
        p10Cm: Math.round(profile.snow48hMidCm * 0.64),
        p50Cm: profile.snow48hMidCm,
        p90Cm: Math.round(profile.snow48hMidCm * 1.4),
      },
      snow7d: {
        p10Cm: Math.round(profile.snow7dMidCm * 0.58),
        p50Cm: profile.snow7dMidCm,
        p90Cm: Math.round(profile.snow7dMidCm * 1.45),
      },
      avgSlr24h: profile.slr,
      snowQuality: profile.quality,
      powderScore: profile.powderScore,
      confidencePct: profile.agreementPct,
      currentTempC: profile.tempMidC,
      windHoldRisk: profile.windHoldRisk,
      generatedAt: hoursFromNow(-0.5),
    };
  });
}

export function getFixtureDashboard(): DashboardResponse {
  const items = getFixtureCompare();
  const leaders = [...items].sort((a, b) => {
    const snowDiff = b.snow7d.p50Cm - a.snow7d.p50Cm;
    if (snowDiff !== 0) return snowDiff;
    const scoreDiff = b.powderScore - a.powderScore;
    if (scoreDiff !== 0) return scoreDiff;
    return a.name.localeCompare(b.name);
  });
  const topResort = leaders[0];
  const activeStormCount = items.filter((item) => item.snow7d.p50Cm >= 15).length;
  const maxSnow7dCm = topResort ? Math.round(topResort.snow7d.p50Cm * 10) / 10 : 0;
  const summaryHeadline = topResort
    ? activeStormCount === 0
      ? `Quiet pattern across ${items.length} tracked resorts; max 7d forecast ${maxSnow7dCm} cm at ${topResort.name}.`
      : `${activeStormCount === 1 ? "1 active storm" : `${activeStormCount} active storms`} (>=15 cm 7d) across ${items.length} tracked resorts; ${topResort.name} leads with ${maxSnow7dCm} cm.`
    : "No resorts tracked.";

  return {
    generatedAt: hoursFromNow(-1),
    engineVersion: "0.8.4-fixture",
    mlModelVersion: "cirque-slr-v1",
    leaders,
    totalResortsTracked: items.length,
    activeStormCount,
    maxSnow7dCm,
    topResortSlug: topResort?.slug ?? null,
    summaryHeadline,
  };
}

export function getFixtureAccuracy(): AccuracyScorecard {
  return {
    benchmarkName: "Cirque Wasatch Historical Verification",
    powderBenchCompatible: true,
    evaluationPeriod: "2021–2025 Winters (Strict Chronological Holdout)",
    referenceStation: "Atwater (LCC) 1308:UT:SNTL & Snowbird 766:UT:SNTL",
    region: "Utah Wasatch",
    updatedAt: hoursFromNow(-1),
    models: [
      {
        modelId: "cirque_ml_v1",
        displayName: "Cirque Consensus ML",
        category: "cirque_ml",
        maeCm: 3.1,
        rmseCm: 4.6,
        biasCm: 0.2,
        slrMae: 2.1,
        brierScore15cm: 0.084,
        skillScoreVsRaw: 0.42,
        sampleCount: 1420,
      },
      {
        modelId: "noaa_nbm",
        displayName: "NOAA NBM",
        category: "nws_blend",
        maeCm: 4.1,
        rmseCm: 6.0,
        biasCm: -1.1,
        slrMae: 3.2,
        brierScore15cm: 0.118,
        skillScoreVsRaw: 0.23,
        sampleCount: 1420,
      },
      {
        modelId: "noaa_hrrr",
        displayName: "NOAA HRRR (3 km)",
        category: "nwp_regional",
        maeCm: 4.4,
        rmseCm: 6.5,
        biasCm: 1.4,
        slrMae: 3.6,
        brierScore15cm: 0.129,
        skillScoreVsRaw: 0.18,
        sampleCount: 1420,
      },
      {
        modelId: "ecmwf_ifs",
        displayName: "ECMWF IFS (9 km)",
        category: "nwp_global",
        maeCm: 4.8,
        rmseCm: 6.9,
        biasCm: -1.6,
        slrMae: 3.9,
        brierScore15cm: 0.141,
        skillScoreVsRaw: 0.1,
        sampleCount: 1420,
      },
      {
        modelId: "noaa_gfs",
        displayName: "NOAA GFS (13 km)",
        category: "nwp_global",
        maeCm: 5.4,
        rmseCm: 7.8,
        biasCm: -2.9,
        slrMae: 4.7,
        brierScore15cm: 0.168,
        skillScoreVsRaw: 0.0,
        sampleCount: 1420,
      },
    ],
    horizons: [
      { horizonHours: 24, cirqueMaeCm: 2.4, rawNwpMaeCm: 4.2, nwsMaeCm: 3.3, improvementPct: 42.9 },
      { horizonHours: 48, cirqueMaeCm: 3.1, rawNwpMaeCm: 5.4, nwsMaeCm: 4.1, improvementPct: 42.6 },
      { horizonHours: 72, cirqueMaeCm: 3.9, rawNwpMaeCm: 6.5, nwsMaeCm: 5.0, improvementPct: 40.0 },
      {
        horizonHours: 120,
        cirqueMaeCm: 5.2,
        rawNwpMaeCm: 8.1,
        nwsMaeCm: 6.4,
        improvementPct: 35.8,
      },
      {
        horizonHours: 168,
        cirqueMaeCm: 6.6,
        rawNwpMaeCm: 9.8,
        nwsMaeCm: 7.9,
        improvementPct: 32.7,
      },
    ],
    notes: [
      "Trained on chronological winter seasons with zero temporal leakage into 2024–2025 verification.",
      "LightGBM SLR corrector reduces fixed 10:1 over/under-forecast bias during cold Little Cottonwood lake-enhanced events.",
      "Brier Score evaluated on >= 15 cm (6 in) 24-hour powder day threshold against USDA SNOTEL SWE + depth sensors.",
    ],
  };
}

const GLOBAL_PEAK_FIXTURES: SearchLocationResult[] = [
  {
    name: "Zermatt — Matterhorn Glacier Paradise",
    region: "Valais",
    country: "CH",
    latitude: 45.9383,
    longitude: 7.7294,
    elevationM: 2950,
    timezone: "Europe/Zurich",
    isCurated: false,
  },
  {
    name: "Verbier — Mont Fort",
    region: "Valais",
    country: "CH",
    latitude: 46.0961,
    longitude: 7.2286,
    elevationM: 2450,
    timezone: "Europe/Zurich",
    isCurated: false,
  },
  {
    name: "Val d'Isère — Solaise",
    region: "Savoie",
    country: "FR",
    latitude: 45.448,
    longitude: 6.98,
    elevationM: 2550,
    timezone: "Europe/Paris",
    isCurated: false,
  },
  {
    name: "Telluride",
    region: "San Juan Mountains, CO",
    country: "US",
    latitude: 37.9375,
    longitude: -107.8123,
    elevationM: 3210,
    timezone: "America/Denver",
    isCurated: false,
  },
  {
    name: "Aspen Snowmass",
    region: "Elk Mountains, CO",
    country: "US",
    latitude: 39.2084,
    longitude: -106.949,
    elevationM: 3120,
    timezone: "America/Denver",
    isCurated: false,
  },
  {
    name: "Mammoth Mountain",
    region: "Eastern Sierra, CA",
    country: "US",
    latitude: 37.6308,
    longitude: -119.0326,
    elevationM: 2920,
    timezone: "America/Los_Angeles",
    isCurated: false,
  },
  {
    name: "Big Sky — Lone Peak",
    region: "Madison Range, MT",
    country: "US",
    latitude: 45.2846,
    longitude: -111.4012,
    elevationM: 2790,
    timezone: "America/Denver",
    isCurated: false,
  },
  {
    name: "Hakuba Valley — Happo-One",
    region: "Nagano",
    country: "JP",
    latitude: 36.7024,
    longitude: 137.8323,
    elevationM: 1650,
    timezone: "Asia/Tokyo",
    isCurated: false,
  },
  {
    name: "Banff Sunshine Village",
    region: "Canadian Rockies, AB",
    country: "CA",
    latitude: 51.0797,
    longitude: -115.7769,
    elevationM: 2210,
    timezone: "America/Edmonton",
    isCurated: false,
  },
  {
    name: "Mt. Bachelor",
    region: "Cascades, OR",
    country: "US",
    latitude: 43.9792,
    longitude: -121.6886,
    elevationM: 2350,
    timezone: "America/Los_Angeles",
    isCurated: false,
  },
];

export function getFixtureSearchLocations(query: string): SearchLocationResult[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return [];
  }

  const curated: SearchLocationResult[] = RESORTS_CATALOG.map((r) => ({
    slug: r.slug,
    name: r.name,
    region: r.region,
    country: r.country,
    latitude: r.latitude,
    longitude: r.longitude,
    elevationM: r.bands.mid.elevationM,
    timezone: r.timezone,
    isCurated: true,
  }));

  return [...curated, ...GLOBAL_PEAK_FIXTURES].filter((loc) =>
    `${loc.name} ${loc.region} ${loc.country} ${loc.slug ?? ""}`.toLowerCase().includes(q),
  );
}

function slugifyName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "point"
  );
}

export function pointLocationToResort(loc: SearchLocationResult): Resort {
  const midM = Math.max(400, Math.round(loc.elevationM));
  const baseM = Math.max(100, midM - 420);
  const summitM = midM + 460;
  const toFt = (m: number) => Math.round(m * 3.28084);

  return {
    slug: loc.slug ?? slugifyName(loc.name),
    name: loc.name,
    region: loc.region,
    country: loc.country,
    timezone: loc.timezone,
    latitude: loc.latitude,
    longitude: loc.longitude,
    primaryAspect: "Alpine",
    featured: false,
    bands: {
      base: {
        key: "base",
        label: "Lower Slope",
        elevationM: baseM,
        elevationFt: toFt(baseM),
      },
      mid: {
        key: "mid",
        label: "Mid-Mountain",
        elevationM: midM,
        elevationFt: toFt(midM),
      },
      summit: {
        key: "summit",
        label: "Upper Peak",
        elevationM: summitM,
        elevationFt: toFt(summitM),
      },
    },
    stations: [],
  };
}

export function getFixturePointForecast(loc: SearchLocationResult): ForecastResponse {
  if (loc.isCurated && loc.slug) {
    return getFixtureForecast(loc.slug);
  }
  const syntheticResort = pointLocationToResort(loc);
  const profile = getProfile(syntheticResort.slug);

  return {
    resortSlug: syntheticResort.slug,
    resortName: loc.name,
    region: `${loc.region}${loc.country ? `, ${loc.country}` : ""}`,
    timezone: loc.timezone,
    briefing: {
      headline: `On-demand point forecast for ${loc.name}: ${profile.headline}`,
      powderDayAlert: profile.powderScore >= 8.0,
      bestWindow: profile.bestWindow,
      snowQualityNote: profile.snowQualityNote,
      windHoldRisk: profile.windHoldRisk,
      modelAgreementPct: profile.agreementPct,
    },
    bands: {
      base: buildBandForecast(syntheticResort, "base", profile),
      mid: buildBandForecast(syntheticResort, "mid", profile),
      summit: buildBandForecast(syntheticResort, "summit", profile),
    },
    models: buildModels(profile),
    provenance: {
      generatedAt: hoursFromNow(-0.5),
      engineVersion: "cirque-engine/0.1.0",
      mlModelVersion: "slr-lgbm-v1.2 + bias-rf-v1.1",
      modelsUsed: ["ecmwf_ifs", "noaa_gfs"],
      dataSources: ["Open-Meteo Point Grid"],
      cacheStatus: "hit",
    },
  };
}

const FIXTURE_ALERTS_BY_SLUG: Record<string, WeatherAlert[]> = {
  alta: [
    {
      id: "nws-slc-winter-storm-1",
      event: "Winter Storm Warning",
      severity: "severe",
      headline:
        "Winter Storm Warning in effect for Wasatch Mountains above 7,500 ft until Thu 11:00 AM MST",
      description:
        "Heavy orographic snow expected in Little Cottonwood Canyon. Total snow accumulations of 12 to 20 inches, with locally higher amounts up to 24 inches at upper elevations. Wind gusts up to 45 mph over exposed ridgelines may create blowing snow and reduced visibility.",
      startsAt: hoursFromNow(-1),
      expiresAt: hoursFromNow(30),
      source: "NOAA NWS Salt Lake City",
    },
  ],
  snowbird: [
    {
      id: "nws-slc-winter-storm-1",
      event: "Winter Storm Warning",
      severity: "severe",
      headline:
        "Winter Storm Warning in effect for Wasatch Mountains above 7,500 ft until Thu 11:00 AM MST",
      description:
        "Heavy snow and blowing snow across Little Cottonwood Canyon. Expect rapid accumulation overnight with peak snowfall rates near 2 inches per hour and gusty southwest-to-northwest ridge winds.",
      startsAt: hoursFromNow(-1),
      expiresAt: hoursFromNow(30),
      source: "NOAA NWS Salt Lake City",
    },
  ],
  "jackson-hole": [
    {
      id: "nws-riw-wind-advisory-1",
      event: "High Wind Advisory",
      severity: "moderate",
      headline: "High Wind Advisory for Teton Range ridgetops through Thu morning",
      description:
        "Southwest winds 25 to 35 mph with gusts up to 55 mph across Rendezvous Mountain and upper bowls. Expect wind-drifted snow on leeward east-facing aspects.",
      startsAt: hoursFromNow(-1),
      expiresAt: hoursFromNow(30),
      source: "NOAA NWS Riverton",
    },
  ],
};

export function getFixtureAlerts(slug: string): AlertsResponse {
  const resort = getResortBySlug(slug) ?? RESORTS_CATALOG[0];
  return {
    resortSlug: resort.slug,
    resortName: resort.name,
    alerts: FIXTURE_ALERTS_BY_SLUG[slug] ?? [],
    updatedAt: hoursFromNow(-0.1),
    status: "current",
  };
}
