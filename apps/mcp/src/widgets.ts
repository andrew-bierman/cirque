import type { McpServer } from "@modelcontextprotocol/server";

export const RESEARCH_PAPER_MARKDOWN = [
  "# Cirque: Physics-Informed Conformal Distillation for Mountain Snowfall",
  "",
  "- **White Paper (Web & Markdown):** https://cirque.ski/research · https://cirque.ski/research.md",
  "- **LLM Index:** https://cirque.ski/llms.txt · https://cirque.ski/llms-full.txt",
  "- **Hugging Face Datasets (`CirqueBench`, CC-BY-SA-4.0):** https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km",
  "- **Hugging Face Weights (`Cirque-3.0-Edge-CONUS` / `Cirque-3.0-Edge-Global`, GPL-3.0-or-later):** https://huggingface.co/andrewbierman/cirque-1-edge",
].join("\n");

const FORECAST_WIDGET_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { --bg: #0b1e3d; --card: rgba(255,255,255,0.08); --border: rgba(255,255,255,0.14); --fg: #f8fafc; --muted: #cbd5e1; --band: rgba(15,23,42,0.55); --accent: #7dd3fc; }
  [data-theme="light"] { --bg: #f8fafc; --card: #ffffff; --border: #e2e8f0; --fg: #0f172a; --muted: #475569; --band: #f1f5f9; --accent: #0284c7; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: var(--bg); color: var(--fg); padding: 14px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 14px; }
  .title { font-size: 16px; font-weight: 700; margin: 0 0 6px; }
  .sub { font-size: 12px; color: var(--muted); margin: 0 0 12px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .band { background: var(--band); border-radius: 10px; padding: 10px; }
  .lbl { font-size: 11px; text-transform: uppercase; color: var(--accent); font-weight: 600; }
  .val { font-size: 16px; font-weight: 700; margin-top: 4px; }
  .actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
  .btn { border: 1px solid var(--border); background: transparent; color: var(--fg); border-radius: 8px; padding: 6px 10px; font-size: 12px; cursor: pointer; }
</style>
</head>
<body>
<div class="card">
  <div class="title" id="name">Cirque Mountain Forecast</div>
  <div class="sub" id="summary">Loading forecast...</div>
  <div class="grid" id="bands"></div>
  <div class="actions">
    <button class="btn" id="btn-obs">Station Observations</button>
    <button class="btn" id="btn-open">Open on cirque.ski</button>
  </div>
</div>
<script>
  function render() {
    const oa = window.openai || {};
    document.documentElement.dataset.theme = oa.theme === "light" ? "light" : "dark";
    const out = oa.toolOutput || {};
    const meta = oa.toolResponseMetadata || {};
    const isUnknown = out.status === "unknown";
    const data = (!isUnknown && out.data && typeof out.data === "object") ? out.data : (!isUnknown ? out : {});
    const slug = typeof data.resortSlug === "string" ? data.resortSlug.trim() : "";
    document.getElementById("name").textContent = isUnknown
      ? "Forecast unavailable"
      : (data.resortName || slug || "Cirque Forecast");
    const provenance = data.provenance || {};
    const madeAt = new Date(provenance.generatedAt);
    const age = provenance.cacheStatus !== "stale"
      ? ""
      : "Weather models could not be reached. This is an older forecast" +
        (Number.isNaN(madeAt.getTime()) ? ". " : ", made " + madeAt.toLocaleString() + ". ");
    document.getElementById("summary").textContent = isUnknown
      ? (typeof out.message === "string" && out.message ? out.message : "Forecast data is currently unavailable.")
      : age + ((data.briefing && data.briefing.headline) || "Elevation-calibrated snowfall quantiles (p10-p90).");
    const bands = isUnknown ? {} : (meta.bands || data.bands || {});
    const el = document.getElementById("bands");
    el.replaceChildren();
    ["base", "mid", "summit"].forEach((k) => {
      const b = bands[k];
      if (!b || typeof b !== "object") return;
      const div = document.createElement("div");
      div.className = "band";
      const lbl = document.createElement("div");
      lbl.className = "lbl";
      lbl.textContent = k;
      const val = document.createElement("div");
      val.className = "val";
      const snow48h = b.snow48h && typeof b.snow48h.p50Cm === "number" && Number.isFinite(b.snow48h.p50Cm) ? b.snow48h.p50Cm : null;
      const snow7d = b.snow7d && typeof b.snow7d.p50Cm === "number" && Number.isFinite(b.snow7d.p50Cm) ? b.snow7d.p50Cm : null;
      val.textContent = snow48h !== null ? snow48h + " cm / 48h" : (snow7d !== null ? snow7d + " cm / 7d" : (b.snowQuality || "--"));
      div.append(lbl, val);
      el.appendChild(div);
    });
    document.getElementById("btn-obs").onclick = () => oa.sendFollowUpMessage && oa.sendFollowUpMessage({ prompt: "Check SNOTEL observations and travel corridor for " + (data.resortName || slug || "this resort") });
    document.getElementById("btn-open").onclick = () => {
      if (!oa.openExternal) return;
      const hasValidResortUrl = !isUnknown &&
        Boolean(slug) &&
        typeof meta.resortUrl === "string" &&
        meta.resortUrl.startsWith("https://cirque.ski/forecast/") &&
        meta.resortUrl.length > "https://cirque.ski/forecast/".length;
      const href = hasValidResortUrl
        ? meta.resortUrl
        : (slug ? "https://cirque.ski/forecast/" + encodeURIComponent(slug) : "https://cirque.ski");
      oa.openExternal({ href });
    };
  }
  render();
  window.addEventListener("openai:set_globals", render, { passive: true });
</script>
</body>
</html>`;

const DASHBOARD_WIDGET_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { --bg: #0b1e3d; --card: rgba(255,255,255,0.08); --border: rgba(255,255,255,0.14); --fg: #f8fafc; --muted: #cbd5e1; --row: rgba(15,23,42,0.5); }
  [data-theme="light"] { --bg: #f8fafc; --card: #ffffff; --border: #e2e8f0; --fg: #0f172a; --muted: #475569; --row: #f1f5f9; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: var(--bg); color: var(--fg); padding: 14px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 14px; }
  .title { font-size: 16px; font-weight: 700; margin: 0 0 10px; }
  .row { display: flex; justify-content: space-between; align-items: center; background: var(--row); border-radius: 8px; padding: 8px 10px; margin-bottom: 6px; font-size: 13px; cursor: pointer; }
  .muted { color: var(--muted); font-size: 12px; }
</style>
</head>
<body>
<div class="card">
  <div class="title">Cirque Snowfall Leaders</div>
  <div id="rows"></div>
</div>
<script>
  function render() {
    const oa = window.openai || {};
    document.documentElement.dataset.theme = oa.theme === "light" ? "light" : "dark";
    const el = document.getElementById("rows");
    el.replaceChildren();
    if (!oa.toolOutput || typeof oa.toolOutput !== "object") {
      const loading = document.createElement("div");
      loading.className = "muted";
      loading.textContent = "Loading snowfall leaderboard...";
      el.appendChild(loading);
      return;
    }
    const out = oa.toolOutput;
    const isUnknown = out.status === "unknown";
    const data = (!isUnknown && out.data && typeof out.data === "object") ? out.data : (!isUnknown ? out : {});
    if (isUnknown || !Array.isArray(data.leaders)) {
      const msg = document.createElement("div");
      msg.className = "muted";
      msg.textContent = typeof out.message === "string" && out.message ? out.message : "Snowfall leaderboard is currently unavailable.";
      el.appendChild(msg);
      return;
    }
    const missing = Array.isArray(data.unavailableSlugs) ? data.unavailableSlugs : [];
    const addMissing = () => {
      if (missing.length === 0) return;
      const line = document.createElement("div");
      line.className = "muted";
      line.textContent = "No current forecast: " + missing.join(", ");
      el.appendChild(line);
    };
    const leaders = data.leaders.slice(0, 8);
    if (leaders.length === 0) {
      const empty = document.createElement("div");
      empty.className = "muted";
      empty.textContent = "No resorts matched this snowfall leaderboard query.";
      el.appendChild(empty);
      addMissing();
      return;
    }
    leaders.forEach((r) => {
      if (!r || typeof r !== "object") return;
      const div = document.createElement("div");
      div.className = "row";
      const label = String(r.name || r.slug || "");
      const nameEl = document.createElement("span");
      nameEl.textContent = label;
      const snowEl = document.createElement("span");
      snowEl.className = "muted";
      const snow48h = r.snow48h && typeof r.snow48h.p50Cm === "number" && Number.isFinite(r.snow48h.p50Cm) ? r.snow48h.p50Cm : null;
      const snow7d = r.snow7d && typeof r.snow7d.p50Cm === "number" && Number.isFinite(r.snow7d.p50Cm) ? r.snow7d.p50Cm : null;
      const madeAt = new Date(r.generatedAt);
      const age = r.stale !== true
        ? ""
        : " (older forecast" + (Number.isNaN(madeAt.getTime()) ? ")" : ", made " + madeAt.toLocaleString() + ")");
      snowEl.textContent = (snow48h !== null ? snow48h + " cm / 48h" : (snow7d !== null ? snow7d + " cm / 7d" : "")) + age;
      div.append(nameEl, snowEl);
      div.onclick = () => oa.sendFollowUpMessage && oa.sendFollowUpMessage({ prompt: "Show full Base/Mid/Summit forecast for " + (label || "this resort") });
      el.appendChild(div);
    });
    addMissing();
  }
  render();
  window.addEventListener("openai:set_globals", render, { passive: true });
</script>
</body>
</html>`;

const WIDGET_CSP = {
  connect_domains: ["https://api.cirque.ski"],
  resource_domains: ["https://cirque.ski"],
};

export function registerCirqueWidgets(server: McpServer): void {
  server.registerResource(
    "cirque-forecast-widget",
    "ui://widget/forecast-card.html",
    {
      title: "Cirque Forecast Card (ChatGPT Apps SDK)",
      description: "Interactive Base, Mid, and Summit snowfall card rendered inside ChatGPT.",
      mimeType: "text/html+skybridge",
      _meta: {
        "openai/widgetDescription": "Interactive Base, Mid, and Summit snowfall card with follow-up actions.",
        "openai/widgetPrefersBorder": true,
        "openai/widgetCSP": WIDGET_CSP,
        ui: { prefersBorder: true },
      },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/html+skybridge",
          text: FORECAST_WIDGET_HTML,
        },
      ],
    }),
  );

  server.registerResource(
    "cirque-dashboard-widget",
    "ui://widget/snow-dashboard.html",
    {
      title: "Cirque Snowfall Leaderboard (ChatGPT Apps SDK)",
      description: "Ranked storm snowfall leaderboard rendered inside ChatGPT.",
      mimeType: "text/html+skybridge",
      _meta: {
        "openai/widgetDescription": "Ranked ski resort snowfall leaderboard with quick forecast drill-down.",
        "openai/widgetPrefersBorder": true,
        "openai/widgetCSP": WIDGET_CSP,
        ui: { prefersBorder: true },
      },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/html+skybridge",
          text: DASHBOARD_WIDGET_HTML,
        },
      ],
    }),
  );
}
