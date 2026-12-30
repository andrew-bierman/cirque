import type { ForecastResponse, Resort } from "@cirque/contracts";
import type { CirqueUiElement, CirqueUiSpec } from "../types";

const ELEVATION_BANDS_HEADERS = [
  "Band",
  "Elevation (m)",
  "24h Snow",
  "48h Snow",
  "7d Snow",
  "Snow Quality",
] as const;
const DAILY_OUTLOOK_HEADERS = [
  "Date",
  "Snow (p50)",
  "Range (p10–p90)",
  "Temp Min/Max (°C)",
  "Max Wind (kph)",
] as const;
const MODEL_BREAKDOWN_HEADERS = [
  "Model",
  "Provider",
  "Res (km)",
  "Weight",
  "24h (cm)",
  "48h (cm)",
  "7d (cm)",
] as const;

function formatSnowRange(p10: number, p50: number, p90: number): string {
  return `${p50.toFixed(1)} cm (${p10.toFixed(1)}–${p90.toFixed(1)})`;
}

function formatBandRow(b: ForecastResponse["bands"]["base"]): string[] {
  return [
    b.band,
    String(b.elevationM),
    formatSnowRange(b.snow24h.p10Cm, b.snow24h.p50Cm, b.snow24h.p90Cm),
    formatSnowRange(b.snow48h.p10Cm, b.snow48h.p50Cm, b.snow48h.p90Cm),
    formatSnowRange(b.snow7d.p10Cm, b.snow7d.p50Cm, b.snow7d.p90Cm),
    b.snowQuality,
  ];
}

/** Build a schema-conformant `json-render` UI spec for a resort's elevation-calibrated forecast briefing. */
export function buildForecastBriefingSpec(
  resort: Resort,
  forecast: ForecastResponse | null,
): CirqueUiSpec {
  const elements: Record<string, CirqueUiElement> = {};
  const rootChildren: string[] = ["resort-meta"];

  elements["resort-meta"] = {
    type: "KeyValueList",
    props: {
      items: [
        {
          label: "Elevations",
          value: `Base ${resort.bands.base.elevationM} m · Mid ${resort.bands.mid.elevationM} m · Summit ${resort.bands.summit.elevationM} m`,
        },
        {
          label: "Coordinates",
          value: `${resort.latitude.toFixed(4)}, ${resort.longitude.toFixed(4)}`,
        },
      ],
    },
  };

  if (!forecast) {
    rootChildren.push("unavailable-note");
    elements["unavailable-note"] = {
      type: "Text",
      props: {
        variant: "body",
        text: `Live forecast payload temporarily unavailable; query \`https://api.cirque.ski/v1/resorts/${encodeURIComponent(resort.slug)}/forecast\` directly.`,
      },
    };
    elements["root"] = {
      type: "Stack",
      props: { direction: "vertical", gap: "lg" },
      children: rootChildren,
    };
    return { root: "root", elements };
  }

  rootChildren.push("briefing-summary", "elevation-bands-section");
  elements["briefing-summary"] = {
    type: "KeyValueList",
    props: {
      items: [
        {
          label: "Forecast Made",
          value:
            forecast.provenance.cacheStatus === "stale"
              ? `${forecast.provenance.generatedAt} (old: weather models could not be reached since)`
              : forecast.provenance.generatedAt,
        },
        { label: "Headline", value: forecast.briefing.headline },
        { label: "Best Window", value: forecast.briefing.bestWindow },
        { label: "Wind Hold Risk", value: forecast.briefing.windHoldRisk },
        { label: "Model Agreement", value: `${forecast.briefing.modelAgreementPct}%` },
        {
          label: "Engine / ML",
          value: `${forecast.provenance.engineVersion} · ${forecast.provenance.mlModelVersion} (${forecast.provenance.cacheStatus})`,
        },
      ],
    },
  };

  elements["elevation-bands-section"] = {
    type: "Section",
    props: { title: "Elevation Bands" },
    children: ["elevation-bands-table"],
  };
  elements["elevation-bands-table"] = {
    type: "Table",
    props: {
      headers: [...ELEVATION_BANDS_HEADERS],
      rows: [
        formatBandRow(forecast.bands.base),
        formatBandRow(forecast.bands.mid),
        formatBandRow(forecast.bands.summit),
      ],
    },
  };

  const daily = forecast.bands.mid.daily;
  if (daily.length > 0) {
    rootChildren.push("daily-outlook-section");
    elements["daily-outlook-section"] = {
      type: "Section",
      props: { title: "Daily Mid-Mountain Outlook" },
      children: ["daily-outlook-table"],
    };
    const dailyCount = daily.length < 7 ? daily.length : 7;
    const dailyRows: string[][] = new Array(dailyCount);
    for (let i = 0; i < dailyCount; i += 1) {
      const d = daily[i]!;
      dailyRows[i] = [
        d.date,
        `${d.snow.p50Cm.toFixed(1)} cm`,
        `${d.snow.p10Cm.toFixed(1)}–${d.snow.p90Cm.toFixed(1)} cm`,
        `${d.tempMinC.toFixed(1)} / ${d.tempMaxC.toFixed(1)}`,
        String(Math.round(d.windMaxKph)),
      ];
    }
    elements["daily-outlook-table"] = {
      type: "Table",
      props: {
        headers: [...DAILY_OUTLOOK_HEADERS],
        rows: dailyRows,
      },
    };
  }

  const models = forecast.models;
  if (models.length > 0) {
    rootChildren.push("model-breakdown-section");
    elements["model-breakdown-section"] = {
      type: "Section",
      props: { title: "NWP Model Breakdown (Mid-Mountain)" },
      children: ["model-breakdown-table"],
    };
    const modelRows: string[][] = new Array(models.length);
    for (let i = 0; i < models.length; i += 1) {
      const m = models[i]!;
      modelRows[i] = [
        m.displayName,
        m.provider,
        String(m.resolutionKm),
        m.weight.toFixed(2),
        m.snow24hCm.toFixed(1),
        m.snow48hCm.toFixed(1),
        m.snow7dCm.toFixed(1),
      ];
    }
    elements["model-breakdown-table"] = {
      type: "Table",
      props: {
        headers: [...MODEL_BREAKDOWN_HEADERS],
        rows: modelRows,
      },
    };
  }

  elements["root"] = {
    type: "Stack",
    props: { direction: "vertical", gap: "lg" },
    children: rootChildren,
  };

  return {
    root: "root",
    elements,
    state: {
      resortSlug: resort.slug,
      generatedAt: forecast.provenance.generatedAt,
    },
  };
}
