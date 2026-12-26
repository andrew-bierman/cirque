import { type Page, test as base, expect } from "@playwright/test";
import type { TrackRecordDay } from "@cirque/contracts";
import type { FeedLog, FeedMode, FeedName } from "./feeds";
import { API_URL, FEEDS_URL, WEB_URL } from "./ports";

export { expect };

async function post(url: string, body?: unknown): Promise<void> {
  const response = await fetch(url, { method: "POST", body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`POST ${url} answered ${response.status}`);
}

/** Changes how one or more third-party feeds behave until the test ends. */
export function setFeeds(modes: Partial<Record<FeedName, FeedMode>>): Promise<void> {
  return post(`${FEEDS_URL}/modes`, modes);
}

/** Moves everything the API has stored `hours` into the past, and empties its short-lived caches. */
export function ageStoredCopies(hours: number): Promise<void> {
  return post(`${API_URL}/__e2e/age?hours=${hours}`);
}

/** Puts forecasts that were already checked against real snow into the API's local database. */
export function saveCheckedForecasts(slug: string, forecasts: TrackRecordDay[]): Promise<void> {
  return post(`${API_URL}/__e2e/track-record?slug=${slug}`, forecasts);
}

export async function readFeedLog(): Promise<FeedLog> {
  return (await fetch(`${FEEDS_URL}/log`)).json() as Promise<FeedLog>;
}

export async function getFromApi<T>(path: string): Promise<T> {
  const response = await fetch(`${API_URL}${path}`);
  if (!response.ok) throw new Error(`GET ${path} answered ${response.status}`);
  return response.json() as Promise<T>;
}

/** A click can land before the server-rendered page is interactive, so repeat it until it works. */
export async function clickUntil(click: () => Promise<void>, worked: () => Promise<void>) {
  await expect(async () => {
    await click();
    await worked();
  }).toPass({ timeout: 20_000 });
}

export async function openForecast(page: Page, slug: string, name: string): Promise<void> {
  await page.goto(`/forecast/${slug}`);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

/**
 * Every test starts with empty storage and healthy feeds. It fails if the page throws, or if the
 * page or the API asks for a host that this machine does not serve.
 */
export const test = base.extend<{ stack: void }>({
  stack: [
    async ({ context }, use) => {
      await post(`${FEEDS_URL}/reset`);
      await post(`${API_URL}/__e2e/reset`);

      const pageErrors: Error[] = [];
      context.on("weberror", (webError) => pageErrors.push(webError.error()));
      const localOrigins = [WEB_URL, API_URL];
      const outsideRequests: string[] = [];
      await context.route(
        (url) => url.protocol.startsWith("http") && !localOrigins.includes(url.origin),
        (route) => {
          outsideRequests.push(route.request().url());
          return route.abort();
        },
      );

      await use();

      expect(pageErrors).toEqual([]);
      expect(outsideRequests, "Browser requests to other hosts").toEqual([]);
      expect((await readFeedLog()).unknown, "API requests to unknown hosts").toEqual([]);
    },
    { auto: true },
  ],
});
