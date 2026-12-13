#!/usr/bin/env bun
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

interface AssetSpec {
  filename: string;
  width: number;
  height: number;
  renderHtml: (assets: LoadedAssets) => string;
}

interface LoadedAssets {
  iconDataUri: string;
  iphoneShotUri: string;
  ipadShotUri: string;
  macShotUri: string;
}

async function toDataUri(filePath: string): Promise<string> {
  const buf = await readFile(filePath);
  return `data:image/png;base64,${buf.toString("base64")}`;
}

function topoSvg(opacity = 0.14): string {
  return `<svg class="topo" viewBox="0 0 1200 700" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <g fill="none" stroke="rgba(186,230,253,${opacity})" stroke-width="1.4">
      <path d="M-80,540 C160,470 310,600 540,510 C780,420 960,550 1280,460"/>
      <path d="M-80,490 C170,410 340,540 570,450 C810,360 990,480 1280,400"/>
      <path d="M-80,440 C180,350 370,480 600,390 C840,300 1020,410 1280,340"/>
      <path d="M-80,380 C190,290 400,410 630,330 C870,240 1050,350 1280,280"/>
      <path d="M120,120 C260,60 410,160 560,90 C710,20 880,120 1120,70"/>
      <path d="M180,170 C310,110 450,200 600,140 C750,80 910,165 1160,120"/>
    </g>
    <path class="ridge" d="M0,700 L0,565 L140,490 L255,535 L420,425 L555,500 L725,395 L885,485 L1045,415 L1200,505 L1200,700 Z" fill="rgba(4,21,56,0.52)"/>
  </svg>`;
}

function baseStyles(width: number, height: number): string {
  return `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${width}px;
      height: ${height}px;
      overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", system-ui, sans-serif;
      color: #f8fafc;
      -webkit-font-smoothing: antialiased;
    }
    .canvas {
      position: relative;
      width: ${width}px;
      height: ${height}px;
      background: radial-gradient(120% 100% at 80% 10%, #164789 0%, #0A2558 46%, #041538 100%);
      overflow: hidden;
    }
    .glow {
      position: absolute;
      border-radius: 9999px;
      filter: blur(90px);
      pointer-events: none;
    }
    .topo {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    .brand-row {
      display: inline-flex;
      align-items: center;
      gap: 14px;
    }
    .app-icon {
      border-radius: 22%;
      box-shadow: 0 18px 40px rgba(2, 6, 23, 0.55), 0 0 0 1px rgba(255,255,255,0.16);
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 8px 16px;
      border-radius: 9999px;
      background: rgba(56, 189, 248, 0.14);
      border: 1px solid rgba(125, 211, 252, 0.32);
      color: #bae6fd;
      font-weight: 600;
      letter-spacing: 0.02em;
    }
    .device-iphone {
      border-radius: 42px;
      padding: 10px;
      background: linear-gradient(160deg, #334155 0%, #0f172a 100%);
      box-shadow: 0 34px 80px rgba(2, 6, 23, 0.72), 0 0 0 1px rgba(255,255,255,0.14);
    }
    .device-iphone img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: cover;
      border-radius: 33px;
    }
    .device-ipad {
      border-radius: 28px;
      padding: 11px;
      background: linear-gradient(160deg, #334155 0%, #0f172a 100%);
      box-shadow: 0 34px 80px rgba(2, 6, 23, 0.68), 0 0 0 1px rgba(255,255,255,0.14);
    }
    .device-ipad img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: cover;
      border-radius: 19px;
    }
    .device-mac {
      border-radius: 18px;
      padding: 10px 10px 16px;
      background: linear-gradient(160deg, #334155 0%, #0f172a 100%);
      box-shadow: 0 36px 90px rgba(2, 6, 23, 0.7), 0 0 0 1px rgba(255,255,255,0.14);
    }
    .device-mac img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: cover;
      border-radius: 10px;
    }
    .muted { color: #bae6fd; }
    .subtle { color: #94a3b8; }
  `;
}

const ASSETS: AssetSpec[] = [
  {
    filename: "app-store-featuring-banner.png",
    width: 2160,
    height: 540,
    renderHtml: (a) => `<!doctype html><html><head><style>${baseStyles(2160, 540)}
      .wrap { position: relative; z-index: 2; height: 100%; display: flex; align-items: center; justify-content: space-between; padding: 0 96px; gap: 60px; }
      .copy { max-width: 1120px; }
      .title { font-size: 62px; font-weight: 700; letter-spacing: -0.025em; line-height: 1.06; margin-top: 18px; }
      .sub { font-size: 26px; line-height: 1.38; margin-top: 14px; color: #bae6fd; max-width: 920px; }
      .devices { position: relative; width: 620px; height: 540px; flex-shrink: 0; }
      .mac { position: absolute; right: 90px; top: 58px; width: 520px; height: 345px; }
      .phone { position: absolute; right: 0; top: 82px; width: 205px; height: 420px; border-radius: 32px; padding: 7px; }
      .phone img { border-radius: 26px; }
    </style></head><body><div class="canvas">
      <div class="glow" style="width:680px;height:420px;left:-140px;top:-120px;background:rgba(56,189,248,0.22);"></div>
      ${topoSvg(0.16)}
      <div class="wrap">
        <div class="copy">
          <div class="brand-row">
            <img class="app-icon" src="${a.iconDataUri}" width="64" height="64" />
            <span style="font-size:30px;font-weight:700;letter-spacing:-0.02em;">Cirque</span>
            <span class="pill" style="font-size:16px;">Free &amp; Open Source</span>
          </div>
          <h1 class="title">Elevation-Calibrated Mountain Snow Forecasts</h1>
          <p class="sub">Base, Mid &amp; Summit snowfall totals, 7-day hourly snow &amp; wind, live SNOTEL telemetry, and ML-verified accuracy.</p>
        </div>
        <div class="devices">
          <div class="device-mac mac"><img src="${a.macShotUri}" /></div>
          <div class="device-iphone phone"><img src="${a.iphoneShotUri}" /></div>
        </div>
      </div>
    </div></body></html>`,
  },
  {
    filename: "in-app-event-card.png",
    width: 1920,
    height: 1080,
    renderHtml: (a) => `<!doctype html><html><head><style>${baseStyles(1920, 1080)}
      .wrap { position: relative; z-index: 2; height: 100%; display: flex; align-items: center; justify-content: space-between; padding: 84px 104px; gap: 72px; }
      .copy { max-width: 960px; }
      .title { font-size: 84px; font-weight: 750; letter-spacing: -0.03em; line-height: 1.04; margin-top: 26px; }
      .sub { font-size: 32px; line-height: 1.42; margin-top: 24px; color: #bae6fd; }
      .stats { display: flex; gap: 22px; margin-top: 40px; }
      .stat { padding: 18px 24px; border-radius: 20px; background: rgba(15, 31, 56, 0.72); border: 1px solid rgba(148, 163, 184, 0.25); }
      .stat-val { font-size: 34px; font-weight: 700; color: #38bdf8; font-variant-numeric: tabular-nums; }
      .stat-lbl { font-size: 16px; color: #cbd5e1; margin-top: 4px; }
      .phone { width: 420px; height: 860px; flex-shrink: 0; }
    </style></head><body><div class="canvas">
      <div class="glow" style="width:760px;height:760px;right:-120px;top:-160px;background:rgba(56,189,248,0.24);"></div>
      ${topoSvg(0.15)}
      <div class="wrap">
        <div class="copy">
          <div class="brand-row">
            <img class="app-icon" src="${a.iconDataUri}" width="78" height="78" />
            <span class="pill" style="font-size:20px;">WINTER STORM TRACKING</span>
          </div>
          <h1 class="title">Know What Falls on the Hill, Not in Town</h1>
          <p class="sub">Split every forecast across Base, Mid, and Summit elevations with calibrated P10–P90 ranges, snow density (SLR), and live SNOTEL ground truth.</p>
          <div class="stats">
            <div class="stat"><div class="stat-val">3</div><div class="stat-lbl">Elevation Bands</div></div>
            <div class="stat"><div class="stat-val">168h</div><div class="stat-lbl">Hourly Explorer</div></div>
            <div class="stat"><div class="stat-val">487</div><div class="stat-lbl">SNOTEL Stations</div></div>
          </div>
        </div>
        <div class="device-iphone phone"><img src="${a.iphoneShotUri}" /></div>
      </div>
    </div></body></html>`,
  },
  {
    filename: "in-app-event-details.png",
    width: 1080,
    height: 1920,
    renderHtml: (a) => `<!doctype html><html><head><style>${baseStyles(1080, 1920)}
      .wrap { position: relative; z-index: 2; height: 100%; display: flex; flex-direction: column; align-items: center; text-align: center; padding: 110px 84px 0; }
      .title { font-size: 74px; font-weight: 750; letter-spacing: -0.03em; line-height: 1.06; margin-top: 32px; }
      .sub { font-size: 30px; line-height: 1.42; margin-top: 22px; color: #bae6fd; max-width: 840px; }
      .phone { margin-top: 64px; width: 640px; height: 1300px; }
    </style></head><body><div class="canvas">
      <div class="glow" style="width:700px;height:700px;left:190px;top:-220px;background:rgba(56,189,248,0.24);"></div>
      ${topoSvg(0.14)}
      <div class="wrap">
        <div class="brand-row">
          <img class="app-icon" src="${a.iconDataUri}" width="84" height="84" />
          <span style="font-size:38px;font-weight:700;letter-spacing:-0.02em;">Cirque</span>
        </div>
        <h1 class="title">Elevation-Band Powder Forecasts</h1>
        <p class="sub">Base, Mid &amp; Summit snow totals, 7-day hourly wind &amp; snow line, and live SNOTEL verification.</p>
        <div class="device-iphone phone"><img src="${a.iphoneShotUri}" /></div>
      </div>
    </div></body></html>`,
  },
  {
    filename: "social-square-1080.png",
    width: 1080,
    height: 1080,
    renderHtml: (a) => `<!doctype html><html><head><style>${baseStyles(1080, 1080)}
      .wrap { position: relative; z-index: 2; height: 100%; display: flex; flex-direction: column; justify-content: space-between; padding: 72px; }
      .top { display: flex; align-items: center; justify-content: space-between; }
      .mid { display: flex; align-items: center; justify-content: space-between; gap: 36px; margin-top: 28px; flex: 1; }
      .copy { max-width: 520px; }
      .title { font-size: 56px; font-weight: 750; letter-spacing: -0.03em; line-height: 1.08; }
      .sub { font-size: 24px; line-height: 1.44; margin-top: 18px; color: #bae6fd; }
      .phone { width: 340px; height: 700px; flex-shrink: 0; border-radius: 36px; padding: 8px; }
      .phone img { border-radius: 28px; }
      .foot { font-size: 20px; color: #94a3b8; display: flex; justify-content: space-between; border-top: 1px solid rgba(148,163,184,0.2); padding-top: 20px; }
    </style></head><body><div class="canvas">
      <div class="glow" style="width:620px;height:620px;right:-140px;top:-140px;background:rgba(56,189,248,0.22);"></div>
      ${topoSvg(0.15)}
      <div class="wrap">
        <div class="top">
          <div class="brand-row">
            <img class="app-icon" src="${a.iconDataUri}" width="64" height="64" />
            <span style="font-size:32px;font-weight:700;">Cirque</span>
          </div>
          <span class="pill" style="font-size:17px;">iOS · iPadOS · macOS · Web</span>
        </div>
        <div class="mid">
          <div class="copy">
            <h1 class="title">Mountain Snow, Calibrated by Elevation.</h1>
            <p class="sub">Base, Mid &amp; Summit forecasts, 7-day hourly snow, and ML accuracy verified against SNOTEL.</p>
          </div>
          <div class="device-iphone phone"><img src="${a.iphoneShotUri}" /></div>
        </div>
        <div class="foot">
          <span>cirque.ski</span>
          <span>Free · Open Source (GPL-3.0)</span>
        </div>
      </div>
    </div></body></html>`,
  },
  {
    filename: "social-story-1080x1920.png",
    width: 1080,
    height: 1920,
    renderHtml: (a) => `<!doctype html><html><head><style>${baseStyles(1080, 1920)}
      .wrap { position: relative; z-index: 2; height: 100%; display: flex; flex-direction: column; align-items: center; text-align: center; padding: 130px 76px 96px; }
      .title { font-size: 72px; font-weight: 750; letter-spacing: -0.03em; line-height: 1.07; margin-top: 34px; }
      .sub { font-size: 30px; line-height: 1.42; margin-top: 20px; color: #bae6fd; max-width: 820px; }
      .phone { margin-top: 56px; width: 580px; height: 1185px; }
      .cta { margin-top: auto; padding: 18px 36px; border-radius: 9999px; background: #38bdf8; color: #041538; font-size: 26px; font-weight: 700; }
    </style></head><body><div class="canvas">
      <div class="glow" style="width:740px;height:740px;left:170px;top:-160px;background:rgba(56,189,248,0.24);"></div>
      ${topoSvg(0.15)}
      <div class="wrap">
        <div class="brand-row">
          <img class="app-icon" src="${a.iconDataUri}" width="84" height="84" />
          <span class="pill" style="font-size:22px;">Open Mountain Weather</span>
        </div>
        <h1 class="title">Stop Checking Valley Forecasts for Ski Days</h1>
        <p class="sub">Live SNOTEL observations, 7-day hourly snow, and Base/Mid/Summit consensus.</p>
        <div class="device-iphone phone"><img src="${a.iphoneShotUri}" /></div>
        <div class="cta">cirque.ski · Free on iPhone, iPad &amp; Mac</div>
      </div>
    </div></body></html>`,
  },
  {
    filename: "social-github-1280x640.png",
    width: 1280,
    height: 640,
    renderHtml: (a) => `<!doctype html><html><head><style>${baseStyles(1280, 640)}
      .wrap { position: relative; z-index: 2; height: 100%; display: flex; align-items: center; justify-content: space-between; padding: 56px 76px; gap: 48px; }
      .copy { max-width: 680px; }
      .title { font-size: 56px; font-weight: 750; letter-spacing: -0.03em; line-height: 1.08; margin-top: 20px; }
      .sub { font-size: 23px; line-height: 1.44; margin-top: 16px; color: #bae6fd; }
      .badges { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 26px; }
      .badge { padding: 8px 14px; border-radius: 10px; background: rgba(15, 31, 56, 0.78); border: 1px solid rgba(148,163,184,0.28); font-size: 16px; color: #e2e8f0; font-weight: 600; font-variant-numeric: tabular-nums; }
      .mac { width: 430px; height: 285px; flex-shrink: 0; }
    </style></head><body><div class="canvas">
      <div class="glow" style="width:540px;height:540px;right:-80px;top:-120px;background:rgba(56,189,248,0.24);"></div>
      ${topoSvg(0.16)}
      <div class="wrap">
        <div class="copy">
          <div class="brand-row">
            <img class="app-icon" src="${a.iconDataUri}" width="64" height="64" />
            <span style="font-size:32px;font-weight:700;">andrew-bierman/cirque</span>
          </div>
          <h1 class="title">Open-Source Mountain Snow &amp; Weather ML</h1>
          <p class="sub">Elevation-calibrated forecasts for Base, Mid &amp; Summit bands, trained on 79,421 SNOTEL storms and 3 km HRRR.</p>
          <div class="badges">
            <span class="badge">2.61 cm CONUS CRPS</span>
            <span class="badge">3.49 cm Global CRPS</span>
            <span class="badge">487 SNOTEL Stations</span>
            <span class="badge">SwiftUI + React + Workers</span>
            <span class="badge">GPL-3.0</span>
          </div>
        </div>
        <div class="device-mac mac"><img src="${a.macShotUri}" /></div>
      </div>
    </div></body></html>`,
  },
  {
    filename: "multi-device-hero.png",
    width: 2400,
    height: 1350,
    renderHtml: (a) => `<!doctype html><html><head><style>${baseStyles(2400, 1350)}
      .wrap { position: relative; z-index: 2; height: 100%; display: flex; flex-direction: column; align-items: center; padding: 76px 96px 0; text-align: center; }
      .title { font-size: 76px; font-weight: 750; letter-spacing: -0.03em; line-height: 1.06; margin-top: 22px; }
      .sub { font-size: 30px; line-height: 1.4; margin-top: 16px; color: #bae6fd; max-width: 1180px; }
      .stage { position: relative; width: 2040px; height: 860px; margin-top: 44px; }
      .mac { position: absolute; left: 260px; top: 0; width: 1340px; height: 840px; }
      .ipad { position: absolute; left: 40px; top: 180px; width: 520px; height: 690px; }
      .iphone { position: absolute; right: 110px; top: 150px; width: 350px; height: 720px; }
    </style></head><body><div class="canvas">
      <div class="glow" style="width:1100px;height:700px;left:650px;top:-240px;background:rgba(56,189,248,0.22);"></div>
      ${topoSvg(0.14)}
      <div class="wrap">
        <div class="brand-row">
          <img class="app-icon" src="${a.iconDataUri}" width="72" height="72" />
          <span style="font-size:36px;font-weight:700;">Cirque</span>
          <span class="pill" style="font-size:20px;">Mac · iPad · iPhone · Web</span>
        </div>
        <h1 class="title">One Mountain Weather Engine. Every Screen.</h1>
        <p class="sub">Elevation-band snowfall forecasts, 7-day hourly telemetry, live SNOTEL ground truth, and offline-ready caches.</p>
        <div class="stage">
          <div class="device-mac mac"><img src="${a.macShotUri}" /></div>
          <div class="device-ipad ipad"><img src="${a.ipadShotUri}" /></div>
          <div class="device-iphone iphone"><img src="${a.iphoneShotUri}" /></div>
        </div>
      </div>
    </div></body></html>`,
  },
];

async function main() {
  const repoRoot = path.resolve(import.meta.dir, "..");
  const outDir = path.join(repoRoot, "docs/marketing");
  await mkdir(outDir, { recursive: true });

  const loaded: LoadedAssets = {
    iconDataUri: await toDataUri(path.join(repoRoot, "apps/web/public/cirque-icon.png")),
    iphoneShotUri: await toDataUri(
      path.join(repoRoot, "docs/app-store/screenshots/iphone-6-9/01-forecast.png"),
    ),
    ipadShotUri: await toDataUri(
      path.join(repoRoot, "docs/app-store/screenshots/ipad-13/01-forecast.png"),
    ),
    macShotUri: await toDataUri(
      path.join(repoRoot, "docs/app-store/screenshots/macos/01-forecast.png"),
    ),
  };

  interface MinimalPage {
    setContent: (html: string, opts?: { waitUntil?: "load" | "domcontentloaded" }) => Promise<void>;
    screenshot: (opts: { path: string; type: "png" }) => Promise<Buffer>;
    close: () => Promise<void>;
  }
  interface MinimalBrowser {
    newPage: (opts: { viewport: { width: number; height: number }; deviceScaleFactor: number }) => Promise<MinimalPage>;
    close: () => Promise<void>;
  }
  const requireFromWeb = createRequire(path.join(repoRoot, "apps/web/package.json"));
  const { chromium } = requireFromWeb("@playwright/test") as {
    chromium: { launch: (opts?: Record<string, unknown>) => Promise<MinimalBrowser> };
  };

  const browser = await chromium.launch({ headless: true });
  try {
    for (const spec of ASSETS) {
      const page = await browser.newPage({
        viewport: { width: spec.width, height: spec.height },
        deviceScaleFactor: 1,
      });
      await page.setContent(spec.renderHtml(loaded), { waitUntil: "load" });
      const outPath = path.join(outDir, spec.filename);
      await page.screenshot({ path: outPath, type: "png" });
      await page.close();
      console.log(`Generated ${spec.filename} (${spec.width}x${spec.height})`);
    }
  } finally {
    await browser.close();
  }
}

await main();
