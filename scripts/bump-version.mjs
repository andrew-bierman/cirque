#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FEATURE_GITMOJIS = ["✨", "🚀", "⚡", "🧠", "❄️", "❄"];
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * Parse a strict `major.minor.patch` SemVer string into numeric components.
 * @param {string} version
 * @returns {{ major: number, minor: number, patch: number }}
 */
export function parseSemver(version) {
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

/**
 * Determine whether a commit subject warrants a pre-1.0 minor bump.
 * @param {string} commitSubject
 * @returns {boolean}
 */
function isFeatureCommit(commitSubject) {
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

/**
 * Compute the next strictly pre-1.0 (`0.x.y`, `< 1.0.0`) SemVer version.
 * @param {string} currentVersion
 * @param {string} commitSubject
 * @returns {string}
 */
export function computeNextPreV1Version(currentVersion, commitSubject) {
  const { major, minor, patch } = parseSemver(currentVersion);
  if (major !== 0) {
    throw new Error(
      `Pre-1.0 SemVer policy violated: major must be 0 (< 1.0.0), got "${currentVersion}"`,
    );
  }
  return isFeatureCommit(commitSubject) ? `0.${minor + 1}.0` : `0.${minor}.${patch + 1}`;
}

/**
 * Replace a regex capture group in a file and assert the pattern matched once.
 * @param {string} filePath
 * @param {RegExp} pattern
 * @param {string} replacement
 */
function replaceInFile(filePath, pattern, replacement) {
  const original = readFileSync(filePath, "utf8");
  if (!pattern.test(original)) {
    throw new Error(`Expected version pattern ${pattern} not found in ${filePath}`);
  }
  const updated = original.replace(pattern, replacement);
  writeFileSync(filePath, updated, "utf8");
}

function parseArgs(argv) {
  let dryRun = false;
  let subject;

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
    } else if (arg.startsWith("--subject=")) {
      subject = arg.slice("--subject=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { dryRun, subject };
}

function main() {
  const { dryRun, subject } = parseArgs(process.argv.slice(2));
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

  const rootPkgPath = path.join(repoRoot, "package.json");
  const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8"));
  const currentVersion = rootPkg.version;

  const commitSubject =
    subject ??
    execFileSync("git", ["log", "-1", "--pretty=%s"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();

  const nextVersion = computeNextPreV1Version(currentVersion, commitSubject);
  const tag = `v${nextVersion}`;

  if (!dryRun) {
    const jsonManifests = [
      "package.json",
      "packages/contracts/package.json",
      "apps/api/package.json",
      "apps/web/package.json",
    ];
    for (const relPath of jsonManifests) {
      replaceInFile(
        path.join(repoRoot, relPath),
        /^(\s*"version"\s*:\s*)"[^"]*"/m,
        `$1"${nextVersion}"`,
      );
    }

    replaceInFile(
      path.join(repoRoot, "apps/api/wrangler.toml"),
      /^(ENGINE_VERSION\s*=\s*)"[^"]*"/m,
      `$1"${nextVersion}"`,
    );

    replaceInFile(
      path.join(repoRoot, "apps/engine/pyproject.toml"),
      /(\[project\][\s\S]*?^version\s*=\s*)"[^"]*"/m,
      `$1"${nextVersion}"`,
    );

    const githubOutput = process.env.GITHUB_OUTPUT;
    if (githubOutput) {
      appendFileSync(githubOutput, `NEW_VERSION=${nextVersion}\nTAG=${tag}\n`, "utf8");
    }
  }

  process.stdout.write(`NEW_VERSION=${nextVersion}\nTAG=${tag}\n`);
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
