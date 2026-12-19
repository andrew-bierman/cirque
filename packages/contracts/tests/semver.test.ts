import { describe, expect, it } from "bun:test";
import {
  computeAndroidVersionCode,
  computeNextVersion,
  parseSemver,
} from "../../../scripts/bump-version";

describe("SemVer version bumping", () => {
  it("parses valid major.minor.patch strings and rejects invalid versions", () => {
    expect(parseSemver("0.1.0")).toEqual({ major: 0, minor: 1, patch: 0 });
    expect(parseSemver("1.0.2")).toEqual({ major: 1, minor: 0, patch: 2 });
    expect(parseSemver("0.12.34")).toEqual({ major: 0, minor: 12, patch: 34 });
    expect(() => parseSemver("v0.1.0")).toThrow();
    expect(() => parseSemver("0.1")).toThrow();
    expect(() => parseSemver("0.1.0-alpha.1")).toThrow();
  });

  it("applies patch bumps for fixes, chores, styling, and non-feature commits", () => {
    expect(computeNextVersion("0.1.0", "🐛 Fix NWS wind unit conversion")).toBe("0.1.1");
    expect(computeNextVersion("0.1.0", "🎨 Polish glass elevation cards")).toBe("0.1.1");
    expect(computeNextVersion("0.1.0", "🧪 Add workers ledger tests")).toBe("0.1.1");
    expect(computeNextVersion("0.1.0", "📸 Update README screenshots")).toBe("0.1.1");
    expect(computeNextVersion("0.1.0", "🗺️ Add Dolomites resorts")).toBe("0.1.1");
    expect(computeNextVersion("0.1.0", "🍎 Handle 404 from manualPrices")).toBe("0.1.1");
    expect(computeNextVersion("0.1.0", "✈️ Configure TestFlight workflow")).toBe("0.1.1");
    expect(computeNextVersion("0.1.0", "🔍 Add XML sitemap")).toBe("0.1.1");
    expect(computeNextVersion("0.2.3", "fix: handle empty forecast payload")).toBe("0.2.4");
    expect(computeNextVersion("1.0.2", "🐛 Fix NWS wind unit conversion")).toBe("1.0.3");
    expect(computeNextVersion("1.0.2", "chore: update dependencies")).toBe("1.0.3");
    expect(computeNextVersion("2.3.4", "chore: release")).toBe("2.3.5");
  });

  it("applies minor bumps and resets patch to 0 for feature Gitmoji and feat commits", () => {
    expect(computeNextVersion("0.1.1", "✨ Add automated SemVer")).toBe("0.2.0");
    expect(computeNextVersion("0.1.4", "🚀 Launch global resort search")).toBe("0.2.0");
    expect(computeNextVersion("0.1.4", "⚡ Code-split web bundles")).toBe("0.2.0");
    expect(computeNextVersion("0.1.4", "🧠 Add split-conformal calibration")).toBe("0.2.0");
    expect(computeNextVersion("0.1.4", "❄️ Add powder-threshold filter")).toBe("0.2.0");
    expect(computeNextVersion("1.0.2", "✨ Add multi-resort comparison")).toBe("1.1.0");
    expect(computeNextVersion("1.0.2", "feat: add multi-resort comparison")).toBe("1.1.0");
    expect(computeNextVersion("1.0.2", "feat(api): add telemetry endpoint")).toBe("1.1.0");
    expect(computeNextVersion("2.3.4", "✨ Add feature\n\nDetailed squash body")).toBe("2.4.0");
  });

  it("preserves major version without rolling over automatically", () => {
    expect(computeNextVersion("0.99.5", "✨ Never roll over to 1.0.0")).toBe("0.100.0");
    expect(computeNextVersion("1.99.5", "✨ Never roll over to 2.0.0")).toBe("1.100.0");
  });

  it("computes monotonic Android versionCode from SemVer", () => {
    expect(computeAndroidVersionCode("0.1.0")).toBe(1000);
    expect(computeAndroidVersionCode("1.0.57")).toBe(1000057);
    expect(computeAndroidVersionCode("1.1.4")).toBe(1001004);
    expect(computeAndroidVersionCode("2.12.34")).toBe(2012034);
    expect(computeAndroidVersionCode("1.0.100")).toBeLessThan(computeAndroidVersionCode("1.1.0"));
    expect(computeAndroidVersionCode("1.100.0")).toBeLessThan(computeAndroidVersionCode("2.0.0"));
    expect(() => computeAndroidVersionCode("1.1000.0")).toThrow(RangeError);
    expect(() => computeAndroidVersionCode("1.0.1000")).toThrow(RangeError);
    expect(() => computeAndroidVersionCode("2101.0.0")).toThrow(RangeError);
    expect(() => computeAndroidVersionCode("v1.1.4")).toThrow();
  });
});
