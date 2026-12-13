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
      "Elevation-calibrated mountain snowfall forecasts across **Base**, **Mid**, and **Summit** bands, powered by free public weather feeds and **Cirque-1** (`Cirque-1.4-Edge-CONUS`, `Cirque-1.6-Edge-Global`).",
      "",
      "- **Key Pages:** `/dashboard`, `/forecast/<slug>`, `/compare`, `/map`, `/accuracy`, `/research`, `/about`, `/privacy`",
      "- **CONUS Benchmark (`CirqueBench-CONUS-v3`):** `2.61 cm` CRPS (`[2.46, 2.75]` 95% CI, `80.8%` coverage) across `486` SNOTEL stations (`15,933` holdout storms) vs. `5.63 cm` Raw HRRR 10:1 (`p = 5.58e-43`) and `2.79 cm` EMOS (`p = 2.20e-21`).",
      "- **Cirque-2.0 Unseen Winter 2025–26 (`11,654` storms, `506` stations):** `2.71 cm` CRPS (`[2.51, 2.90]`, `80.6%` coverage) with Mondrian conformal lifting `>= 30 cm` coverage from `29.8%` to `41.7%`; beats operational **NOAA NBM 2.5 km** across `15` major storm days (`3.22` vs `7.32 cm` CRPS, `79.5%` vs `37.2%` coverage, `p = 7.43e-11`).",
      "- **Global Benchmark (`CirqueBench-Global-v3`):** `4.18 cm` CRPS (`80.7%` coverage; `4.15 cm` with Mondrian) across `65` mountain stations (`24h/48h/72h`) vs. `7.16 cm` Raw ERA5 (`p = 3.48e-22`) and `4.85 cm` EMOS (`p = 2.08e-07`).",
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
          conus: "Cirque-2.0-Edge-CONUS (edge_model_v5.json, 202.09 KB, Mondrian conformal)",
          global: "Cirque-2.0-Edge-Global (edge_model_global_v7.json, 132.14 KB, Mondrian conformal)",
        },
        datasets: {
          conus: "CirqueBench-CONUS-v3 (snotel_hrrr_3km_v3, 79,421 storms, 487 stations)",
          global: "CirqueBench-Global-v3 (global_mountain_era5_v3, 21,129 rows, 65 stations)",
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
      "- **CONUS (`Cirque-1.4-Edge-CONUS`, `486` SNOTEL stations, `15,933` storms, `176` days):** `2.61 cm` CRPS (`[2.46, 2.75]` 95% CI), `4.13 cm` MAE, `80.8%` 80% coverage, `0.0214` Brier 12\".",
      "- **Cirque-2.0 Unseen Winter 2025–26 (`506` SNOTEL stations, `11,654` storms, `169` days):** `2.71 cm` CRPS (`[2.51, 2.90]`), `4.31 cm` MAE, `80.6%` coverage, `41.7%` `>= 30 cm` heavy-storm coverage (up from `29.8%`), and `3.22 cm` vs `7.32 cm` CRPS against operational **NOAA NBM 2.5 km** on `15` major storm days (`DM = -17.33, p = 7.43e-11`).",
      "- **Date-Clustered Diebold–Mariano vs. Baselines:** Raw HRRR 10:1 (`5.63 cm`, `p=5.58e-43`), HRRR Kuchera (`5.47 cm`, `p=3.57e-45`), Climatology (`3.38 cm`, `p=6.03e-25`), Censored-Normal EMOS (`2.79 cm`, `p=2.20e-21`), Linear Quantile Regression (`2.66 cm`, `p=2.06e-09`).",
      "- **Global (`Cirque-1.6-Edge-Global`, `65` stations, `24h/48h/72h`):** `4.18 cm` CRPS, `6.07 cm` MAE, `80.7%` coverage vs. Raw ERA5 (`7.16 cm`, `p=3.48e-22`) and EMOS (`4.85 cm`, `p=2.08e-07`).",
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
          model: "Cirque-1.4-Edge-CONUS",
          crpsCm: 2.61,
          maeCm: 4.13,
          coverage80pct: 0.808,
          emosCrpsCm: 2.79,
          rawHrrrKucheraCrpsCm: 5.47,
        },
        holdoutGlobal: {
          model: "Cirque-1.6-Edge-Global",
          crpsCm: 4.18,
          maeCm: 6.07,
          coverage80pct: 0.807,
          rawEra5CrpsCm: 7.16,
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
