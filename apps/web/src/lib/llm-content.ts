import {
  type DashboardResponse,
  type ForecastResponse,
  RESORTS_CATALOG,
} from "@cirque/contracts";
import whitePaperMarkdown from "../../../../docs/research/cirque-mountain-snowfall-paper.md?raw";
import engineeringOverviewMarkdown from "../../../../docs/research/how-cirque-works.md?raw";
import {
  type DocBlock,
  type StructuredPageDoc,
  renderMarkdownDocument,
} from "./markdown-renderer";
import { ML_HOLDOUT_LEADERBOARD } from "./ml-holdout-data";
import { CIRQUE_BENCHMARKS, HOLDOUT_METRICS } from "./site-content";

type ResortCatalogItem = (typeof RESORTS_CATALOG)[number];

const SITE_ORIGIN = "https://cirque.ski";
const DEFAULT_API_ORIGIN = "https://api.cirque.ski";

export type LlmFormat = "md" | "json";

export interface LlmPageDocument {
  path: string;
  canonicalUrl: string;
  title: string;
  description: string;
  markdown: string;
  json: Record<string, unknown>;
}

interface PageBuildContext {
  apiOrigin: string;
}

interface PageRouteSpec {
  path: string;
  title: string;
  description: string;
  section: "docs" | "live" | "meta";
  indexLabel?: string;
  indexSummary?: string;
  build: (ctx: PageBuildContext) => Promise<StructuredPageDoc> | StructuredPageDoc;
}

function canonicalFor(pagePath: string): string {
  return `${SITE_ORIGIN}${pagePath === "/" ? "" : pagePath}`;
}

function findResort(slug: string): ResortCatalogItem | undefined {
  return RESORTS_CATALOG.find((item) => item.slug === slug);
}

async function fetchJsonSafe<T = unknown>(url: string, timeoutMs = 3500): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function toLlmDocument(doc: StructuredPageDoc): LlmPageDocument {
  return {
    path: doc.path,
    canonicalUrl: doc.canonicalUrl,
    title: doc.title,
    description: doc.description,
    markdown: renderMarkdownDocument(doc),
    json: doc.data,
  };
}

function formatSnowRange(p10: number, p50: number, p90: number): string {
  return `${p50.toFixed(1)} cm (${p10.toFixed(1)}–${p90.toFixed(1)})`;
}

function buildForecastBlocks(resort: ResortCatalogItem, forecast: ForecastResponse | null): DocBlock[] {
  const blocks: DocBlock[] = [
    {
      type: "kv",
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
  ];

  if (!forecast) {
    blocks.push({
      type: "paragraph",
      text: `Live forecast payload temporarily unavailable; use \`/forecast/${resort.slug}.json\` or \`${DEFAULT_API_ORIGIN}/v1/resorts/${resort.slug}/forecast\` to query directly.`,
    });
    return blocks;
  }

  blocks.push({
    type: "kv",
    items: [
      { label: "Headline", value: forecast.briefing.headline },
      { label: "Best Window", value: forecast.briefing.bestWindow },
      { label: "Wind Hold Risk", value: forecast.briefing.windHoldRisk },
      { label: "Model Agreement", value: `${forecast.briefing.modelAgreementPct}%` },
      {
        label: "Engine / ML",
        value: `${forecast.provenance.engineVersion} · ${forecast.provenance.mlModelVersion} (${forecast.provenance.cacheStatus})`,
      },
    ],
  });

  const bandOrder = [forecast.bands.base, forecast.bands.mid, forecast.bands.summit];
  blocks.push(
    { type: "heading", level: 2, text: "Elevation Bands" },
    {
      type: "table",
      headers: ["Band", "Elevation (m)", "24h Snow", "48h Snow", "7d Snow", "Snow Quality"],
      rows: bandOrder.map((b) => [
        b.band,
        String(b.elevationM),
        formatSnowRange(b.snow24h.p10Cm, b.snow24h.p50Cm, b.snow24h.p90Cm),
        formatSnowRange(b.snow48h.p10Cm, b.snow48h.p50Cm, b.snow48h.p90Cm),
        formatSnowRange(b.snow7d.p10Cm, b.snow7d.p50Cm, b.snow7d.p90Cm),
        b.snowQuality,
      ]),
    },
  );

  if (forecast.bands.mid.daily.length > 0) {
    blocks.push(
      { type: "heading", level: 2, text: "Daily Mid-Mountain Outlook" },
      {
        type: "table",
        headers: ["Date", "Snow (p50)", "Range (p10–p90)", "Temp Min/Max (°C)", "Max Wind (kph)"],
        rows: forecast.bands.mid.daily.slice(0, 7).map((d) => [
          d.date,
          `${d.snow.p50Cm.toFixed(1)} cm`,
          `${d.snow.p10Cm.toFixed(1)}–${d.snow.p90Cm.toFixed(1)} cm`,
          `${d.tempMinC.toFixed(1)} / ${d.tempMaxC.toFixed(1)}`,
          String(Math.round(d.windMaxKph)),
        ]),
      },
    );
  }

  if (forecast.models.length > 0) {
    blocks.push(
      { type: "heading", level: 2, text: "NWP Model Breakdown (Mid-Mountain)" },
      {
        type: "table",
        headers: ["Model", "Provider", "Res (km)", "Weight", "24h (cm)", "48h (cm)", "7d (cm)"],
        rows: forecast.models.map((m) => [
          m.displayName,
          m.provider,
          String(m.resolutionKm),
          m.weight.toFixed(2),
          m.snow24hCm.toFixed(1),
          m.snow48hCm.toFixed(1),
          m.snow7dCm.toFixed(1),
        ]),
      },
    );
  }

  return blocks;
}

const PAGE_REGISTRY: readonly PageRouteSpec[] = [
  {
    path: "/",
    title: "Cirque — Open Mountain Weather",
    description:
      "Elevation-calibrated mountain snow forecasts across Base, Mid, and Summit bands. Free, open-source, and verified against SNOTEL.",
    section: "meta",
    build: () => {
      const { conus2025, conus2026Unseen, globalV4 } = CIRQUE_BENCHMARKS;
      return {
        path: "/",
        canonicalUrl: canonicalFor("/"),
        title: "Cirque — Open Mountain Weather",
        description:
          "Elevation-calibrated mountain snow forecasts across Base, Mid, and Summit bands. Free, open-source, and verified against SNOTEL.",
        summary:
          "Elevation-calibrated mountain snowfall forecasts across **Base**, **Mid**, and **Summit** bands, powered by free public weather feeds and **Cirque-2** (`Cirque-2.0-Edge-CONUS`, `Cirque-2.1-Edge-Global`).",
        blocks: [
          { type: "heading", level: 2, text: "Verified Benchmarks" },
          {
            type: "kv",
            items: HOLDOUT_METRICS.map((m) => ({
              label: m.label,
              value: `${m.value} — ${m.detail}`,
            })),
          },
          { type: "heading", level: 2, text: "Key Pages & Endpoints" },
          {
            type: "list",
            items: [
              "**Routes:** `/dashboard`, `/forecast/<slug>`, `/compare`, `/map`, `/accuracy`, `/research`, `/about`, `/privacy`",
              `**CONUS 2024–25 Holdout:** \`${conus2025.crpsCm} cm\` CRPS (\`${(conus2025.coverage80pct * 100).toFixed(1)}%\` cov) vs. \`${conus2025.emosCrpsCm} cm\` EMOS and \`${conus2025.hrrrKucheraCrpsCm} cm\` HRRR Kuchera.`,
              `**Unseen Winter 2025–26:** \`${conus2026Unseen.crpsCm} cm\` CRPS (\`${(conus2026Unseen.coverage80pct * 100).toFixed(1)}%\` cov) vs. \`${conus2026Unseen.noaaNbmCrpsCm} cm\` operational NOAA NBM 2.5 km (\`DM = -15.59, p = 1.78e-34\`).`,
              `**Global ARCO-ERA5 Holdout:** \`${globalV4.crpsCm} cm\` CRPS (\`${(globalV4.coverage80pct * 100).toFixed(1)}%\` cov) across 227 mountain stations.`,
              "**Machine-Readable Endpoints:** Append `.md` or `.json` to any page URL, or send `Accept: text/markdown` / `Accept: application/json`.",
            ],
          },
        ],
        data: {
          path: "/",
          canonicalUrl: canonicalFor("/"),
          title: "Cirque — Open Mountain Weather",
          metrics: HOLDOUT_METRICS,
          benchmarks: CIRQUE_BENCHMARKS,
        },
      };
    },
  },
  {
    path: "/research",
    title: "Cirque Research — White Paper & Engineering Overview",
    description:
      "Cirque-2 technical white paper, statistical baselines, Diebold-Mariano significance tests, and engineering architecture.",
    section: "docs",
    indexLabel: "Technical White Paper & Engineering Overview",
    indexSummary:
      "Full Cirque-2 white paper, Diebold-Mariano significance tests, feature ablations, and architecture.",
    build: () => ({
      path: "/research",
      canonicalUrl: canonicalFor("/research"),
      title: "Cirque Research — White Paper & Engineering Overview",
      description:
        "Cirque-2 technical white paper, statistical baselines, Diebold-Mariano significance tests, and engineering architecture.",
      blocks: [
        { type: "raw", markdown: whitePaperMarkdown.trim() },
        { type: "raw", markdown: "---" },
        { type: "raw", markdown: engineeringOverviewMarkdown.trim() },
      ],
      data: {
        path: "/research",
        canonicalUrl: canonicalFor("/research"),
        models: {
          conus: "Cirque-2.0-Edge-CONUS (models/cirque-2.0-conus.json, Mondrian conformal)",
          global: "Cirque-2.1-Edge-Global (models/cirque-2.1-global.json, ARCO-ERA5 + Mondrian conformal)",
        },
        datasets: {
          conus:
            "CirqueBench-CONUS-v3 (snotel_hrrr_3km_v3, 79,421 storms, 487 stations) + Unseen 2025–26 (11,654 storms, 506 stations)",
          global: "CirqueBench-Global-v4 (global_mountain_era5_v4, 84,986 rows, 227 stations via ARCO-ERA5)",
        },
        huggingFace: {
          datasets: "https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km",
          models: "https://huggingface.co/andrewbierman/cirque-1-edge",
        },
        whitePaperMarkdown,
        engineeringOverviewMarkdown,
      },
    }),
  },
  {
    path: "/accuracy",
    title: "Accuracy & Verification — Cirque",
    description: "Historical holdout benchmarks and live operational D1 verification ledger.",
    section: "docs",
    indexLabel: "Accuracy & Verification Ledger",
    indexSummary: "Chronological holdout benchmarks and live D1 operational scores.",
    build: async ({ apiOrigin }) => {
      const liveSummary = await fetchJsonSafe<Record<string, unknown>>(
        `${apiOrigin}/v1/accuracy/live-summary`,
      );
      const { conus2025, conus2026Unseen, globalV4 } = CIRQUE_BENCHMARKS;
      const blocks: DocBlock[] = [
        { type: "heading", level: 2, text: "Historical Zero-Leakage Holdout (`CirqueBench`)" },
        {
          type: "table",
          headers: ["Model", "Dataset", "MAE (cm)", "CRPS (cm)", "80% Cov"],
          rows: [
            [
              conus2026Unseen.model,
              conus2026Unseen.dataset,
              String(conus2026Unseen.maeCm),
              String(conus2026Unseen.crpsCm),
              `${(conus2026Unseen.coverage80pct * 100).toFixed(1)}%`,
            ],
            [
              conus2025.model,
              conus2025.dataset,
              String(conus2025.maeCm),
              String(conus2025.crpsCm),
              `${(conus2025.coverage80pct * 100).toFixed(1)}%`,
            ],
            [
              globalV4.model,
              globalV4.dataset,
              String(globalV4.maeCm),
              String(globalV4.crpsCm),
              `${(globalV4.coverage80pct * 100).toFixed(1)}%`,
            ],
            ...ML_HOLDOUT_LEADERBOARD.filter((entry) => entry.isBaseline).map((entry) => [
              entry.modelName,
              entry.tag,
              String(entry.maeCm),
              String(entry.crpsCm),
              entry.coverage80Pct !== undefined ? `${entry.coverage80Pct}%` : "—",
            ]),
          ],
        },
        {
          type: "heading",
          level: 2,
          text: "Live Operational Verification Ledger (`api.cirque.ski/v1/accuracy/live-summary`)",
        },
        liveSummary
          ? {
              type: "code",
              language: "json",
              content: JSON.stringify(liveSummary, null, 2),
            }
          : { type: "paragraph", text: "Live verification ledger unavailable right now." },
      ];

      return {
        path: "/accuracy",
        canonicalUrl: canonicalFor("/accuracy"),
        title: "Accuracy & Verification — Cirque",
        description: "Historical holdout benchmarks and live operational D1 verification ledger.",
        blocks,
        data: {
          path: "/accuracy",
          canonicalUrl: canonicalFor("/accuracy"),
          holdoutConus: conus2026Unseen,
          holdoutGlobal: globalV4,
          leaderboard: ML_HOLDOUT_LEADERBOARD,
          liveSummary,
        },
      };
    },
  },
  {
    path: "/about",
    title: "About Cirque — Elevation-Calibrated Mountain Weather",
    description:
      "How Cirque combines multi-model NWP consensus with learned snow-liquid ratios across Base, Mid, and Summit elevations.",
    section: "docs",
    indexLabel: "About Cirque",
    indexSummary: "Data sources, open-source licenses, and physical modeling summary.",
    build: () => ({
      path: "/about",
      canonicalUrl: canonicalFor("/about"),
      title: "About Cirque — Elevation-Calibrated Mountain Weather",
      description:
        "How Cirque combines multi-model NWP consensus with learned snow-liquid ratios across Base, Mid, and Summit elevations.",
      summary:
        "Cirque is an open-source (`GPL-3.0-or-later`) mountain weather and snowfall verification platform built on zero paid weather APIs.",
      blocks: [
        {
          type: "kv",
          items: [
            {
              label: "NWP Feeds",
              value:
                "NOAA HRRR (`3 km`), NOAA NBM (`2.5 km`), ECMWF IFS (`9 km`), NOAA GFS (`13 km`), DWD ICON, MSC GEM, JMA MSM, Météo-France AROME/ARPEGE.",
            },
            {
              label: "Ground Truth",
              value: "USDA NRCS SNOTEL (`WTEQ` SWE & `SNWD` snow depth) and NOAA GHCN-Daily.",
            },
            {
              label: "Open Science",
              value:
                "[White Paper](/research), [Hugging Face Datasets](https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km), [Hugging Face Weights](https://huggingface.co/andrewbierman/cirque-1-edge).",
            },
          ],
        },
      ],
      data: {
        path: "/about",
        canonicalUrl: canonicalFor("/about"),
        title: "About Cirque — Elevation-Calibrated Mountain Weather",
        license: "GPL-3.0-or-later",
      },
    }),
  },
  {
    path: "/privacy",
    title: "Privacy Policy — Cirque",
    description:
      "Cirque privacy commitments: no tracking cookies, no data brokers, public weather telemetry only.",
    section: "meta",
    build: () => ({
      path: "/privacy",
      canonicalUrl: canonicalFor("/privacy"),
      title: "Privacy Policy — Cirque",
      description:
        "Cirque privacy commitments: no tracking cookies, no data brokers, public weather telemetry only.",
      summary:
        "Cirque does not sell personal data, does not run ad trackers, and stores saved resort preferences locally in your browser (`localStorage`).",
      blocks: [],
      data: {
        path: "/privacy",
        canonicalUrl: canonicalFor("/privacy"),
        title: "Privacy Policy — Cirque",
      },
    }),
  },
  {
    path: "/dashboard",
    title: "Powder Dashboard — Cirque",
    description: "Ranked live mountain snowfall forecasts across monitored global ski resorts.",
    section: "live",
    indexLabel: "Powder Dashboard",
    indexSummary: `Live ranked snowfall across ${RESORTS_CATALOG.length} resorts.`,
    build: async ({ apiOrigin }) => {
      const dashboard = await fetchJsonSafe<DashboardResponse>(`${apiOrigin}/v1/dashboard`);
      const items = dashboard?.leaders ?? [];
      const blocks: DocBlock[] = [
        {
          type: "paragraph",
          text: `Monitoring **${RESORTS_CATALOG.length}** global mountain resorts across North America, Europe, Japan, Nordics, and the Southern Hemisphere.`,
        },
      ];

      if (items.length > 0) {
        blocks.push(
          { type: "heading", level: 2, text: "Top Ranked Resorts" },
          {
            type: "table",
            headers: ["Resort", "Region", "24h Snow", "48h Snow", "7d Snow", "Wind Risk"],
            rows: items.slice(0, 20).map((r) => [
              r.name,
              r.region,
              formatSnowRange(r.snow24h.p10Cm, r.snow24h.p50Cm, r.snow24h.p90Cm),
              formatSnowRange(r.snow48h.p10Cm, r.snow48h.p50Cm, r.snow48h.p90Cm),
              formatSnowRange(r.snow7d.p10Cm, r.snow7d.p50Cm, r.snow7d.p90Cm),
              r.windHoldRisk,
            ]),
          },
        );
      } else {
        blocks.push({
          type: "paragraph",
          text: `Live dashboard rankings unavailable right now; query \`${apiOrigin}/v1/dashboard\` directly.`,
        });
      }

      return {
        path: "/dashboard",
        canonicalUrl: canonicalFor("/dashboard"),
        title: "Powder Dashboard — Cirque",
        description: "Ranked live mountain snowfall forecasts across monitored global ski resorts.",
        blocks,
        data: {
          path: "/dashboard",
          canonicalUrl: canonicalFor("/dashboard"),
          resortCount: RESORTS_CATALOG.length,
          dashboard,
        },
      };
    },
  },
  {
    path: "/compare",
    title: "Compare Mountain Resorts — Cirque",
    description: "Side-by-side multi-resort snowfall, wind, and temperature comparison.",
    section: "live",
    indexLabel: "Compare Resorts",
    indexSummary: "Multi-resort forecast comparison.",
    build: () => ({
      path: "/compare",
      canonicalUrl: canonicalFor("/compare"),
      title: "Compare Mountain Resorts — Cirque",
      description: "Side-by-side multi-resort snowfall, wind, and temperature comparison.",
      summary: `Compare elevation-calibrated snowfall forecasts across ${RESORTS_CATALOG.length} global ski resorts at \`${SITE_ORIGIN}/compare\`. Use \`/forecast/<slug>.json\` or \`/dashboard.json\` for structured live numbers.`,
      blocks: [],
      data: {
        path: "/compare",
        canonicalUrl: canonicalFor("/compare"),
        resortCount: RESORTS_CATALOG.length,
      },
    }),
  },
  {
    path: "/map",
    title: "Global Mountain Resort Map — Cirque",
    description:
      "Interactive map of Cirque-monitored mountain resorts with Base, Mid, and Summit coordinates.",
    section: "live",
    indexLabel: "Global Resort Map & Catalog",
    indexSummary: "Full resort metadata and elevation bands.",
    build: () => ({
      path: "/map",
      canonicalUrl: canonicalFor("/map"),
      title: "Global Mountain Resort Map — Cirque",
      description:
        "Interactive map of Cirque-monitored mountain resorts with Base, Mid, and Summit coordinates.",
      summary: `Cirque monitors **${RESORTS_CATALOG.length}** ski resorts across North America, Europe, Japan, Nordics, and the Southern Hemisphere.`,
      blocks: [
        {
          type: "table",
          headers: ["Slug", "Resort", "Region", "Country", "Summit (m)"],
          rows: RESORTS_CATALOG.slice(0, 40).map((r) => [
            `\`${r.slug}\``,
            r.name,
            r.region,
            r.country,
            String(r.bands.summit.elevationM),
          ]),
        },
      ],
      data: {
        path: "/map",
        canonicalUrl: canonicalFor("/map"),
        resorts: RESORTS_CATALOG,
      },
    }),
  },
];

const PAGE_MAP = new Map<string, PageRouteSpec>(PAGE_REGISTRY.map((spec) => [spec.path, spec]));

export function normalizePagePath(rawPathname: string): {
  pagePath: string;
  explicitFormat: LlmFormat | null;
} {
  let pathname = rawPathname || "/";
  let explicitFormat: LlmFormat | null = null;

  if (pathname.endsWith(".md")) {
    explicitFormat = "md";
    pathname = pathname.slice(0, -3) || "/";
  } else if (pathname.endsWith(".json")) {
    explicitFormat = "json";
    pathname = pathname.slice(0, -5) || "/";
  }

  if (pathname === "/index") {
    pathname = "/";
  } else if (pathname.length > 1 && pathname.endsWith("/")) {
    pathname = pathname.slice(0, -1);
  }

  return { pagePath: pathname, explicitFormat };
}

export function negotiateAcceptFormat(acceptHeader: string | null): LlmFormat | null {
  if (!acceptHeader) return null;
  const lower = acceptHeader.toLowerCase();
  if (lower.includes("text/markdown")) return "md";
  if (lower.includes("application/json") && !lower.includes("text/html")) return "json";
  return null;
}

export function isEligibleLlmRoute(pathname: string): boolean {
  if (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/research/figures/") ||
    pathname.startsWith("/_serverFn") ||
    pathname.startsWith("/v1/")
  ) {
    return false;
  }
  const { pagePath } = normalizePagePath(pathname);
  if (PAGE_MAP.has(pagePath)) {
    return true;
  }
  if (pagePath.startsWith("/forecast/")) {
    const slug = pagePath.slice("/forecast/".length);
    return Boolean(slug && !slug.includes("/") && findResort(slug));
  }
  return false;
}

export async function buildLlmPageDocument(
  pagePath: string,
  apiOrigin: string = DEFAULT_API_ORIGIN,
): Promise<LlmPageDocument | null> {
  const spec = PAGE_MAP.get(pagePath);
  if (spec) {
    const structured = await spec.build({ apiOrigin });
    return toLlmDocument(structured);
  }

  if (pagePath.startsWith("/forecast/")) {
    const slug = pagePath.slice("/forecast/".length);
    const resort = findResort(slug);
    if (!resort) return null;
    const forecast = await fetchJsonSafe<ForecastResponse>(
      `${apiOrigin}/v1/resorts/${encodeURIComponent(slug)}/forecast`,
    );
    return toLlmDocument({
      path: pagePath,
      canonicalUrl: canonicalFor(pagePath),
      title: `${resort.name} (${resort.region}, ${resort.country}) — Mountain Forecast`,
      description: `Elevation-calibrated Base, Mid, and Summit snowfall forecast for ${resort.name}.`,
      blocks: buildForecastBlocks(resort, forecast),
      data: {
        path: pagePath,
        canonicalUrl: canonicalFor(pagePath),
        resort,
        forecast,
      },
    });
  }

  return null;
}

export function formatLlmResponse(doc: LlmPageDocument, format: LlmFormat): Response {
  if (format === "json") {
    return new Response(JSON.stringify(doc.json, null, 2) + "\n", {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=300",
        Vary: "Accept",
        "X-Robots-Tag": "all",
      },
    });
  }
  return new Response(doc.markdown.endsWith("\n") ? doc.markdown : `${doc.markdown}\n`, {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      Vary: "Accept",
      "X-Robots-Tag": "all",
    },
  });
}

export function buildLlmsTxtIndex(): string {
  const featuredResorts = RESORTS_CATALOG.filter((r) => r.featured).slice(0, 12);
  const docsEntries = PAGE_REGISTRY.filter((p) => p.section === "docs" && p.indexLabel);
  const liveEntries = PAGE_REGISTRY.filter((p) => p.section === "live" && p.indexLabel);

  return [
    "# Cirque",
    "",
    "> Elevation-calibrated mountain snowfall forecasting across Base, Mid, and Summit bands, powered by free public NWP models and Cirque-2 distilled quantile ML.",
    "",
    "Every HTML route on cirque.ski supports `.md` and `.json` suffixes (e.g., `/research.md`, `/accuracy.json`, `/forecast/alta.md`) as well as HTTP `Accept: text/markdown` or `Accept: application/json` content negotiation.",
    "",
    "## Core Documentation & Research",
    ...docsEntries.map(
      (entry) => `- [${entry.indexLabel}](${SITE_ORIGIN}${entry.path}.md): ${entry.indexSummary}`,
    ),
    `- [Full LLM Bundle](${SITE_ORIGIN}/llms-full.txt): Combined Markdown index including the white paper and engineering overview.`,
    "",
    "## Live Forecast & Comparison Routes",
    ...liveEntries.map(
      (entry) => `- [${entry.indexLabel}](${SITE_ORIGIN}${entry.path}.md): ${entry.indexSummary}`,
    ),
    ...featuredResorts.map(
      (r) =>
        `- [${r.name} Forecast](${SITE_ORIGIN}/forecast/${r.slug}.md): ${r.region}, ${r.country} (${r.bands.base.elevationM}–${r.bands.summit.elevationM} m).`,
    ),
    "",
  ].join("\n");
}

export function buildLlmsFullTxt(): string {
  return [
    buildLlmsTxtIndex(),
    "---",
    "",
    whitePaperMarkdown.trim(),
    "",
    "---",
    "",
    engineeringOverviewMarkdown.trim(),
    "",
  ].join("\n");
}
