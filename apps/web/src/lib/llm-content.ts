import { RESORTS_CATALOG } from "@cirque/contracts";

type ResortCatalogItem = (typeof RESORTS_CATALOG)[number];
import whitePaperMarkdown from "../../../../docs/research/cirque-mountain-snowfall-paper.md?raw";
import engineeringOverviewMarkdown from "../../../../docs/research/how-cirque-works.md?raw";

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

const STATIC_PAGE_SUMMARIES: Record<
  string,
  { title: string; description: string; body: string }
> = {
  "/": {
    title: "Cirque — Open Mountain Weather",
    description:
      "Elevation-calibrated mountain snow forecasts across Base, Mid, and Summit bands. Free, open-source, and verified against SNOTEL.",
    body: [
      "# Cirque — Open Mountain Weather",
      "",
      "Elevation-calibrated mountain snowfall forecasts across **Base**, **Mid**, and **Summit** bands, powered by free public weather feeds and **Cirque-2** (`Cirque-2.0-Edge-CONUS`, `Cirque-2.1-Edge-Global`).",
      "",
      "- **Key Pages:** `/dashboard`, `/forecast/<slug>`, `/compare`, `/map`, `/accuracy`, `/research`, `/about`, `/privacy`",
      "- **CONUS Benchmark (`CirqueBench-CONUS-v3`, `2024–25`):** `2.61 cm` CRPS (`[2.46, 2.75]` 95% CI, `80.6%` Mondrian coverage) across `487` SNOTEL stations (`15,933` holdout storms) vs. `5.63 cm` Raw HRRR 10:1 (`p = 5.58e-43`) and `2.79 cm` EMOS (`p = 2.20e-21`).",
      "- **Cirque-2.0 Unseen Winter 2025–26 (`11,654` storms, `506` stations, `169` days):** `2.71 cm` CRPS (`[2.49, 2.89]`, `80.6%` coverage) with Mondrian conformal lifting `>= 30 cm` coverage from `29.8%` to `41.7%`; beats operational **NOAA NBM 2.5 km** across all `169` days (`2.71` vs `6.26 cm` CRPS, `80.6%` vs `35.2%` coverage, `DM = -15.59, p = 1.78e-34`).",
      "- **Global Benchmark (`Cirque-2.1-Edge-Global`, `CirqueBench-Global-v4`):** `3.36 cm` CRPS (`[3.15, 3.58]`, `5.05 cm` MAE, `81.7%` coverage) across `227` mountain stations (`84,986` total / `11,886` `2024–25` holdout storms via ARCO-ERA5), beating `Cirque-2.0 Global` (`3.77 cm`, `p = 3.11e-06`), `Raw ERA5` (`5.75 cm`), `EMOS` (`3.69 cm`), and `LQR` (`3.53 cm`).",
      "- **Machine-Readable Endpoints:** Append `.md` or `.json` to any page URL, or send `Accept: text/markdown` / `Accept: application/json`.",
    ].join("\n"),
  },
  "/about": {
    title: "About Cirque — Elevation-Calibrated Mountain Weather",
    description:
      "How Cirque combines multi-model NWP consensus with learned snow-liquid ratios across Base, Mid, and Summit elevations.",
    body: [
      "# About Cirque",
      "",
      "Cirque is an open-source (`GPL-3.0-or-later`) mountain weather and snowfall verification platform built on zero paid weather APIs.",
      "",
      "- **NWP Feeds:** NOAA HRRR (`3 km`), NOAA NBM (`2.5 km`), ECMWF IFS (`9 km`), NOAA GFS (`13 km`), DWD ICON, MSC GEM, JMA MSM, Météo-France AROME/ARPEGE.",
      "- **Ground Truth:** USDA NRCS SNOTEL (`WTEQ` SWE & `SNWD` snow depth) and NOAA GHCN-Daily.",
      "- **Open Science:** [White Paper](/research), [Hugging Face Datasets](https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km), [Hugging Face Weights](https://huggingface.co/andrewbierman/cirque-1-edge).",
    ].join("\n"),
  },
  "/privacy": {
    title: "Privacy Policy — Cirque",
    description: "Cirque privacy commitments: no tracking cookies, no data brokers, public weather telemetry only.",
    body: [
      "# Privacy Policy — Cirque",
      "",
      "Cirque does not sell personal data, does not run ad trackers, and stores saved resort preferences locally in your browser (`localStorage`).",
    ].join("\n"),
  },
  "/compare": {
    title: "Compare Mountain Resorts — Cirque",
    description: "Side-by-side multi-resort snowfall, wind, and temperature comparison.",
    body: [
      "# Compare Mountain Resorts",
      "",
      `Compare elevation-calibrated snowfall forecasts across ${RESORTS_CATALOG.length} global ski resorts at \`${SITE_ORIGIN}/compare\`. Use \`/forecast/<slug>.json\` or \`/dashboard.json\` for structured live numbers.`,
    ].join("\n"),
  },
  "/map": {
    title: "Global Mountain Resort Map — Cirque",
    description: "Interactive map of Cirque-monitored mountain resorts with Base, Mid, and Summit coordinates.",
    body: [
      "# Global Mountain Resort Map",
      "",
      `Cirque monitors **${RESORTS_CATALOG.length}** ski resorts across North America, Europe, Japan, Nordics, and the Southern Hemisphere.`,
      "",
      "| Slug | Resort | Region | Country | Summit (m) |",
      "|---|---|---|---|---:|",
      ...RESORTS_CATALOG.slice(0, 40).map(
        (r) =>
          `| \`${r.slug}\` | ${r.name} | ${r.region} | ${r.country} | ${r.bands.summit.elevationM} |`,
      ),
    ].join("\n"),
  },
};

function findResort(slug: string): ResortCatalogItem | undefined {
  return RESORTS_CATALOG.find((item) => item.slug === slug);
}

async function fetchJsonSafe(url: string, timeoutMs = 3500): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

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
  if (
    pagePath === "/" ||
    pagePath === "/dashboard" ||
    pagePath === "/compare" ||
    pagePath === "/map" ||
    pagePath === "/accuracy" ||
    pagePath === "/research" ||
    pagePath === "/about" ||
    pagePath === "/privacy"
  ) {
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
  if (pagePath === "/research") {
    return {
      path: "/research",
      canonicalUrl: `${SITE_ORIGIN}/research`,
      title: "Cirque Research — White Paper & Engineering Overview",
      description:
        "Cirque-1 technical white paper, statistical baselines, Diebold-Mariano significance tests, and engineering architecture.",
      markdown: `${whitePaperMarkdown.trim()}\n\n---\n\n${engineeringOverviewMarkdown.trim()}\n`,
      json: {
        path: "/research",
        canonicalUrl: `${SITE_ORIGIN}/research`,
        models: {
          conus: "Cirque-2.0-Edge-CONUS (models/cirque-2.0-conus.json, Mondrian conformal)",
          global: "Cirque-2.1-Edge-Global (models/cirque-2.1-global.json, ARCO-ERA5 + Mondrian conformal)",
        },
        datasets: {
          conus: "CirqueBench-CONUS-v3 (snotel_hrrr_3km_v3, 79,421 storms, 487 stations) + Unseen 2025–26 (11,654 storms, 506 stations)",
          global: "CirqueBench-Global-v4 (global_mountain_era5_v4, 84,986 rows, 227 stations via ARCO-ERA5)",
        },
        huggingFace: {
          datasets: "https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km",
          models: "https://huggingface.co/andrewbierman/cirque-1-edge",
        },
        whitePaperMarkdown,
        engineeringOverviewMarkdown,
      },
    };
  }

  if (pagePath === "/accuracy") {
    const liveSummary = await fetchJsonSafe(`${apiOrigin}/v1/accuracy/live-summary`);
    const md = [
      "# Cirque Accuracy & Verification Ledger",
      "",
      "## Historical Zero-Leakage Holdout (`2024–25`, `CirqueBench`)",
      "- **CONUS (`Cirque-2.0-Edge-CONUS`, `2024–25` holdout, `487` SNOTEL stations, `15,933` storms):** `2.61 cm` CRPS (`[2.46, 2.75]` 95% CI), `4.13 cm` MAE, `80.6%` Mondrian 80% coverage, `41.0%` `>= 30 cm` coverage.",
      "- **Cirque-2.0 Unseen Winter 2025–26 (`506` SNOTEL stations, `11,654` storms, `169` days):** `2.71 cm` CRPS (`[2.49, 2.89]`), `4.31 cm` MAE, `80.6%` coverage, `41.7%` `>= 30 cm` coverage (up from `29.8%`); beats operational **NOAA NBM 2.5 km** across all `169` days (`2.71` vs `6.26 cm` CRPS, `DM = -15.59, p = 1.78e-34`), `HRRR ASNOW` (`5.45 cm`), `HRRR Kuchera` (`5.61 cm`), `EMOS` (`3.00 cm`, `p = 6.92e-14`), and `LQR` (`2.85 cm`, `p = 8.25e-05`).",
      "- **Global (`Cirque-2.1-Edge-Global`, `CirqueBench-Global-v4`, `227` stations, `11,886` `2024–25` holdout storms):** `3.36 cm` CRPS (`[3.15, 3.58]`), `5.05 cm` MAE, `81.7%` coverage vs. `Cirque-2.0 Global` (`3.77 cm`, `p = 3.11e-06`), `Raw ERA5` (`5.75 cm`), `EMOS` (`3.69 cm`), and `LQR` (`3.53 cm`).",
      "",
      "## Live Operational Verification Ledger (`api.cirque.ski/v1/accuracy/live-summary`)",
      "```json",
      JSON.stringify(liveSummary ?? { status: "unavailable" }, null, 2),
      "```",
    ].join("\n");
    return {
      path: "/accuracy",
      canonicalUrl: `${SITE_ORIGIN}/accuracy`,
      title: "Accuracy & Verification — Cirque",
      description: "Historical holdout benchmarks and live operational D1 verification ledger.",
      markdown: md,
      json: {
        path: "/accuracy",
        canonicalUrl: `${SITE_ORIGIN}/accuracy`,
        holdoutConus: {
          model: "Cirque-2.0-Edge-CONUS",
          dataset: "Unseen Winter 2025–26 (11,654 storms, 506 stations, 169 days)",
          crpsCm: 2.71,
          maeCm: 4.31,
          coverage80pct: 0.806,
          noaaNbmCrpsCm: 6.26,
          emosCrpsCm: 3.00,
          hrrrKucheraCrpsCm: 5.61,
        },
        holdoutGlobal: {
          model: "Cirque-2.1-Edge-Global",
          dataset: "CirqueBench-Global-v4 (11,886 holdout storms, 227 stations)",
          crpsCm: 3.36,
          maeCm: 5.05,
          coverage80pct: 0.817,
          rawEra5CrpsCm: 5.75,
        },
        liveSummary,
      },
    };
  }

  if (pagePath === "/dashboard") {
    const dashboard = await fetchJsonSafe(`${apiOrigin}/v1/dashboard`);
    const md = [
      "# Cirque Powder Dashboard",
      "",
      `Monitoring **${RESORTS_CATALOG.length}** global mountain resorts across North America, Europe, Japan, Nordics, and the Southern Hemisphere.`,
      "",
      "```json",
      JSON.stringify(dashboard ?? { resortCount: RESORTS_CATALOG.length }, null, 2),
      "```",
    ].join("\n");
    return {
      path: "/dashboard",
      canonicalUrl: `${SITE_ORIGIN}/dashboard`,
      title: "Powder Dashboard — Cirque",
      description: "Ranked live mountain snowfall forecasts across monitored global ski resorts.",
      markdown: md,
      json: {
        path: "/dashboard",
        canonicalUrl: `${SITE_ORIGIN}/dashboard`,
        resortCount: RESORTS_CATALOG.length,
        dashboard,
      },
    };
  }

  if (pagePath.startsWith("/forecast/")) {
    const slug = pagePath.slice("/forecast/".length);
    const resort = findResort(slug);
    if (!resort) return null;
    const forecast = await fetchJsonSafe(`${apiOrigin}/v1/resorts/${encodeURIComponent(slug)}/forecast`);
    const md = [
      `# ${resort.name} (${resort.region}, ${resort.country}) — Mountain Forecast`,
      "",
      `- **Elevations:** Base ${resort.bands.base.elevationM} m · Mid ${resort.bands.mid.elevationM} m · Summit ${resort.bands.summit.elevationM} m`,
      `- **Coordinates:** ${resort.latitude.toFixed(4)}, ${resort.longitude.toFixed(4)}`,
      "",
      "## Live Forecast Payload",
      "```json",
      JSON.stringify(forecast ?? { resort }, null, 2),
      "```",
    ].join("\n");
    return {
      path: pagePath,
      canonicalUrl: `${SITE_ORIGIN}${pagePath}`,
      title: `${resort.name} Snow Forecast — Cirque`,
      description: `Elevation-calibrated Base, Mid, and Summit snowfall forecast for ${resort.name}.`,
      markdown: md,
      json: {
        path: pagePath,
        canonicalUrl: `${SITE_ORIGIN}${pagePath}`,
        resort,
        forecast,
      },
    };
  }

  const staticDoc = STATIC_PAGE_SUMMARIES[pagePath];
  if (!staticDoc) return null;
  return {
    path: pagePath,
    canonicalUrl: `${SITE_ORIGIN}${pagePath === "/" ? "" : pagePath}`,
    title: staticDoc.title,
    description: staticDoc.description,
    markdown: staticDoc.body,
    json: {
      path: pagePath,
      canonicalUrl: `${SITE_ORIGIN}${pagePath === "/" ? "" : pagePath}`,
      title: staticDoc.title,
      description: staticDoc.description,
      ...(pagePath === "/map" ? { resorts: RESORTS_CATALOG } : {}),
    },
  };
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
  return [
    "# Cirque",
    "",
    "> Elevation-calibrated mountain snowfall forecasting across Base, Mid, and Summit bands, powered by free public NWP models and Cirque-1 distilled quantile ML.",
    "",
    "Every HTML route on cirque.ski supports `.md` and `.json` suffixes (e.g., `/research.md`, `/accuracy.json`, `/forecast/alta.md`) as well as HTTP `Accept: text/markdown` or `Accept: application/json` content negotiation.",
    "",
    "## Core Documentation & Research",
    `- [Technical White Paper & Engineering Overview](${SITE_ORIGIN}/research.md): Full Cirque-1 white paper, Diebold-Mariano significance tests, feature ablations, and architecture.`,
    `- [Accuracy & Verification Ledger](${SITE_ORIGIN}/accuracy.md): Chronological holdout benchmarks and live D1 operational scores.`,
    `- [About Cirque](${SITE_ORIGIN}/about.md): Data sources, open-source licenses, and physical modeling summary.`,
    `- [Full LLM Bundle](${SITE_ORIGIN}/llms-full.txt): Combined Markdown index including the white paper and engineering overview.`,
    "",
    "## Live Forecast & Comparison Routes",
    `- [Powder Dashboard](${SITE_ORIGIN}/dashboard.md): Live ranked snowfall across ${RESORTS_CATALOG.length} resorts.`,
    `- [Compare Resorts](${SITE_ORIGIN}/compare.md): Multi-resort forecast comparison.`,
    `- [Global Resort Map & Catalog](${SITE_ORIGIN}/map.md): Full resort metadata and elevation bands.`,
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
