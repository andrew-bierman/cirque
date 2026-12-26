#!/usr/bin/env bun
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { RESORTS_CATALOG } from "../packages/contracts/src/index";
import {
  getFixtureAccuracy,
  getFixtureAlerts,
  getFixtureCompare,
  getFixtureDashboard,
  getFixtureForecast,
  getFixtureObservations,
  getFixtureSearchLocations,
} from "../apps/web/src/lib/fixtures";
import trackRecordFixture from "../packages/contracts/fixtures/track-record-alta.json";

type ViewportName = "mobile" | "tablet" | "laptop" | "desktop";

interface DomIssue {
  kind: "overflow" | "header-wrap" | "misaligned-actions" | "clipped" | "overlap";
  detail: string;
}

interface CaptureResult {
  route: string;
  viewport: ViewportName;
  theme: "light" | "dark";
  file: string;
  headerHeight: number | null;
  scrollWidth: number;
  innerWidth: number;
  overflow: boolean;
  issues: DomIssue[];
  ok: boolean;
  error?: string;
}

const ROUTES = [
  { key: "home", path: "/" },
  { key: "dashboard", path: "/dashboard" },
  { key: "forecast-alta", path: "/forecast/alta" },
  { key: "forecast-alta-mid", path: "/forecast/alta?band=mid" },
  { key: "forecast-niseko", path: "/forecast/niseko" },
  { key: "compare", path: "/compare" },
  { key: "map", path: "/map" },
  { key: "accuracy", path: "/accuracy" },
] as const;

const VIEWPORTS: ReadonlyArray<{ name: ViewportName; width: number; height: number }> = [
  { name: "mobile", width: 390, height: 844 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "laptop", width: 1280, height: 800 },
  { name: "desktop", width: 1440, height: 900 },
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
        : `<span style="color:#dc2626;font-weight:600">FAIL (${r.issues.length} issue${r.issues.length === 1 ? "" : "s"})</span>`;
      const headerInfo =
        r.headerHeight !== null ? `header ${Math.round(r.headerHeight)}px` : "no header";
      const issueList =
        r.issues.length > 0
          ? `<ul style="margin:6px 0 8px;padding-left:18px;font-size:12px;color:#b91c1c">${r.issues
              .map((issue) => `<li><strong>${issue.kind}:</strong> ${issue.detail}</li>`)
              .join("")}</ul>`
          : "";
      return `<article style="border:1px solid #cbd5e1;border-radius:12px;padding:12px;background:#fff">
  <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:8px;font-size:13px">
    <strong>${r.route} · ${r.viewport} · ${r.theme}</strong>
    ${statusBadge}
  </div>
  <div style="font-size:12px;color:#475569;margin-bottom:8px">${headerInfo} · scroll ${r.scrollWidth}/${r.innerWidth}px</div>
  ${issueList}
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
        await page.route("**/v1/**", async (route) => {
          const reqUrl = new URL(route.request().url());
          const pathname = reqUrl.pathname;
          let payload: unknown = null;

          if (pathname === "/v1/resorts") {
            payload = { resorts: RESORTS_CATALOG };
          } else if (pathname === "/v1/resorts/search") {
            payload = { results: getFixtureSearchLocations(reqUrl.searchParams.get("q") ?? "") };
          } else if (pathname === "/v1/compare") {
            payload = getFixtureCompare();
          } else if (pathname === "/v1/dashboard") {
            payload = getFixtureDashboard();
          } else if (pathname === "/v1/accuracy") {
            payload = getFixtureAccuracy();
          } else {
            const resortMatch = pathname.match(/^\/v1\/resorts\/([^/]+)\/(forecast|observations|alerts|track-record)$/);
            if (resortMatch) {
              const slug = decodeURIComponent(resortMatch[1]);
              const kind = resortMatch[2];
              if (kind === "forecast") payload = getFixtureForecast(slug);
              else if (kind === "observations") payload = getFixtureObservations(slug);
              else if (kind === "alerts") payload = getFixtureAlerts(slug);
              else if (kind === "track-record") payload = trackRecordFixture;
            }
          }

          if (payload !== null) {
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(payload),
            });
            return;
          }
          await route.continue();
        });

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
              await page.waitForFunction(
                () => document.querySelectorAll('[class*="animate-pulse"]').length === 0,
                { timeout: 4_000 },
              ).catch(() => {});
              await page.waitForTimeout(route.key === "map" ? 1500 : 1000);

              const metrics = await page.evaluate(() => {
                const doc = document.documentElement;
                const innerWidth = window.innerWidth;
                const scrollWidth = doc.scrollWidth;
                const issues: DomIssue[] = [];

                const describe = (el: Element) => {
                  const tag = el.tagName.toLowerCase();
                  const label = (el.getAttribute("aria-label") || el.textContent || "")
                    .replace(/\s+/g, " ")
                    .trim()
                    .slice(0, 40);
                  return label ? `${tag}("${label}")` : tag;
                };

                const isVisible = (el: Element) => {
                  const style = window.getComputedStyle(el);
                  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
                    return false;
                  }
                  const r = el.getBoundingClientRect();
                  return r.width > 1 && r.height > 1;
                };

                const hasScrollableAncestor = (el: Element) => {
                  let cur = el.parentElement;
                  while (cur && cur !== document.body) {
                    const ox = window.getComputedStyle(cur).overflowX;
                    if (ox === "auto" || ox === "scroll") return true;
                    cur = cur.parentElement;
                  }
                  return false;
                };

                if (scrollWidth > innerWidth + 1) {
                  issues.push({
                    kind: "overflow",
                    detail: `document scrollWidth (${scrollWidth}px) > innerWidth (${innerWidth}px)`,
                  });
                }

                const header = document.querySelector("header");
                const headerHeight = header ? header.getBoundingClientRect().height : null;

                if (header) {
                  const headerRect = header.getBoundingClientRect();
                  if (headerHeight !== null && headerHeight > 68) {
                    issues.push({
                      kind: "header-wrap",
                      detail: `header height ${Math.round(headerHeight)}px > 68px`,
                    });
                  }

                  const headerItems = Array.from(
                    header.querySelectorAll("a, button, [role='button'], input"),
                  ).filter(isVisible);

                  if (headerItems.length > 1) {
                    const centers = headerItems.map((el) => {
                      const r = el.getBoundingClientRect();
                      return { el, r, cy: r.top + r.height / 2 };
                    });
                    const minCy = Math.min(...centers.map((c) => c.cy));
                    const maxCy = Math.max(...centers.map((c) => c.cy));
                    if (maxCy - minCy > 16) {
                      issues.push({
                        kind: "header-wrap",
                        detail: `header controls span ${Math.round(maxCy - minCy)}px vertically`,
                      });
                    }

                    // Check right-side actions alignment & clipping
                    const rightItems = centers.filter((c) => c.r.left >= headerRect.left + headerRect.width * 0.55);
                    if (rightItems.length > 1) {
                      const rMin = Math.min(...rightItems.map((c) => c.cy));
                      const rMax = Math.max(...rightItems.map((c) => c.cy));
                      if (rMax - rMin > 6) {
                        issues.push({
                          kind: "misaligned-actions",
                          detail: `top-right actions vertical centers differ by ${Math.round(rMax - rMin)}px`,
                        });
                      }
                    }

                    // Check pairwise overlap inside header
                    for (let i = 0; i < centers.length; i += 1) {
                      for (let j = i + 1; j < centers.length; j += 1) {
                        const a = centers[i].r;
                        const b = centers[j].r;
                        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                        if (overlapX > 2 && overlapY > 2) {
                          issues.push({
                            kind: "overlap",
                            detail: `header ${describe(centers[i].el)} overlaps ${describe(centers[j].el)}`,
                          });
                        }
                      }
                    }
                  }
                }

                // Check clipped buttons, headers, badges, cards
                const checkSelectors = "button, a, h1, h2, h3, [data-slot='badge'], article";
                const elements = Array.from(document.querySelectorAll(checkSelectors)).filter(
                  (el) => isVisible(el) && !el.closest(".maplibregl-map"),
                );
                for (const el of elements) {
                  const r = el.getBoundingClientRect();
                  if (!hasScrollableAncestor(el)) {
                    if (r.right > innerWidth + 2 || r.left < -2) {
                      issues.push({
                        kind: "clipped",
                        detail: `${describe(el)} extends outside viewport [${Math.round(r.left)}, ${Math.round(r.right)}] vs ${innerWidth}px`,
                      });
                      continue;
                    }
                  }
                  const style = window.getComputedStyle(el);
                  const clipsText =
                    (style.overflowX === "hidden" || style.overflowX === "clip") &&
                    style.textOverflow !== "ellipsis";
                  if (
                    clipsText &&
                    (el.tagName === "BUTTON" || el.tagName === "H1" || el.tagName === "H2") &&
                    el.scrollWidth > el.clientWidth + 4
                  ) {
                    issues.push({
                      kind: "clipped",
                      detail: `${describe(el)} text clipped (${el.scrollWidth}px > ${el.clientWidth}px)`,
                    });
                  }
                }

                // Deduplicate identical issue strings
                const seen = new Set<string>();
                const uniqueIssues = issues.filter((issue) => {
                  const key = `${issue.kind}:${issue.detail}`;
                  if (seen.has(key)) return false;
                  seen.add(key);
                  return true;
                });

                return {
                  scrollWidth,
                  innerWidth,
                  headerHeight,
                  issues: uniqueIssues,
                };
              });

              await page.screenshot({
                path: path.join(outDir, filename),
                fullPage: true,
              });

              const overflow = metrics.scrollWidth > metrics.innerWidth + 1;
              results.push({
                route: route.path,
                viewport: viewport.name,
                theme,
                file: filename,
                headerHeight: metrics.headerHeight,
                scrollWidth: metrics.scrollWidth,
                innerWidth: metrics.innerWidth,
                overflow,
                issues: metrics.issues,
                ok: metrics.issues.length === 0,
                ...(metrics.issues.length > 0
                  ? { error: metrics.issues.map((i) => `${i.kind}: ${i.detail}`).join("; ") }
                  : {}),
              });
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              results.push({
                route: route.path,
                viewport: viewport.name,
                theme,
                file: filename,
                headerHeight: null,
                scrollWidth: 0,
                innerWidth: viewport.width,
                overflow: false,
                issues: [{ kind: "clipped", detail: message }],
                ok: false,
                error: message,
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
        `  FAIL ${r.route} (${r.viewport}/${r.theme}): ${r.error ?? `overflow ${r.scrollWidth}>${r.innerWidth}`}`,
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
