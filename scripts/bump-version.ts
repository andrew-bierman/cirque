#!/usr/bin/env bun

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FEATURE_GITMOJIS = ["✨", "🚀", "⚡", "🧠", "❄️", "❄"] as const;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

export interface SemverParts {
  major: number;
  minor: number;
  patch: number;
}

/** Parse a strict `major.minor.patch` SemVer string into numeric components. */
export function parseSemver(version: string): SemverParts {
  if (typeof version !== "string") {
    throw new Error(`Expected SemVer string, got ${typeof version}`);
  }
  const match = SEMVER_RE.exec(version.trim());
  if (!match) {
    throw new Error(`Invalid SemVer version "${version}" (expected major.minor.patch)`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    throw new Error(`Unsafe integer component in SemVer "${version}"`);
  }
  return { major, minor, patch };
}

function isFeatureCommit(commitSubject: string): boolean {
  const firstLine = (typeof commitSubject === "string" ? commitSubject : "")
    .split(/\r?\n/, 1)[0]
    .trim();
  if (!firstLine) {
    return false;
  }
  if (FEATURE_GITMOJIS.some((emoji) => firstLine.startsWith(emoji))) {
    return true;
  }
  return /^feat(?::|\()/i.test(firstLine);
}

/** Compute the next SemVer version (`major.minor.patch`), preserving `major`. */
export function computeNextVersion(currentVersion: string, commitSubject: string): string {
  const { major, minor, patch } = parseSemver(currentVersion);
  return isFeatureCommit(commitSubject)
    ? `${major}.${minor + 1}.0`
    : `${major}.${minor}.${patch + 1}`;
}

const MAX_ANDROID_VERSION_CODE = 2_100_000_000;

/** Compute a monotonically increasing Android `versionCode` (`major * 1_000_000 + minor * 1_000 + patch`). */
export function computeAndroidVersionCode(version: string): number {
  const { major, minor, patch } = parseSemver(version);
  if (minor >= 1000 || patch >= 1000) {
    throw new RangeError(
      `SemVer "${version}" exceeds Android versionCode component bounds (minor and patch must be < 1000)`,
    );
  }
  const code = major * 1_000_000 + minor * 1_000 + patch;
  if (code > MAX_ANDROID_VERSION_CODE) {
    throw new RangeError(
      `Android versionCode ${code} for "${version}" exceeds Play Store max (${MAX_ANDROID_VERSION_CODE})`,
    );
  }
  return code;
}

/** @deprecated Use `computeNextVersion`. */
export const computeNextPreV1Version = computeNextVersion;

function replaceInFile(filePath: string, pattern: RegExp, replacement: string): void {
  const original = readFileSync(filePath, "utf8");
  if (!pattern.test(original)) {
    throw new Error(`Expected version pattern ${pattern} not found in ${filePath}`);
  }
  writeFileSync(filePath, original.replace(pattern, replacement), "utf8");
}

function parseArgs(argv: string[]): { dryRun: boolean; subject: string | undefined } {
  let dryRun = false;
  let subject: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--subject") {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new Error("--subject requires a value");
      }
      subject = value;
      i += 1;
    } else if (arg?.startsWith("--subject=")) {
      subject = arg.slice("--subject=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { dryRun, subject };
}

function main(): void {
  const { dryRun, subject } = parseArgs(process.argv.slice(2));
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

  const rootPkgPath = path.join(repoRoot, "package.json");
  const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8")) as { version: string };
  const currentVersion = rootPkg.version;

  const commitSubject =
    subject ??
    execFileSync("git", ["log", "-1", "--pretty=%s"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();

  const nextVersion = computeNextVersion(currentVersion, commitSubject);
  const tag = `v${nextVersion}`;

  if (!dryRun) {
    const jsonManifests = [
      "package.json",
      "packages/contracts/package.json",
      "packages/ui-spec/package.json",
      "packages/weather-core/package.json",
      "apps/api/package.json",
      "apps/web/package.json",
      "apps/mcp/package.json",
      "apps/mcp/server.json",
      ".claude-plugin/plugin.json",
      ".claude-plugin/marketplace.json",
      ".cursor-plugin/plugin.json",
      ".grok-plugin/plugin.json",
      "integrations/claude-desktop-extension/manifest.json",
      "integrations/vscode-extension/package.json",
      "integrations/gemini-cli/gemini-extension.json",
      "integrations/openai/openapi-gpt-action.json",
    ];
    for (const relPath of jsonManifests) {
      replaceInFile(
        path.join(repoRoot, relPath),
        /^(\s*"version"\s*:\s*)"[^"]*"/gm,
        `$1"${nextVersion}"`,
      );
    }

    const mcpLockPath = path.join(repoRoot, "apps/mcp/package-lock.json");
    const mcpLock = JSON.parse(readFileSync(mcpLockPath, "utf8")) as {
      version?: string;
      packages?: Record<string, { version?: string }>;
    };
    mcpLock.version = nextVersion;
    if (mcpLock.packages?.[""]) {
      mcpLock.packages[""].version = nextVersion;
    }
    writeFileSync(mcpLockPath, `${JSON.stringify(mcpLock, null, 2)}\n`, "utf8");

    replaceInFile(
      path.join(repoRoot, "apps/engine/pyproject.toml"),
      /(\[project\][\s\S]*?^version\s*=\s*)"[^"]*"/m,
      `$1"${nextVersion}"`,
    );

    replaceInFile(
      path.join(repoRoot, "apps/apple/project.yml"),
      /^(\s*MARKETING_VERSION\s*:\s*)"[^"]*"/m,
      `$1"${nextVersion}"`,
    );

    const releaseDate = new Date().toISOString().slice(0, 10);
    replaceInFile(
      path.join(repoRoot, "CITATION.cff"),
      /^version:\s*"[^"]*"/m,
      `version: "${nextVersion}"`,
    );
    replaceInFile(
      path.join(repoRoot, "CITATION.cff"),
      /^date-released:\s*"[^"]*"/m,
      `date-released: "${releaseDate}"`,
    );

    const androidVersionCode = computeAndroidVersionCode(nextVersion);
    replaceInFile(
      path.join(repoRoot, "apps/android/app/build.gradle.kts"),
      /^(\s*versionCode\s*=\s*)\d+/m,
      `$1${androidVersionCode}`,
    );
    replaceInFile(
      path.join(repoRoot, "apps/android/app/build.gradle.kts"),
      /^(\s*versionName\s*=\s*)"[^"]*"/m,
      `$1"${nextVersion}"`,
    );

    const githubOutput = process.env.GITHUB_OUTPUT;
    if (githubOutput) {
      appendFileSync(githubOutput, `NEW_VERSION=${nextVersion}\nTAG=${tag}\n`, "utf8");
    }
  }

  process.stdout.write(`NEW_VERSION=${nextVersion}\nTAG=${tag}\n`);
}

const isEntrypoint =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main();
}
