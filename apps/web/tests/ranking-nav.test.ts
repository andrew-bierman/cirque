import { describe, expect, test } from "bun:test";
import { nextRankingIndex } from "../src/lib/ranking-nav";

describe("nextRankingIndex", () => {
  test("j/k enter the list from outside", () => {
    expect(nextRankingIndex(-1, "j", 5, false)).toBe(0);
    expect(nextRankingIndex(-1, "k", 5, false)).toBe(4);
  });
  test("j/k and arrows move and clamp inside", () => {
    expect(nextRankingIndex(1, "j", 5, true)).toBe(2);
    expect(nextRankingIndex(1, "ArrowDown", 5, true)).toBe(2);
    expect(nextRankingIndex(4, "j", 5, true)).toBe(4);
    expect(nextRankingIndex(0, "k", 5, true)).toBe(0);
    expect(nextRankingIndex(2, "ArrowUp", 5, true)).toBe(1);
  });
  test("Home/End jump", () => {
    expect(nextRankingIndex(2, "Home", 5, true)).toBe(0);
    expect(nextRankingIndex(2, "End", 5, true)).toBe(4);
  });
  test("arrows/Home/End leave page scrolling alone outside the list", () => {
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) {
      expect(nextRankingIndex(-1, key, 5, false)).toBeNull();
    }
  });
  test("ignores other keys and empty lists", () => {
    expect(nextRankingIndex(0, "x", 5, true)).toBeNull();
    expect(nextRankingIndex(-1, "j", 0, false)).toBeNull();
  });
});
