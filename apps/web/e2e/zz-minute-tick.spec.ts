import type { Page } from "@playwright/test";
import { installCirqueApiMocks } from "./api-mocks";
import { test } from "./test";

async function measure(page: Page, path: string, label: string) {
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  await page.clock.install({ time: new Date("2026-01-04T18:00:00Z") });
  await page.goto(path);
  await page.waitForTimeout(4000);

  const { metrics: m0 } = await session.send("Performance.getMetrics");
  const s0 = m0.find((m) => m.name === "ScriptDuration")?.value ?? 0;
  const t0 = m0.find((m) => m.name === "TaskDuration")?.value ?? 0;

  await page.clock.runFor("05:00");
  await page.waitForTimeout(2000);

  const { metrics: m1 } = await session.send("Performance.getMetrics");
  const s1 = m1.find((m) => m.name === "ScriptDuration")?.value ?? 0;
  const t1 = m1.find((m) => m.name === "TaskDuration")?.value ?? 0;

  console.log(
    `RESULT ${label} script=${((s1 - s0) * 1000).toFixed(1)}ms task=${((t1 - t0) * 1000).toFixed(1)}ms`,
  );
  await session.detach();
}

test("scratch: cost of the clock tick", async ({ page }) => {
  test.setTimeout(300_000);
  await installCirqueApiMocks(page);
  await measure(page, "/forecast/alta", "forecast");
  await page.unroute("**/v1/**");
  await installCirqueApiMocks(page);
  await measure(page, "/compare", "compare");
});
