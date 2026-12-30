/**
 * Opens pages this browser has already seen when there is no signal. Served as is, with no build
 * step, and registered by src/lib/service-worker.ts.
 *
 * The network always comes first for pages, so a new release shows up on the next visit. Weather
 * data is not saved here: a saved page holds the forecast it was rendered with, and the site keeps
 * later API answers in localStorage and decides when one is too old to show.
 */

// Change this when the format of what is saved changes. Older caches are then deleted.
const VERSION = "v1";
const CACHE_PREFIX = "cirque-";
const PAGES = { name: `${CACHE_PREFIX}pages-${VERSION}`, maxEntries: 40, accepts: isPage };
const ASSETS = { name: `${CACHE_PREFIX}assets-${VERSION}`, maxEntries: 150, accepts: isFile };
const ICONS = { name: `${CACHE_PREFIX}icons-${VERSION}`, maxEntries: 10, accepts: isFile };
const CURRENT_CACHES = [PAGES.name, ASSETS.name, ICONS.name];

/** How long a page may take on a weak signal before its saved copy is shown instead. */
const PAGE_TIMEOUT_MS = 5_000;

const ICON_PATHS = [
  "/apple-touch-icon.png",
  "/cirque-icon.png",
  "/favicon.png",
  "/icon-512.png",
  "/manifest.webmanifest",
];

/** The API, server functions, and the pages written for language models and crawlers. */
const NEVER_HANDLED = /^\/(?:v1|_serverFn)(?:\/|$)|\.(?:md|json)$|^\/llms[^/]*\.txt$|^\/sitemap\.xml$/;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(deleteOldCaches().then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !isHandled(request.url)) return;
  if (request.mode === "navigate") {
    event.respondWith(respondWithPage(event));
    return;
  }
  const cache = getFileCache(request.url);
  if (cache === ASSETS) event.respondWith(respondWithAsset(event));
  if (cache === ICONS) event.respondWith(respondWithIcon(event));
});

/** The page sends what it loaded before this worker took control: `{ type, page, files }`. */
self.addEventListener("message", (event) => {
  const { type, page, files } = event.data ?? {};
  if (type === "warm" && typeof page === "string" && Array.isArray(files)) {
    event.waitUntil(warm(page, files));
  }
});

function isHandled(url) {
  const { origin, pathname } = new URL(url);
  return origin === self.location.origin && !NEVER_HANDLED.test(pathname);
}

function getFileCache(url) {
  const { pathname } = new URL(url);
  // Asset names contain a hash of their content, so a saved one is never out of date
  if (pathname.startsWith("/assets/")) return ASSETS;
  return ICON_PATHS.includes(pathname) ? ICONS : null;
}

function isHtml(response) {
  return (response.headers.get("Content-Type") ?? "").includes("text/html");
}

function isPage(response) {
  return response.status === 200 && !response.redirected && isHtml(response);
}

/** An error page sent in place of a missing file must not be saved as that file. */
function isFile(response) {
  return response.status === 200 && !isHtml(response);
}

async function deleteOldCaches() {
  const names = await caches.keys();
  const old = names.filter(
    (name) => name.startsWith(CACHE_PREFIX) && !CURRENT_CACHES.includes(name),
  );
  await Promise.all(old.map((name) => caches.delete(name)));
}

async function findSaved(cache, url) {
  try {
    // Pages vary on Accept, but only their HTML form is ever saved
    return await (await caches.open(cache.name)).match(url, { ignoreVary: true });
  } catch {
    return undefined;
  }
}

/** Never rejects: a full or blocked storage must not break the page. */
async function save(cache, url, response) {
  try {
    const store = await caches.open(cache.name);
    // Saving again moves an entry to the end of keys(), so the first keys are the oldest
    await store.put(url, response);
    const keys = await store.keys();
    const surplus = keys.slice(0, Math.max(0, keys.length - cache.maxEntries));
    await Promise.all(surplus.map((key) => store.delete(key)));
  } catch {
    // The page still has the response itself
  }
}

/** Asks the network, and keeps the worker alive until a good answer is saved. */
function fetchAndSave(event, cache) {
  const { request } = event;
  let saving;
  const network = fetch(request).then((response) => {
    if (cache.accepts(response)) saving = save(cache, request.url, response.clone());
    return response;
  });
  event.waitUntil(
    network.then(
      () => saving,
      () => undefined,
    ),
  );
  return network;
}

async function respondWithPage(event) {
  const { url } = event.request;
  const network = fetchAndSave(event, PAGES);
  const saved = await findSaved(PAGES, url);
  try {
    return await (saved ? withTimeout(network, PAGE_TIMEOUT_MS) : network);
  } catch {
    return saved ?? (await redirectToSavedBand(url)) ?? (await buildOfflinePage());
  }
}

function respondWithAsset(event) {
  // fetchAndSave must run while the event is open, which it is until this promise settles
  return findSaved(ASSETS, event.request.url).then((saved) => saved ?? fetchAndSave(event, ASSETS));
}

async function respondWithIcon(event) {
  const network = fetchAndSave(event, ICONS);
  return (await findSaved(ICONS, event.request.url)) ?? network;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No answer after ${ms} ms`)), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Choosing an elevation band only changes the address, so that address was never loaded itself. */
async function redirectToSavedBand(url) {
  const target = new URL(url);
  if (!target.searchParams.has("band")) return undefined;
  target.searchParams.delete("band");
  return (await findSaved(PAGES, target.href)) && Response.redirect(target.href, 302);
}

async function warm(page, files) {
  // Older releases would otherwise push out the files this page still uses
  const nextEvicted = await listNextEvicted(ASSETS);
  const jobs = files.filter(isHandled).flatMap((url) => {
    const cache = getFileCache(url);
    const refresh = cache === ASSETS && nextEvicted.has(url);
    return cache ? [warmEntry(cache, url, { refresh })] : [];
  });
  if (isHandled(page)) jobs.push(warmEntry(PAGES, page, { headers: { Accept: "text/html" } }));
  await Promise.all(jobs);
}

/**
 * The saved addresses outside the newest half of a full cache. Only these are saved again, so a
 * page load does not rewrite every file it uses.
 */
async function listNextEvicted(cache) {
  try {
    const keys = await (await caches.open(cache.name)).keys();
    const olderCount = Math.max(0, keys.length - Math.floor(cache.maxEntries / 2));
    return new Set(keys.slice(0, olderCount).map(({ url }) => url));
  } catch {
    return new Set();
  }
}

async function warmEntry(cache, url, { headers, refresh = false }) {
  const saved = await findSaved(cache, url);
  if (saved) {
    if (refresh) await save(cache, url, saved);
    return;
  }
  try {
    const response = await fetch(url, { headers });
    if (cache.accepts(response)) await save(cache, url, response);
  } catch {
    // The signal dropped. The next page load sends the list again.
  }
}

/** Saved forecasts, most recently loaded first. */
async function listSavedForecasts() {
  let keys = [];
  try {
    keys = await (await caches.open(PAGES.name)).keys();
  } catch {
    // Without storage there is nothing to list
  }
  const hrefByLabel = new Map();
  for (const { url } of [...keys].reverse()) {
    const { pathname, search, searchParams } = new URL(url);
    if (!pathname.startsWith("/forecast/")) continue;
    const label = getForecastLabel(pathname.slice("/forecast/".length), searchParams);
    if (!hrefByLabel.has(label)) hrefByLabel.set(label, pathname + search);
  }
  return [...hrefByLabel].map(([label, href]) => ({ label, href }));
}

function getForecastLabel(slug, searchParams) {
  const name =
    slug === "point"
      ? (searchParams.get("name") ??
        `Map point ${searchParams.get("lat")}, ${searchParams.get("lon")}`)
      : slug.replaceAll("-", " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  const band = searchParams.get("band");
  return band ? `${name} (${band})` : name;
}

function escapeHtml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function buildOfflinePage() {
  const forecasts = await listSavedForecasts();
  const items = forecasts.map(
    ({ label, href }) => `<li><a href="${escapeHtml(href)}">${escapeHtml(label)}</a></li>`,
  );
  const saved =
    items.length > 0
      ? `<h2>Forecasts saved on this device</h2><ul>${items.join("")}</ul>`
      : "<p>Forecasts you open with a connection are saved here for later.</p>";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0B1E3D">
<title>No connection — Cirque</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; background: #f5f7fa; color: #0b1e3d; font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 36rem; margin: 0 auto; padding: 4rem 1rem; }
h1 { font-size: 1.5rem; }
h2 { font-size: 1rem; }
ul { list-style: none; padding: 0; }
a { display: inline-block; padding: 0.625rem 0; color: inherit; }
@media (prefers-color-scheme: dark) { body { background: #06101f; color: #f5f7fa; } }
</style>
</head>
<body>
<main>
<h1>No connection</h1>
<p>Cirque could not be reached, and this page is not saved on this device.</p>
${saved}
<p><a href="">Try again</a></p>
</main>
</body>
</html>`;
  return new Response(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      "Cache-Control": "no-store",
    },
  });
}
