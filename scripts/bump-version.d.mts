export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
}

export function parseSemver(version: string): ParsedSemver;
export function computeNextPreV1Version(currentVersion: string, commitSubject: string): string;
