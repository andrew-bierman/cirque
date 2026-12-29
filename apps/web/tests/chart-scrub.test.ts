import { describe, expect, test } from "bun:test";
import { nextScrubIndex } from "../src/lib/chart-scrub";

describe("nextScrubIndex", () => {
  test("arrows enter from the unselected state", () => {
    expect(nextScrubIndex(-1, "ArrowRight", 24)).toBe(0);
    expect(nextScrubIndex(-1, "ArrowLeft", 24)).toBe(23);
  });
  test("arrows step and clamp at the ends", () => {
    expect(nextScrubIndex(3, "ArrowRight", 24)).toBe(4);
    expect(nextScrubIndex(3, "ArrowLeft", 24)).toBe(2);
    expect(nextScrubIndex(23, "ArrowRight", 24)).toBe(23);
    expect(nextScrubIndex(0, "ArrowLeft", 24)).toBe(0);
  });
  test("PageUp/PageDown jump by the page step and clamp", () => {
    expect(nextScrubIndex(2, "PageDown", 24)).toBe(8);
    expect(nextScrubIndex(20, "PageDown", 24)).toBe(23);
    expect(nextScrubIndex(8, "PageUp", 24)).toBe(2);
    expect(nextScrubIndex(2, "PageUp", 24)).toBe(0);
    expect(nextScrubIndex(2, "PageDown", 24, 3)).toBe(5);
  });
  test("Home/End jump", () => {
    expect(nextScrubIndex(5, "Home", 24)).toBe(0);
    expect(nextScrubIndex(5, "End", 24)).toBe(23);
    expect(nextScrubIndex(-1, "End", 24)).toBe(23);
  });
  test("single-point and tiny series stay in range", () => {
    expect(nextScrubIndex(-1, "ArrowRight", 1)).toBe(0);
    expect(nextScrubIndex(0, "PageDown", 1)).toBe(0);
  });
  test("ignores other keys and empty data", () => {
    expect(nextScrubIndex(0, "a", 5)).toBeNull();
    expect(nextScrubIndex(0, "ArrowDown", 5)).toBeNull();
    expect(nextScrubIndex(-1, "ArrowRight", 0)).toBeNull();
  });
});
