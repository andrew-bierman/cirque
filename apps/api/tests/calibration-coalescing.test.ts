import { describe, expect, test } from "bun:test";
import { clearInMemoryCaches, loadResortCalibrationProfiles } from "../src/storage/cache";
import type { Env } from "../src/types";

describe("loadResortCalibrationProfiles coalescing", () => {
  test("coalesces concurrent cold-isolate calibration queries per D1 binding", async () => {
    clearInMemoryCaches();
    let prepareCalls = 0;

    const fakeDb = {
      prepare: () => {
        prepareCalls++;
        return {
          bind: () => ({
            raw: async () => {
              await new Promise((resolve) => setTimeout(resolve, 20));
              return [];
            },
            all: async () => {
              await new Promise((resolve) => setTimeout(resolve, 20));
              return { results: [] };
            },
          }),
          raw: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return [];
          },
          all: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return { results: [] };
          },
        };
      },
    } as unknown as D1Database;

    const env: Env = { DB: fakeDb };
    const [a, b, c] = await Promise.all([
      loadResortCalibrationProfiles(env),
      loadResortCalibrationProfiles(env),
      loadResortCalibrationProfiles(env),
    ]);

    expect(prepareCalls).toBe(1);
    expect(a.size).toBe(0);
    expect(b.size).toBe(0);
    expect(c.size).toBe(0);
    clearInMemoryCaches();
  });
});
