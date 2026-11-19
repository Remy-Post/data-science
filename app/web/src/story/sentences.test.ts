import { describe, expect, it } from "vitest";
import type { LivePayload, MetaPayload, ValidationPayload } from "../charts/types";
import { gapSeriesList } from "../charts/gap";
import { NBSP } from "../lib/format";
import {
  bigMoveCount,
  bigMoveShare,
  crossCheckSentence,
  dataLede,
  day,
  filingsSentence,
  firstLocks,
  fittedCounts,
  modelYears,
  heldUpLede,
  historyFacts,
  largestMove,
  ledeFor,
  limits,
  liveProgress,
  mainSources,
  marketComparison,
  splitLead,
  splitLede,
  modelsLede,
  questionLede,
  fitSentences,
  dayBefore,
  verdict,
} from "./sentences";
import { STORY } from "./fixtures";

const { live, meta, validation, events, surface, health, nvda, liveEdge, validationEdge, eventsEdge } = STORY;
/** A sentence as it is read: non-breaking spaces are spaces. */
const read = (text: string | null): string => (text ?? "").replaceAll(NBSP, " ").replaceAll("‑", "-");

describe("verdict (the opening's lede)", () => {
  it("on the real payload: 15 reports all three called, B0 closest, too early to call", () => {
    expect(read(verdict(live))).toBe(
      "Too early to call. After 15 reports, each stock’s own history has missed by the least: 3.44 percentage points on average, against 3.78 for the model and 3.91 for the options market.",
    );
  });

  it("agrees with the scoreboard's own numbers, to the hundredth of a point", () => {
    const mae = live.scoreboard.common.mae;
    const text = read(verdict(live));
    expect(text).toContain(`the least: ${((mae["B0"] ?? 0) * 100).toFixed(2)} percentage points`);
    expect(text).toContain(`${((mae["v0"] ?? 0) * 100).toFixed(2)} for the model`);
    expect(text).toContain(`${((mae["implied"] ?? 0) * 100).toFixed(2)} for the options market`);
    expect(text).not.toMatch(/B0|v0/);
    expect(text).toContain(`After ${live.scoreboard.common.n} reports`);
  });

  it("drops 'too early' from twenty common reports on, and then ranks", () => {
    const ranked = liveEdge["Twenty or more reports (ranked)"];
    const text = read(verdict(ranked));
    expect(text.startsWith("After ")).toBe(true);
    expect(text).not.toContain("Too early");
    expect(text).toMatch(/ has missed by the least: \d\.\d\d percentage points on average, against /);
  });

  it("says there is no verdict with nothing scored, and with nothing locked", () => {
    expect(verdict(liveEdge["Nothing scored yet"])).toBe("No verdict yet: no report has been scored. Each prediction is locked before its report, and scores begin once the first reports are in.");
    expect(verdict({ ...liveEdge["Nothing scored yet"], reports: [] })).toBe("No verdict yet: no prediction is locked. Scores begin once the first reports are in.");
  });

  it("says nothing can be compared when scored reports were not called by all three", () => {
    const missing = liveEdge["A missing model prediction"];
    const none: Pick<LivePayload, "reports" | "scoreboard"> = { reports: missing.reports, scoreboard: { ...missing.scoreboard, common: { ...missing.scoreboard.common, n: 0, mae: { B0: null, v0: null, implied: null } } } };
    expect(read(verdict(none))).toMatch(/^No verdict yet: \d+ reports? (is|are) scored, but (none was|it was) predicted by all three sources, so there is nothing to compare\.$/);
  });

  it("names two sources that tie as level, and has nothing to say 'against' when all three tie", () => {
    const ties = liveEdge.Ties;
    const two = { reports: ties.reports, scoreboard: { ...ties.scoreboard, common: { ...ties.scoreboard.common, n: 4, mae: { B0: 0.02, v0: 0.02, implied: 0.05 } } } };
    expect(read(verdict(two))).toBe("Too early to call. After 4 reports, each stock’s own history and the model are level, with the smallest miss: 2.00 percentage points on average, against 5.00 for the options market.");
    const three = { reports: ties.reports, scoreboard: { ...ties.scoreboard, common: { ...ties.scoreboard.common, n: 4, mae: { B0: 0.03, v0: 0.03, implied: 0.03 } } } };
    expect(read(verdict(three))).toBe("Too early to call. After 4 reports, each stock’s own history, the model and the options market are level: 3.00 percentage points on average.");
  });

  it("is singular for one report", () => {
    const one = liveEdge["One report"];
    expect(read(verdict(one))).toMatch(/^Too early to call\. After 1 report, /);
  });

  it("carries the copy's day when the figures are not live (an offline copy and an old copy), and nothing when they are", () => {
    const body = read(verdict(live));
    expect(ledeFor("live", "2026-11-18T13:53:45Z", live)).toBe(verdict(live));
    expect(read(ledeFor("offline", "2026-11-14T22:00:00Z", live))).toBe(`As of Sat, Nov 14: ${body}`);
    // An old copy: built days ago, still shown after the API stopped answering.
    expect(read(ledeFor("last-live", "2026-11-12T15:00:00Z", live))).toBe(`As of Thu, Nov 12: ${body}`);
    // A copy that does not say when it was built is not dated with a guess.
    expect(ledeFor("offline", null, live)).toBe(verdict(live));
  });
});

describe("questionLede", () => {
  it("states the share of past reports that moved a stock by more than twice its typical day", () => {
    const share = bigMoveShare(validation);
    expect(share?.n).toBe(4762 + 735);
    expect(share?.rate).toBeCloseTo((4762 * 0.51764 + 735 * 0.529252) / (4762 + 735), 5);
    expect(read(questionLede(validation, null, { first: 2004, last: 2023 }))).toBe("Of the 5,497 reports from 2004 to 2023 with enough history to model, 51.9% moved the stock by more than twice its typical day.");
    // Without the years (the events did not load) the sentence drops them and is still true.
    expect(read(questionLede(validation, null))).toBe("Of the 5,497 reports with enough history to model, 51.9% moved the stock by more than twice its typical day.");
  });

  it("takes the years from the events: the first training year to the last validation year, and 5,497 is not the split's 5,881", () => {
    expect(modelYears(events)).toEqual({ first: 2004, last: 2023 });
    expect(modelYears(null)).toBeNull();
    expect(modelYears(eventsEdge["No reports"])).toBeNull();
    // The reports counted are the fitted and compared ones (4,762 and 735), fewer than the 5,129 and 752 in the split's years.
    expect(fittedCounts(validation)).toEqual({ train: 4762, val: 735 });
    expect(fittedCounts({ class_balance: [] })).toBeNull();
    expect(fittedCounts(null)).toBeNull();
  });

  it("falls back to the one company shown without the validation tables, and to nothing without either", () => {
    const series = gapSeriesList(nvda.price_paths.days, nvda.price_paths.paths);
    expect(bigMoveCount(series)).toEqual({ k: 3, of: 8 });
    expect(questionLede(null, { name: "NVIDIA", series })).toBe("In 3 of NVIDIA’s last 8 reports, the stock moved by more than twice its typical day.");
    expect(questionLede(null, null)).toBeNull();
    expect(questionLede({ class_balance: [] }, { name: "X", series: [] })).toBeNull();
  });

  it("ignores test-split rows and rows without a rate", () => {
    const balance: ValidationPayload["class_balance"] = [
      { split: "train", tech: "all", n: 10, big_move_rate: 0.5 },
      { split: "val", tech: "all", n: 10, big_move_rate: 0.7 },
      { split: "test", tech: "all", n: 999, big_move_rate: 0.1 },
      { split: "train", tech: "1", n: 999, big_move_rate: 0.1 },
      { split: "val", tech: "all", n: 5, big_move_rate: null },
    ];
    expect(bigMoveShare({ class_balance: balance })).toEqual({ n: 20, rate: 0.6 });
  });
});

describe("largestMove (NVIDIA's biggest of its last eight)", () => {
  it("picks Thu, Aug 27 (+8.7%), not Feb 27, 2025 (-8.5%), and only looks at eight reports", () => {
    const pick = largestMove(nvda.price_paths.days, nvda.price_paths.paths);
    expect(pick?.path.reaction_day).toBe("2026-08-27");
    expect(pick?.series.move).toBeCloseTo(8.738, 2);
    expect(nvda.price_paths.paths).toHaveLength(8);
    const narrowed = largestMove(nvda.price_paths.days, nvda.price_paths.paths, 3);
    expect(narrowed?.path.reaction_day).toBe("2026-08-27");
    const older = largestMove(nvda.price_paths.days, nvda.price_paths.paths.slice(1), 3);
    expect(older?.path.reaction_day).toBe("2026-02-26");
  });
  it("is null when no report has a move", () => {
    expect(largestMove(nvda.price_paths.days, [])).toBeNull();
  });
});

describe("the data chapter", () => {
  it("counts the history from the events payload: 7,018 reports, 101 companies, 2004 to 2026", () => {
    expect(historyFacts(events)).toEqual({ n: 7018, companies: 101, first: 2004, last: 2026 });
    expect(read(dataLede(events))).toBe("The history holds 7,018 earnings reports from 101 companies, 2004 to 2026.");
  });
  it("has nothing to say about an empty history", () => {
    expect(dataLede(eventsEdge["No reports"])).toBeNull();
  });
  it("is singular for one report", () => {
    expect(read(dataLede({ n: 1, date: ["2020-01-02"], ticker_index: [0] }))).toBe("The history holds 1 earnings report from 1 company, 2020 to 2020.");
  });

  it("says where the reports come from and how many were left out, without the filings' count: 7,064 reports, 46 left out", () => {
    expect(health.events.events).toBe(events.n + events.unmeasured);
    expect(read(filingsSentence(health, events))).toBe("Each report’s date and time comes from the company’s own earnings filing with the SEC: 7,064 distinct reports as the tables were last built, 46 of them left out for lack of a clean price move.");
    expect(read(filingsSentence(health, events))).not.toMatch(/7,625|7,635|filings gave/);
  });
  it("leaves out the left-out clause when the two payloads were built at different times, or the events are not in", () => {
    expect(read(filingsSentence(health, { n: events.n - 100, unmeasured: events.unmeasured }))).toBe("Each report’s date and time comes from the company’s own earnings filing with the SEC: 7,064 distinct reports as the tables were last built.");
    expect(read(filingsSentence(health, null))).toMatch(/7,064 distinct reports as the tables were last built\.$/);
  });
  it("says nothing without the count", () => {
    expect(filingsSentence(null, events)).toBeNull();
    expect(filingsSentence({ events: { ...health.events, events: null } }, events)).toBeNull();
  });

  it("states the cross-check from the payload's rate: 92.6%", () => {
    expect(read(crossCheckSentence(health))).toBe("Alpha Vantage’s earnings calendar is the cross-check: it named the same trading day for the price reaction as the filing did for 92.6% of the 1,257 reports where it gave a time.");
    expect(health.events.timing_checked).toBe(1257);
    // A payload without the denominator still states the rate, and says no count it does not have.
    expect(read(crossCheckSentence({ events: { ...health.events, timing_checked: null } }))).toBe("Alpha Vantage’s earnings calendar is the cross-check: it named the same trading day for the price reaction as the filing did for 92.6% of the reports where it gave a time.");
    expect(crossCheckSentence({ events: { ...health.events, timing_agree_rate: null } })).toBeNull();
    expect(crossCheckSentence(null)).toBeNull();
  });

  it("limits the sources table to the main sources, in order, with the payload's own sources and row counts", () => {
    const rows = mainSources(health.provenance);
    expect(rows.map((r) => r.label)).toEqual(["Earnings filings", "Daily prices", "Earnings histories", "Company financials", "Market volatility"]);
    // The dataset's total over all its files, not the last file written: prices are 534,602 rows in 112 files, earnings histories 9,859 in 109.
    expect(rows.map((r) => r.rows)).toEqual([7635, 534602, 9859, 159220, 9316]);
    expect(rows.map((r) => r.files)).toEqual([1, 112, 109, 1, 1]);
    expect(rows[1]?.source).toBe("Tiingo EOD API (daily, raw + adjusted)");
    // The datasets that are not main sources stay on the data page.
    expect(rows.map((r) => r.dataset)).not.toContain("universe");
  });
  it("never makes up a source the payload does not list", () => {
    expect(mainSources([])).toEqual([]);
    expect(mainSources(null)).toEqual([]);
    expect(mainSources([{ dataset: "prices_tiingo", retrieved_at_utc: "2026-11-14T03:43:51Z", source: null, files: 2, rows: null }])).toEqual([{ dataset: "prices_tiingo", label: "Daily prices", source: "", rows: null, files: 2 }]);
  });
});

describe("marketComparison", () => {
  it("compares the average move options priced (to the first expiry) with the average earnings-day move over the same reports: 19 reports, 10.6% and 11.6%", () => {
    const both = live.reports.filter((r) => r.status === "scored" && r.realized !== null && r.implied !== null);
    const implied = (both.reduce((a, r) => a + (r.implied ?? 0), 0) / both.length) * 100;
    const realized = (both.reduce((a, r) => a + (r.realized ?? 0), 0) / both.length) * 100;
    expect(both).toHaveLength(19);
    expect(read(marketComparison(live))).toBe(`Across the 19 scored reports with an options estimate, options priced an average move of ${implied.toFixed(1)}% up to the first expiry after the report, and the stocks moved an average of ${realized.toFixed(1)}% on the earnings day itself.`);
    expect(implied.toFixed(1)).toBe("10.6");
  });
  it("is about one report when there is one", () => {
    expect(read(marketComparison(liveEdge["One report"]))).toMatch(/^On the one scored report with an options estimate, options priced \d+\.\d% up to the first expiry after the report, and the stock moved \d+\.\d% on the earnings day itself\.$/);
  });
  it("says there is nothing to compare when nothing is scored, or when no scored report has an options estimate", () => {
    expect(marketComparison(liveEdge["Nothing scored yet"])).toBe("Options prices are collected before each report. No report has been scored yet, so there is nothing to compare.");
    const noOptions = { reports: live.reports.map((r) => ({ ...r, implied: null })) };
    expect(read(marketComparison(noOptions))).toBe("19 reports are scored, but none has an options estimate to compare.");
    expect(read(marketComparison({ reports: noOptions.reports.slice(0, 1) }))).toBe("1 report is scored, but it has no options estimate to compare.");
  });
});

describe("the models chapter", () => {
  it("dates the freeze from meta: both predictors on Wed, Nov 4, the day the live test began", () => {
    expect(read(modelsLede(meta))).toBe("Both predictors were frozen on Wed, Nov 4, the day the live test began.");
  });
  it("says when the test began if that was another day, and gives each date when they differ", () => {
    const later: Pick<MetaPayload, "models" | "live_window"> = { models: meta.models, live_window: { ...meta.live_window, start: "2026-11-05" } };
    expect(read(modelsLede(later))).toBe("Both predictors were frozen on Wed, Nov 4; the live test began on Thu, Nov 5.");
    const apart: Pick<MetaPayload, "models" | "live_window"> = { models: meta.models.map((m) => (m.key === "v0" ? { ...m, frozen_on: "2026-11-09" } : m)), live_window: meta.live_window };
    expect(read(modelsLede(apart))).toBe("Each stock’s own history (B0) was frozen on Wed, Nov 4 and the linear model (v0) was frozen on Mon, Nov 9; the live test began on Wed, Nov 4.");
  });
  it("names the one predictor when only one is frozen, and says nothing when none is or meta is missing", () => {
    const one: Pick<MetaPayload, "models" | "live_window"> = { models: meta.models.map((m) => (m.key === "v0" ? { ...m, frozen_on: null } : m)), live_window: meta.live_window };
    expect(read(modelsLede(one))).toBe("Each stock’s own history (B0) was frozen on Wed, Nov 4, the day the live test began.");
    expect(modelsLede({ models: meta.models.map((m) => ({ ...m, frozen_on: null })), live_window: meta.live_window })).toBeNull();
    expect(modelsLede(null)).toBeNull();
  });
  it("states the split as the finding: the years learned from, compared on, and sealed, from the events", () => {
    expect(read(splitLede(events))).toBe("Models learn from the years to 2021 and are compared on 2022 and 2023; the years from 2024 stay sealed for that comparison.");
    expect(splitLede(eventsEdge["No reports"])).toBeNull();
    expect(splitLede(null)).toBeNull();
  });
  it("says the frozen day once, in the live paragraph, with what the sealed years are for and what the live v0 learned from", () => {
    const text = read(fitSentences(events, meta));
    expect(text).toBe(
      "The sealed years are scored once, with a model fitted only on the earlier years. The live test is separate. Both predictors were frozen on Wed, Nov 4, the day the live test began. The linear model (v0) was refitted on every report up to Tue, Nov 3, so every live prediction is for a report it had not seen.",
    );
    expect(text.match(/frozen on/g)).toHaveLength(1);
    expect(read(splitLede(events)) ?? "").not.toContain("frozen");
  });
  it("never says the live v0 has not seen the sealed years: it says plainly it was refitted on every report up to its freeze", () => {
    const text = read(fitSentences(events, meta));
    expect(text).toContain("refitted on every report up to");
    expect(text).not.toMatch(/never (saw|seen)|has not seen the (test|sealed)/);
  });
  it("carries the year on a day outside the current year, and takes the freeze day from the payload", () => {
    const later = { models: meta.models.map((m) => (m.key === "v0" ? { ...m, frozen_on: "2026-01-02" } : m)), live_window: { ...meta.live_window, today: "2027-01-05" } };
    expect(read(fitSentences(events, later))).toContain("refitted on every report up to Thu, Jan 1, 2026,");
    const same = { models: meta.models.map((m) => (m.key === "v0" ? { ...m, frozen_on: "2026-01-01" } : m)), live_window: meta.live_window };
    expect(read(fitSentences(events, same))).toContain("up to Wed, Dec 31, 2025,");
  });
  it("leaves out the part whose payload is missing, and the day when there is no freeze date", () => {
    expect(read(fitSentences(events, null))).toBe("The sealed years are scored once, with a model fitted only on the earlier years.");
    expect(read(fitSentences(null, meta))).toBe("The live test is separate. Both predictors were frozen on Wed, Nov 4, the day the live test began. The linear model (v0) was refitted on every report up to Tue, Nov 3, so every live prediction is for a report it had not seen.");
    const noDate = { models: meta.models.map((m) => ({ ...m, frozen_on: null })), live_window: meta.live_window };
    expect(read(fitSentences(null, noDate))).toBe("The live test is separate. The linear model (v0) was refitted on the reports up to its freeze, so every live prediction is for a report it had not seen.");
    expect(fitSentences(null, null)).toBeNull();
    expect(fitSentences(eventsEdge["No reports"], null)).toBeNull();
  });
  it("finds the day before a day, across a month", () => {
    expect(dayBefore("2026-12-01")).toBe("2026-11-30");
    expect(dayBefore("nope")).toBeNull();
  });
});

describe("heldUpLede", () => {
  const YEARS = { first: 2004, last: 2023 };
  it("states the null result for H1 and the result for H2 on the real tables", () => {
    expect(read(heldUpLede(validation, { first: 2004, last: 2023 }))).toBe("On the validation years, no model beat a stock’s own history. Across 2004 to 2023, technology stocks moved more than the rest.");
    // Without the years the technology sentence names none and says which years it means.
    expect(heldUpLede(validation)).toBe("On the validation years, no model beat a stock’s own history. Across the years the models are fitted and compared on, technology stocks moved more than the rest.");
  });
  it("names a model that beats the baseline", () => {
    expect(read(heldUpLede(validationEdge["One model beats the baseline"], YEARS))).toBe("On the validation years, the linear model on v0 features beat a stock’s own history.");
  });
  it("handles H1 only (no H2 test), and no models at all", () => {
    const noH2 = { ...validation, tests: validation.tests.filter((t) => t.family !== "H2") };
    expect(heldUpLede(noH2, YEARS)).toBe("On the validation years, no model beat a stock’s own history.");
    expect(heldUpLede(validationEdge["No models yet"])).toBeNull();
    expect(read(heldUpLede({ ...validation, regression: validation.regression.filter((r) => r.model === "b0") }, YEARS))).toBe("Across 2004 to 2023, technology stocks moved more than the rest.");
    expect(heldUpLede(null)).toBeNull();
  });
  it("says no clear difference when the adjusted p-value does not clear 0.05, and less when the difference is negative", () => {
    const h2 = (diff: number, holm: number): ValidationPayload => ({ ...validation, tests: validation.tests.map((t) => (t.family === "H2" && t.comparison.startsWith("abs_move") ? { ...t, mean_diff: diff, p_holm: holm } : t)) });
    expect(read(heldUpLede(h2(0.01, 0.4), YEARS))).toBe("On the validation years, no model beat a stock’s own history. Across 2004 to 2023, technology stocks did not clearly move more or less than the rest.");
    expect(read(heldUpLede(h2(-0.01, 0.001), YEARS))).toBe("On the validation years, no model beat a stock’s own history. Across 2004 to 2023, technology stocks moved less than the rest.");
  });
});

describe("liveProgress", () => {
  it("states predictions locked and scored and the trading days gone, from the payloads: 19 locked, 19 scored, 10 of 27 days", () => {
    expect(read(liveProgress(live, meta))).toBe("19 predictions are locked and 19 of them are scored, 10 of 27 trading days into the test.");
  });
  it("is singular for one prediction", () => {
    expect(read(liveProgress(liveEdge["One report"], meta))).toBe("1 prediction is locked and 1 of them is scored, 10 of 27 trading days into the test.");
  });
  it("counts scored reports as the ledger does, not from meta.progress", () => {
    const pending = liveEdge["Nothing scored yet"];
    expect(read(liveProgress(pending, meta))).toBe(`${pending.reports.length} predictions are locked and 0 of them are scored, 10 of 27 trading days into the test.`);
  });
  it("leaves the days out without meta", () => {
    expect(read(liveProgress(live, null))).toBe("19 predictions are locked and 19 of them are scored.");
  });
  it("says so before the window, after it, and with nothing locked", () => {
    const w = meta.live_window;
    expect(read(liveProgress(live, { live_window: { ...w, today: "2026-11-01" } }))).toBe("The live test starts on Wed, Nov 4; no prediction is locked yet.");
    expect(read(liveProgress(live, { live_window: { ...w, today: "2026-12-14", sessions_done: 27 } }))).toBe("The live test is over: 19 reports scored.");
    expect(read(liveProgress({ reports: [] }, meta))).toBe("No prediction is locked yet; the test is 10 of 27 trading days in.");
    expect(read(liveProgress({ reports: [] }, null))).toBe("No prediction is locked yet.");
  });
  it("says how many predictions were locked at the first moment, never one name: ten were locked together", () => {
    const first = firstLocks(live);
    expect(first?.lockedAt).toBe("2026-11-04T18:04:34Z");
    expect(first?.n).toBe(live.reports.filter((r) => r.locked_at_utc === "2026-11-04T18:04:34Z").length);
    expect(first?.n).toBe(10);
    expect(first?.sentence).toBe("The first 10 predictions were locked together:");
    expect(firstLocks({ reports: [] })).toBeNull();
  });
  it("is singular when one prediction was locked first", () => {
    const [a, b] = live.reports;
    if (!a || !b) throw new Error("fixture has no reports");
    expect(firstLocks({ reports: [{ ...a, locked_at_utc: "2026-11-04T18:04:34Z" }, { ...b, locked_at_utc: "2026-11-05T18:00:00Z" }] })?.sentence).toBe("The first prediction of the test was locked at:");
  });
});

describe("limits", () => {
  const all = limits({ live, meta, health, surface });
  const text = (id: string) => read(all.find((l) => l.id === id)?.text ?? null);

  it("sizes each limit from the payloads", () => {
    expect(all.map((l) => l.id)).toEqual(["sample", "filings", "likeforlike", "theo", "members", "provisional"]);
    expect(text("sample")).toBe("Few reports. 19 are scored so far and the live test ends on Fri, Dec 11, so the comparison with the options market rests on a small sample.");
    // The scoreboard counts one of them among the 15 compared: both counts are said.
    expect(text("filings")).toBe("Some days are not confirmed. 2 of the 19 scored reports (1 of them among the 15 compared) have no official filing to check the report day against, so the earnings calendar’s day is used.");
    expect(text("likeforlike")).toBe("Not every report can be compared. 4 of the 19 scored reports lack a prediction from one of the three sources, so the scoreboard compares the other 15.");
    expect(text("theo")).toBe("Some option values are modelled. 32.5% of the grid’s values (266 of 819) are Cboe’s theoretical values, not quotes, and 61 cells have no value at all.");
    expect(text("members")).toBe("Only today’s index. The 110 companies studied are the Nasdaq-100’s members in 2026, so stocks that left it earlier are not in the history; 101 of them have past reports on file.");
    expect(text("provisional")).toBe("Scores are provisional. The site shows display scores; the official scorer is separate and not final.");
  });

  it("agrees with the surface grid's own cell counts", () => {
    const cells = surface.tickers.flatMap((t) => t.h_norm.map((h, i) => [h, t.quality[i]] as const));
    const theirs = (surface.meta as { cells: unknown }).cells as { total: number; quotes: number; theo: number; null: number };
    expect(cells).toHaveLength(theirs.total);
    expect(cells.filter(([h, q]) => h !== null && q === "theo")).toHaveLength(theirs.theo);
    expect(cells.filter(([h, q]) => h !== null && q === "quotes")).toHaveLength(theirs.quotes);
    expect(cells.filter(([h]) => h === null)).toHaveLength(theirs.null);
  });

  it("leaves out a limit that is zero or whose payload is missing", () => {
    const confirmed = { ...live, reports: live.reports.map((r) => ({ ...r, confirmed: true })), scoreboard: { ...live.scoreboard, common: { ...live.scoreboard.common, excluded: [] } }, provisional: false } as unknown as LivePayload;
    expect(limits({ live: confirmed, meta, health, surface }).map((l) => l.id)).toEqual(["sample", "theo", "members"]);
    expect(limits({ live: null, meta: null, health: null, surface: null })).toEqual([]);
    expect(limits({ live: null, meta: null, health, surface: null }).map((l) => l.id)).toEqual(["members"]);
    expect(limits({ live: null, meta: null, health: null, surface }).map((l) => l.id)).toEqual(["theo", "members"]);
    expect(read(limits({ live: null, meta: null, health: null, surface }).find((l) => l.id === "members")?.text ?? null)).toBe("Only today’s index. The 110 companies studied are the Nasdaq-100’s members in 2026, so stocks that left it earlier are not in the history.");
  });

  it("says none is scored with nothing scored, drops the end date without meta, and is singular for one scored report", () => {
    const nothing = liveEdge["Nothing scored yet"];
    expect(read(limits({ live: nothing, meta, health: null, surface: null })[0]?.text ?? null)).toBe("Few reports. None is scored so far and the live test ends on Fri, Dec 11, so the comparison with the options market rests on a small sample.");
    expect(read(limits({ live, meta: null, health: null, surface: null })[0]?.text ?? null)).toBe("Few reports. 19 are scored so far, so the comparison with the options market rests on a small sample.");
    const one = liveEdge["An unconfirmed report"];
    const only = limits({ live: { ...one, reports: one.reports.slice(0, 1).map((r) => ({ ...r, status: "scored", realized: 0.05, confirmed: false })) }, meta, health: null, surface: null });
    expect(read(only.find((l) => l.id === "filings")?.text ?? null)).toBe("Some days are not confirmed. The one scored report has no official filing to check the report day against, so the earnings calendar’s day is used.");
  });
});

describe("limits that state a fact about now", () => {
  const w = meta.live_window;
  const sample = (m: Pick<MetaPayload, "live_window"> | null, asOf?: string) => read(limits({ live, meta: m as MetaPayload | null, health: null, surface: null, asOf }).find((l) => l.id === "sample")?.text ?? null);

  it("carries the copy's day when the figures are not live, and nothing when they are", () => {
    expect(sample(meta, "As of Sat, Nov 14: ")).toMatch(/^As of Sat, Nov 14: Few reports\. 19 are scored so far/);
    expect(sample(meta)).toMatch(/^Few reports\. 19 are scored so far/);
  });
  it("reads as past once the window is over: it ended, with the scored reports it had", () => {
    expect(sample({ live_window: { ...w, today: "2026-12-14", sessions_done: 27 } })).toBe("Few reports. The live test ended on Fri, Dec 11 with 19 scored reports, so the comparison with the options market rests on a small sample.");
    expect(sample({ live_window: { ...w, today: "2026-12-14", sessions_done: 27 } })).not.toMatch(/ends on|so far/);
  });
  it("reads as future before the window starts", () => {
    expect(sample({ live_window: { ...w, today: "2026-11-01" } })).toBe("Few reports. None is scored yet and the live test starts on Wed, Nov 4, so the comparison with the options market rests on a small sample.");
  });
  it("counts the days not confirmed over the scored reports only: a report still pending without a filing is not a scored one", () => {
    const [a, b, c] = live.reports;
    if (!a || !b || !c) throw new Error("fixture has no reports");
    const scored = { ...a, status: "scored" as const, realized: 0.05, confirmed: true };
    const pending = { ...b, status: "pending" as const, realized: null, confirmed: false };
    const more = { ...c, status: "pending" as const, realized: null, confirmed: false };
    const none = limits({ live: { ...live, reports: [scored, pending, more] }, meta, health: null, surface: null });
    expect(none.map((l) => l.id)).not.toContain("filings");
    const one = limits({ live: { ...live, reports: [{ ...scored, confirmed: false }, pending, more] }, meta, health: null, surface: null });
    expect(read(one.find((l) => l.id === "filings")?.text ?? null)).toBe("Some days are not confirmed. The one scored report has no official filing to check the report day against, so the earnings calendar’s day is used.");
  });
});

describe("splitLead", () => {
  it("takes the first sentence as the lead, after any dating, and leaves the size as the rest", () => {
    expect(splitLead("Few reports. 19 are scored so far.")).toEqual({ dated: "", lead: "Few reports.", rest: "19 are scored so far." });
    expect(splitLead("As of Sat, Nov 14: Few reports. 19 are scored.")).toEqual({ dated: "As of Sat, Nov 14: ", lead: "Few reports.", rest: "19 are scored." });
    expect(splitLead("Only today’s index.")).toEqual({ dated: "", lead: "Only today’s index.", rest: "" });
  });
});

describe("day", () => {
  it("binds a weekday, month and day so a date never breaks", () => {
    expect(day("2026-11-04")).toBe(`Wed,${NBSP}Nov${NBSP}4`);
  });
});
