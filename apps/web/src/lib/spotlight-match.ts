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

/** Lower is better; -1 means no match. Name prefix > name word prefix > name substring > any field. */
function scoreMatch(entry: IndexedLocation, tokens: string[]): number {
  let total = 0;
  for (const token of tokens) {
    if (entry.name.startsWith(token)) total += 0;
    else if (entry.name.includes(` ${token}`)) total += 1;
    else if (entry.name.includes(token)) total += 2;
    else if (entry.hay.includes(token)) total += 3;
    else return -1;
  }
  return total;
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
