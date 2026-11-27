import { describe, expect, it } from "vitest";
import { breakFinding, eventFinding, gapFinding, gapsFinding, heatmapFinding, impliedFinding, techFinding } from "./findings";

const NB = " ";

describe("eventFinding (chart 5)", () => {
  it("states the median and the 90th percentile", () => {
    expect(eventFinding({ n: 7018, median: 3.7134, p90: 11.4017 })).toBe("A typical earnings‑day move is 3.7%. One report in ten moves more than 11.4%.");
  });
  it("says too few to say below thirty reports", () => {
    expect(eventFinding({ n: 12, median: 3, p90: 9 })).toBe("Only 12 reports: too few to say what a typical move is.");
    expect(eventFinding({ n: 1, median: 3, p90: 3 })).toBe("Only 1 report: too few to say what a typical move is.");
    expect(eventFinding({ n: 30, median: 3, p90: 9 })).toMatch(/^A typical/);
  });
  it("says there is nothing to show with no reports", () => {
    expect(eventFinding({ n: 0, median: null, p90: null })).toBe("There are no earnings reports to show.");
  });
});

describe("techFinding (chart 6)", () => {
  const big = (median: number) => ({ n: 100, median });
  it("names both medians", () => {
    expect(techFinding(big(4.4), big(3.3))).toBe("Technology names move 4.4% at the median, non‑technology 3.3%.");
  });
  it("says they are the same when they print the same", () => {
    expect(techFinding(big(4.41), big(4.38))).toBe("Technology and non‑technology names both move 4.4% at the median.");
  });
  it("does not compare a group with too few reports", () => {
    expect(techFinding({ n: 12, median: 5 }, big(3))).toBe("Too few reports in one group to compare: 12 technology, 100 non‑technology.");
  });
  it("says which group is missing", () => {
    expect(techFinding({ n: 0, median: null }, big(3))).toBe("There are no technology reports to compare.");
    expect(techFinding(big(3), { n: 0, median: null })).toBe("There are no non‑technology reports to compare.");
  });
});

describe("heatmapFinding (chart 8)", () => {
  const compared = "options priced a bigger daily move at the last close before the report than on the first trading day after it";
  it("says for all of them when all did, and for k of the n otherwise: what was compared, in plain words, with the typical ratio", () => {
    expect(heatmapFinding({ n: 19, higher: 19, ratio: 1.84 })).toBe(`For all 19 companies that have reported, ${compared}, typically 1.8 times as big.`);
    expect(heatmapFinding({ n: 19, higher: 15, ratio: 1.8 })).toBe(`For 15 of the 19 companies that have reported, ${compared}, typically 1.8 times as big.`);
  });
  it("says for none of them when none did, with no ratio", () => {
    expect(heatmapFinding({ n: 4, higher: 0, ratio: null })).toBe("For none of the 4 companies that have reported did options price a bigger daily move at the last close before the report than on the first trading day after it.");
  });
  it("has a singular for one company", () => {
    expect(heatmapFinding({ n: 1, higher: 1, ratio: 2 })).toBe(`For the one company that has reported, ${compared}, typically 2.0 times as big.`);
    expect(heatmapFinding({ n: 1, higher: 0, ratio: null })).toBe("For the one company that has reported, options did not price a bigger daily move at the last close before the report than on the first trading day after it.");
  });
  it("says no company has reported when none can be compared", () => {
    expect(heatmapFinding({ n: 0, higher: 0, ratio: null })).toBe("No company in the grid has reported yet.");
  });
  it("never says 'stood highest' or 'level', and never compares with the whole row", () => {
    for (const s of [{ n: 19, higher: 19, ratio: 1.8 }, { n: 19, higher: 15, ratio: 1.8 }, { n: 4, higher: 0, ratio: null }, { n: 1, higher: 1, ratio: 1 }]) expect(heatmapFinding(s)).not.toMatch(/stood highest|level|biggest|highest/);
  });
});

describe("impliedFinding (chart 9)", () => {
  it("gives the peak before the report and the level after it", () => {
    expect(impliedFinding({ kind: "after", peak: 8.57, after: 1.84, sessionsBefore: 7 })).toBe("Options priced a peak of 8.6% a day before the report and 1.8% a day after it.");
    // One session before the report is not a peak.
    expect(impliedFinding({ kind: "after", peak: 3.2, after: 1.8, sessionsBefore: 1 })).toBe("Options priced 3.2% a day before the report and 1.8% a day after it.");
  });
  it("says up from, down from, or the same before a report", () => {
    expect(impliedFinding({ kind: "before", now: 3.6, nowDay: "2026-11-13", then: 2.4, thenDay: "2026-11-04" })).toBe(`Options priced 3.6% a day at the last snapshot, Fri,${NB}Nov${NB}13, up from 2.4% on Wed,${NB}Nov${NB}4.`);
    expect(impliedFinding({ kind: "before", now: 1.6, nowDay: "2026-11-13", then: 2.4, thenDay: "2026-11-04" })).toBe(`Options priced 1.6% a day at the last snapshot, Fri,${NB}Nov${NB}13, down from 2.4% on Wed,${NB}Nov${NB}4.`);
    expect(impliedFinding({ kind: "before", now: 2.4, nowDay: "2026-11-13", then: 2.43, thenDay: "2026-11-04" })).toBe(`Options priced 2.4% a day at the last snapshot, Fri,${NB}Nov${NB}13, the same as on Wed,${NB}Nov${NB}4.`);
  });
  it("says only where it is now when there is no earlier value", () => {
    expect(impliedFinding({ kind: "before", now: 3.6, nowDay: "2026-11-13", then: null, thenDay: null })).toBe(`Options priced 3.6% a day at the last snapshot, Fri,${NB}Nov${NB}13.`);
    // A last snapshot in another year carries its year.
    expect(impliedFinding({ kind: "before", now: 3.6, nowDay: "2026-11-13", then: null, thenDay: null }, 2027)).toBe(`Options priced 3.6% a day at the last snapshot, Fri,${NB}Nov${NB}13,${NB}2026.`);
  });
  it("gives the range when there is no report in the window", () => {
    expect(impliedFinding({ kind: "range", min: 1.03, max: 1.78, n: 8 })).toBe("Options priced between 1.0% and 1.8% a day over 8 trading days.");
    expect(impliedFinding({ kind: "range", min: 1.2, max: 1.2, n: 3 })).toBe("Options priced 1.2% a day on each of the 3 trading days.");
    expect(impliedFinding({ kind: "range", min: 1.2, max: 1.2, n: 1 })).toBe("Options priced 1.2% a day on the one trading day so far.");
  });
  it("says the prices are not available with none", () => {
    expect(impliedFinding({ kind: "none" })).toBe("Options prices are not available for this company yet.");
  });
});

describe("gapFinding (chart 4, one report)", () => {
  it("says fell or rose, the day and how many typical days", () => {
    expect(gapFinding("Apple", "2026-11-03", -1.8976, 1.8648)).toBe(`Apple fell 1.9% on Tue,${NB}Nov${NB}3, 1.9${NB}times its typical day.`);
    expect(gapFinding("Apple", "2026-11-03", 3.24, 2.5)).toBe(`Apple rose 3.2% on Tue,${NB}Nov${NB}3, 2.5${NB}times its typical day.`);
  });
  it("says about a typical day when the ratio rounds to one", () => {
    expect(gapFinding("Apple", "2026-11-03", 1.0, 0.98)).toBe(`Apple rose 1.0% on Tue,${NB}Nov${NB}3, about a typical day.`);
  });
  it("leaves the ratio out when the typical day is not known", () => {
    expect(gapFinding("Apple", "2026-11-03", -2, null)).toBe(`Apple fell 2.0% on Tue,${NB}Nov${NB}3.`);
  });
  it("says far less than a typical day rather than 0.0 times", () => {
    expect(gapFinding("Apple", "2026-11-03", 0.3, 0.03)).toBe(`Apple rose 0.3% on Tue,${NB}Nov${NB}3, far less than a typical day.`);
  });
  it("says unchanged for a move that rounds to nothing", () => {
    expect(gapFinding("Apple", "2026-11-03", 0.01, null)).toBe(`Apple was unchanged on Tue,${NB}Nov${NB}3.`);
  });
  it("says the close is not in yet when there is no move", () => {
    expect(gapFinding("Apple", "2026-11-03", null, null)).toBe("Apple has not closed on its reaction day yet.");
  });
});

describe("gapsFinding (chart 4, small multiples)", () => {
  it("gives the median and the range of the sizes, with the count in words", () => {
    expect(gapsFinding("Apple", [1.9, 7.4, 3.2, 0.5, 2.5, 0.4, 3.7, 0.7])).toBe("Apple’s last eight reports on file moved it by 2.2% at the median, from 0.4% to 7.4%.");
  });
  it("counts the panels drawn, and says which of them have a move, when some have no close for the reaction day yet", () => {
    expect(gapsFinding("Missing Days Inc.", [1.9, 3.2, 4.4], 4)).toBe("Missing Days Inc.’s last four reports on file: the three that have a close for their reaction day moved it by 3.2% at the median, from 1.9% to 4.4%.");
    expect(gapsFinding("Apple", [1.9], 3)).toBe("Apple’s last three reports on file: the one that has a close for its reaction day moved it by 1.9%.");
    expect(gapsFinding("Apple", [1.9, 2.1], 2)).toBe("Apple’s last two reports on file moved it by 2.0% at the median, from 1.9% to 2.1%.");
  });
  it("takes the middle one for an odd count", () => {
    expect(gapsFinding("Apple", [5, 1, 3])).toBe("Apple’s last three reports on file moved it by 3.0% at the median, from 1.0% to 5.0%.");
  });
  it("names the one report when there is one", () => {
    expect(gapsFinding("Apple", [2.04])).toBe("Apple’s last report on file moved it by 2.0%.");
  });
  it("says there is nothing yet with none", () => {
    expect(gapsFinding("Apple", [])).toBe("Apple has no earnings‑day moves to show yet.");
  });
  it("writes the possessive of a name that ends in s without a second s", () => {
    expect(gapsFinding("Cisco Systems", [1, 2, 3])).toMatch(/^Cisco Systems’ last three reports/);
  });
  it("uses digits beyond ten", () => {
    expect(gapsFinding("Apple", Array.from({ length: 12 }, (_, i) => i + 1))).toMatch(/^Apple’s last 12 reports/);
  });
});

describe("breakFinding (chart 10)", () => {
  const base = { company: "Cisco Systems", move: -6.2445, confirmed: true, implied: 8.9254, b0: 6.1738, v0: 7.174 };
  const say = (text: string): string => text.replaceAll(NB, " ");
  it("frames the newest report as the latest of N and says what each source had said, in words", () => {
    expect(say(breakFinding(base, 18, 19))).toBe("The latest of 19 scored reports: Cisco Systems fell 6.2% on its earnings day. Options had priced ±8.9%, its own history ±6.2% and the model ±7.2%.");
  });
  it("names the report by its place when it is not the newest, and the only one as the only one", () => {
    expect(say(breakFinding(base, 2, 19))).toMatch(/^Report 3 of 19: Cisco Systems fell/);
    expect(say(breakFinding(base))).toMatch(/^The only scored report so far: Cisco Systems fell/);
  });
  it("keeps a count with its noun", () => {
    expect(breakFinding(base, 18, 19)).toContain(`19${NB}scored${NB}reports`);
  });
  it("says rose for a rise", () => {
    expect(say(breakFinding({ ...base, move: 24.7 }, 0, 2))).toMatch(/Cisco Systems rose 24\.7% on its earnings day\./);
  });
  it("leaves a source that made no prediction out of the sizes and names it", () => {
    expect(say(breakFinding({ ...base, v0: null }, 1, 2))).toBe("The latest of 2 scored reports: Cisco Systems fell 6.2% on its earnings day. Options had priced ±8.9% and its own history ±6.2%. The model made no prediction.");
    expect(say(breakFinding({ ...base, implied: null }, 1, 2))).toBe("The latest of 2 scored reports: Cisco Systems fell 6.2% on its earnings day. Its own history had said ±6.2% and the model ±7.2%. Options made no estimate.");
    expect(say(breakFinding({ ...base, b0: null, v0: null }, 1, 2))).toBe("The latest of 2 scored reports: Cisco Systems fell 6.2% on its earnings day. Options had priced ±8.9%. Its own history made no prediction and the model made no prediction.");
  });
  it("says so when the reaction day is not confirmed by a filing", () => {
    expect(say(breakFinding({ ...base, confirmed: false }, 1, 2))).toMatch(/Cisco Systems fell 6\.2% on what the calendar says was its earnings day\./);
  });
  it("says unchanged and no close", () => {
    expect(say(breakFinding({ ...base, move: 0.02 }, 1, 2))).toMatch(/Cisco Systems closed unchanged on its earnings day\./);
    expect(say(breakFinding({ ...base, move: null }, 1, 2))).toMatch(/Cisco Systems has no close for its earnings day yet\./);
  });
  it("has only the first sentence's claim when no source predicted", () => {
    expect(say(breakFinding({ ...base, implied: null, b0: null, v0: null }, 1, 2))).toBe("The latest of 2 scored reports: Cisco Systems fell 6.2% on its earnings day. Options made no estimate, its own history made no prediction and the model made no prediction.");
  });
});
