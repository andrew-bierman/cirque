#!/usr/bin/env bun
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

interface CaptureResult {
  route: string;
  viewport: "desktop" | "mobile";
  theme: "light" | "dark";
  file: string;
  headerHeight: number | null;
  scrollWidth: number;
  clientWidth: number;
  overflow: boolean;
  ok: boolean;
  error?: string;
}

const ROUTES = [
  { key: "home", path: "/" },
  { key: "dashboard", path: "/dashboard" },
  { key: "forecast-alta", path: "/forecast/alta" },
  { key: "map", path: "/map" },
  { key: "compare", path: "/compare" },
  { key: "accuracy", path: "/accuracy" },
] as const;

const VIEWPORTS = [
  { name: "desktop" as const, width: 1280, height: 900 },
  { name: "mobile" as const, width: 390, height: 844 },
];

const THEMES = ["light", "dark"] as const;

function parseArgs(argv: string[], repoRoot: string) {
  let noBuild = false;
  let url: string | null = null;
  let port = 4176;
  let outDir = path.join(
    process.env.HOME ?? repoRoot,
    ".cache/cirque/audit/web",
  );

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--no-build") {
      noBuild = true;
    } else if (arg === "--url" && argv[i + 1]) {
      url = argv[++i];
    } else if (arg === "--port" && argv[i + 1]) {
      port = Number(argv[++i]);
    } else if (arg === "--out-dir" && argv[i + 1]) {
      outDir = path.resolve(argv[++i]);
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun scripts/visual-qa-web.ts [--no-build] [--url <baseUrl>] [--port <4176>] [--out-dir <dir>]",
      );
      process.exit(0);
    }
  }

  return { noBuild, url, port, outDir };
}

async function waitForServer(baseUrl: string, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(baseUrl);
      if (res.ok) return;
    } catch {
      // Server still starting.
    }
    await Bun.sleep(300);
  }
  throw new Error(`Timed out waiting for preview server at ${baseUrl}`);
}

function buildGalleryHtml(results: CaptureResult[], generatedAt: string): string {
  const cards = results
    .map((r) => {
      const statusBadge = r.ok
        ? `<span style="color:#059669;font-weight:600">OK</span>`
        : `<span style="color:#dc2626;font-weight:600">FAIL${r.overflow ? " (overflow)" : ""}</span>`;
      const headerInfo =
        r.headerHeight !== null ? `header ${Math.round(r.headerHeight)}px` : "no header";
      return `<article style="border:1px solid #cbd5e1;border-radius:12px;padding:12px;background:#fff">
  <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:8px;font-size:13px">
    <strong>${r.route} · ${r.viewport} · ${r.theme}</strong>
    ${statusBadge}
  </div>
  <div style="font-size:12px;color:#475569;margin-bottom:8px">${headerInfo} · scroll ${r.scrollWidth}/${r.clientWidth}px</div>
  <a href="${r.file}" target="_blank" rel="noreferrer">
    <img src="${r.file}" alt="${r.route} ${r.viewport} ${r.theme}" style="width:100%;height:auto;border-radius:8px;border:1px solid #e2e8f0" loading="lazy" />
  </a>
</article>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Cirque Web Visual QA</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 24px; background: #f8fafc; color: #0f172a; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 16px; }
  </style>
</head>
<body>
  <h1>Cirque Web Visual QA</h1>
  <p>Generated ${generatedAt} · ${results.filter((r) => r.ok).length}/${results.length} passing</p>
  <div class="grid">${cards}</div>
</body>
</html>`;
}

async function main() {
  const repoRoot = path.resolve(import.meta.dir, "..");
  const webDir = path.join(repoRoot, "apps/web");
  const { noBuild, url, port, outDir } = parseArgs(process.argv.slice(2), repoRoot);

  await mkdir(outDir, { recursive: true });

  let previewProc: ReturnType<typeof Bun.spawn> | null = null;
  const baseUrl = url ?? `http://127.0.0.1:${port}`;

  try {
    if (!url) {
      if (!noBuild) {
        const build = Bun.spawnSync(["bun", "run", "build"], {
          cwd: webDir,
          stdio: ["ignore", "inherit", "inherit"],
        });
        if (build.exitCode !== 0) {
          throw new Error(`Web build failed with exit code ${build.exitCode}`);
        }
      }
      previewProc = Bun.spawn(
        ["bun", "run", "dev", "--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
        {
          cwd: webDir,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      await waitForServer(baseUrl, 45_000);
    }

    const require = createRequire(path.join(webDir, "package.json"));
    const { chromium } = require("@playwright/test") as typeof import("@playwright/test");
    const browser = await chromium.launch();
    const results: CaptureResult[] = [];

    try {
      for (const viewport of VIEWPORTS) {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
        });
        const page = await context.newPage();

        for (const theme of THEMES) {
          for (const route of ROUTES) {
            const filename = `${route.key}-${viewport.name}-${theme}.png`;
            const targetUrl = `${baseUrl}${route.path}`;
            try {
              await page.addInitScript((mode: "light" | "dark") => {
                try {
                  const raw = window.localStorage.getItem("cirque.user-state");
                  const parsed = raw ? JSON.parse(raw) : {};
                  parsed.preferences = { ...(parsed.preferences ?? {}), theme: mode };
                  window.localStorage.setItem("cirque.user-state", JSON.stringify(parsed));
                  window.localStorage.setItem("cirque.theme", mode);
                } catch {
                  // Ignore storage restrictions.
                }
              }, theme);

              await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
              await page.waitForSelector("header, main", { timeout: 15_000 });
              await page.evaluate((mode: "light" | "dark") => {
                const root = document.documentElement;
                root.classList.remove("light", "dark");
                root.classList.add(mode);
                root.dataset.theme = mode;
              }, theme);
              await page.waitForTimeout(route.key === "map" ? 1500 : 650);

              const metrics = await page.evaluate(() => {
                const doc = document.documentElement;
                const header = document.querySelector("header");
                const headerHeight = header ? header.getBoundingClientRect().height : null;
                return {
                  scrollWidth: doc.scrollWidth,
                  clientWidth: doc.clientWidth,
                  headerHeight,
                };
              });

              await page.screenshot({
                path: path.join(outDir, filename),
                fullPage: true,
              });

              const overflow = metrics.scrollWidth > metrics.clientWidth + 2;
              const headerBad = metrics.headerHeight !== null && metrics.headerHeight > 64;
              results.push({
                route: route.path,
                viewport: viewport.name,
                theme,
                file: filename,
                headerHeight: metrics.headerHeight,
                scrollWidth: metrics.scrollWidth,
                clientWidth: metrics.clientWidth,
                overflow,
                ok: !overflow && !headerBad,
                ...(headerBad ? { error: `header height ${metrics.headerHeight}px > 64px` } : {}),
              });
            } catch (err) {
              results.push({
                route: route.path,
                viewport: viewport.name,
                theme,
                file: filename,
                headerHeight: null,
                scrollWidth: 0,
                clientWidth: viewport.width,
                overflow: false,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }
        }
        await context.close();
      }
    } finally {
      await browser.close();
    }

    const generatedAt = new Date().toISOString();
    await writeFile(
      path.join(outDir, "report.json"),
      `${JSON.stringify({ generatedAt, baseUrl, results }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      path.join(outDir, "index.html"),
      buildGalleryHtml(results, generatedAt),
      "utf8",
    );

    const failures = results.filter((r) => !r.ok);
    console.log(
      `Visual QA Web: ${results.length - failures.length}/${results.length} passed -> ${path.join(outDir, "index.html")}`,
    );
    for (const r of failures) {
      console.error(
        `  FAIL ${r.route} (${r.viewport}/${r.theme}): ${r.error ?? `overflow ${r.scrollWidth}>${r.clientWidth}`}`,
      );
    }
    if (failures.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    if (previewProc) {
      previewProc.kill();
    }
  }
}

await main();
