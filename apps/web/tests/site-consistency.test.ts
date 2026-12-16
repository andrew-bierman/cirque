import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CIRQUE_BENCHMARK_SUMMARY,
  CIRQUE_HEALTH_MODEL_VERSION,
  CIRQUE_MODEL_DISPLAY_NAME,
  CIRQUE_MODEL_ID,
  RESORTS_CATALOG,
} from "@cirque/contracts";
import { HOLDOUT_METRICS } from "../src/lib/site-content";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

describe("site and model consistency", () => {
  test("homepage metrics derive from @cirque/contracts without inflated claims", () => {
    const joined = HOLDOUT_METRICS.map((m) => `${m.label} ${m.value} ${m.detail}`).join(" ");

    expect(joined).toContain(`${CIRQUE_BENCHMARK_SUMMARY.totalStations} mountain sensors`);
    expect(joined).toContain(`${CIRQUE_BENCHMARK_SUMMARY.totalStormRows.toLocaleString("en-US")} storms`);
    expect(joined).not.toContain("733");
    expect(joined).not.toContain("164,000");
    expect(joined).not.toContain("80% of the time");
    expect(joined).not.toContain("8 in 10");
    expect(joined).not.toMatch(/2[×x]\s*closer/i);
  });

  test("README benchmark summary matches canonical @cirque/contracts counts", () => {
    const readme = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
    expect(readme).toContain(`${CIRQUE_BENCHMARK_SUMMARY.totalStations} mountain stations`);
    expect(readme).toContain(
      `${CIRQUE_BENCHMARK_SUMMARY.totalStormRows.toLocaleString("en-US")} storm rows`,
    );
    expect(readme).toContain(
      `${CIRQUE_BENCHMARK_SUMMARY.totalHoldoutStormsV3.toLocaleString("en-US")}`,
    );
  });

  test("API model identity uses canonical Cirque-3.0 constants", () => {
    expect(CIRQUE_MODEL_ID).toBe("cirque-3.0");
    expect(CIRQUE_MODEL_DISPLAY_NAME).toBe("Cirque-3.0");
    expect(CIRQUE_HEALTH_MODEL_VERSION).toBe("cirque-3.0-conus / cirque-3.0-global");

    const cacheTs = readFileSync(path.join(REPO_ROOT, "apps/api/src/storage/cache.ts"), "utf8");
    const healthTs = readFileSync(path.join(REPO_ROOT, "apps/api/src/routes/health.ts"), "utf8");
    expect(cacheTs).not.toContain("Cirque Edge ML v3");
    expect(cacheTs).toContain("CIRQUE_MODEL_DISPLAY_NAME");
    expect(healthTs).toContain("CIRQUE_HEALTH_MODEL_VERSION");
  });

  test("README resort count matches RESORTS_CATALOG.length", () => {
    const readme = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
    expect(readme).toContain(`${RESORTS_CATALOG.length} Curated Resorts`);
  });

  test("no active docs or manifests instruct running unpublished bunx/npx @cirque/mcp", () => {
    const files = [
      "README.md",
      "docs/integrations/ai-platforms-and-stores.md",
      "apps/mcp/server.json",
      "apps/mcp/smithery.yaml",
      "integrations/claude-desktop-extension/manifest.json",
    ];
    for (const rel of files) {
      const content = readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(content).not.toMatch(/(?:bunx|npx)\s+@cirque\/mcp/);
    }
  });

  test("CITATION.cff version matches package.json version", () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      version: string;
    };
    const citation = readFileSync(path.join(REPO_ROOT, "CITATION.cff"), "utf8");
    expect(citation).toContain(`version: "${pkg.version}"`);
    expect(citation).toContain("Cirque-3:");
  });

  test("apps/mcp/README.md advertises live mcp.cirque.ski/mcp endpoint", () => {
    const mcpReadme = readFileSync(path.join(REPO_ROOT, "apps/mcp/README.md"), "utf8");
    expect(mcpReadme).toContain("https://mcp.cirque.ski/mcp");
    expect(mcpReadme).not.toContain("does not claim a live MCP endpoint");
  });

  test("App Store copy matches canonical benchmark station and storm counts", () => {
    const stations = String(CIRQUE_BENCHMARK_SUMMARY.totalStations);
    const storms = CIRQUE_BENCHMARK_SUMMARY.totalStormRows.toLocaleString("en-US");
    for (const rel of ["docs/app-store/asc-metadata.md", "apps/apple/scripts/asc_submit.py"]) {
      const content = readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(content).toContain(`${stations} mountain stations`);
      expect(content).toContain(`${storms} storms`);
      expect(content).not.toContain("197 SNOTEL");
      expect(content).not.toContain("33,500+");
    }
  });

  test("README roadmap checks off App Store launch and notes Android Play Store status", () => {
    const readme = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
    expect(readme).toContain("- [x] Public App Store launch across iOS, iPadOS & macOS");
    expect(readme).toContain("not yet published on Google Play Store");
  });

  test("root doctor script pins react-doctor in devDependencies", () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.devDependencies?.["react-doctor"]).toBeTruthy();
    expect(pkg.scripts?.doctor).not.toContain("@latest");
    expect(pkg.scripts?.doctor).not.toContain("bunx");
  });

  test("semver-bump skips release-branch PR CI without skipping main merge CI", () => {
    const semverYml = readFileSync(
      path.join(REPO_ROOT, ".github/workflows/semver-bump.yml"),
      "utf8",
    );
    expect(semverYml).toContain('git commit -m "🔖 Release ${TAG}" -m "[skip ci]"');
    expect(semverYml).toContain('commit_message="Automated SemVer bump to ${TAG}."');
  });
});
