import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import {
  BIG_DAY_CM,
  type Forecast,
  type GateRow,
  judgePromotion,
  pinball,
} from "../evals/promotion/gate";
import {
  GRANDFATHERED,
  type Holdout,
  type HoldoutLogEntry,
  MAX_HOLDOUT_USES,
  type ServedModels,
  appendLog,
  checkHoldoutUse,
  checkServedModels,
  parseLog,
  servedWeightsUrl,
} from "../evals/promotion/holdout";

const RESORTS = [
  "alta",
  "park-city",
  "jackson-hole",
  "aspen-snowmass",
  "telluride",
  "palisades-tahoe",
  "jay-peak",
];
const WEAK = new Set(["jackson-hole", "aspen-snowmass", "jay-peak"]);

const incumbentForecast = (observed: number): Forecast => {
  if (observed === 0) return { p10Cm: 0, p50Cm: 0.5, p90Cm: 1.5, score: 0.5 };
  if (observed >= BIG_DAY_CM) {
    return {
      p10Cm: observed * 0.45,
      p50Cm: Math.min(14.9, observed * 0.72),
      p90Cm: observed * 1.05,
      score: 5,
    };
  }
  return {
    p10Cm: observed * 0.3,
    p50Cm: observed * 0.65,
    p90Cm: observed * 0.9,
    score: 2.5,
  };
};

const candidateForecast = (observed: number): Forecast => {
  if (observed === 0) return { p10Cm: 0, p50Cm: 0.5, p90Cm: 1, score: 0.5 };
  if (observed >= BIG_DAY_CM) {
    return {
      p10Cm: observed * 0.75,
      p50Cm: observed * 0.9,
      p90Cm: observed * 1.15,
      score: 6.8,
    };
  }
  return {
    p10Cm: observed * 0.7,
    p50Cm: observed * 0.9,
    p90Cm: observed * 1.1,
    score: 2.5,
  };
};

const syntheticRows = (): GateRow[] => {
  const rows: GateRow[] = [];
  for (let i = 0; i < 60; i++) {
    const date = new Date(Date.UTC(2025, 10, 1 + i)).toISOString().slice(0, 10);
    const count = i % 3 === 0 ? 4 : 3;
    for (let j = 0; j < count; j++) {
      const resort = RESORTS[(i * 2 + j * 3) % RESORTS.length]!;
      let observedCm: number;
      if (i % 4 === 0) observedCm = 18 + ((i * 7 + j * 5) % 12);
      else if (i % 4 === 1) observedCm = 6 + ((i * 3 + j * 5) % 8);
      else if (i % 4 === 2) observedCm = (i + j) % 3 === 0 ? 0 : 1 + ((i + j) % 4);
      else observedCm = 2 + ((i * 5 + j * 2) % 9);
      rows.push({
        date,
        resort,
        observedCm,
        incumbent: incumbentForecast(observedCm),
        candidate: candidateForecast(observedCm),
      });
    }
  }
  return rows;
};

const withCandidate = (rows: GateRow[], make: (row: GateRow) => Forecast): GateRow[] =>
  rows.map((row) => ({ ...row, candidate: make(row) }));

describe("promotion gate", () => {
  it("scores pinball loss at 0.1, 0.5 and 0.9", () => {
    expect(pinball({ p10Cm: 1, p50Cm: 2, p90Cm: 3, score: 0 }, 2)).toBeCloseTo(0.0666667, 6);
  });

  it("passes a clearly better candidate", () => {
    const verdict = judgePromotion(syntheticRows());
    expect(verdict.problems).toEqual([]);
    expect(verdict.passed).toBe(true);
  });

  it("fails an identical candidate", () => {
    const rows = syntheticRows().map((row) => ({ ...row, candidate: { ...row.incumbent } }));
    const verdict = judgePromotion(rows);
    expect(verdict.passed).toBe(false);
    expect(verdict.problems.some((problem) => /big days/i.test(problem))).toBe(true);
  });

  it("fails a candidate that inflates every forecast x1.6", () => {
    const rows = withCandidate(syntheticRows(), (row) => {
      const { p10Cm, p50Cm, p90Cm, score } = row.candidate;
      return { p10Cm: p10Cm * 1.6, p50Cm: p50Cm * 1.6, p90Cm: p90Cm * 1.6, score: score * 1.6 };
    });
    const verdict = judgePromotion(rows);
    expect(verdict.passed).toBe(false);
  });

  it("fails a candidate that is better on average but worse on weak resorts", () => {
    const rows = withCandidate(syntheticRows(), (row) => {
      if (!WEAK.has(row.resort) || row.observedCm === 0) return row.candidate;
      const observed = row.observedCm;
      return {
        p10Cm: observed * 0.15,
        p50Cm: observed * 0.4,
        p90Cm: observed * 0.55,
        score: observed >= BIG_DAY_CM ? 6.8 : row.candidate.score,
      };
    });
    const verdict = judgePromotion(rows);
    expect(verdict.passed).toBe(false);
    expect(verdict.problems.some((problem) => /weak resorts/i.test(problem))).toBe(true);
  });

  it("fails with too few big days", () => {
    const rows = syntheticRows().filter((row) => row.observedCm < BIG_DAY_CM);
    const verdict = judgePromotion(rows);
    expect(verdict.passed).toBe(false);
    expect(verdict.problems.some((problem) => /big days/i.test(problem))).toBe(true);
  });
});

const holdouts = (await Bun.file(
  new URL("../evals/promotion/holdouts.json", import.meta.url),
).json()) as Holdout[];

const logEntry = (overrides: Partial<HoldoutLogEntry>): HoldoutLogEntry => ({
  at: "2027-05-01T00:00:00.000Z",
  holdout: "conus-2027-h1",
  candidate: "candidate",
  candidateSha256: "sha-a",
  incumbent: "incumbent",
  incumbentSha256: "incumbent-sha",
  event: "opened",
  ...overrides,
});

describe("holdout use", () => {
  it("refuses an unknown holdout", () => {
    expect(checkHoldoutUse(holdouts, [], "nope", "sha-a", "2027-05-01")).toMatch(/unknown/i);
  });

  it("refuses a spent holdout", () => {
    const local: Holdout[] = [
      {
        id: "local-spent",
        ranges: [["2025-01-01", "2025-01-02"]],
        status: "spent",
        note: "spent",
      },
    ];
    expect(checkHoldoutUse(local, [], "local-spent", "sha-a", "2027-05-01")).toMatch(/spent/i);
  });

  it("reserves a holdout for its one candidate, and the 2025-27 one is spent", () => {
    const pinned = "2546ec77ad8bdfc85253da9918d9f04cfb658c9f355c710f1e03a697a129bcb3";
    expect(checkHoldoutUse(holdouts, [], "conus-2025-27", pinned, "2027-01-01")).toMatch(/spent/i);
    const sealed = holdouts.map((entry) => ({ ...entry, status: "sealed" as const }));
    expect(checkHoldoutUse(sealed, [], "conus-2025-27", "sha-a", "2027-01-01")).toMatch(
      /reserved/i,
    );
    expect(checkHoldoutUse(sealed, [], "conus-2025-27", pinned, "2027-01-01")).toBeNull();
    const opened = [logEntry({ holdout: "conus-2025-27", candidateSha256: pinned })];
    expect(checkHoldoutUse(sealed, opened, "conus-2025-27", pinned, "2027-01-01")).toMatch(
      /already opened/i,
    );
    expect(checkHoldoutUse(sealed, [], "conus-2025-27", pinned, "2026-12-31")).toMatch(/ended/i);
  });

  it("refuses a holdout whose last range has not ended", () => {
    expect(checkHoldoutUse(holdouts, [], "conus-2027-h1", "sha-a", "2027-04-10")).toMatch(
      /ended|sealed/i,
    );
    expect(checkHoldoutUse(holdouts, [], "conus-2027-h1", "sha-a", "2027-01-01")).toMatch(
      /ended|sealed/i,
    );
  });

  it("allows a sealed holdout after its last range ends", () => {
    expect(checkHoldoutUse(holdouts, [], "conus-2027-h1", "sha-a", "2027-04-11")).toBeNull();
  });

  it("refuses the same candidate sha opening a holdout twice", () => {
    const log = [logEntry({ candidateSha256: "sha-a" })];
    expect(checkHoldoutUse(holdouts, log, "conus-2027-h1", "sha-a", "2027-05-01")).toMatch(
      /already opened/i,
    );
  });

  it("refuses after the maximum number of distinct candidates", () => {
    const log = ["sha-a", "sha-b", "sha-c"].map((candidateSha256) =>
      logEntry({ candidateSha256 }),
    );
    expect(MAX_HOLDOUT_USES).toBe(3);
    expect(checkHoldoutUse(holdouts, log, "conus-2027-h1", "sha-d", "2027-05-01")).toMatch(
      /max|opened by/i,
    );
    expect(checkHoldoutUse(holdouts, log.slice(0, 2), "conus-2027-h1", "sha-c", "2027-05-01"))
      .toBeNull();
  });

  it("parses and appends log lines", () => {
    const one = logEntry({});
    const two = logEntry({ event: "result", passed: true });
    const text = appendLog(appendLog("", one), two);
    expect(parseLog(text)).toEqual([one, two]);
  });
});

const servedModels = (await Bun.file(
  new URL("../evals/promotion/served-models.json", import.meta.url),
).json()) as ServedModels;
const log = parseLog(
  await Bun.file(new URL("../evals/promotion/holdout-log.jsonl", import.meta.url)).text(),
);

describe("served model enforcement", () => {
  it("serves only grandfathered or gate-passed models", () => {
    expect(checkServedModels(servedModels, log)).toEqual([]);
  });

  it("keeps the grandfather list closed", () => {
    expect(GRANDFATHERED).toEqual([
      "models/cirque-3.0-conus.json",
      "models/cirque-3.1-conus-mh.json",
      "models/cirque-3.2-global-residual.json",
    ]);
    const fake: ServedModels = { ...servedModels, "models/new.json": { promotion: "grandfathered" } };
    expect(checkServedModels(fake, log).join()).toContain("cannot be grandfathered");
  });

  it("resolves the incumbent from the served model list", () => {
    const incumbent = servedWeightsUrl(servedModels, "models/cirque-3.0-conus.json");
    expect(incumbent.href.endsWith("/evals/powder-days/cirque-3.0-conus.json.gz")).toBe(true);
    expect(existsSync(incumbent)).toBe(true);
    const fake: ServedModels = {
      ...servedModels,
      "models/new.json": { promotion: { holdout: "h", candidateSha256: "x" } },
    };
    expect(servedWeightsUrl(fake, "models/new.json").href.endsWith("/evals/promotion/weights/new.json.gz"))
      .toBe(true);
    expect(() => servedWeightsUrl(servedModels, "models/nope.json")).toThrow();
  });

  it("rejects a model that never passed the gate", () => {
    const fake: ServedModels = {
      ...servedModels,
      "models/new.json": {
        promotion: { holdout: "conus-2027-h1", candidateSha256: "0".repeat(64) },
      },
    };
    expect(checkServedModels(fake, log)).toHaveLength(2);
  });
});
