#!/usr/bin/env bun

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const SOURCES_DIR = path.join(ROOT, "apps/apple/Sources");

export interface HigViolation {
  line: number;
  reason: string;
}

// `\s` spans newlines, so calls split across lines still match.
const RULES: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\bNavigationView\b/g,
    reason:
      "NavigationView is deprecated; use NavigationStack or NavigationSplitView",
  },
  {
    pattern:
      /\bsafeAreaInset\s*\(\s*edge\s*:\s*(?:VerticalEdge\s*)?\.\s*top\b/g,
    reason:
      "top safeAreaInset pins a custom header; use .toolbar or scrolling content",
  },
  {
    pattern: /\bsafeAreaBar\s*\(\s*edge\s*:\s*(?:VerticalEdge\s*)?\.\s*top\b/g,
    reason:
      "top safeAreaBar pins a custom header; use .toolbar or scrolling content",
  },
  {
    pattern: /\bpinnedViews\s*:(?!\s*\[\s*\])/g,
    reason: "pinnedViews creates sticky headers; use List or Form with Section",
  },
  {
    pattern: /\bnavigationBarHidden\s*\((?!\s*false\b)/g,
    reason: "hides the navigation bar; keep the native bar and use .toolbar",
  },
  {
    pattern:
      /\btoolbar(?:Visibility)?\s*\(\s*(?:Visibility\s*)?\.\s*hidden\s*(?:\)|,\s*for\s*:[^()]*\.\s*navigationBar\b)/g,
    reason: "hides the navigation bar; keep the native bar and use .toolbar",
  },
  {
    pattern: /\.\s*shadow\s*\(/g,
    reason: "custom shadow; use system materials and grouped backgrounds",
  },
];

/** Blanks comments and string text, keeping length, newlines and interpolated code. */
function maskCommentsAndStrings(source: string): string {
  const out = source.split("");
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < out.length; k++) {
      if (out[k] !== "\n") out[k] = " ";
    }
  };
  let i = 0;

  function readBlockComment(): void {
    const start = i;
    let depth = 0;
    do {
      if (source.startsWith("/*", i)) {
        depth++;
        i += 2;
      } else if (source.startsWith("*/", i)) {
        depth--;
        i += 2;
      } else {
        i++;
      }
    } while (depth > 0 && i < source.length);
    blank(start, i);
  }

  function readString(hashes: string, quote: string): void {
    let start = i;
    i += hashes.length + quote.length;
    const close = quote + hashes;
    const escape = `\\${hashes}`;
    while (i < source.length) {
      if (source.startsWith(close, i)) {
        i += close.length;
        break;
      }
      if (quote === '"' && source[i] === "\n") break;
      if (source.startsWith(`${escape}(`, i)) {
        blank(start, i + escape.length);
        i += escape.length + 1;
        readCode(true);
        start = i;
      } else if (source.startsWith(escape, i)) {
        i += escape.length + 1;
      } else {
        i++;
      }
    }
    blank(start, i);
  }

  function readCode(insideInterpolation: boolean): void {
    let depth = 1;
    while (i < source.length) {
      if (source.startsWith("//", i)) {
        const end = source.indexOf("\n", i);
        const stop = end === -1 ? source.length : end;
        blank(i, stop);
        i = stop;
        continue;
      }
      if (source.startsWith("/*", i)) {
        readBlockComment();
        continue;
      }
      if (source[i] === '"' || source[i] === "#") {
        let q = i;
        while (source[q] === "#") q++;
        if (source[q] === '"') {
          readString(
            source.slice(i, q),
            source.startsWith('"""', q) ? '"""' : '"',
          );
        } else {
          i = q;
        }
        continue;
      }
      if (source[i] === "(") depth++;
      if (source[i] === ")") depth--;
      i++;
      if (insideInterpolation && depth === 0) return;
    }
  }

  readCode(false);
  return out.join("");
}

export function scanSwiftSource(source: string): HigViolation[] {
  const code = maskCommentsAndStrings(source);
  return RULES.flatMap(({ pattern, reason }) =>
    [...code.matchAll(pattern)].map((match) => ({
      line: code.slice(0, match.index).split("\n").length,
      reason,
    })),
  ).sort((a, b) => a.line - b.line);
}

if (import.meta.main) {
  const files = readdirSync(SOURCES_DIR, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".swift"))
    .map((file) => path.join(SOURCES_DIR, file))
    .sort();

  if (files.length === 0) {
    console.error("No Swift files found under apps/apple/Sources.");
    process.exit(1);
  }

  const violations = files.flatMap((file) => {
    const relPath = path.relative(ROOT, file).replaceAll("\\", "/");
    return scanSwiftSource(readFileSync(file, "utf8")).map(
      ({ line, reason }) => `${relPath}:${line}: ${reason}`,
    );
  });

  if (violations.length > 0) {
    console.error("SwiftUI HIG violations found (see AGENTS.md section 4):");
    for (const violation of violations) {
      console.error(`  - ${violation}`);
    }
    process.exit(1);
  }

  console.log(
    `Checked ${files.length} Swift files: no SwiftUI HIG violations.`,
  );
}
