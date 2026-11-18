import { describe, expect, it } from "vitest";
import { baselineRows, beatsBaseline, type BaselineRow } from "./baseline";
import { baselineFinding, formatP, formatPoints, pNumber, isComparable, ledgerFinding, leaders, runningFinding, scoreboardFinding } from "./findings";
import { FIXTURES } from "./fixtures";
import type { LiveReport, RunningPoint } from "./types";

const report = (over: Partial<LiveReport> = {}): LiveReport => ({ ...FIXTURES.live.reports[0]!, ...over });
const scored = (realized: number, implied: number | null): LiveReport => report({ status: "scored", realized, implied });
const pending = (): LiveReport => report({ status: "pending", realized: null });

describe("leaders", () => {
  it("returns the key with the smallest miss, ties included, ignoring missing numbers", () => {
    expect(leaders({ B0: 0.03, v0: 0.04, implied: 0.05 })).toEqual(["B0"]);
    expect(leaders({ B0: 0.04, v0: 0.04, implied: 0.05 })).toEqual(["B0", "v0"]);
    expect(leaders({ B0: null, v0: 0.04, implied: undefined })).toEqual(["v0"]);
    expect(leaders({})).toEqual([]);
  });
});

describe("ledgerFinding", () => {
  it("counts the scored reports where the stock moved more than options had priced", () => {
    // 0.07 > 0.05 yes, 0.04 > 0.05 no, 0.06 > 0.05 yes.
    const reports = [scored(0.07, 0.05), scored(0.04, 0.05), scored(0.06, 0.05)];
    expect(ledgerFinding(reports)).toBe("In 2 of 3 scored reports the stock moved more than options had priced.");
  });
  it("does not count a tie as more", () => {
    expect(ledgerFinding([scored(0.05, 0.05), scored(0.05, 0.05)])).toBe("In 0 of 2 scored reports the stock moved more than options had priced.");
  });
  it("says report, not reports, for one", () => {
    expect(ledgerFinding([scored(0.06, 0.05)])).toBe("In 1 of 1 scored report the stock moved more than options had priced.");
  });
  it("says so when some scored reports have no options estimate, so the counts agree with the rows drawn", () => {
    expect(ledgerFinding([scored(0.06, 0.05), scored(0.06, null)])).toBe(
      "In 1 of the 1 scored report with an options estimate the stock moved more than options had priced.",
    );
    expect(ledgerFinding([scored(0.06, 0.05), scored(0.04, 0.05), scored(0.06, null), pending()])).toBe(
      "In 1 of the 2 scored reports with an options estimate the stock moved more than options had priced.",
    );
    expect(isComparable(scored(0.06, null))).toBe(false);
  });
  it("says when reports are scored but none has an options estimate", () => {
    expect(ledgerFinding([scored(0.06, null), scored(0.04, null)])).toBe("2 reports are scored. None has an options estimate to compare.");
    expect(ledgerFinding([scored(0.06, null), pending()])).toBe("1 report is scored. None has an options estimate to compare.");
  });
  it("says how many predictions are locked when none has been scored", () => {
    expect(ledgerFinding([pending(), pending(), pending()])).toBe("3 predictions are locked. None has been scored yet.");
    expect(ledgerFinding([pending()])).toBe("1 prediction is locked. None has been scored yet.");
    expect(ledgerFinding([])).toBe("0 predictions are locked. None has been scored yet.");
  });
  it("on the real live payload counts what a recomputation counts", () => {
    const comparable = FIXTURES.live.reports.filter((r) => r.status === "scored" && r.realized !== null && r.implied !== null);
    const more = comparable.filter((r) => r.realized! > r.implied!).length;
    const scoredAll = FIXTURES.live.reports.filter((r) => r.status === "scored" && r.realized !== null);
    const set = scoredAll.length === comparable.length ? `${comparable.length} scored reports` : `the ${comparable.length} scored reports with an options estimate`;
    expect(ledgerFinding(FIXTURES.live.reports)).toBe(`In ${more} of ${set} the stock moved more than options had priced.`);
  });
});

describe("scoreboardFinding", () => {
  const mae = (b0: number | null, v0: number | null, implied: number | null) => ({ B0: b0, v0, implied });
  it("has a branch for no common report", () => {
    expect(scoreboardFinding({ n: 0, mae: mae(null, null, null) })).toBe("No report has been called by all three yet.");
  });
  it("ranks nothing under twenty reports", () => {
    expect(scoreboardFinding({ n: 15, mae: mae(0.034, 0.038, 0.039) })).toBe(
      "Too early to rank: on the 15 reports all three called, each stock’s own history (B0) is closest.",
    );
    expect(scoreboardFinding({ n: 19, mae: mae(0.04, 0.03, 0.05) })).toBe("Too early to rank: on the 19 reports all three called, the linear model (v0) is closest.");
  });
  it("says the one report, not 1 reports, when there is one", () => {
    expect(scoreboardFinding({ n: 1, mae: mae(0.03, 0.05, 0.06) })).toBe("Too early to rank: on the one report all three called, each stock\u2019s own history (B0) is closest.");
  });
  it("says so when two are level under twenty", () => {
    expect(scoreboardFinding({ n: 5, mae: mae(0.03, 0.03, 0.05) })).toBe(
      "Too early to rank: on the 5 reports all three called, each stock’s own history (B0) and the linear model (v0) are level and closest.",
    );
  });
  it("names the leader from twenty reports on", () => {
    expect(scoreboardFinding({ n: 20, mae: mae(0.04, 0.05, 0.03) })).toBe("On the 20 reports all three called, the options market has the smallest average miss.");
    expect(scoreboardFinding({ n: 31, mae: mae(0.04, 0.05, 0.06) })).toBe("On the 31 reports all three called, each stock’s own history (B0) has the smallest average miss.");
  });
  it("says so when two are level from twenty on", () => {
    expect(scoreboardFinding({ n: 22, mae: mae(0.03, 0.05, 0.03) })).toBe(
      "On the 22 reports all three called, each stock’s own history (B0) and the options market are level for the smallest average miss.",
    );
  });
  it("copes with scores that are missing", () => {
    expect(scoreboardFinding({ n: 7, mae: mae(null, null, null) })).toBe("No scores are available for the 7 reports all three called.");
  });
  it("on the real payload, finds the leader a recomputation finds", () => {
    const { common } = FIXTURES.live.scoreboard;
    const best = Object.entries(common.mae).sort((a, b) => (a[1] ?? 9) - (b[1] ?? 9))[0]?.[0];
    expect(best).toBe("B0");
    expect(scoreboardFinding(common)).toContain("each stock’s own history (B0) is closest");
  });
});

describe("runningFinding", () => {
  const day = (reaction_day: string, n: number, b0: number, v0: number, implied: number): RunningPoint => ({ reaction_day, n, mae: { B0: b0, v0, implied } });
  const empty = (reaction_day: string): RunningPoint => ({ reaction_day, n: 0, mae: {} });
  /** n runs from 20 on a point's first day, as a chart with enough reports would have it. */
  const enough = (reaction_day: string, b0: number, v0: number, implied: number, n = 22) => day(reaction_day, n, b0, v0, implied);

  it("says scores begin only when nothing is scored", () => {
    expect(runningFinding([])).toBe("Scores begin after the first reports are in.");
    expect(runningFinding([empty("2026-11-05"), empty("2026-11-06")])).toBe("Scores begin after the first reports are in.");
  });
  it("never says scores begin when the chart shows a score, even one day of it", () => {
    expect(runningFinding([day("2026-11-05", 1, 0.02, 0.03, 0.04)])).toBe("After 1 report the three averages are within 2.00 points of each other.");
  });
  it("under twenty reports ranks nobody: it says how far apart the three averages are on the last day", () => {
    const points = [day("2026-11-05", 1, 0.02, 0.03, 0.04), day("2026-11-06", 8, 0.025, 0.03, 0.037), day("2026-11-09", 15, 0.028, 0.032, 0.036)];
    expect(runningFinding(points)).toBe("After 15 reports the three averages are within 0.80 points of each other.");
  });
  it("under twenty, says the same for a tie, and never repeats the scoreboard's sentence", () => {
    const points = [day("2026-11-05", 4, 0.03, 0.03, 0.04)];
    expect(runningFinding(points)).toBe("After 4 reports the three averages are within 1.00 points of each other.");
    expect(runningFinding(points)).not.toMatch(/closest|smallest|Too early/);
  });
  it("says only the predictors that have a score when fewer than two do", () => {
    expect(runningFinding([{ reaction_day: "2026-11-05", n: 2, mae: { B0: 0.03 } }])).toBe("After 2 reports only each stock’s own history (B0) has an average miss.");
  });
  it("takes n from the latest day with scores, whatever the order of the points", () => {
    const points = [day("2026-11-09", 19, 0.028, 0.032, 0.036), empty("2026-11-10"), day("2026-11-05", 1, 0.02, 0.03, 0.04)];
    expect(runningFinding(points)).toContain("After 19 reports");
  });
  it("from twenty reports on, names the leader and the day it has led since", () => {
    const points = [enough("2026-11-05", 0.02, 0.03, 0.04, 20), enough("2026-11-06", 0.025, 0.03, 0.037, 21), enough("2026-11-09", 0.028, 0.032, 0.036, 22)];
    expect(runningFinding(points)).toBe("Each stock’s own history (B0) has had the smallest average miss since Thu,\u00A0Nov\u00A05.");
  });
  it("dates the lead from when it began, not from the start", () => {
    const points = [
      enough("2026-11-05", 0.05, 0.02, 0.04),
      enough("2026-11-06", 0.025, 0.03, 0.037),
      enough("2026-11-09", 0.028, 0.032, 0.036),
      enough("2026-11-10", 0.027, 0.032, 0.036),
    ];
    expect(runningFinding(points)).toBe("Each stock’s own history (B0) has had the smallest average miss since Fri,\u00A0Nov\u00A06.");
  });
  it("says moved ahead when the lead changed on the last day", () => {
    const points = [enough("2026-11-05", 0.02, 0.03, 0.04), enough("2026-11-06", 0.03, 0.028, 0.037)];
    expect(runningFinding(points)).toBe("The linear model (v0) moved ahead on Fri,\u00A0Nov\u00A06.");
  });
  it("says level when the last day is a tie", () => {
    const points = [enough("2026-11-05", 0.02, 0.03, 0.04), enough("2026-11-06", 0.03, 0.03, 0.037)];
    expect(runningFinding(points)).toBe("Each stock’s own history (B0) and the linear model (v0) are level on Fri,\u00A0Nov\u00A06.");
  });
  it("from twenty on with a single day, the leader has led since that day", () => {
    expect(runningFinding([enough("2026-11-05", 0.02, 0.03, 0.04)])).toBe("Each stock’s own history (B0) has had the smallest average miss since Thu,\u00A0Nov\u00A05.");
  });
  it("on the real payload, ranks nothing: after 15 reports the averages are 0.47 points apart", () => {
    expect(runningFinding(FIXTURES.live.running_error)).toBe("After 15 reports the three averages are within 0.47 points of each other.");
  });
});

describe("baselineFinding", () => {
  const row = (over: Partial<BaselineRow> = {}): BaselineRow => ({
    model: "m", label: "Linear, v0 features", words: "the linear model on v0 features", family: "Linear", features: "v0 features", diff: -0.033, low: -0.1, high: 0.04, p: 0.43, pHolm: 1, n: 735, mae: 3.3, pctVsB0: -0.99, frozen: false, ...over,
  });
  const good = (over: Partial<BaselineRow> = {}) => row({ high: -0.01, low: -0.2, p: 0.01, pHolm: 0.04, ...over });
  it("has a branch for no models", () => {
    expect(baselineFinding([])).toBe("No model has been validated against the baseline yet.");
  });
  it("says none beats the baseline when every interval crosses zero, and names the closest in points", () => {
    expect(baselineFinding([row(), row({ model: "k", label: "Nearest neighbours, v0 features", words: "the nearest-neighbours model on v0 features", diff: 0.04, pctVsB0: 1.1, p: 0.5 })])).toBe(
      "No model beats the baseline on validation. The closest, the linear model on v0 features, is 0.03\u00A0points better (p\u00A0=\u00A00.43).",
    );
  });
  it("uses the axis's unit in the title, never a relative percentage", () => {
    expect(baselineFinding([row()])).not.toContain("%");
  });
  it("says worse when even the closest is worse than the baseline", () => {
    expect(baselineFinding([row({ diff: 0.02, low: -0.05, high: 0.09, pctVsB0: 0.6, p: 0.2 })])).toBe(
      "No model beats the baseline on validation. The closest, the linear model on v0 features, is 0.02\u00A0points worse (p\u00A0=\u00A00.20).",
    );
  });
  it("never writes 0.00 points: a difference under 0.005 is 'less than 0.01 points'", () => {
    expect(formatPoints(-0.004)).toBe("less than\u00A00.01\u00A0points");
    expect(formatPoints(0.0049)).toBe("less than\u00A00.01\u00A0points");
    expect(formatPoints(-0.005)).toBe("0.01\u00A0points");
    expect(baselineFinding([row({ diff: -0.003 })])).toContain("is less than\u00A00.01\u00A0points better");
  });
  it("writes a p-value under 0.01 with three decimals, so 0.004 is not 0.00", () => {
    expect(formatP(0.004)).toBe("p\u00A0=\u00A00.004");
    expect(formatP(0.01)).toBe("p\u00A0=\u00A00.01");
    expect(formatP(0.428)).toBe("p\u00A0=\u00A00.43");
    expect(formatP(null)).toBe("p not available");
    // A winner just under 0.05 is not shown as 0.05; the figure alone follows the same rules.
    expect(formatP(0.049)).toBe("p\u00A0=\u00A00.049");
    expect(formatP(0.0496)).toBe("p\u00A0=\u00A00.0496");
    expect(formatP(0.04999)).toBe("p\u00A0=\u00A00.04999");
    expect(pNumber(0.0496)).toBe("0.0496");
    expect(pNumber(0.0499)).toBe("0.0499");
    expect(formatP(0.051)).toBe("p\u00A0=\u00A00.05");
    expect(formatP(0.007)).toBe("p\u00A0=\u00A00.007");
    expect(pNumber(0.049)).toBe("0.049");
    expect(pNumber(0.004)).toBe("0.004");
    expect(pNumber(0.0004)).toBe("<\u00A00.001");
    expect(pNumber(1)).toBe("1.00");
  });
  it("writes a tiny p-value as less than 0.001", () => {
    expect(baselineFinding([row({ p: 0.0004 })])).toContain("(p\u00A0<\u00A00.001)");
  });
  it("a model beats the baseline only with its interval left of zero and an adjusted p under 0.05", () => {
    expect(beatsBaseline(good())).toBe(true);
    expect(beatsBaseline(good({ pHolm: 0.05 }))).toBe(false);
    expect(beatsBaseline(good({ pHolm: null }))).toBe(false);
    expect(beatsBaseline(good({ high: 0.01 }))).toBe(false);
    expect(beatsBaseline(good({ high: null, low: null }))).toBe(false);
    expect(beatsBaseline(good({ diff: 0.02 }))).toBe(false);
  });
  it("a small raw p-value with an unadjusted interval does not count, because seven models are compared", () => {
    expect(baselineFinding([row({ high: -0.01, low: -0.2, p: 0.01, pHolm: 0.07 })])).toContain("No model beats the baseline");
  });
  it("names the one model that beats it", () => {
    expect(baselineFinding([good()])).toBe(
      "The linear model on v0 features beats the baseline on validation: its 95% interval lies left of zero and the adjusted test agrees.",
    );
  });
  it("names several", () => {
    const rows = [good(), good({ model: "b", label: "Neural network, all features", words: "the neural-network model on all features" }), good({ model: "c", label: "Linear, all features", words: "the linear model on all features" })];
    expect(baselineFinding(rows)).toBe(
      "The linear model on v0 features, the neural-network model on all features and the linear model on all features beat the baseline on validation: their 95% intervals lie left of zero and the adjusted test agrees.",
    );
  });
  it("on the real payload says no model beats the baseline, naming the closest in points", () => {
    const rows = baselineRows(FIXTURES.validation);
    expect(baselineFinding(rows)).toBe("No model beats the baseline on validation. The closest, the linear model on v0 features, is 0.03\u00A0points better (p\u00A0=\u00A00.43).");
  });
});
