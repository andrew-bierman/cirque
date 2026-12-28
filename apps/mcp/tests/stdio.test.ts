import { afterAll, beforeAll, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { fileURLToPath } from "node:url";

const checkedAt = "2026-12-11T21:00:00Z";
const hourlyPoints = Array.from({ length: 360 }, (_, i) => ({
  time: `2026-12-10T${String(i % 24).padStart(2, "0")}:00:00-07:00`,
  tempC: -8.5,
  apparentTempC: -14.2,
  precipMm: 1.8,
  snowfallCm: 2.4,
  snowP10Cm: 1.6,
  snowP90Cm: 3.4,
  slr: 14.0,
  windKph: 20.0,
  windGustKph: 34.0,
  windDirDeg: 295,
  freezingLevelM: 1750,
  snowLineM: 1520,
  precipProbPct: 90,
  cloudCoverPct: 96,
  visibilityM: 900,
  snowQuality: "dry_powder",
}));
const dailySummaries = Array.from({ length: 14 }, (_, i) => ({
  date: `2026-12-${String(10 + i).padStart(2, "0")}`,
  dayName: "Thu",
  snow: { p10Cm: 9.0, p50Cm: 13.5, p90Cm: 19.2 },
  summary: "Steady NW orographic snow showers.",
}));
const makeBand = (
  band: "base" | "mid" | "summit",
  elevationM: number,
  elevationFt: number,
  p50_48h: number,
  p50_7d: number,
  currentTempC: number,
  snowQuality: string,
) => ({
  band,
  elevationM,
  elevationFt,
  snowOvernightCm: 10.2,
  snow24h: { p10Cm: 9.0, p50Cm: 13.5, p90Cm: 19.2 },
  snow48h: { p10Cm: p50_48h - 7, p50Cm: p50_48h, p90Cm: p50_48h + 9 },
  snow7d: { p10Cm: p50_7d - 12, p50Cm: p50_7d, p90Cm: p50_7d + 16 },
  currentTempC,
  currentWindKph: 24.0,
  avgSlr24h: 14.4,
  snowQuality,
  powderScore: 9.1,
  hourly: hourlyPoints,
  daily: dailySummaries,
});
const corridor = {
  corridor: { id: "little-cottonwood-canyon", roadway: "SR-210", provider: "udot" },
  checkedAt,
  road: { status: "unknown", observations: [], source: { url: "https://roads.example", updatedAt: null } },
  traction: { status: "unknown", source: { url: "https://orders.example", updatedAt: null } },
  closure: { status: "closed", events: [], source: { url: "https://incidents.example", updatedAt: checkedAt } },
  alerts: { status: "unknown", items: [], source: { url: "https://incidents.example", updatedAt: null } },
};
const requests: string[] = [];
const fixtures: Record<string, unknown> = {
  "/v1/resorts/search?q=Alta+%26+Snowbird": [{ slug: "alta" }],
  "/v1/resorts/alta/forecast": {
    resortSlug: "alta",
    resortName: "Alta Ski Area",
    region: "Utah Wasatch",
    timezone: "America/Denver",
    briefing: {
      headline: "18 cm of cold-smoke Utah powder targeting Collins Mid through Thursday morning.",
      powderDayAlert: true,
      bestWindow: "Thu 05:00 – 11:00 MST",
      snowQualityNote: "14:1 SLR blower powder above 2,700 m; light SW ridge gusts.",
      windHoldRisk: "low",
      modelAgreementPct: 86,
    },
    provenance: { generatedAt: checkedAt },
    bands: {
      base: makeBand("base", 2600, 8530, 21.0, 39.0, -6.2, "dry_powder"),
      mid: makeBand("mid", 2945, 9662, 28.4, 51.0, -8.6, "blower"),
      summit: makeBand("summit", 3374, 11068, 33.5, 60.5, -11.4, "blower"),
    },
  },
  "/v1/resorts/alta/observations": { resortSlug: "alta", stations: [], updatedAt: checkedAt },
  "/v1/travel/corridors/little-cottonwood-canyon": corridor,
  "/v1/travel/corridors/big-cottonwood-canyon": {},
  "/v1/travel/corridors/donner-pass-i80": {
    corridor: { id: "donner-pass-i80", roadway: "I-80", provider: "caltrans" },
    checkedAt,
    road: { status: "unknown", observations: [], source: { url: "https://roads.example", updatedAt: null }, reason: "no_qualified_keyless_feed" },
    traction: { status: "unknown", publishedOrder: null, source: { url: "https://orders.example", updatedAt: null }, reason: "no_qualified_timestamped_bulletin" },
    closure: { status: "unknown", events: [], source: { url: "https://incidents.example", updatedAt: null }, reason: "no_qualified_keyless_feed" },
    alerts: { status: "unknown", items: [], source: { url: "https://incidents.example", updatedAt: null }, reason: "feed_unavailable" },
  },
  "/v1/travel/corridors/i-70-vail-pass": {
    corridor: { id: "i-70-vail-pass", roadway: "I-70", provider: "cdot" },
    checkedAt,
    road: { status: "reported", observations: [], source: { url: "https://roads.example", updatedAt: checkedAt } },
    traction: { status: "unknown", publishedOrder: null, source: { url: "https://orders.example", updatedAt: checkedAt }, reason: "checkpoint_data_cannot_establish_corridor_clearance" },
    closure: { status: "unknown", events: [], source: { url: "https://incidents.example", updatedAt: null }, reason: "no_active_closure_reported" },
    alerts: { status: "unknown", items: [], source: { url: "https://incidents.example", updatedAt: null }, reason: "no_active_alerts_reported" },
  },
  "/v1/travel/corridors/bad-alerts-null": { ...corridor, alerts: null },
  "/v1/travel/corridors/bad-alerts-string": { ...corridor, alerts: "err" },
  "/v1/travel/corridors/bad-alerts-no-status": { ...corridor, alerts: { items: [] } },
  "/v1/resorts/near-limit-no-bands/forecast": {
    resortSlug: "near-limit-no-bands",
    briefing: { headline: "a".repeat(32_000) },
    provenance: { generatedAt: checkedAt },
  },
  "/v1/resorts/near-limit-with-bands/forecast": {
    resortSlug: "near-limit-with-bands",
    briefing: { headline: "a".repeat(32_000) },
    provenance: { generatedAt: checkedAt },
    bands: {
      base: makeBand("base", 2600, 8530, 21.0, 39.0, -6.2, "dry_powder"),
      mid: makeBand("mid", 2945, 9662, 28.4, 51.0, -8.6, "blower"),
      summit: makeBand("summit", 3374, 11068, 33.5, 60.5, -11.4, "blower"),
    },
  },
  "/v1/accuracy": {
    benchmarkName: "CirqueBench-CONUS-v3",
    powderBenchCompatible: true,
    evaluationPeriod: "Winter 2025-26",
    referenceStation: "SNOTEL",
    region: "CONUS",
    updatedAt: checkedAt,
    models: [{ modelId: "cirque", displayName: "Cirque-3.0-Edge-CONUS", maeCm: 4.29 }],
    horizons: [],
    notes: [],
  },
  "/v1/accuracy/live-summary": { verified: 12 },
  "/v1/forecast/point?lat=40.5885&lon=-111.637&elevationM=2945&name=Twin+Peaks": {
    resortSlug: "point-40.58--111.64",
    resortName: "Twin Peaks",
    region: "Custom Point",
    timezone: "America/Denver",
    briefing: {
      headline: "14 cm expected at Twin Peaks.",
      powderDayAlert: true,
      bestWindow: "Thu 06:00 – 12:00 MST",
      snowQualityNote: "13:1 SLR cold powder.",
      windHoldRisk: "low",
      modelAgreementPct: 84,
    },
    provenance: { generatedAt: checkedAt },
    bands: {
      base: makeBand("base", 2545, 8350, 18.0, 34.0, -6.0, "dry_powder"),
      mid: makeBand("mid", 2945, 9662, 24.0, 44.0, -8.5, "blower"),
      summit: makeBand("summit", 3395, 11138, 29.0, 52.0, -11.0, "blower"),
    },
  },
  "/v1/resorts/alta/alerts": {
    resortSlug: "alta",
    resortName: "Alta Ski Area",
    alerts: [
      {
        id: "nws-slc-1",
        event: "Winter Storm Warning",
        severity: "severe",
        headline: "Heavy snow in the Wasatch",
        description: "12-18 inches expected.",
        startsAt: checkedAt,
        expiresAt: checkedAt,
        source: "NOAA NWS",
      },
    ],
    updatedAt: checkedAt,
  },
  "/v1/compare?slugs=alta%2Csnowbird": [
    { slug: "alta", name: "Alta Ski Area", snow48hCm: 28.4 },
    { slug: "snowbird", name: "Snowbird", snow48hCm: 25.0 },
  ],
  "/v1/travel/corridors": {
    corridors: [
      { id: "donner-pass-i80", name: "I-80 Donner Summit (Kingvale–Donner Lake)", provider: "caltrans", roadway: "I-80" },
      { id: "little-cottonwood-canyon", name: "Little Cottonwood Canyon", provider: "udot", roadway: "SR-210" },
      { id: "big-cottonwood-canyon", name: "Big Cottonwood Canyon", provider: "udot", roadway: "SR-190" },
      { id: "i-70-vail-pass", name: "I-70 Vail Pass & Eisenhower-Johnson Tunnel", provider: "cdot", roadway: "I-70" },
    ],
  },
  "/v1/resorts/broken/observations": "not a JSON object",
  "/v1/dashboard": {
    generatedAt: checkedAt,
    engineVersion: "0.10.4",
    mlModelVersion: "cirque-3.0-conus",
    leaders: [
      {
        slug: "alta",
        name: "Alta Ski Area",
        region: "Utah Wasatch",
        country: "US",
        midElevationM: 2945,
        snow24h: { p10Cm: 12.4, p50Cm: 18.2, p90Cm: 25.4 },
        snow48h: { p10Cm: 19.5, p50Cm: 28.4, p90Cm: 39.2 },
        snow7d: { p10Cm: 35.0, p50Cm: 51.0, p90Cm: 70.0 },
        avgSlr24h: 14.4,
        snowQuality: "blower",
        powderScore: 9.1,
        confidencePct: 86,
        currentTempC: -8.6,
        windHoldRisk: "low",
      },
      {
        slug: "snowbird",
        name: "Snowbird",
        region: "Utah Wasatch",
        country: "US",
        midElevationM: 2900,
        snow24h: { p10Cm: 11.0, p50Cm: 16.0, p90Cm: 22.0 },
        snow48h: { p10Cm: 17.0, p50Cm: 25.0, p90Cm: 34.0 },
        snow7d: { p10Cm: 30.0, p50Cm: 44.0, p90Cm: 60.0 },
        avgSlr24h: 14.0,
        snowQuality: "blower",
        powderScore: 8.8,
        confidencePct: 85,
        currentTempC: -8.0,
        windHoldRisk: "low",
      },
    ],
    totalResortsTracked: 42,
    activeStormCount: 6,
    maxSnow7dCm: 51.0,
    topResortSlug: "alta",
    summaryHeadline: "6 active storms across 42 tracked resorts; Alta Ski Area leads with 51 cm 7d.",
  },
  "/v1/dashboard?slugs=alta%2Csnowbird&limit=1": {
    generatedAt: checkedAt,
    engineVersion: "0.10.4",
    mlModelVersion: "cirque-3.0-conus",
    leaders: [
      {
        slug: "alta",
        name: "Alta Ski Area",
        snow48h: { p10Cm: 19.5, p50Cm: 28.4, p90Cm: 39.2 },
        snow7d: { p10Cm: 35.0, p50Cm: 51.0, p90Cm: 70.0 },
      },
    ],
    totalResortsTracked: 2,
    activeStormCount: 1,
    maxSnow7dCm: 51.0,
    topResortSlug: "alta",
    summaryHeadline: "1 active storm across 2 tracked resorts; Alta Ski Area leads with 51 cm 7d.",
  },
  "/v1/dashboard?slugs=broken": { unexpected: true },
};
const routeOverrides = new Map<string, (req: Request) => Response | Promise<Response>>();
let api: ReturnType<typeof Bun.serve>;
let client: Client;

beforeAll(async () => {
  api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname, search } = new URL(request.url);
      const path = pathname + search;
      requests.push(path);
      const override = routeOverrides.get(path) ?? routeOverrides.get(pathname);
      if (override) return override(request);
      if (path === "/v1/travel/corridors/service-unavailable") return new Response(null, { status: 503 });
      if (path === "/v1/resorts/malformed-json/forecast") {
        return new Response("{not valid json", { status: 200, headers: { "content-type": "application/json" } });
      }
      if (path === "/v1/resorts/invalid-utf8/forecast") {
        return new Response(new Uint8Array([0xff, 0xfe, 0xfd]), { status: 200, headers: { "content-type": "application/json" } });
      }
      return path in fixtures ? Response.json(fixtures[path]) : Response.json({}, { status: 404 });
    },
  });
  client = new Client({ name: "cirque-fixture-client", version: "0.1.0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
    env: { CIRQUE_API_ORIGIN: api.url.origin },
  }));
});

afterAll(async () => {
  await client?.close();
  await api?.stop(true);
});

test("stdio negotiates and lists all twelve read-only tools", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    "compare_resorts",
    "evaluate_powder_alerts",
    "get_accuracy_summary",
    "get_point_forecast",
    "get_resort_alerts",
    "get_resort_forecast",
    "get_resort_observations",
    "get_resort_track_record",
    "get_snow_dashboard",
    "get_travel_corridor",
    "list_travel_corridors",
    "search_resorts",
  ]);
  expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
  expect(tools.every((tool) => typeof tool.title === "string" && tool.title.length > 0)).toBe(true);
  const forecastTool = tools.find((tool) => tool.name === "get_resort_forecast");
  expect(forecastTool?._meta?.["openai/outputTemplate"]).toBe("ui://widget/forecast-card.html");
  const dashboardTool = tools.find((tool) => tool.name === "get_snow_dashboard");
  expect(dashboardTool?._meta?.["openai/outputTemplate"]).toBe("ui://widget/snow-dashboard.html");
});

test("stdio exposes Cirque resources, templates, completions, and prompts", async () => {
  const { resources } = await client.listResources();
  expect(resources.map((r) => r.uri).sort()).toEqual([
    "cirque://accuracy/summary",
    "cirque://research/paper",
    "cirque://resorts/catalog",
    "ui://widget/forecast-card.html",
    "ui://widget/snow-dashboard.html",
  ]);
  const widget = await client.readResource({ uri: "ui://widget/forecast-card.html" });
  expect(widget.contents[0]?.mimeType).toBe("text/html+skybridge");
  const widgetText = widget.contents[0] && "text" in widget.contents[0] ? widget.contents[0].text : "";
  expect(widgetText).toContain("openai:set_globals");
  expect(widgetText).not.toContain("innerHTML");
  expect(widgetText).toContain("briefing.headline");
  expect(widgetText).toContain("snow48h.p50Cm");
  expect(widgetText).not.toContain("briefing.summary");
  expect(widgetText).not.toContain("snow48hCm");

  const dashWidget = await client.readResource({ uri: "ui://widget/snow-dashboard.html" });
  expect(dashWidget.contents[0]?.mimeType).toBe("text/html+skybridge");
  const dashText = dashWidget.contents[0] && "text" in dashWidget.contents[0] ? dashWidget.contents[0].text : "";
  expect(dashText).toContain("openai:set_globals");
  expect(dashText).not.toContain("innerHTML");
  expect(dashText).toContain("snow48h.p50Cm");
  expect(dashText).toContain("snow7d.p50Cm");
  expect(dashText).not.toContain("snow48hCm");
  expect(dashText).not.toContain("snow7dCm");

  // Execute both widget scripts in a minimal DOM stub to verify contract fields and XSS safety at runtime.
  const runWidgetScript = (html: string, openai: Record<string, unknown>, rootIds: string[]) => {
    const match = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(match).not.toBeNull();
    const htmlWithoutScript = html.replace(/<script>[\s\S]*?<\/script>/g, "");
    for (const id of rootIds) {
      expect(htmlWithoutScript).toContain(`id="${id}"`);
    }
    type MockEl = {
      tag: string;
      className: string;
      textContent: string;
      children: MockEl[];
      onclick: (() => void) | null;
      appendChild(child: MockEl): MockEl;
      append(...nodes: MockEl[]): void;
      replaceChildren(...nodes: MockEl[]): void;
      set innerHTML(_v: string);
    };
    const makeEl = (tag: string): MockEl => {
      const node: MockEl = {
        tag,
        className: "",
        textContent: "",
        children: [],
        onclick: null,
        appendChild(child) {
          this.children.push(child);
          return child;
        },
        append(...nodes) {
          this.children.push(...nodes);
        },
        replaceChildren(...nodes) {
          this.children = [...nodes];
        },
        set innerHTML(_v: string) {
          throw new Error("Unsafe innerHTML write detected");
        },
      };
      return node;
    };
    const elements = new Map<string, MockEl>(rootIds.map((id) => [id, makeEl("div")]));
    const doc = {
      documentElement: { dataset: {} as Record<string, string> },
      getElementById: (id: string) => elements.get(id) ?? null,
      createElement: (tag: string) => makeEl(tag),
    };
    const win = {
      openai,
      addEventListener: () => {},
    };
    new Function("window", "document", match![1])(win, doc);
    return elements;
  };

  const xss = '<img src=x onerror="window.__xss=1">';
  const followUps: Array<{ prompt: string }> = [];
  const openedUrls: Array<{ href: string }> = [];
  const forecastEls = runWidgetScript(
    widgetText,
    {
      theme: "dark",
      sendFollowUpMessage: (msg: { prompt: string }) => followUps.push(msg),
      openExternal: (arg: { href: string }) => openedUrls.push(arg),
      toolOutput: {
        data: {
          resortSlug: "alta",
          resortName: xss,
          briefing: { headline: "18 cm of cold-smoke Utah powder" },
        },
      },
      toolResponseMetadata: {
        resortUrl: "https://cirque.ski/forecast/alta",
        bands: {
          base: { snow48h: { p50Cm: 21.0 }, snowQuality: xss },
          mid: { snow7d: { p50Cm: 51.0 } },
          summit: { snowQuality: xss },
        },
      },
    },
    ["name", "summary", "bands", "btn-obs", "btn-open"],
  );
  expect(forecastEls.get("name")?.textContent).toBe(xss);
  expect(forecastEls.get("summary")?.textContent).toBe("18 cm of cold-smoke Utah powder");
  expect(forecastEls.get("bands")?.children.map((c) => c.children.map((n) => n.textContent))).toEqual([
    ["base", "21 cm / 48h"],
    ["mid", "51 cm / 7d"],
    ["summit", xss],
  ]);
  forecastEls.get("btn-obs")?.onclick?.();
  forecastEls.get("btn-open")?.onclick?.();
  expect(followUps).toEqual([{ prompt: `Check SNOTEL observations and travel corridor for ${xss}` }]);
  expect(openedUrls).toEqual([{ href: "https://cirque.ski/forecast/alta" }]);

  // Unsafe meta.resortUrl (non-cirque.ski origin or javascript:) must fall back to encoded slug URL.
  const fallbackUrls: Array<{ href: string }> = [];
  for (const unsafeUrl of ["javascript:alert(1)", "https://evil.example/phish", undefined]) {
    const els = runWidgetScript(
      widgetText,
      {
        theme: "dark",
        openExternal: (arg: { href: string }) => fallbackUrls.push(arg),
        toolOutput: { data: { resortSlug: "alta/bad slug?x=1", briefing: { headline: "Test" } } },
        toolResponseMetadata: unsafeUrl ? { resortUrl: unsafeUrl } : {},
      },
      ["name", "summary", "bands", "btn-obs", "btn-open"],
    );
    els.get("btn-open")?.onclick?.();
  }
  expect(fallbackUrls).toEqual([
    { href: "https://cirque.ski/forecast/alta%2Fbad%20slug%3Fx%3D1" },
    { href: "https://cirque.ski/forecast/alta%2Fbad%20slug%3Fx%3D1" },
    { href: "https://cirque.ski/forecast/alta%2Fbad%20slug%3Fx%3D1" },
  ]);

  const dashFollowUps: Array<{ prompt: string }> = [];
  const dashEls = runWidgetScript(
    dashText,
    {
      theme: "light",
      sendFollowUpMessage: (msg: { prompt: string }) => dashFollowUps.push(msg),
      toolOutput: {
        data: {
          leaders: [
            { slug: "alta", name: xss, snow48h: { p50Cm: 28.4 }, snow7d: { p50Cm: 51.0 } },
            { slug: "snowbird", name: "Snowbird", snow7d: { p50Cm: 44.0 } },
          ],
        },
      },
    },
    ["rows"],
  );
  expect(dashEls.get("rows")?.children.map((row) => row.children.map((n) => n.textContent))).toEqual([
    [xss, "28.4 cm / 48h"],
    ["Snowbird", "44 cm / 7d"],
  ]);
  dashEls.get("rows")?.children[0]?.onclick?.();
  dashEls.get("rows")?.children[1]?.onclick?.();
  expect(dashFollowUps).toEqual([
    { prompt: `Show full Base/Mid/Summit forecast for ${xss}` },
    { prompt: "Show full Base/Mid/Summit forecast for Snowbird" },
  ]);

  const { resourceTemplates } = await client.listResourceTemplates();
  expect(resourceTemplates.map((t) => t.uriTemplate).sort()).toEqual([
    "cirque://corridors/{corridor}",
    "cirque://resorts/{slug}/forecast",
    "cirque://resorts/{slug}/observations",
  ]);

  const paper = await client.readResource({ uri: "cirque://research/paper" });
  const first = paper.contents[0];
  expect(first && "text" in first ? first.text : "").toContain("Cirque-3.0-Edge-CONUS");

  const { prompts } = await client.listPrompts();
  expect(prompts.map((p) => p.name).sort()).toEqual([
    "compare-resorts",
    "explain-forecast-physics",
    "plan-powder-trip",
  ]);
  const prompt = await client.getPrompt({ name: "plan-powder-trip", arguments: { region: "Wasatch", days: "4" } });
  expect(JSON.stringify(prompt.messages)).toContain("Wasatch");

  const completion = await client.complete({
    ref: { type: "ref/prompt", name: "plan-powder-trip" },
    argument: { name: "region", value: "Was" },
  });
  expect(completion.completion.values).toContain("Wasatch");
});

test("search passes a single encoded query to the API", async () => {
  const result = await client.callTool({ name: "search_resorts", arguments: { query: "Alta & Snowbird" } });
  expect((result.structuredContent as Record<string, unknown> | undefined)?.data).toEqual({ results: fixtures["/v1/resorts/search?q=Alta+%26+Snowbird"] });
  expect(requests).toContain("/v1/resorts/search?q=Alta+%26+Snowbird");
});

test("forecast returns the briefing and model provenance, and bounds _meta.bands without hourly/daily arrays", async () => {
  const result = await client.callTool({ name: "get_resort_forecast", arguments: { resort: "alta" } });
  const data = (result.structuredContent as Record<string, unknown> | undefined)?.data as Record<string, unknown>;
  expect(data).toMatchObject({
    resortSlug: "alta",
    resortName: "Alta Ski Area",
    briefing: { headline: expect.stringContaining("18 cm of cold-smoke") },
    provenance: { generatedAt: checkedAt },
  });
  expect("bands" in data).toBe(false);

  const meta = result._meta as Record<string, unknown> | undefined;
  expect(meta?.resortUrl).toBe("https://cirque.ski/forecast/alta");
  const metaBands = meta?.bands as Record<string, Record<string, unknown>>;
  expect(metaBands.base).toMatchObject({
    band: "base",
    elevationM: 2600,
    snow48h: { p50Cm: 21.0 },
    snow7d: { p50Cm: 39.0 },
    currentTempC: -6.2,
  });
  expect(metaBands.mid).toMatchObject({
    band: "mid",
    elevationM: 2945,
    snow48h: { p50Cm: 28.4 },
    snow7d: { p50Cm: 51.0 },
    currentTempC: -8.6,
  });
  expect(metaBands.summit).toMatchObject({
    band: "summit",
    elevationM: 3374,
    snow48h: { p50Cm: 33.5 },
    snow7d: { p50Cm: 60.5 },
    currentTempC: -11.4,
  });
  for (const bandKey of ["base", "mid", "summit"]) {
    expect("hourly" in metaBands[bandKey]).toBe(false);
    expect("daily" in metaBands[bandKey]).toBe(false);
  }
  const totalBytes = new TextEncoder().encode(
    JSON.stringify(result.structuredContent) + JSON.stringify(result._meta),
  ).byteLength;
  expect(totalBytes).toBeLessThan(32 * 1024);

  // Confirm boundedOutput includes _meta bytes: same structuredContent (<= 32 KiB) passes without bands,
  // but exceeds 32 KiB when _meta.bands pushes structuredContent + _meta over MAX_RESULT_BYTES.
  const withoutBands = await client.callTool({ name: "get_resort_forecast", arguments: { resort: "near-limit-no-bands" } });
  expect(withoutBands.isError).toBeFalsy();
  const structuredBytes = new TextEncoder().encode(JSON.stringify(withoutBands.structuredContent)).byteLength;
  expect(structuredBytes).toBeLessThanOrEqual(32 * 1024);

  const withBandsOverLimit = await client.callTool({ name: "get_resort_forecast", arguments: { resort: "near-limit-with-bands" } });
  expect(withBandsOverLimit.isError).toBe(true);
  expect(withBandsOverLimit.structuredContent).toMatchObject({ status: "unknown", reason: "response_too_large" });
});

test("station observations preserve their observation update timestamp", async () => {
  const result = await client.callTool({ name: "get_resort_observations", arguments: { resort: "alta" } });
  expect((result.structuredContent as Record<string, unknown> | undefined)?.data).toMatchObject({ updatedAt: checkedAt });
});

test("a corridor result preserves upstream evidence and independent statuses without interpretation", async () => {
  const result = await client.callTool({ name: "get_travel_corridor", arguments: { corridor: "little-cottonwood-canyon" } });
  expect((result.structuredContent as Record<string, unknown> | undefined)?.data).toEqual(corridor);
  expect((result.structuredContent as Record<string, unknown> | undefined)?.source).toMatchObject({
    url: expect.stringMatching(/\/v1\/travel\/corridors\/little-cottonwood-canyon$/),
    retrievedAt: expect.any(String),
  });
});

test("missing and malformed travel responses fail closed with alerts section", async () => {
  for (const [id, reason] of [
    ["unconfigured-corridor", "not_found"],
    ["big-cottonwood-canyon", "invalid_response"],
    ["bad-alerts-null", "invalid_response"],
    ["bad-alerts-string", "invalid_response"],
    ["bad-alerts-no-status", "invalid_response"],
    ["service-unavailable", "upstream_unavailable"],
  ]) {
    const result = await client.callTool({ name: "get_travel_corridor", arguments: { corridor: id } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      status: "unknown", reason, corridor: { id }, road: { status: "unknown" },
      traction: { status: "unknown" }, closure: { status: "unknown" }, alerts: { status: "unknown" },
    });
  }
});

test("malformed resort response, invalid JSON, and invalid UTF-8 on HTTP 200 report invalid_response", async () => {
  const result = await client.callTool({ name: "get_resort_observations", arguments: { resort: "broken" } });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ status: "unknown", reason: "invalid_response" });

  const malformedJson = await client.callTool({ name: "get_resort_forecast", arguments: { resort: "malformed-json" } });
  expect(malformedJson.isError).toBe(true);
  expect(malformedJson.structuredContent).toMatchObject({ status: "unknown", reason: "invalid_response" });

  const invalidUtf8 = await client.callTool({ name: "get_resort_forecast", arguments: { resort: "invalid-utf8" } });
  expect(invalidUtf8.isError).toBe(true);
  expect(invalidUtf8.structuredContent).toMatchObject({ status: "unknown", reason: "invalid_response" });
});

test("unsafe route identifiers never reach the backend", async () => {
  const count = requests.length;
  for (const candidate of ["../../health", "//example.com", "alta%2fobservations"]) {
    const result = await client.callTool({
      name: "get_travel_corridor", arguments: { corridor: candidate },
    }).catch(() => ({ isError: true }));
    expect(result.isError).toBe(true);
  }
  expect(requests).toHaveLength(count);
});

test("get_snow_dashboard fetches /v1/dashboard with optional slugs (string or array) and limit", async () => {
  const defaultRes = await client.callTool({ name: "get_snow_dashboard", arguments: {} });
  expect((defaultRes.structuredContent as Record<string, unknown> | undefined)?.data).toMatchObject({
    topResortSlug: "alta",
    totalResortsTracked: 42,
  });

  const arrayRes = await client.callTool({
    name: "get_snow_dashboard",
    arguments: { slugs: ["alta", "snowbird"], limit: 1 },
  });
  expect((arrayRes.structuredContent as Record<string, unknown> | undefined)?.data).toMatchObject({
    totalResortsTracked: 2,
    leaders: [{ slug: "alta", name: "Alta Ski Area", snow48h: { p50Cm: 28.4 }, snow7d: { p50Cm: 51.0 } }],
  });

  const csvRes = await client.callTool({
    name: "get_snow_dashboard",
    arguments: { slugs: "alta, snowbird", limit: 1 },
  });
  expect((csvRes.structuredContent as Record<string, unknown> | undefined)?.data).toMatchObject({
    totalResortsTracked: 2,
    leaders: [{ slug: "alta", name: "Alta Ski Area", snow48h: { p50Cm: 28.4 }, snow7d: { p50Cm: 51.0 } }],
  });

  const malformed = await client.callTool({
    name: "get_snow_dashboard",
    arguments: { slugs: "broken" },
  });
  expect(malformed.isError).toBe(true);
  expect(malformed.structuredContent).toMatchObject({ status: "unknown", reason: "invalid_response" });
});

test("travel corridor never surfaces raw internal reason codes, tool or resource", async () => {
  const forbidden = /no_qualified|feed_unavailable|keyless|timestamped_bulletin/;
  const tool = await client.callTool({ name: "get_travel_corridor", arguments: { corridor: "donner-pass-i80" } });
  expect(JSON.stringify(tool)).not.toMatch(forbidden);
  const data = (tool.structuredContent as { data: Record<string, Record<string, unknown>> }).data;
  for (const section of ["road", "traction", "closure", "alerts"]) {
    expect(data[section]?.status).toBe("unknown");
    expect(data[section]?.reason).toContain("not clear or open");
  }
  expect(data.traction?.source).toEqual({ url: "https://orders.example", updatedAt: null });

  const resource = await client.readResource({ uri: "cirque://corridors/donner-pass-i80" });
  const first = resource.contents[0];
  expect(first && "text" in first ? first.text : "").not.toMatch(forbidden);

  const liveQualified = await client.callTool({ name: "get_travel_corridor", arguments: { corridor: "i-70-vail-pass" } });
  expect(JSON.stringify(liveQualified)).not.toMatch(/no_active_|checkpoint_data_/);
  const liveData = (liveQualified.structuredContent as { data: Record<string, Record<string, unknown>> }).data;
  expect(liveData.closure?.reason).toContain("no active closure");
  expect(liveData.closure?.reason).not.toContain("No qualified public source");
  expect(liveData.alerts?.reason).toContain("no active alerts");
  expect(liveData.alerts?.reason).toContain("status remains unknown, not confirmed clear");
  expect(liveData.alerts?.reason).not.toContain("No qualified public source");
  expect(liveData.traction?.reason).toContain("checkpoints");
  expect(liveData.traction?.reason).not.toContain("No qualified public source");
});

test("failure results carry a plain-language message beside the stable reason", async () => {
  const missing = await client.callTool({ name: "get_travel_corridor", arguments: { corridor: "no-such-corridor" } });
  expect(missing.structuredContent).toMatchObject({ reason: "not_found", message: expect.stringContaining("no record") });
  const broken = await client.callTool({ name: "get_resort_observations", arguments: { resort: "broken" } });
  expect(broken.structuredContent).toMatchObject({ reason: "invalid_response", message: expect.any(String) });
  const bad = await client.readResource({ uri: "cirque://corridors/Bad_ID" });
  const first = bad.contents[0];
  expect(JSON.parse(first && "text" in first ? first.text : "{}")).toMatchObject({
    reason: "invalid_corridor", message: expect.stringContaining("not valid"),
  });
});

test("accuracy resource reports the live cirque-3.0-conus / cirque-3.0-global models", async () => {
  const res = await client.readResource({ uri: "cirque://accuracy/summary" });
  const first = res.contents[0];
  const summary = JSON.parse(first && "text" in first ? first.text : "{}");
  expect(summary.models).toBe("cirque-3.0-conus / cirque-3.0-global");
  expect(summary.holdoutConus).toMatchObject({ model: "Cirque-3.0-Edge-CONUS", crpsCm: 2.7, maeCm: 4.29 });
  expect(summary.holdoutGlobal).toMatchObject({ model: "Cirque-3.0-Edge-Global", crpsCm: 3.15, maeCm: 4.75 });
  expect(summary.liveSummary).toEqual({ verified: 12 });
  expect(JSON.stringify(summary)).not.toMatch(/Cirque-1\.[46]/);
});

test("travel tool and corridor completion advertise every supported corridor", async () => {
  const { tools } = await client.listTools();
  const description = tools.find((tool) => tool.name === "get_travel_corridor")?.description ?? "";
  for (const id of ["donner-pass-i80", "little-cottonwood-canyon", "big-cottonwood-canyon", "i-70-vail-pass"]) {
    expect(description).toContain(id);
  }
  const completion = await client.complete({
    ref: { type: "ref/resource", uri: "cirque://corridors/{corridor}" },
    argument: { name: "corridor", value: "donner" },
  });
  expect(completion.completion.values).toEqual(["donner-pass-i80"]);

  const vailCompletion = await client.complete({
    ref: { type: "ref/resource", uri: "cirque://corridors/{corridor}" },
    argument: { name: "corridor", value: "vail" },
  });
  expect(vailCompletion.completion.values).toEqual(["i-70-vail-pass"]);
});

test("new parity tools: get_point_forecast, get_resort_alerts, compare_resorts, list_travel_corridors, get_accuracy_summary", async () => {
  const pointRes = await client.callTool({
    name: "get_point_forecast",
    arguments: { lat: 40.5885, lon: -111.637, elevationM: 2945, name: "Twin Peaks" },
  });
  expect(pointRes.isError).toBeFalsy();
  const pointData = (pointRes.structuredContent as { data: Record<string, unknown> }).data;
  expect(pointData.resortSlug).toBe("point-40.58--111.64");
  const pointBands = pointData.bands as Record<string, Record<string, unknown>>;
  expect(pointBands.base?.elevationM).toBe(2545);
  expect(pointBands.mid?.elevationM).toBe(2945);
  expect(pointBands.summit?.elevationM).toBe(3395);
  for (const bandKey of ["base", "mid", "summit"]) {
    expect("hourly" in pointBands[bandKey]).toBe(false);
    expect("daily" in pointBands[bandKey]).toBe(false);
  }
  expect((pointRes._meta as { bands?: { mid?: { elevationM?: number } } })?.bands?.mid?.elevationM).toBe(2945);

  const alertsRes = await client.callTool({
    name: "get_resort_alerts",
    arguments: { resort: "alta" },
  });
  expect(alertsRes.isError).toBeFalsy();
  expect((alertsRes.structuredContent as { data: { alerts: Array<{ event: string }> } }).data.alerts[0]?.event).toBe(
    "Winter Storm Warning",
  );

  const compareRes = await client.callTool({
    name: "compare_resorts",
    arguments: { slugs: ["alta", "snowbird"] },
  });
  expect(compareRes.isError).toBeFalsy();
  expect((compareRes.structuredContent as { data: { results: Array<{ slug: string }> } }).data.results.map((r) => r.slug)).toEqual([
    "alta",
    "snowbird",
  ]);

  const corridorsRes = await client.callTool({
    name: "list_travel_corridors",
    arguments: {},
  });
  expect(corridorsRes.isError).toBeFalsy();
  expect(
    (corridorsRes.structuredContent as { data: { corridors: Array<{ id: string }> } }).data.corridors.map((c) => c.id),
  ).toContain("i-70-vail-pass");

  const accuracyRes = await client.callTool({
    name: "get_accuracy_summary",
    arguments: {},
  });
  expect(accuracyRes.isError).toBeFalsy();
  const accData = (accuracyRes.structuredContent as {
    data: { models: string; scorecard: { benchmarkName: string }; liveSummary: { verified: number } };
  }).data;
  expect(accData.models).toBe("cirque-3.0-conus / cirque-3.0-global");
  expect(accData.scorecard.benchmarkName).toBe("CirqueBench-CONUS-v3");
  expect(accData.liveSummary).toEqual({ verified: 12 });
});

test("evaluate_powder_alerts applies the shared powder alert semantics to compare results", async () => {
  const entry = (slug: string, p50Cm: number, powderScore: number) => ({
    slug,
    name: slug,
    snow24h: { p10Cm: 0, p50Cm, p90Cm: 60 },
    powderScore,
  });
  const queries: string[] = [];
  routeOverrides.clear();
  routeOverrides.set("/v1/compare", (req) => {
    queries.push(new URL(req.url).search);
    return Response.json([
      entry("at-threshold", 15, 7.5),
      entry("deep", 30, 9),
      entry("deep-but-poor", 40, 7.4),
      entry("great-but-thin", 14.9, 9.5),
      { slug: "malformed", powderScore: "high" },
    ]);
  });
  try {
    const wildcard = await client.callTool({
      name: "evaluate_powder_alerts",
      arguments: { rules: [{}] },
    });
    expect(wildcard.isError).toBeFalsy();
    const data = (wildcard.structuredContent as { data: { evaluated: number; matches: Array<{ slug: string; matchedRuleIds: string[] }> } }).data;
    expect(data.evaluated).toBe(4);
    expect(data.matches.map((m) => m.slug)).toEqual(["deep", "at-threshold"]);
    expect(data.matches[0]?.matchedRuleIds).toEqual(["rule-1"]);
    expect(queries[0]).toBe("");

    const scoped = await client.callTool({
      name: "evaluate_powder_alerts",
      arguments: {
        rules: [
          { id: "a", resortSlug: "deep" },
          { id: "off", resortSlug: "at-threshold", isEnabled: false },
        ],
      },
    });
    const scopedData = (scoped.structuredContent as { data: { matches: Array<{ slug: string }> } }).data;
    expect(scopedData.matches.map((m) => m.slug)).toEqual(["deep"]);
    expect(queries[1]).toBe("?slugs=deep");

    const disabled = await client.callTool({
      name: "evaluate_powder_alerts",
      arguments: { rules: [{ isEnabled: false }] },
    });
    expect((disabled.structuredContent as { data: { matches: unknown[] } }).data.matches).toEqual([]);

    const invalid = await client
      .callTool({ name: "evaluate_powder_alerts", arguments: { rules: [{ minPowderScore: 99 }] } })
      .catch(() => ({ isError: true }));
    expect(invalid.isError).toBe(true);

    const boundCases: Array<[string, Record<string, unknown>[], boolean]> = [
      ["200 snow ok", [{ minSnow24hCm: 200 }], false],
      ["200.1 snow rejected", [{ minSnow24hCm: 200.1 }], true],
      ["id length 64 ok", [{ id: "a".repeat(64) }], false],
      ["id length 65 rejected", [{ id: "a".repeat(65) }], true],
      ["20 rules ok", Array.from({ length: 20 }, () => ({})), false],
      ["21 rules rejected", Array.from({ length: 21 }, () => ({})), true],
    ];
    for (const [label, rules, rejected] of boundCases) {
      const res = await client.callTool({ name: "evaluate_powder_alerts", arguments: { rules } }).catch(() => ({ isError: true }));
      expect(Boolean(res.isError), label).toBe(rejected);
    }

    routeOverrides.set("/v1/compare", () => new Response("upstream error", { status: 503 }));
    const down = await client.callTool({ name: "evaluate_powder_alerts", arguments: { rules: [{}] } });
    expect(down.isError).toBe(true);
    expect(down.structuredContent).toMatchObject({ status: "unknown", reason: "upstream_unavailable" });
  } finally {
    routeOverrides.clear();
  }
});

test("evaluate_powder_alerts compares every scoped resort across requests and fails closed", async () => {
  const entry = (slug: string) => ({
    slug,
    name: slug,
    snow24h: { p10Cm: 0, p50Cm: 30, p90Cm: 60 },
    powderScore: 9,
  });
  const rules = Array.from({ length: 16 }, (_, i) => ({
    id: `rule-${i + 1}`,
    resortSlug: `resort-${i + 1}`,
  }));
  const slugsOf = (req: Request) =>
    (new URL(req.url).searchParams.get("slugs") ?? "").split(",").filter(Boolean);
  const requested: string[][] = [];
  routeOverrides.clear();
  routeOverrides.set("/v1/compare", (req) => {
    requested.push(slugsOf(req));
    return Response.json(slugsOf(req).map(entry));
  });
  try {
    const res = await client.callTool({ name: "evaluate_powder_alerts", arguments: { rules } });
    expect(res.isError).toBeFalsy();
    // Rules scoped to more resorts than one compare request allows must all be compared.
    expect(requested).toEqual([
      rules.slice(0, 15).map((rule) => rule.resortSlug),
      ["resort-16"],
    ]);
    const { data, source } = res.structuredContent as {
      data: { evaluated: number; matches: Array<{ slug: string; matchedRuleIds: string[] }> };
      source: { urls: string[]; retrievedAt: string };
    };
    expect(data.evaluated).toBe(16);
    expect(data.matches).toHaveLength(16);
    expect(data.matches.at(-1)).toMatchObject({ slug: "resort-16", matchedRuleIds: ["rule-16"] });
    expect(source.urls).toHaveLength(2);

    // One failed request must fail the call rather than answer for only part of the rules.
    routeOverrides.set("/v1/compare", (req) =>
      slugsOf(req).includes("resort-16")
        ? new Response("upstream error", { status: 503 })
        : Response.json(slugsOf(req).map(entry)),
    );
    const partial = await client.callTool({ name: "evaluate_powder_alerts", arguments: { rules } });
    expect(partial.isError).toBe(true);
    expect(partial.structuredContent).toMatchObject({ status: "unknown", reason: "upstream_unavailable" });
  } finally {
    routeOverrides.clear();
  }
});

test("get_resort_track_record refuses a record that does not say what it was compared with", async () => {
  const record = { resortSlug: "alta", headline: "3 of 4 snow days landed in the forecast range.", days: [] };
  routeOverrides.set("/v1/resorts/alta/track-record", () => Response.json(record));
  try {
    const result = await client.callTool({ name: "get_resort_track_record", arguments: { resort: "alta" } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ status: "unknown", reason: "invalid_response" });
    expect(JSON.stringify(result)).not.toContain("3 of 4");
  } finally {
    routeOverrides.clear();
  }
});

test("parity tools handle upstream 5xx and invalid JSON across all five endpoints", async () => {
  const parityCases: Array<{
    name: string;
    arguments: Record<string, unknown>;
    routes: string[];
  }> = [
    {
      name: "get_point_forecast",
      arguments: { lat: 40.5885, lon: -111.637, elevationM: 2945, name: "Twin Peaks" },
      routes: ["/v1/forecast/point"],
    },
    {
      name: "get_resort_alerts",
      arguments: { resort: "alta" },
      routes: ["/v1/resorts/alta/alerts"],
    },
    {
      name: "compare_resorts",
      arguments: { slugs: ["alta", "snowbird"] },
      routes: ["/v1/compare"],
    },
    {
      name: "list_travel_corridors",
      arguments: {},
      routes: ["/v1/travel/corridors"],
    },
    {
      name: "get_accuracy_summary",
      arguments: {},
      routes: ["/v1/accuracy", "/v1/accuracy/live-summary"],
    },
  ];

  try {
    for (const item of parityCases) {
      routeOverrides.clear();
      for (const route of item.routes) {
        routeOverrides.set(route, () => new Response("upstream error", { status: 503 }));
      }
      const res5xx = await client.callTool({ name: item.name, arguments: item.arguments });
      expect(res5xx.isError).toBe(true);
      expect(res5xx.structuredContent).toMatchObject({
        status: "unknown",
        reason: "upstream_unavailable",
      });

      routeOverrides.clear();
      for (const route of item.routes) {
        routeOverrides.set(
          route,
          () => new Response("{not valid json", { status: 200, headers: { "content-type": "application/json" } }),
        );
      }
      const resBadJson = await client.callTool({ name: item.name, arguments: item.arguments });
      expect(resBadJson.isError).toBe(true);
      expect(resBadJson.structuredContent).toMatchObject({
        status: "unknown",
        reason: "invalid_response",
      });
    }

    // Partial failure in get_accuracy_summary degrades liveSummary to null while keeping scorecard.
    routeOverrides.clear();
    routeOverrides.set("/v1/accuracy/live-summary", () => new Response(null, { status: 502 }));
    const partialAcc = await client.callTool({ name: "get_accuracy_summary", arguments: {} });
    expect(partialAcc.isError).toBeFalsy();
    expect((partialAcc.structuredContent as { data: { liveSummary: unknown; scorecard: unknown } }).data.liveSummary).toBeNull();
    expect((partialAcc.structuredContent as { data: { scorecard: { benchmarkName?: string } } }).data.scorecard.benchmarkName).toBe(
      "CirqueBench-CONUS-v3",
    );
  } finally {
    routeOverrides.clear();
  }
});

test("parity tool get_point_forecast times out cleanly with upstream_unavailable", async () => {
  try {
    routeOverrides.set(
      "/v1/forecast/point",
      () => new Promise((resolve) => setTimeout(() => resolve(Response.json({})), 8_000)),
    );
    const res = await client.callTool({
      name: "get_point_forecast",
      arguments: { lat: 40.5885, lon: -111.637 },
    });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toMatchObject({
      status: "unknown",
      reason: "upstream_unavailable",
    });
  } finally {
    routeOverrides.clear();
  }
}, 15_000);

test("MCP resources are bounded, include source/reason, and fail closed", async () => {
  try {
    const forecastRes = await client.readResource({ uri: "cirque://resorts/alta/forecast" });
    const forecastText = forecastRes.contents[0] && "text" in forecastRes.contents[0] ? forecastRes.contents[0].text : "";
    expect(new TextEncoder().encode(forecastText).byteLength).toBeLessThan(32 * 1024);
    const forecastJson = JSON.parse(forecastText) as {
      source?: { url?: string };
      resortSlug?: string;
      bands?: { mid?: { hourly?: unknown; daily?: unknown; elevationM?: number } };
    };
    expect(forecastJson.source?.url).toContain("/v1/resorts/alta/forecast");
    expect(forecastJson.resortSlug).toBe("alta");
    expect(forecastJson.bands?.mid?.elevationM).toBe(2945);
    expect(forecastJson.bands?.mid?.hourly).toBeUndefined();
    expect(forecastJson.bands?.mid?.daily).toBeUndefined();

    const obsRes = await client.readResource({ uri: "cirque://resorts/alta/observations" });
    const obsJson = JSON.parse(obsRes.contents[0] && "text" in obsRes.contents[0] ? obsRes.contents[0].text : "{}");
    expect(obsJson.source?.url).toContain("/v1/resorts/alta/observations");
    expect(obsJson.updatedAt).toBe(checkedAt);

    const catRes = await client.readResource({ uri: "cirque://resorts/catalog" });
    const catJson = JSON.parse(catRes.contents[0] && "text" in catRes.contents[0] ? catRes.contents[0].text : "{}");
    expect(catJson.source?.url).toContain("/v1/dashboard");
    expect(catJson.totalResortsTracked).toBe(42);

    // Malformed & invalid corridor resources fail closed with 4-section status: "unknown".
    for (const uri of [
      "cirque://corridors/big-cottonwood-canyon",
      "cirque://corridors/Bad_ID",
      "cirque://corridors/no-such-corridor",
    ]) {
      const res = await client.readResource({ uri });
      const parsed = JSON.parse(res.contents[0] && "text" in res.contents[0] ? res.contents[0].text : "{}");
      expect(parsed.status).toBe("unknown");
      for (const section of ["road", "traction", "closure", "alerts"]) {
        expect(parsed[section]).toEqual({ status: "unknown" });
      }
    }

    // Upstream 503 on catalog and accuracy summary preserves reason and status: "unknown".
    routeOverrides.set("/v1/dashboard", () => new Response(null, { status: 503 }));
    const catErr = await client.readResource({ uri: "cirque://resorts/catalog" });
    expect(JSON.parse(catErr.contents[0] && "text" in catErr.contents[0] ? catErr.contents[0].text : "{}")).toMatchObject({
      status: "unknown",
      reason: "upstream_unavailable",
    });

    routeOverrides.set("/v1/accuracy/live-summary", () => new Response(null, { status: 429 }));
    const accErr = await client.readResource({ uri: "cirque://accuracy/summary" });
    expect(JSON.parse(accErr.contents[0] && "text" in accErr.contents[0] ? accErr.contents[0].text : "{}")).toMatchObject({
      liveSummary: { status: "unknown", reason: "rate_limited" },
    });
  } finally {
    routeOverrides.clear();
  }
});

test("429 rate limiting, Content-Length pre-check, completions, and tool error parity", async () => {
  try {
    routeOverrides.set("/v1/resorts/alta/alerts", () => new Response("slow down", { status: 429 }));
    const rateLimited = await client.callTool({ name: "get_resort_alerts", arguments: { resort: "alta" } });
    expect(rateLimited.isError).toBe(true);
    expect(rateLimited.structuredContent).toMatchObject({
      status: "unknown",
      reason: "rate_limited",
      message: expect.stringContaining("rate-limiting"),
    });

    // completeResortSlug skips null/undefined slugs and caps query length.
    routeOverrides.set("/v1/resorts/search", () => Response.json([{ slug: null }, { slug: undefined }, { slug: "alta" }]));
    const comp = await client.complete({
      ref: { type: "ref/resource", uri: "cirque://resorts/{slug}/forecast" },
      argument: { name: "slug", value: "al" },
    });
    expect(comp.completion.values).toEqual(["alta"]);

    const longComp = await client.complete({
      ref: { type: "ref/resource", uri: "cirque://resorts/{slug}/forecast" },
      argument: { name: "slug", value: "a".repeat(120) },
    });
    expect(longComp.completion.values).toEqual([]);

    // get_travel_corridor sets isError: true on fail-closed unknown responses.
    const missingCorridor = await client.callTool({ name: "get_travel_corridor", arguments: { corridor: "no-such-corridor" } });
    expect(missingCorridor.isError).toBe(true);

    // get_accuracy_summary preserves partial and dual failure details.
    routeOverrides.set("/v1/accuracy/live-summary", () => new Response(null, { status: 502 }));
    const partialAcc = await client.callTool({ name: "get_accuracy_summary", arguments: {} });
    expect((partialAcc.structuredContent as { data: { errors?: { liveSummary?: { reason: string } } } }).data.errors?.liveSummary?.reason).toBe(
      "upstream_unavailable",
    );

    routeOverrides.set("/v1/accuracy", () => new Response(null, { status: 429 }));
    const dualAcc = await client.callTool({ name: "get_accuracy_summary", arguments: {} });
    expect(dualAcc.isError).toBe(true);
    expect(dualAcc.structuredContent).toMatchObject({
      status: "unknown",
      errors: {
        scorecard: { reason: "rate_limited" },
        liveSummary: { reason: "upstream_unavailable" },
      },
    });

    // Widget HTML handles empty/error states safely.
    const forecastWidget = await client.readResource({ uri: "ui://widget/forecast-card.html" });
    const forecastHtml = forecastWidget.contents[0] && "text" in forecastWidget.contents[0] ? forecastWidget.contents[0].text : "";
    expect(forecastHtml).toContain("out.message");
    expect(forecastHtml).toContain('"https://cirque.ski"');

    const dashWidget = await client.readResource({ uri: "ui://widget/snow-dashboard.html" });
    const dashHtml = dashWidget.contents[0] && "text" in dashWidget.contents[0] ? dashWidget.contents[0].text : "";
    expect(dashHtml).toContain("Loading snowfall leaderboard...");
    expect(dashHtml).toContain("No resorts matched this snowfall leaderboard query.");
    expect(dashHtml).toContain("out.message");
  } finally {
    routeOverrides.clear();
  }
});
