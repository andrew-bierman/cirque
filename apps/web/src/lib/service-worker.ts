export const SERVICE_WORKER_URL = "/sw.js";

/** What public/sw.js saves when it is told what a page loaded before it took control. */
export interface WarmMessage {
  type: "warm";
  page: string;
  files: string[];
}

/** The parts of the browser that registration needs, so tests can replace them. */
export interface ServiceWorkerHost {
  register: (url: string) => Promise<unknown>;
  /** Settles once a worker is in control, so every later request already goes through it. */
  getActiveWorker: () => Promise<{ postMessage: (message: WarmMessage) => void } | null>;
  whenLoaded: () => Promise<void>;
  getPageUrl: () => string;
  getLoadedUrls: () => string[];
}

function whenWindowLoaded(): Promise<void> {
  if (document.readyState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    window.addEventListener("load", () => resolve(), { once: true });
  });
}

async function getActivatedWorker(container: ServiceWorkerContainer): Promise<ServiceWorker | null> {
  const { active } = await container.ready;
  if (active?.state === "activating") {
    await new Promise<void>((resolve) => {
      active.addEventListener("statechange", () => resolve(), { once: true });
    });
  }
  return active;
}

/** Null on the server, in development, and in browsers without service workers. */
function getBrowserHost(): ServiceWorkerHost | null {
  if (!import.meta.env.PROD || typeof window === "undefined") return null;
  if (!("serviceWorker" in navigator)) return null;
  const { serviceWorker } = navigator;
  return {
    register: (url) => serviceWorker.register(url),
    getActiveWorker: () => getActivatedWorker(serviceWorker),
    whenLoaded: whenWindowLoaded,
    getPageUrl: () => window.location.href,
    getLoadedUrls: () => performance.getEntriesByType("resource").map(({ name }) => name),
  };
}

export function buildWarmMessage(pageUrl: string, loadedUrls: readonly string[]): WarmMessage {
  const { origin } = new URL(pageUrl);
  const files = loadedUrls.filter((url) => url.startsWith(`${origin}/`));
  return { type: "warm", page: pageUrl, files: [...new Set(files)] };
}

/**
 * Lets pages seen before open without a signal. It waits for the page to load so that it never
 * competes with it, and never rejects, because the site works the same without a worker.
 */
export async function registerServiceWorker(
  host: ServiceWorkerHost | null = getBrowserHost(),
): Promise<void> {
  if (!host) return;
  try {
    await host.whenLoaded();
    await host.register(SERVICE_WORKER_URL);
    const worker = await host.getActiveWorker();
    worker?.postMessage(buildWarmMessage(host.getPageUrl(), host.getLoadedUrls()));
  } catch {
    // Private browsing and some browser settings refuse service workers
  }
}
