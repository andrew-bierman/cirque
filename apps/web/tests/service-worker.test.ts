import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import {
  type ServiceWorkerHost,
  type WarmMessage,
  buildWarmMessage,
  registerServiceWorker,
} from "../src/lib/service-worker";

const PUBLIC_DIR = join(import.meta.dir, "../public");
const WORKER_SOURCE = readFileSync(join(PUBLIC_DIR, "sw.js"), "utf8");
const ORIGIN = "https://cirque.ski";
const PAGES = "cirque-pages-v1";
const ASSETS = "cirque-assets-v1";

type Key = string | { url: string };
type Listener = (event: object) => void;

const getUrl = (key: Key) => (typeof key === "string" ? key : key.url);

/** Keeps entries in the order they were last saved, as the Cache API does. */
class FakeCache {
  readonly entries = new Map<string, Response>();

  async match(key: Key) {
    return this.entries.get(getUrl(key))?.clone();
  }
  async put(key: Key, response: Response) {
    this.entries.delete(getUrl(key));
    this.entries.set(getUrl(key), response);
  }
  async delete(key: Key) {
    return this.entries.delete(getUrl(key));
  }
  async keys() {
    return [...this.entries.keys()].map((url) => ({ url }));
  }
}

class FakeCacheStorage {
  readonly stores = new Map<string, FakeCache>();

  /** Sync access for tests. */
  get(name: string): FakeCache {
    const store = this.stores.get(name) ?? new FakeCache();
    this.stores.set(name, store);
    return store;
  }
  async open(name: string) {
    return this.get(name);
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
}

/** Like the browser, refuses waitUntil once the event has nothing left to wait for. */
function createEvent(fields: object) {
  const waiting: Promise<void>[] = [];
  let pending = 0;
  let isDispatching = true;
  let answer: Promise<Response> | undefined;
  const extend = (promise: Promise<unknown>) => {
    if (!isDispatching && pending === 0) throw new Error("InvalidStateError");
    pending += 1;
    const release = () => {
      pending -= 1;
    };
    waiting.push(Promise.resolve(promise).then(release, release));
  };
  return {
    event: {
      ...fields,
      waitUntil: extend,
      respondWith: (response: Promise<Response>) => {
        answer = Promise.resolve(response);
        extend(answer);
      },
    },
    endDispatch: () => {
      isDispatching = false;
    },
    getAnswer: () => answer,
    async settle() {
      while (waiting.length > 0) await waiting.shift();
    },
  };
}

function startWorker(options: { fetch?: (url: string) => Promise<Response> } = {}) {
  const listeners = new Map<string, Listener>();
  const caches = new FakeCacheStorage();
  const fetched: string[] = [];
  const timers = new Map<number, { callback: () => void; ms: number }>();
  let timerId = 0;
  let claims = 0;
  const network = {
    fetch: options.fetch ?? (async () => Promise.reject(new TypeError("Failed to fetch"))),
  };

  runInNewContext(WORKER_SOURCE, {
    self: {
      location: { origin: ORIGIN },
      clients: {
        claim: async () => {
          claims += 1;
        },
      },
      skipWaiting: async () => {},
      addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    },
    caches,
    fetch: (key: Key) => {
      fetched.push(getUrl(key));
      return network.fetch(getUrl(key));
    },
    setTimeout: (callback: () => void, ms: number) => {
      timerId += 1;
      timers.set(timerId, { callback, ms });
      return timerId;
    },
    clearTimeout: (id: number) => timers.delete(id),
    Response,
    URL,
  });

  const dispatch = (type: string, fields: object) => {
    const lifetime = createEvent(fields);
    listeners.get(type)?.(lifetime.event);
    lifetime.endDispatch();
    return lifetime;
  };
  const request = (path: string, init: { mode?: string; method?: string } = {}) =>
    dispatch("fetch", {
      request: {
        url: new URL(path, ORIGIN).href,
        method: init.method ?? "GET",
        mode: init.mode ?? "no-cors",
      },
    });
  return {
    caches,
    fetched,
    timers,
    network,
    dispatch,
    request,
    getClaims: () => claims,
    /** Opens a page and waits until the worker has saved what it wants to. */
    async navigate(path: string): Promise<Response> {
      const lifetime = request(path, { mode: "navigate" });
      const response = await lifetime.getAnswer()!;
      await lifetime.settle();
      return response;
    },
  };
}

function createDeferred() {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const htmlResponse = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
const scriptResponse = (body: string) =>
  new Response(body, { headers: { "Content-Type": "text/javascript" } });

describe("requests the worker leaves alone", () => {
  test.each([
    "/v1/resorts/alta/forecast",
    "/_serverFn/abc",
    "/forecast/alta.md",
    "/forecast/alta.json",
    "/index.md",
    "/llms.txt",
    "/llms-full.txt",
    "/sitemap.xml",
    "https://api.cirque.ski/v1/resorts",
    "https://tiles.example.com/assets/tile.js",
  ])("%s", (path) => {
    const worker = startWorker();
    expect(worker.request(path).getAnswer()).toBeUndefined();
    expect(worker.request(path, { mode: "navigate" }).getAnswer()).toBeUndefined();
    expect(worker.fetched).toEqual([]);
  });

  test("anything but GET, and files it does not know", () => {
    const worker = startWorker();
    const post = worker.request("/forecast/alta", { mode: "navigate", method: "POST" });
    expect(post.getAnswer()).toBeUndefined();
    expect(worker.request("/research/figures/fig1.png").getAnswer()).toBeUndefined();
  });
});

describe("pages", () => {
  test("come from the network even when a copy is saved, and replace that copy", async () => {
    const worker = startWorker({ fetch: async () => htmlResponse("first") });
    expect(await (await worker.navigate("/forecast/alta")).text()).toBe("first");

    worker.network.fetch = async () => htmlResponse("second");
    expect(await (await worker.navigate("/forecast/alta")).text()).toBe("second");

    const saved = await worker.caches.get(PAGES).match(`${ORIGIN}/forecast/alta`);
    expect(await saved?.text()).toBe("second");
    expect(worker.timers.size).toBe(0);
  });

  test("come from the saved copy when the network fails", async () => {
    const worker = startWorker({ fetch: async () => htmlResponse("saved") });
    await worker.navigate("/forecast/alta");
    worker.network.fetch = async () => Promise.reject(new TypeError("Failed to fetch"));
    const response = await worker.navigate("/forecast/alta");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("saved");
  });

  test("come from the saved copy after 5 s, and a late answer is still saved", async () => {
    const worker = startWorker({ fetch: async () => htmlResponse("saved") });
    await worker.navigate("/forecast/alta");

    const late = createDeferred();
    worker.network.fetch = () => late.promise;
    const lifetime = worker.request("/forecast/alta", { mode: "navigate" });
    await Bun.sleep(0);
    const [timer] = worker.timers.values();
    expect(timer?.ms).toBe(5_000);
    timer?.callback();
    expect(await (await lifetime.getAnswer()!).text()).toBe("saved");

    late.resolve(htmlResponse("late"));
    await lifetime.settle();
    const saved = await worker.caches.get(PAGES).match(`${ORIGIN}/forecast/alta`);
    expect(await saved?.text()).toBe("late");
  });

  test("have no time limit when nothing is saved", async () => {
    const slow = createDeferred();
    const worker = startWorker({ fetch: () => slow.promise });
    const lifetime = worker.request("/forecast/alta", { mode: "navigate" });
    await Bun.sleep(0);
    expect(worker.timers.size).toBe(0);
    slow.resolve(htmlResponse("slow"));
    expect(await (await lifetime.getAnswer()!).text()).toBe("slow");
  });

  test("that failed or are not HTML are passed on but not saved", async () => {
    const worker = startWorker({ fetch: async () => htmlResponse("missing", 404) });
    expect((await worker.navigate("/forecast/nowhere")).status).toBe(404);
    worker.network.fetch = async () =>
      new Response("# Alta", { headers: { "Content-Type": "text/markdown" } });
    await worker.navigate("/forecast/alta");
    expect(worker.caches.get(PAGES).entries.size).toBe(0);
  });

  test("open the saved forecast when only its elevation band differs", async () => {
    const worker = startWorker({ fetch: async () => htmlResponse("saved") });
    await worker.navigate("/forecast/alta");
    worker.network.fetch = async () => Promise.reject(new TypeError("Failed to fetch"));
    const response = await worker.navigate("/forecast/alta?band=summit");
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(`${ORIGIN}/forecast/alta`);
    expect((await worker.navigate("/forecast/snowbird?band=summit")).status).toBe(503);
  });

  test("still open when the browser refuses storage", async () => {
    const worker = startWorker({ fetch: async () => htmlResponse("live") });
    worker.caches.open = async () => Promise.reject(new Error("SecurityError"));
    expect(await (await worker.navigate("/forecast/alta")).text()).toBe("live");
    worker.network.fetch = async () => Promise.reject(new TypeError("Failed to fetch"));
    expect((await worker.navigate("/forecast/alta")).status).toBe(503);
  });

  test("are limited to the 40 loaded last", async () => {
    const worker = startWorker({ fetch: async () => htmlResponse("page") });
    for (let index = 0; index < 40; index += 1) await worker.navigate(`/forecast/peak-${index}`);
    // Loading the oldest again makes the second oldest the one to go
    await worker.navigate("/forecast/peak-0");
    await worker.navigate("/forecast/peak-40");
    const { entries } = worker.caches.get(PAGES);
    expect(entries.size).toBe(40);
    expect(entries.has(`${ORIGIN}/forecast/peak-0`)).toBe(true);
    expect(entries.has(`${ORIGIN}/forecast/peak-1`)).toBe(false);
  });
});

describe("the offline page", () => {
  test("lists saved forecasts once each, newest first, and nothing else", async () => {
    const worker = startWorker({ fetch: async () => htmlResponse("page") });
    for (const path of [
      "/dashboard",
      "/forecast/alta?utm_source=mail",
      "/forecast/alta",
      "/forecast/jackson-hole?band=summit",
      `/forecast/point?lat=40.5&lon=-111.6&name=${encodeURIComponent('<b>"Peak"</b>')}`,
    ]) {
      await worker.navigate(path);
    }
    worker.network.fetch = async () => Promise.reject(new TypeError("Failed to fetch"));
    const response = await worker.navigate("/forecast/snowbird");
    expect(response.status).toBe(503);
    expect(response.headers.get("Content-Type")).toContain("text/html");

    const html = await response.text();
    const labels = [...html.matchAll(/<li><a href="([^"]*)">(.*?)<\/a><\/li>/g)].map(
      ([, , label]) => label,
    );
    expect(labels).toEqual([
      "&lt;b&gt;&quot;Peak&quot;&lt;/b&gt;",
      "Jackson Hole (summit)",
      "Alta",
    ]);
    expect(html).toContain('<a href="/forecast/alta">Alta</a>');
    expect(html).not.toContain("<b>");
  });

  test("says how forecasts get saved when there are none", async () => {
    const html = await (await startWorker().navigate("/forecast/alta")).text();
    expect(html).toContain("No connection");
    expect(html).toContain("Forecasts you open with a connection are saved here for later.");
    expect(html).not.toContain("<li>");
  });
});

describe("files", () => {
  test("assets are downloaded once", async () => {
    const worker = startWorker({ fetch: async () => scriptResponse("code") });
    for (let load = 0; load < 2; load += 1) {
      const lifetime = worker.request("/assets/map-view-abc.js");
      expect(await (await lifetime.getAnswer()!).text()).toBe("code");
      await lifetime.settle();
    }
    expect(worker.fetched).toEqual([`${ORIGIN}/assets/map-view-abc.js`]);
  });

  test("an asset removed by a new release still fails, so the page can reload itself", async () => {
    const worker = startWorker({ fetch: async () => new Response("gone", { status: 404 }) });
    const missing = worker.request("/assets/map-view-old.js");
    expect((await missing.getAnswer()!).status).toBe(404);
    await missing.settle();

    worker.network.fetch = async () => htmlResponse("not a script");
    await worker.request("/assets/map-view-old.js").settle();
    expect(worker.caches.get(ASSETS).entries.size).toBe(0);
  });

  test("assets are limited to 150, oldest out first", async () => {
    const worker = startWorker({ fetch: async () => scriptResponse("code") });
    for (let index = 0; index < 151; index += 1) {
      await worker.request(`/assets/chunk-${index}.js`).settle();
    }
    const { entries } = worker.caches.get(ASSETS);
    expect(entries.size).toBe(150);
    expect(entries.has(`${ORIGIN}/assets/chunk-0.js`)).toBe(false);
  });

  test("icons come from the saved copy while a new one is fetched", async () => {
    const worker = startWorker({ fetch: async () => new Response("old") });
    await worker.request("/cirque-icon.png").settle();
    worker.network.fetch = async () => new Response("new");
    const texts: string[] = [];
    for (let load = 0; load < 2; load += 1) {
      const lifetime = worker.request("/cirque-icon.png");
      texts.push(await (await lifetime.getAnswer()!).text());
      await lifetime.settle();
    }
    expect(texts).toEqual(["old", "new"]);
  });
});

describe("the warm message", () => {
  const warm = (worker: ReturnType<typeof startWorker>, files: string[]) =>
    worker
      .dispatch("message", {
        data: { type: "warm", page: `${ORIGIN}/forecast/alta`, files } satisfies WarmMessage,
      })
      .settle();
  const answer = async (url: string) =>
    url.includes("/assets/") ? scriptResponse("code") : htmlResponse("page");

  test("saves the page and its files, and skips the rest", async () => {
    const worker = startWorker({ fetch: answer });
    await warm(worker, [
      `${ORIGIN}/assets/app.js`,
      `${ORIGIN}/v1/resorts`,
      `${ORIGIN}/research/figures/fig1.png`,
    ]);
    expect([...worker.fetched].sort()).toEqual([
      `${ORIGIN}/assets/app.js`,
      `${ORIGIN}/forecast/alta`,
    ]);
    expect(worker.caches.get(PAGES).entries.has(`${ORIGIN}/forecast/alta`)).toBe(true);
    expect(worker.caches.get(ASSETS).entries.has(`${ORIGIN}/assets/app.js`)).toBe(true);
  });

  test("downloads nothing that is already saved", async () => {
    const worker = startWorker({ fetch: answer });
    await warm(worker, [`${ORIGIN}/assets/app.js`]);
    await warm(worker, [`${ORIGIN}/assets/app.js`]);
    expect(worker.fetched).toHaveLength(2);
  });

  test("one file that fails does not stop the others", async () => {
    const worker = startWorker({
      fetch: async (url) =>
        url.endsWith("/broken.js") ? Promise.reject(new TypeError("Failed to fetch")) : answer(url),
    });
    await warm(worker, [`${ORIGIN}/assets/broken.js`, `${ORIGIN}/assets/app.js`]);
    expect([...worker.caches.get(ASSETS).entries.keys()]).toEqual([`${ORIGIN}/assets/app.js`]);
  });

  test("keeps the files of the current page ahead of older releases", async () => {
    const worker = startWorker({ fetch: answer });
    await worker.request("/assets/in-use.js").settle();
    for (let index = 0; index < 149; index += 1) {
      await worker.request(`/assets/old-${index}.js`).settle();
    }
    await warm(worker, [`${ORIGIN}/assets/in-use.js`]);
    await worker.request("/assets/new.js").settle();
    const { entries } = worker.caches.get(ASSETS);
    expect(entries.has(`${ORIGIN}/assets/in-use.js`)).toBe(true);
    expect(entries.has(`${ORIGIN}/assets/old-0.js`)).toBe(false);
  });

  test("does not save again the files that are in no danger of being removed", async () => {
    const worker = startWorker({ fetch: answer });
    for (let index = 0; index < 149; index += 1) {
      await worker.request(`/assets/old-${index}.js`).settle();
    }
    await worker.request("/assets/in-use.js").settle();
    const { entries } = worker.caches.get(ASSETS);
    const orderBefore = [...entries.keys()];
    // Both are among the 75 saved last. Saving one again would move it to the end.
    await warm(worker, [`${ORIGIN}/assets/old-100.js`, `${ORIGIN}/assets/in-use.js`]);
    expect([...entries.keys()]).toEqual(orderBefore);
  });

  test("any other message is ignored", async () => {
    const worker = startWorker();
    for (const data of [undefined, "warm", { type: "warm" }, { type: "other", files: [] }]) {
      await worker.dispatch("message", { data }).settle();
    }
    expect(worker.fetched).toEqual([]);
  });
});

test("a new version deletes only its own older caches, then takes control", async () => {
  const worker = startWorker();
  for (const name of [PAGES, ASSETS, "cirque-pages-v0", "another-app"]) worker.caches.get(name);
  await worker.dispatch("activate", {}).settle();
  expect([...worker.caches.stores.keys()]).toEqual([PAGES, ASSETS, "another-app"]);
  expect(worker.getClaims()).toBe(1);
});

describe("registerServiceWorker", () => {
  function createHost(overrides: Partial<ServiceWorkerHost> = {}) {
    const steps: string[] = [];
    const messages: WarmMessage[] = [];
    const host: ServiceWorkerHost = {
      whenLoaded: async () => {
        steps.push("loaded");
      },
      register: async (url) => {
        steps.push(`register ${url}`);
      },
      getActiveWorker: async () => ({ postMessage: (message) => messages.push(message) }),
      getPageUrl: () => `${ORIGIN}/forecast/alta`,
      getLoadedUrls: () => [`${ORIGIN}/assets/app.js`],
      ...overrides,
    };
    return { host, steps, messages };
  }

  test("registers after the page has loaded, then sends what it loaded", async () => {
    const { host, steps, messages } = createHost();
    await registerServiceWorker(host);
    expect(steps).toEqual(["loaded", "register /sw.js"]);
    expect(messages).toEqual([
      {
        type: "warm",
        page: `${ORIGIN}/forecast/alta`,
        files: [`${ORIGIN}/assets/app.js`],
      },
    ]);
  });

  test("a browser that refuses is not an error", async () => {
    const { host, messages } = createHost({
      register: async () => Promise.reject(new Error("SecurityError")),
    });
    await registerServiceWorker(host);
    expect(messages).toEqual([]);
  });

  test("does nothing outside a production browser build", async () => {
    await expect(registerServiceWorker()).resolves.toBeUndefined();
  });

  test("only files from this site are sent, once each", () => {
    const { files } = buildWarmMessage(`${ORIGIN}/map`, [
      `${ORIGIN}/assets/app.js`,
      `${ORIGIN}/assets/app.js`,
      "https://api.cirque.ski/v1/resorts",
      "https://cirque.ski.example.com/assets/app.js",
      "data:image/png;base64,AAAA",
    ]);
    expect(files).toEqual([`${ORIGIN}/assets/app.js`]);
  });
});

describe("the web manifest", () => {
  interface Manifest {
    start_url: string;
    scope: string;
    display: string;
    icons: Array<{ src: string; sizes: string; type: string }>;
    shortcuts: Array<{ name: string; url: string }>;
  }
  const manifest = JSON.parse(
    readFileSync(join(PUBLIC_DIR, "manifest.webmanifest"), "utf8"),
  ) as Manifest;

  test("can be installed", () => {
    expect(manifest).toMatchObject({ start_url: "/", scope: "/", display: "standalone" });
  });

  test.each(manifest.icons)("$src is a PNG of the size it claims", ({ src, sizes, type }) => {
    const png = readFileSync(join(PUBLIC_DIR, src));
    expect(type).toBe("image/png");
    expect(png.toString("latin1", 1, 4)).toBe("PNG");
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes);
  });

  test.each(manifest.shortcuts)("the $name shortcut opens a real page", ({ url }) => {
    expect(existsSync(join(import.meta.dir, `../src/routes${url}.tsx`))).toBe(true);
  });
});
