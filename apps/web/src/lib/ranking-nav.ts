/**
 * Roving-focus index math for the dashboard rankings list.
 * j / ArrowDown → next, k / ArrowUp → previous, Home / End → first / last.
 * Returns null when the key is not a navigation key. Arrow/Home/End only apply once focus is inside
 * the list (so page scrolling still works); j/k can enter it from anywhere.
 */
export function nextRankingIndex(
  current: number,
  key: string,
  count: number,
  inList: boolean,
): number | null {
  if (count <= 0) return null;
  const last = count - 1;
  const clamp = (n: number) => Math.max(0, Math.min(last, n));
  switch (key) {
    case "j":
      return current < 0 ? 0 : clamp(current + 1);
    case "k":
      return current < 0 ? last : clamp(current - 1);
    case "ArrowDown":
      return inList ? clamp(current + 1) : null;
    case "ArrowUp":
      return inList ? clamp(current - 1) : null;
    case "Home":
      return inList ? 0 : null;
    case "End":
      return inList ? last : null;
    default:
      return null;
  }
}
