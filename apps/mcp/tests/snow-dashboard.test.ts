import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createCirqueServer } from "../src/server";

const checkedAt = "2026-12-11T21:00:00Z";

async function withMockServer(
  fetchImpl: (url: URL, init?: RequestInit) => Promise<Response> | Response,
  run: (client: Client) => Promise<void>,
) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createCirqueServer("https://api.cirque.ski", ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    return Promise.resolve(fetchImpl(url, init));
  }) as typeof fetch);
  const client = new Client({ name: "cirque-snow-dashboard-test", version: "0.1.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    await run(client);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

function dashboardResponse() {
  return Response.json({
    generatedAt: checkedAt,
    engineVersion: "1.5.62",
    mlModelVersion: "test",
    leaders: [],
    totalResortsTracked: 0,
    activeStormCount: 0,
    maxSnow7dCm: 0,
    topResortSlug: null,
    summaryHeadline: "No resorts tracked.",
  });
}

async function expectValidationRejection(promise: Promise<unknown>): Promise<string> {
  try {
    const result = (await promise) as { isError?: boolean; content?: Array<{ text?: string }> };
    expect(result.isError).toBe(true);
    return result.content?.map((part) => part.text ?? "").join(" ") ?? "";
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error instanceof Error ? error.message : String(error);
  }
}

test("get_snow_dashboard rejects >15 slugs and accepts 15 slugs", async () => {
  const seenQueries: string[] = [];
  await withMockServer(
    (url) => {
      seenQueries.push(url.search);
      return dashboardResponse();
    },
    async (client) => {
      const sixteen = Array.from({ length: 16 }, (_, i) => `resort-${i}`);
      for (const slugs of [sixteen, sixteen.join(",")]) {
        const message = await expectValidationRejection(
          client.callTool({ name: "get_snow_dashboard", arguments: { slugs } }),
        );
        expect(message).toMatch(/Input validation error/);
      }
      expect(seenQueries).toHaveLength(0);

      const fifteen = Array.from({ length: 15 }, (_, i) => `resort-${i}`);
      for (const slugs of [fifteen, fifteen.join(",")]) {
        const result = await client.callTool({ name: "get_snow_dashboard", arguments: { slugs } });
        expect(result.isError).toBeFalsy();
      }
      expect(seenQueries).toHaveLength(2);
      expect(seenQueries[0]).toBe(`?slugs=${encodeURIComponent(fifteen.join(","))}`);
      expect(seenQueries[1]).toBe(`?slugs=${encodeURIComponent(fifteen.join(","))}`);
    },
  );
});

test("get_snow_dashboard rejects slugs strings over 1000 characters with a validation error", async () => {
  const seenQueries: string[] = [];
  await withMockServer(
    (url) => {
      seenQueries.push(url.search);
      return dashboardResponse();
    },
    async (client) => {
      const longSlugs = Array.from(
        { length: 15 },
        (_, i) => `resort-${String(i).padStart(2, "0")}-${"x".repeat(80)}`,
      );
      expect(longSlugs).toHaveLength(15);
      const csv = longSlugs.join(",");
      expect(csv.length).toBeGreaterThan(1000);

      const stringMessage = await expectValidationRejection(
        client.callTool({ name: "get_snow_dashboard", arguments: { slugs: csv } }),
      );
      expect(stringMessage).toMatch(/Input validation error/);
      expect(stringMessage).toMatch(/1000/);

      const arrayMessage = await expectValidationRejection(
        client.callTool({ name: "get_snow_dashboard", arguments: { slugs: longSlugs } }),
      );
      expect(arrayMessage).toMatch(/Input validation error/);
      expect(arrayMessage).toMatch(/1000/);

      expect(seenQueries).toHaveLength(0);

      // Exactly 1000 characters is accepted, matching the API's maxLength: 1000.
      const xCounts = Array.from({ length: 15 }, () => 60);
      xCounts[14] += 11;
      const boundarySlugs = xCounts.map(
        (xCount, i) => `r-${String(i).padStart(2, "0")}-${"x".repeat(xCount)}`,
      );
      const boundaryCsv = boundarySlugs.join(",");
      expect(boundaryCsv.length).toBe(1000);
      const boundaryRes = await client.callTool({
        name: "get_snow_dashboard",
        arguments: { slugs: boundaryCsv },
      });
      expect(boundaryRes.isError).toBeFalsy();
      expect(seenQueries).toHaveLength(1);

      const overBoundaryCsv = [boundarySlugs.slice(0, 14), `${boundarySlugs[14]}x`].join(",");
      expect(overBoundaryCsv.length).toBe(1001);
      const overBoundaryMessage = await expectValidationRejection(
        client.callTool({ name: "get_snow_dashboard", arguments: { slugs: overBoundaryCsv } }),
      );
      expect(overBoundaryMessage).toMatch(/1000/);
      expect(seenQueries).toHaveLength(1);
    },
  );
});
