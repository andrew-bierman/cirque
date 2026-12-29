import { RESORTS_CATALOG, type SearchLocationResult } from "@cirque/contracts";

/** Lowercase + strip diacritics so "Chamonix", "chamonix" and "Zürs"/"zurs" all line up. */
export function foldSearchText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

interface IndexedLocation {
  loc: SearchLocationResult;
  name: string;
  /** name + region + country + slug, folded. */
  hay: string;
}

let curatedIndex: IndexedLocation[] | null = null;

function getCuratedIndex(): IndexedLocation[] {
  if (!curatedIndex) {
    curatedIndex = RESORTS_CATALOG.map((r) => {
      const loc: SearchLocationResult = {
        slug: r.slug,
        name: r.name,
        region: r.region,
        country: r.country,
        latitude: r.latitude,
        longitude: r.longitude,
        elevationM: r.bands.mid.elevationM,
        timezone: r.timezone,
        isCurated: true,
      };
      return {
        loc,
        name: foldSearchText(r.name),
        hay: foldSearchText(`${r.name} ${r.region} ${r.country} ${r.slug}`),
      };
    });
  }
  return curatedIndex;
}

/** Lower is better; -1 means the token matches nothing. Name prefix > word prefix > name > any field. */
function scoreToken(entry: IndexedLocation, token: string): number {
  if (entry.name.startsWith(token)) return 0;
  if (entry.name.indexOf(` ${token}`) !== -1) return 1;
  if (entry.name.indexOf(token) !== -1) return 2;
  if (entry.hay.indexOf(token) !== -1) return 3;
  return -1;
}

/** Sum of per-token scores; -1 if any token fails to match. */
function scoreMatch(entry: IndexedLocation, tokens: string[]): number {
  const scores = tokens.map((token) => scoreToken(entry, token));
  return scores.includes(-1) ? -1 : scores.reduce((a, b) => a + b, 0);
}

/**
 * Instant, offline match against the bundled curated resort catalog. Every whitespace-separated
 * token must match somewhere in name/region/country/slug; results are ranked by name closeness
 * then alphabetically, so typing "alt" surfaces Alta before "Whistler (Altitude…)" style hits.
 */
export function searchCuratedLocal(query: string, limit = 12): SearchLocationResult[] {
  const tokens = foldSearchText(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const scored: Array<{ entry: IndexedLocation; score: number }> = [];
  for (const entry of getCuratedIndex()) {
    const score = scoreMatch(entry, tokens);
    if (score >= 0) scored.push({ entry, score });
  }
  scored.sort((a, b) => a.score - b.score || a.entry.name.localeCompare(b.entry.name));
  return scored.slice(0, limit).map((s) => s.entry.loc);
}

function locationKey(loc: SearchLocationResult): string {
  return loc.slug ?? `${foldSearchText(loc.name)}@${loc.latitude.toFixed(3)},${loc.longitude.toFixed(3)}`;
}

/**
 * Append-only merge: local results keep their positions (so a highlighted row never jumps when the
 * network response lands); remote results that aren't already present are appended after them.
 */
export function mergeSearchResults(
  local: readonly SearchLocationResult[],
  remote: readonly SearchLocationResult[] | undefined,
): SearchLocationResult[] {
  if (!remote || remote.length === 0) return [...local];
  const seen = new Set(local.map(locationKey));
  const merged = [...local];
  for (const loc of remote) {
    const key = locationKey(loc);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(loc);
  }
  return merged;
}
