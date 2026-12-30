import { describe, expect, test } from "bun:test";
import { AtmosphericChart } from "@/components/atmospheric-chart";
import { ElevationProfileChart } from "@/components/elevation-profile-chart";
import { HourlyStrip } from "@/components/hourly-strip";
import { ModelComparison } from "@/components/model-comparison";
import { SnowfallChart } from "@/components/snowfall-chart";

const MEMO = Symbol.for("react.memo");

/**
 * The forecast page keeps a clock that ticks once a minute. Without a memo boundary the
 * tick re-renders every chart and redraws its Recharts tree, so each chart is wrapped
 * once, where it is defined, and every caller gets the cheaper path.
 */
describe("forecast charts do not redraw on the clock tick", () => {
  test.each([
    ["SnowfallChart", SnowfallChart],
    ["ModelComparison", ModelComparison],
    ["AtmosphericChart", AtmosphericChart],
    ["ElevationProfileChart", ElevationProfileChart],
    ["HourlyStrip", HourlyStrip],
  ])("%s is a memoized component", (name, component) => {
    expect(component.$$typeof).toBe(MEMO);
    expect(component.displayName).toBe(name);
  });
});
