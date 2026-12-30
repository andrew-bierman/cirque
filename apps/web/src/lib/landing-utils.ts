import type { CompareResortItem } from "@cirque/contracts";

/** Single-pass O(N) top-K storm leader selector (avoids cloning and sorting the entire resort list). */
export function selectTopStormLeaders(
  items: readonly CompareResortItem[],
  limit = 3,
): CompareResortItem[] {
  if (limit <= 0 || items.length === 0) return [];
  const top: CompareResortItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    let insertIdx = top.length;
    while (insertIdx > 0) {
      const prev = top[insertIdx - 1]!;
      const better =
        item.snow48h.p50Cm > prev.snow48h.p50Cm ||
        (item.snow48h.p50Cm === prev.snow48h.p50Cm && item.powderScore > prev.powderScore);
      if (!better) break;
      insertIdx -= 1;
    }
    if (insertIdx < limit) {
      top.splice(insertIdx, 0, item);
      if (top.length > limit) {
        top.pop();
      }
    }
  }
  return top;
}
