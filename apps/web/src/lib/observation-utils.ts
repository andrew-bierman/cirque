import type { ObservationsResponse, SnotelObservation } from "@cirque/contracts";

/** Single-pass O(N) primary SNOTEL observation selector (highest 24h snow, else deepest base). */
export function pickPrimaryObservation(
  observations?: ObservationsResponse,
): SnotelObservation | null {
  const stations = observations?.stations;
  if (!stations || stations.length === 0) return null;
  let bestRecent: SnotelObservation | null = null;
  let bestDepth: SnotelObservation | null = null;
  for (let i = 0; i < stations.length; i++) {
    const s = stations[i]!;
    if (
      s.snow24hCm > 0 &&
      (!bestRecent ||
        s.snow24hCm > bestRecent.snow24hCm ||
        (s.snow24hCm === bestRecent.snow24hCm && s.snowDepthCm > bestRecent.snowDepthCm))
    ) {
      bestRecent = s;
    }
    if (!bestRecent && s.snowDepthCm > 0 && (!bestDepth || s.snowDepthCm > bestDepth.snowDepthCm)) {
      bestDepth = s;
    }
  }
  return bestRecent ?? bestDepth;
}
