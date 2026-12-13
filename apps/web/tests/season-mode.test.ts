import { describe, expect, it } from "bun:test";
import { isDualSeasonEnabled, resolveEffectiveSeason } from "../src/lib/season-mode";

describe("isDualSeasonEnabled", () => {
  it("returns false on cirque.ski and any *.cirque.ski subdomain", () => {
    expect(isDualSeasonEnabled("cirque.ski")).toBe(false);
    expect(isDualSeasonEnabled("www.cirque.ski")).toBe(false);
    expect(isDualSeasonEnabled("app.cirque.ski")).toBe(false);
    expect(isDualSeasonEnabled("CIRQUE.SKI:443", "true")).toBe(false);
    expect(isDualSeasonEnabled("staging.cirque.ski", true)).toBe(false);
  });

  it("returns true on getcirque.com, *.getcirque.com, and getcirque.*", () => {
    expect(isDualSeasonEnabled("getcirque.com")).toBe(true);
    expect(isDualSeasonEnabled("www.getcirque.com")).toBe(true);
    expect(isDualSeasonEnabled("app.getcirque.com")).toBe(true);
    expect(isDualSeasonEnabled("getcirque.dev")).toBe(true);
    expect(isDualSeasonEnabled("getcirque.localhost:5173")).toBe(true);
  });

  it("falls back to VITE_ENABLE_DUAL_SEASON on other hosts", () => {
    expect(isDualSeasonEnabled("localhost", "true")).toBe(true);
    expect(isDualSeasonEnabled("localhost", "false")).toBe(false);
    expect(isDualSeasonEnabled("localhost", undefined)).toBe(false);
    expect(isDualSeasonEnabled("127.0.0.1", "true")).toBe(true);
  });
});

describe("resolveEffectiveSeason", () => {
  it("forces winter when dual season is disabled", () => {
    expect(resolveEffectiveSeason("summer", false)).toBe("winter");
    expect(resolveEffectiveSeason("winter", false)).toBe("winter");
  });

  it("respects preferred season when dual season is enabled", () => {
    expect(resolveEffectiveSeason("summer", true)).toBe("summer");
    expect(resolveEffectiveSeason("winter", true)).toBe("winter");
  });
});
