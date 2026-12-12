#!/usr/bin/env bun

import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ROUTE_FILE_RE =
  /^(?:__root|sitemap\[\.\]xml|(?:\$?[a-z0-9]+(?:-[a-z0-9]+)*_?)(?:\.(?:\$?[a-z0-9]+(?:-[a-z0-9]+)*_?))*)$/;

const ALLOWED_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs"]);
const SUFFIXES = [
  ".integration.test.ts",
  ".integration.test.tsx",
  ".test.ts",
  ".test.tsx",
  ".spec.ts",
  ".spec.tsx",
  ".d.ts",
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
];

const EXACT_ALLOWLIST = new Set(["apps/web/src/routeTree.gen.ts"]);

function collectScanRoots(): string[] {
  const roots: string[] = [];
  if (existsSync(path.join(ROOT, "scripts"))) {
    roots.push(path.join(ROOT, "scripts"));
  }
  for (const parent of ["apps", "packages"]) {
    const parentDir = path.join(ROOT, parent);
    if (!existsSync(parentDir)) continue;
    for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      for (const sub of ["src", "tests", "e2e"]) {
        const candidate = path.join(parentDir, entry.name, sub);
        if (existsSync(candidate)) {
          roots.push(candidate);
        }
      }
    }
  }
  return roots;
}

function walkFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".wrangler") {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, out);
    } else if (entry.isFile() && ALLOWED_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(fullPath);
    }
  }
}

function stripSuffix(filename: string): string | null {
  for (const suffix of SUFFIXES) {
    if (filename.endsWith(suffix)) {
      return filename.slice(0, -suffix.length);
    }
  }
  return null;
}

function isValidFilename(relPath: string): boolean {
  if (EXACT_ALLOWLIST.has(relPath)) {
    return true;
  }

  const filename = path.basename(relPath);
  const stem = stripSuffix(filename);
  if (stem === null || stem.length === 0) {
    return false;
  }

  if (relPath.startsWith("apps/web/src/routes/")) {
    return ROUTE_FILE_RE.test(stem);
  }

  return KEBAB_RE.test(stem);
}

const files: string[] = [];
for (const root of collectScanRoots()) {
  walkFiles(root, files);
}

const violations = files
  .map((file) => path.relative(ROOT, file).replaceAll("\\", "/"))
  .filter((relPath) => !isValidFilename(relPath))
  .sort();

if (violations.length > 0) {
  console.error("Non-kebab-case filenames found:");
  for (const file of violations) {
    console.error(`  - ${file}`);
  }
  process.exit(1);
}

console.log(`Checked ${files.length} files: all filenames are kebab-case.`);
