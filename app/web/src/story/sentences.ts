import type { PayloadOf } from "../api";
import { baselineRows, beatsBaseline } from "../charts/baseline";
import { eventRows, type EventsPayload } from "../charts/events";
import { isScored } from "../charts/findings";
import { gapSeriesList, type GapSeries, type PricePath } from "../charts/gap";
import { toPoints } from "../charts/geometry";
import { timeParts } from "../charts/splitParts";
import type { LivePayload, MetaPayload, ValidationPayload } from "../charts/types";
import { dayIn, yearOfData } from "../lib/dayYear";
import { NBSP, formatCount, formatFixed, parseCalendarDate } from "../lib/format";

// What the story page says, in sentences computed from the payloads (docs/v1/PAGES.md, `/`). Pure functions, so every branch is
// tested (sentences.test.ts): nothing scored, no model prediction, an old copy, a payload that is missing. A sentence that cannot
// be computed is null and the page leaves it out; nothing here is a number typed by hand.

type Health = PayloadOf<"health">;
type Surface = PayloadOf<"surface">;

/** A day as "Wed, Nov 4", kept whole so a date never breaks across lines; in any year but `year` (the current one) it carries its year. */
export const day = (d: string | null | undefined, year: number | null = null): string => dayIn(d, year);
const percent = (value: number, decimals = 1): string => `${formatFixed(value, decimals)}%`;
const count = (n: number, one: string, many = `${one}s`): string => `${formatCount(n)}${NBSP}${n === 1 ? one : many}`;

// ---- 1. The opening: the verdict so far (in verdict.ts, which the page loads with itself; the rest of the sentences load with their chapters)

import { list } from "./verdict";

export { ledeFor, verdict } from "./verdict";

// ---- 2. The question

/** The reports that train and check the models: how many, and the share that moved a stock by more than twice its typical day. */
export function bigMoveShare(validation: Pick<ValidationPayload, "class_balance">): { n: number; rate: number } | null {
  const rows = validation.class_balance.filter((r) => (r.split === "train" || r.split === "val") && r.tech === "all" && r.big_move_rate !== null && r.n > 0);
  const n = rows.reduce((a, r) => a + r.n, 0);
  if (n === 0) return null;
  return { n, rate: rows.reduce((a, r) => a + r.n * (r.big_move_rate ?? 0), 0) / n };
}

/** How many of a company's reports moved it by more than twice its typical day, among those that have a move and a typical day. */
export function bigMoveCount(series: readonly GapSeries[]): { k: number; of: number } {
  const known = series.filter((s) => s.times !== null);
  return { k: known.filter((s) => (s.times ?? 0) > 2).length, of: known.length };
}

/** The years of the reports the models are fitted and compared on: from the first training year to the last validation year, from the events. */
export function modelYears(events: EventsPayload | null): { first: number; last: number } | null {
  if (!events) return null;
  const parts = timeParts(eventRows(events));
  const train = parts.find((p) => p.split === "train");
  if (!train) return null;
  const val = parts.find((p) => p.split === "val");
  return { first: train.firstYear, last: (val ?? train).lastYear };
}

/**
 * Why earnings day is different, in one measured sentence: the share of the reports with enough history to model that moved a stock by
 * more than twice its typical day (the project's "big move"). The reports counted are the ones fitted and compared, not every report in the
 * history (a report without enough earlier history is neither fitted nor scored). `years` are the years they span, from the events. Without
 * the validation tables it falls back to the one company shown, and without that it says nothing.
 */
export function questionLede(validation: Pick<ValidationPayload, "class_balance"> | null, company: { name: string; series: readonly GapSeries[] } | null, years: { first: number; last: number } | null = null): string | null {
  const share = validation ? bigMoveShare(validation) : null;
  if (share) {
    const span = years ? ` from ${years.first}${NBSP}to${NBSP}${years.last}` : "";
    return `Of the ${formatCount(share.n)} reports${span} with enough history to model, ${percent(share.rate * 100)} moved the stock by more than twice its typical day.`;
  }
  if (!company) return null;
  const { k, of } = bigMoveCount(company.series);
  if (of === 0) return null;
  return `In ${k} of ${company.name}’s last ${of} reports, the stock moved by more than twice its typical day.`;
}

/** How many reports the models learn from and are compared on, after the ones without enough earlier history are set aside: the training and validation rows of the class balance. */
export function fittedCounts(validation: Pick<ValidationPayload, "class_balance"> | null): { train: number; val: number } | null {
  if (!validation) return null;
  const n = (split: string): number => validation.class_balance.filter((r) => r.split === split && r.tech === "all").reduce((a, r) => a + r.n, 0);
  const [train, val] = [n("train"), n("val")];
  return train > 0 && val > 0 ? { train, val } : null;
}

/** The report with the largest move among a company's last eight, with its series; null when none has a move. Ties go to the newer. */
export function largestMove(days: readonly number[], paths: readonly PricePath[], among = 8): { path: PricePath; series: GapSeries } | null {
  const series = gapSeriesList(days, paths.slice(0, among));
  let best = -1;
  for (const [i, s] of series.entries()) {
    if (s.move === null) continue;
    const current = series[best]?.move;
    if (current === null || current === undefined || Math.abs(s.move) > Math.abs(current)) best = i;
  }
  const path = paths[best];
  const picked = series[best];
  return path && picked ? { path, series: picked } : null;
}

// ---- 3. The data

/** The years the history spans and how many reports and companies it holds, from the events themselves. */
export function historyFacts(events: Pick<EventsPayload, "n" | "date" | "ticker_index">): { n: number; companies: number; first: number; last: number } | null {
  if (events.n === 0 || events.date.length === 0) return null;
  const years = events.date.map((d) => Number(d.slice(0, 4))).filter((y) => Number.isFinite(y));
  if (years.length === 0) return null;
  return { n: events.n, companies: new Set(events.ticker_index).size, first: Math.min(...years), last: Math.max(...years) };
}

/** The finding of the data chapter: what the history holds. */
export function dataLede(events: Pick<EventsPayload, "n" | "date" | "ticker_index">): string | null {
  const f = historyFacts(events);
  if (!f) return null;
  return `The history holds ${count(f.n, "earnings report")} from ${count(f.companies, "company", "companies")}, ${f.first}${NBSP}to${NBSP}${f.last}.`;
}

/**
 * Where the reports come from: the company's own earnings filing with the SEC, how many distinct reports there were as the tables were
 * last built, and how many of those were left out for lack of a clean price move. The last clause is said only when the two payloads
 * agree (reports measured plus left out equals the reports on file): otherwise they were built at different times and the sums would not
 * add up. The filings' own count is not said here: the data page and the sources table carry the rows on file, and the two are not the same
 * number (the tables are behind the raw files).
 */
export function filingsSentence(health: Pick<Health, "events"> | null, events: Pick<EventsPayload, "n" | "unmeasured"> | null): string | null {
  const e = health?.events;
  if (!e || typeof e.events !== "number") return null;
  const left = events && events.unmeasured > 0 && events.n + events.unmeasured === e.events ? `, ${formatCount(events.unmeasured)}${NBSP}of them left out for lack of a clean price move` : "";
  return `Each report’s date and time comes from the company’s own earnings filing with the SEC: ${count(e.events, "distinct report")} as the tables were last built${left}.`;
}

/** The cross-check: how often Alpha Vantage's calendar and the SEC filing name the same trading day, out of how many reports it gave a time for. Null without the rate. */
export function crossCheckSentence(health: Pick<Health, "events"> | null): string | null {
  const rate = health?.events.timing_agree_rate;
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return null;
  const checked = health?.events.timing_checked;
  const of = typeof checked === "number" && checked > 0 ? `of the ${formatCount(checked)} reports where it gave a time` : "of the reports where it gave a time";
  return `Alpha Vantage’s earnings calendar is the cross-check: it named the same trading day for the price reaction as the filing did for ${percent(rate * 100)} ${of}.`;
}

/** The main sources the story shows, in this order, with the words a reader uses for each (the data page lists them all). */
export const MAIN_SOURCES: readonly { dataset: string; label: string }[] = [
  { dataset: "sec_item202_filings", label: "Earnings filings" },
  { dataset: "prices_tiingo", label: "Daily prices" },
  { dataset: "av_earnings", label: "Earnings histories" },
  { dataset: "sec_xbrl_facts", label: "Company financials" },
  { dataset: "market_vix", label: "Market volatility" },
];

export type SourceRow = { dataset: string; label: string; source: string; rows: number | null; files: number };

/** The provenance rows of the main sources, in the story's order; a dataset the payload does not list is left out, never made up. */
export function mainSources(provenance: Health["provenance"] | null | undefined): SourceRow[] {
  return MAIN_SOURCES.flatMap((m) => {
    const row = (provenance ?? []).find((p) => p.dataset === m.dataset);
    return row ? [{ dataset: m.dataset, label: m.label, source: row.source ?? "", rows: row.rows, files: row.files }] : [];
  });
}

// ---- 4. The market's guess

/**
 * The market's finding is the heatmap's own sentence (see `heatmapFinding` in charts/findings.ts). This one is the comparison that
 * follows the figure: the average move options priced and the average move that happened, over the scored reports that have an options
 * estimate (the same reports for both, so the two averages compare). What options priced is the straddle's total move to the first expiry
 * after the report; what happened is the earnings-day move itself. They are not the same span, and the sentence says so.
 */
export function marketComparison(live: Pick<LivePayload, "reports">): string {
  const scored = live.reports.filter(isScored);
  const both = scored.filter((r) => r.implied !== null);
  if (scored.length === 0) return "Options prices are collected before each report. No report has been scored yet, so there is nothing to compare.";
  if (both.length === 0) return `${count(scored.length, "report is", "reports are")} scored, but ${scored.length === 1 ? "it has no" : "none has an"} options estimate to compare.`;
  const implied = both.reduce((a, r) => a + (r.implied ?? 0), 0) / both.length;
  const realized = both.reduce((a, r) => a + (r.realized ?? 0), 0) / both.length;
  const on = both.length === 1 ? "On the one scored report with an options estimate" : `Across the ${count(both.length, "scored report")} with an options estimate`;
  return `${on}, options priced ${both.length === 1 ? "" : "an average move of "}${percent(toPoints(implied))} up to the first expiry after the report, and the ${both.length === 1 ? "stock" : "stocks"} moved ${both.length === 1 ? "" : "an average of "}${percent(toPoints(realized))} on the earnings day itself.`;
}

// ---- 5. The models

/** "Nasdaq-100" with a non-breaking hyphen: a compound name never breaks. */
const NASDAQ = "Nasdaq\u2011100";
const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The words for a frozen predictor in a list of two. */
const PREDICTOR_NAME: Record<string, string> = { B0: "each stock’s own history (B0)", v0: "the linear model (v0)" };

/**
 * When the two predictors were fixed, against when the live test began. The dates come from `meta`: nothing is assumed. Null when
 * the payload has no frozen date.
 */
export function modelsLede(meta: Pick<MetaPayload, "models" | "live_window"> | null): string | null {
  if (!meta) return null;
  const frozen = meta.models.filter((m) => m.kind !== "market" && m.frozen_on !== null);
  if (frozen.length === 0) return null;
  const thisYear = yearOfData(meta.live_window.today);
  const start = day(meta.live_window.start, thisYear);
  const name = (key: string, label: string): string => PREDICTOR_NAME[key] ?? label.toLowerCase();
  if (new Set(frozen.map((m) => m.frozen_on)).size === 1) {
    const on = frozen[0]?.frozen_on ?? "";
    const subject = frozen.length > 1 ? "Both predictors were" : `${capitalize(name(frozen[0]?.key ?? "", frozen[0]?.label ?? "The predictor"))} was`;
    const then = on === meta.live_window.start ? ", the day the live test began" : `; the live test began on ${start}`;
    return `${subject} frozen on ${day(on, thisYear)}${then}.`;
  }
  const clauses = frozen.map((m) => `${name(m.key, m.label)} was frozen on ${day(m.frozen_on, thisYear)}`);
  return `${capitalize(list(clauses))}; the live test began on ${start}.`;
}

/** "2004 to 2021", "2022 and 2023" (two years are "and", a longer stretch "to"), "2025". */
function yearSpanText(first: number, last: number): string {
  return first === last ? String(first) : last === first + 1 ? `${first} and ${last}` : `${first} to ${last}`;
}

/** The calendar day before a day, as a date string; null when it is not a date. */
export function dayBefore(input: string | null | undefined): string | null {
  const d = parseCalendarDate(input);
  if (!d) return null;
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * The models chapter's finding: how the years are divided. The models learn from the training years and are compared on the validation
 * years, and the test years stay sealed for that comparison. The years come from the events; null when they have no training or no
 * validation years.
 */
export function splitLede(events: EventsPayload | null): string | null {
  const parts = events ? timeParts(eventRows(events)) : [];
  const train = parts.find((p) => p.split === "train");
  const val = parts.find((p) => p.split === "val");
  const test = parts.find((p) => p.split === "test");
  if (!train || !val) return null;
  const head = `Models learn from the years to ${train.lastYear} and are compared on ${yearSpanText(val.firstYear, val.lastYear).replaceAll(" ", NBSP)}`;
  return test ? `${head}; the years from ${test.firstYear} stay sealed for that comparison.` : `${head}; no years are held back for a final test.`;
}

/**
 * What the sealed years are for, and what the live test's v0 learned from, and what the live test's v0 learned from: two separate things, said apart. For the
 * comparison between models, each learns from the training years and is compared on the validation years, and the test years stay sealed
 * (scored once, with a model fitted only on the earlier years). The live v0 is separate: both predictors were frozen on one day, the
 * live v0 was refitted on every report up to the day before its freeze, so every live prediction is for a report it had not seen. Years
 * come from the events, the freeze day from `meta`; a part whose payload is missing is left out, and nothing here is typed by hand.
 */
export function fitSentences(events: EventsPayload | null, meta: Pick<MetaPayload, "models" | "live_window"> | null): string | null {
  const parts = events ? timeParts(eventRows(events)) : [];
  const out: string[] = [];
  if (parts.some((p) => p.split === "train") && parts.some((p) => p.split === "val") && parts.some((p) => p.split === "test")) out.push("The sealed years are scored once, with a model fitted only on the earlier years.");
  if (meta) {
    const v0 = meta.models.find((m) => m.kind === "model" && m.frozen_on !== null);
    const year = yearOfData(meta.live_window.today);
    const upTo = v0 ? dayBefore(v0.frozen_on) : null;
    const frozen = modelsLede(meta);
    const refit = v0 && upTo ? `The linear model (v0) was refitted on every report up to ${dayIn(upTo, year)}, so every live prediction is for a report it had not seen.` : meta.models.some((m) => m.kind === "model") ? "The linear model (v0) was refitted on the reports up to its freeze, so every live prediction is for a report it had not seen." : null;
    if (frozen || refit) out.push(["The live test is separate.", frozen, refit].filter((x) => x !== null).join(" "));
  }
  return out.length > 0 ? out.join(" ") : null;
}

// ---- 6. What held up

/** The result for H1 and H2 in words, from the validation tables: whether a model beat the baseline, and whether technology names move more. */
export function heldUpLede(validation: ValidationPayload | null, years: { first: number; last: number } | null = null): string | null {
  if (!validation) return null;
  const rows = baselineRows(validation);
  const winners = rows.filter(beatsBaseline);
  const first =
    rows.length === 0
      ? null
      : winners.length === 0
        ? "no model beat a stock’s own history"
        : winners.length === 1
          ? `${winners[0]?.words ?? "one model"} beat a stock’s own history`
          : `${winners.length} models beat a stock’s own history`;
  const h2 = validation.tests.find((t) => t.family === "H2" && t.comparison.startsWith("abs_move") && t.mean_diff !== null && t.p_value !== null);
  const verdict = !h2 ? null : (h2.p_value ?? 1) >= 0.05 ? "did not clearly move more or less than the rest" : (h2.mean_diff ?? 0) > 0 ? "moved more than the rest" : "moved less than the rest";
  // The technology test covers the years the models are fitted and compared on, not only the validation years.
  const second = verdict === null ? null : `${years ? `Across ${years.first}${NBSP}to${NBSP}${years.last}` : "Across the years the models are fitted and compared on"}, technology stocks ${verdict}.`;
  if (first && second) return `On the validation years, ${first}. ${second}`;
  if (first) return `On the validation years, ${first}.`;
  return second;
}

// ---- 7. The live test

/**
 * How far the test has run: predictions locked and scored, and the trading days gone. Before the window it says when the test
 * starts, after it that the test is over; without `meta` it leaves the days out.
 */
export function liveProgress(live: Pick<LivePayload, "reports">, meta: Pick<MetaPayload, "live_window"> | null): string {
  const locked = live.reports.length;
  const scored = live.reports.filter(isScored).length;
  const w = meta?.live_window ?? null;
  if (w && w.today < w.start) return `The live test starts on ${day(w.start, yearOfData(w.today))}; no prediction is locked yet.`;
  if (w && w.today > w.end) return `The live test is over: ${count(scored, "report")} scored.`;
  const days = w ? `${w.sessions_done}${NBSP}of${NBSP}${w.sessions} trading${NBSP}days` : null;
  if (locked === 0) return `No prediction is locked yet${days ? `; the test is ${days} in` : ""}.`;
  return `${count(locked, "prediction is", "predictions are")} locked and ${scored}${NBSP}of them ${scored === 1 ? "is" : "are"} scored${days ? `, ${days} into the test` : ""}.`;
}

/**
 * The first predictions of the test and the moment they were locked. Several are locked in the same second (a run registers every report
 * up to the next session at once), so the sentence says how many, never one name: "The first 10 predictions were locked together." The
 * moment is the Seal's, not the sentence's. Null when no report has a lock time.
 */
export function firstLocks(live: Pick<LivePayload, "reports">): { n: number; lockedAt: string; sentence: string } | null {
  const times = live.reports.map((r) => r.locked_at_utc).filter((t) => t);
  const first = [...times].sort()[0];
  if (!first) return null;
  const n = times.filter((t) => t === first).length;
  return { n, lockedAt: first, sentence: n === 1 ? "The first prediction of the test was locked at:" : `The first ${formatCount(n)} predictions were locked together:` };
}

// ---- 8. Limits

export type Limit = { id: string; text: string };

/**
 * A limit's lead phrase, which the page sets in medium weight, and the rest. The lead is the first sentence after any "As of {day}: " dating
 * (it never has a full stop inside); a text with no second sentence is all lead.
 */
export function splitLead(text: string): { dated: string; lead: string; rest: string } {
  const m = /^((?:As of [^:]+: )?)([^.]*\.)(?:\s+([\s\S]*))?$/.exec(text);
  return m ? { dated: m[1] ?? "", lead: m[2] ?? text, rest: m[3] ?? "" } : { dated: "", lead: text, rest: "" };
}

/**
 * The limits the payloads can size, each as one sentence: how few reports are scored, how many days an official filing does not
 * confirm, how many reports the like-for-like comparison leaves out, how much of the options grid is modelled, whose companies are
 * studied, and that the scores are provisional. A limit whose size is zero, or whose payload is missing, is left out.
 */
export function limits(input: { live: LivePayload | null; meta: MetaPayload | null; health: Health | null; surface: Surface | null; asOf?: string | undefined }): Limit[] {
  const { live, meta, health, surface, asOf = "" } = input;
  const out: Limit[] = [];
  if (live) {
    const scored = live.reports.filter(isScored);
    const w = meta?.live_window ?? null;
    const year = yearOfData(w?.today);
    const small = "so the comparison with the options market rests on a small sample";
    const sofar = scored.length === 0 ? "None is" : `${formatCount(scored.length)} ${scored.length === 1 ? "is" : "are"}`;
    // Said as of now while the test runs, as of its end once it is over, and before it starts as what is still to come.
    const text =
      w && w.today > w.end
        ? `Few reports. The live test ended on ${day(w.end, year)} with ${count(scored.length, "scored report")}, ${small}.`
        : w && w.today < w.start
          ? `Few reports. None is scored yet and the live test starts on ${day(w.start, year)}, ${small}.`
          : `Few reports. ${sofar} scored so far${w ? ` and the live test ends on ${day(w.end, year)}` : ""}, ${small}.`;
    out.push({ id: "sample", text: asOf + text });
    const unconfirmed = scored.filter((r) => !r.confirmed).length;
    const { common } = live.scoreboard;
    if (unconfirmed > 0) {
      // The scoreboard counts only the reports all three sources predicted, so its count can be smaller: both are said.
      const among = unconfirmed > 1 && common.n > 0 && common.n_unconfirmed !== unconfirmed ? ` (${common.n_unconfirmed === 0 ? "none" : `${formatCount(common.n_unconfirmed)} of them`} among the ${formatCount(common.n)} compared)` : "";
      const who = scored.length === 1 ? "The one scored report has" : `${formatCount(unconfirmed)} of the ${formatCount(scored.length)} scored reports${among} ${unconfirmed === 1 ? "has" : "have"}`;
      out.push({ id: "filings", text: `${asOf}Some days are not confirmed. ${who} no official filing to check the report day against, so the earnings calendar’s day is used.` });
    }
    if (common.excluded.length > 0) out.push({ id: "likeforlike", text: `${asOf}Not every report can be compared. ${formatCount(common.excluded.length)} of the ${formatCount(common.n_scored)} scored reports lack a prediction from one of the three sources, so the scoreboard compares the other ${formatCount(common.n)}.` });
  }
  if (surface) {
    const cells = surface.tickers.flatMap((t) => t.h_norm.map((h, i) => ({ value: h, quality: t.quality[i] })));
    const valued = cells.filter((c) => c.value !== null);
    const modelled = valued.filter((c) => c.quality === "theo").length;
    if (valued.length > 0 && modelled > 0) {
      out.push({ id: "theo", text: `Some option values are modelled. ${percent((modelled / valued.length) * 100)} of the grid’s values (${formatCount(modelled)} of ${formatCount(valued.length)}) are Cboe’s theoretical values, not quotes${cells.length > valued.length ? `, and ${formatCount(cells.length - valued.length)} cells have no value at all` : ""}.` });
    }
  }
  const companies = health?.events.companies;
  const universe = surface?.tickers.length;
  if (universe || companies) {
    out.push({
      id: "members",
      text: `Only today’s index. The ${universe ? `${formatCount(universe)} companies` : "companies"} studied are the ${NASDAQ}’s members in 2026, so stocks that left it earlier are not in the history${companies ? `; ${formatCount(companies)} of them have past reports on file` : ""}.`,
    });
  }
  if (live?.provisional) out.push({ id: "provisional", text: "Scores are provisional. The site shows display scores; the official scorer is separate and not final." });
  return out;
}
