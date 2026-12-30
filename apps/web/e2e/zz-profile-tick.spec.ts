import { expect, test } from "@playwright/test";
import { installCirqueApiMocks } from "./api-mocks";

/**
 * Scratch harness: CPU-profile the once-a-minute clock tick and report the heaviest
 * self-time functions, so we know which part of the tree to work on.
 */
test("profile the minute tick", async ({ page }) => {
  await installCirqueApiMocks(page);
  await page.clock.install({ time: new Date("2026-01-04T18:00:00Z") });

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 100 });

  await page.goto("/forecast/alta");
  await page.waitForSelector("text=Made");
  await page.clock.runFor("00:30");

  await cdp.send("Profiler.start");
  await page.clock.runFor("05:00");
  const { profile } = await cdp.send("Profiler.stop");

  const byId = new Map<number, { name: string; url: string; self: number }>();
  for (const node of profile.nodes) {
    byId.set(node.id, {
      name: node.callFrame.functionName || "(anonymous)",
      url: node.callFrame.url,
      self: 0,
    });
  }
  const counts = new Map<number, number>();
  for (const id of profile.samples ?? []) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const total = profile.samples?.length ?? 0;
  const rows = [...counts.entries()]
    .map(([id, count]) => {
      const node = byId.get(id);
      return { name: node?.name ?? "?", url: node?.url ?? "", count };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 30);

  console.log(`TOTAL_SAMPLES ${total}`);
  for (const row of rows) {
    console.log(
      `${row.count}\t${((row.count / total) * 100).toFixed(1)}%\t${row.name}\t${row.url.replace(/.*\/apps\/web\//, "")}`,
    );
  }
  expect(total).toBeGreaterThan(0);
});
