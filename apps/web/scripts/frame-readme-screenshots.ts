import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test") as typeof import("@playwright/test");

const ASSETS_DIR = path.resolve(import.meta.dirname, "../../../assets");

interface ScreenSpec {
  file: string;
  urlLabel: string;
}

const SCREENS: readonly ScreenSpec[] = [
  { file: "cirque-web-preview.png", urlLabel: "cirque.ski/forecast/alta" },
  { file: "cirque-map-winter-3d.png", urlLabel: "cirque.ski/map" },
  { file: "cirque-accuracy-replay.png", urlLabel: "cirque.ski/accuracy" },
  { file: "cirque-landing-preview.png", urlLabel: "cirque.ski" },
];

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function buildFrameHtml(dataUrl: string, urlLabel: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body {
        width: 100%;
        height: 100%;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
      }
      body {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 64px 72px;
        background:
          radial-gradient(circle at 84% 12%, rgba(56, 189, 248, 0.22) 0%, rgba(56, 189, 248, 0) 42%),
          radial-gradient(circle at 20% 15%, #1e4d8c 0%, #0d2a52 48%, #071730 100%);
      }
      .window {
        width: 100%;
        border-radius: 16px;
        overflow: hidden;
        background: #ffffff;
        box-shadow:
          0 32px 80px rgba(2, 6, 23, 0.55),
          0 0 0 1px rgba(255, 255, 255, 0.16);
      }
      .titlebar {
        position: relative;
        height: 38px;
        background: #f4f7fb;
        border-bottom: 1px solid rgba(15, 23, 42, 0.08);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0 16px;
      }
      .traffic-lights {
        position: absolute;
        left: 16px;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .dot {
        width: 12px;
        height: 12px;
        border-radius: 9999px;
      }
      .dot-red { background: #ff5f57; }
      .dot-yellow { background: #febc2e; }
      .dot-green { background: #28c840; }
      .url-pill {
        height: 24px;
        min-width: 240px;
        padding: 0 14px;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.85);
        border: 1px solid rgba(15, 23, 42, 0.08);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        font-weight: 500;
        color: #334155;
        letter-spacing: -0.01em;
      }
      .screenshot {
        width: 100%;
        height: auto;
        display: block;
      }
    </style>
  </head>
  <body>
    <div class="window">
      <div class="titlebar">
        <div class="traffic-lights">
          <span class="dot dot-red"></span>
          <span class="dot dot-yellow"></span>
          <span class="dot dot-green"></span>
        </div>
        <div class="url-pill">${escapeHtml(urlLabel)}</div>
      </div>
      <img class="screenshot" src="${dataUrl}" alt="${escapeHtml(urlLabel)}" />
    </div>
  </body>
</html>`;
}

async function main(): Promise<void> {
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox"],
  });

  await Promise.all(
    SCREENS.map(async (screen) => {
      const page = await browser.newPage({
        viewport: { width: 1600, height: 1040 },
        deviceScaleFactor: 1,
      });
      try {
        const filePath = path.join(ASSETS_DIR, screen.file);
        const pngBase64 = fs.readFileSync(filePath).toString("base64");
        const dataUrl = `data:image/png;base64,${pngBase64}`;
        await page.setContent(buildFrameHtml(dataUrl, screen.urlLabel), { waitUntil: "load" });
        await page.screenshot({ path: filePath, animations: "disabled" });
        console.log(`Framed ${screen.file}`);
      } finally {
        await page.close();
      }
    }),
  );

  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
