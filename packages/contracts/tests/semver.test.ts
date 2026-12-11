import { describe, expect, it } from "bun:test";
import { computeNextPreV1Version, parseSemver } from "../../../scripts/bump-version.mjs";

describe("pre-1.0 SemVer version bumping", () => {
  it("parses valid major.minor.patch strings and rejects invalid versions", () => {
    expect(parseSemver("0.1.0")).toEqual({ major: 0, minor: 1, patch: 0 });
    expect(parseSemver("0.12.34")).toEqual({ major: 0, minor: 12, patch: 34 });
    expect(() => parseSemver("v0.1.0")).toThrow();
    expect(() => parseSemver("0.1")).toThrow();
    expect(() => parseSemver("0.1.0-alpha.1")).toThrow();
  });

  it("applies patch bumps for fixes, chores, styling, and non-feature commits", () => {
    expect(computeNextPreV1Version("0.1.0", "🐛 Fix NWS wind unit conversion")).toBe("0.1.1");
    expect(computeNextPreV1Version("0.1.0", "🎨 Polish glass elevation cards")).toBe("0.1.1");
    expect(computeNextPreV1Version("0.1.0", "🧪 Add workers ledger tests")).toBe("0.1.1");
    expect(computeNextPreV1Version("0.1.0", "📸 Update README screenshots")).toBe("0.1.1");
    expect(computeNextPreV1Version("0.1.0", "🗺️ Add Dolomites resorts")).toBe("0.1.1");
    expect(computeNextPreV1Version("0.1.0", "🍎 Handle 404 from manualPrices")).toBe("0.1.1");
    expect(computeNextPreV1Version("0.1.0", "✈️ Configure TestFlight workflow")).toBe("0.1.1");
    expect(computeNextPreV1Version("0.1.0", "🔍 Add XML sitemap")).toBe("0.1.1");
    expect(computeNextPreV1Version("0.2.3", "fix: handle empty forecast payload")).toBe("0.2.4");
    expect(computeNextPreV1Version("0.2.3", "chore: update dependencies")).toBe("0.2.4");
  });

  it("applies minor bumps and resets patch to 0 for feature Gitmoji and feat commits", () => {
    expect(computeNextPreV1Version("0.1.1", "✨ Add automated pre-1.0 SemVer")).toBe("0.2.0");
    expect(computeNextPreV1Version("0.1.4", "🚀 Launch global resort search")).toBe("0.2.0");
    expect(computeNextPreV1Version("0.1.4", "⚡ Code-split web bundles")).toBe("0.2.0");
    expect(computeNextPreV1Version("0.1.4", "🧠 Add split-conformal calibration")).toBe("0.2.0");
    expect(computeNextPreV1Version("0.1.4", "❄️ Add powder-threshold filter")).toBe("0.2.0");
    expect(computeNextPreV1Version("0.1.4", "feat: add multi-resort comparison")).toBe("0.2.0");
    expect(computeNextPreV1Version("0.1.4", "feat(api): add telemetry endpoint")).toBe("0.2.0");
    expect(computeNextPreV1Version("0.1.4", "✨ Add feature\n\nDetailed squash body")).toBe("0.2.0");
  });

  it("strictly enforces major === 0 (< 1.0.0) and throws on >= 1.0.0", () => {
    expect(computeNextPreV1Version("0.99.5", "✨ Never roll over to 1.0.0")).toBe("0.100.0");
    expect(() => computeNextPreV1Version("1.0.0", "🐛 Fix bug")).toThrow();
    expect(() => computeNextPreV1Version("1.0.0", "✨ New feature")).toThrow();
    expect(() => computeNextPreV1Version("2.3.4", "chore: release")).toThrow();
  });
});
