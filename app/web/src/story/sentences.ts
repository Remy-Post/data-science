import type { PayloadOf } from "../api";
import { baselineRows, beatsBaseline } from "../charts/baseline";
import { eventRows, type EventsPayload } from "../charts/events";
import { isScored, leaders } from "../charts/findings";
import { gapSeriesList, type GapSeries, type PricePath } from "../charts/gap";
import { toPoints } from "../charts/geometry";
import { timeParts, yearsText } from "../charts/splitParts";
import { MODEL_KEYS, RANKING_MINIMUM, type LivePayload, type MetaPayload, type ModelKey, type ValidationPayload } from "../charts/types";
import { NBSP, asOfPrefix, formatCount, formatDay, formatFixed } from "../lib/format";

// What the story page says, in sentences computed from the payloads (docs/v1/PAGES.md, `/`). Pure functions, so every branch is
// tested (sentences.test.ts): nothing scored, no model prediction, an old copy, a payload that is missing. A sentence that cannot
// be computed is null and the page leaves it out; nothing here is a number typed by hand.

type Health = PayloadOf<"health">;
type Surface = PayloadOf<"surface">;

/** A day as "Wed, Nov 4" with every space bound, so a date never breaks across lines. */
export const day = (d: string | null | undefined): string => formatDay(d).replaceAll(" ", NBSP);
/** A fraction of price as percentage points with two decimals, the way a headline score is written: 0.0344 is "3.44". */
const twoDecimals = (fraction: number): string => formatFixed(toPoints(fraction), 2);
const percent = (value: number, decimals = 1): string => `${formatFixed(value, decimals)}%`;
const count = (n: number, one: string, many = `${one}s`): string => `${formatCount(n)}${NBSP}${n === 1 ? one : many}`;

// ---- 1. The opening: the verdict so far

/** How the verdict names each source. */
const SOURCE_NAME: Record<ModelKey, string> = { B0: "each stock’s own history (B0)", v0: "the model (v0)", implied: "the options market" };

/** "A and B", "A, B and C". */
function list(names: readonly string[]): string {
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

/**
 * The scoreboard's finding as the verdict so far (the lede under the page's title): who is closest on the reports all three
 * sources predicted, by how much, and whether that is enough to say. Under {@link RANKING_MINIMUM} such reports it says "Too
 * early to call" before anything else. With nothing scored, it says there is no verdict.
 */
export function verdict(live: Pick<LivePayload, "reports" | "scoreboard">): string {
  const locked = live.reports.length;
  const scored = live.reports.filter(isScored).length;
  const { common } = live.scoreboard;
  if (locked === 0) return "No verdict yet: no prediction is locked. Scores begin once the first reports are in.";
  if (scored === 0) return "No verdict yet: no report has been scored. Each prediction is locked before its report, and scores begin once the first reports are in.";
  const best = leaders(common.mae) as ModelKey[];
  if (common.n === 0 || best.length === 0) {
    return `No verdict yet: ${count(scored, "report is", "reports are")} scored, but ${scored === 1 ? "it was" : "none was"} predicted by all three sources, so there is nothing to compare.`;
  }
  const early = common.n < RANKING_MINIMUM;
  const lead = list(best.map((k) => SOURCE_NAME[k]));
  const top = common.mae[best[0] ?? "B0"] ?? 0;
  const others = MODEL_KEYS.filter((k) => !best.includes(k) && typeof common.mae[k] === "number");
  const against = others.length === 0 ? "" : `, against ${list(others.map((k) => `${twoDecimals(common.mae[k] ?? 0)} for ${SOURCE_NAME[k]}`))}`;
  const when = `${early ? "Too early to call: after" : "After"} ${count(common.n, "report")} that all three predicted`;
  return `${when}, ${lead} ${best.length > 1 ? "are level and closest" : "is closest"}, missing by ${twoDecimals(top)}${NBSP}points on average${against}.`;
}

/**
 * The verdict, dated when the figures are not live: an offline copy, or live data kept after the API stopped answering, starts with
 * "As of Sat, Nov 14: " (the day the copy was built), so a verdict that may be days old never reads as today's.
 */
export function ledeFor(source: "live" | "offline" | "last-live", generatedAt: string | null, live: Pick<LivePayload, "reports" | "scoreboard">): string {
  return asOfPrefix(source, generatedAt) + verdict(live);
}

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

/**
 * Why earnings day is different, in one measured sentence: the share of past reports that moved a stock by more than twice its
 * typical day (the project's "big move"). Without the validation tables it falls back to the one company shown, and without that it
 * says nothing.
 */
export function questionLede(validation: Pick<ValidationPayload, "class_balance"> | null, company: { name: string; series: readonly GapSeries[] } | null): string | null {
  const share = validation ? bigMoveShare(validation) : null;
  if (share) return `In the ${formatCount(share.n)} reports that train and check the models, ${percent(share.rate * 100)} moved the stock by more than twice its typical day.`;
  if (!company) return null;
  const { k, of } = bigMoveCount(company.series);
  if (of === 0) return null;
  return `In ${k} of ${company.name}’s last ${of} reports, the stock moved by more than twice its typical day.`;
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
 * Where the reports come from: the SEC's earnings filings as the tables were last built, how many distinct reports they gave and how
 * many of those had no clean price move. The last clause is said only when the two payloads agree (reports measured plus left out
 * equals the reports on file): otherwise they were built at different times and the sums would not add up.
 */
export function filingsSentence(health: Pick<Health, "events"> | null, events: Pick<EventsPayload, "n" | "unmeasured"> | null): string | null {
  const e = health?.events;
  if (!e || typeof e.filings !== "number" || typeof e.events !== "number") return null;
  const left = events && events.n + events.unmeasured === e.events && events.unmeasured > 0 ? `, and ${formatCount(events.unmeasured)}${NBSP}of them had no clean price move and ${events.unmeasured === 1 ? "is" : "are"} left out` : "";
  return `Each report’s date and time comes from the company’s own earnings filing with the SEC. As the tables were last built, ${count(e.filings, "filing")} gave ${count(e.events, "distinct report")}${left}.`;
}

/** The cross-check: how often Alpha Vantage's calendar and the SEC filing name the same trading day. Null without the rate. */
export function crossCheckSentence(health: Pick<Health, "events"> | null): string | null {
  const rate = health?.events.timing_agree_rate;
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return null;
  return `Alpha Vantage’s earnings calendar is the cross-check: where it also gave a time, it named the same trading day for the price reaction as the filing did for ${percent(rate * 100)} of reports.`;
}

/** The main sources the story shows, in this order, with the words a reader uses for each (the data page lists them all). */
export const MAIN_SOURCES: readonly { dataset: string; label: string }[] = [
  { dataset: "sec_item202_filings", label: "Earnings filings" },
  { dataset: "prices_tiingo", label: "Daily prices" },
  { dataset: "av_earnings", label: "Earnings histories" },
  { dataset: "sec_xbrl_facts", label: "Company financials" },
  { dataset: "market_vix", label: "Market volatility" },
];

export type SourceRow = { dataset: string; label: string; source: string; rows: number | null };

/** The provenance rows of the main sources, in the story's order; a dataset the payload does not list is left out, never made up. */
export function mainSources(provenance: Health["provenance"] | null | undefined): SourceRow[] {
  return MAIN_SOURCES.flatMap((m) => {
    const row = (provenance ?? []).find((p) => p.dataset === m.dataset);
    return row ? [{ dataset: m.dataset, label: m.label, source: row.source ?? "", rows: row.rows }] : [];
  });
}

// ---- 4. The market's guess

/**
 * The market's guess against what happened: the average implied move and the average realized move over the scored reports that
 * have an options estimate (the same reports for both, so the two averages compare).
 */
export function marketLede(live: Pick<LivePayload, "reports">): string {
  const scored = live.reports.filter(isScored);
  const both = scored.filter((r) => r.implied !== null);
  if (scored.length === 0) return "Options prices are collected before each report. No report has been scored yet, so there is nothing to compare.";
  if (both.length === 0) return `${count(scored.length, "report is", "reports are")} scored, but ${scored.length === 1 ? "it has no" : "none has an"} options estimate to compare.`;
  const implied = both.reduce((a, r) => a + (r.implied ?? 0), 0) / both.length;
  const realized = both.reduce((a, r) => a + (r.realized ?? 0), 0) / both.length;
  const on = both.length === 1 ? "On the one scored report with an options estimate" : `Across the ${count(both.length, "scored report")} with an options estimate`;
  return `${on}, options priced ${both.length === 1 ? "" : "an average move of "}${percent(toPoints(implied))} and the ${both.length === 1 ? "stock" : "stocks"} moved ${both.length === 1 ? "" : "an average of "}${percent(toPoints(realized))}.`;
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
  const start = day(meta.live_window.start);
  const name = (key: string, label: string): string => PREDICTOR_NAME[key] ?? label.toLowerCase();
  if (new Set(frozen.map((m) => m.frozen_on)).size === 1) {
    const on = frozen[0]?.frozen_on ?? "";
    const subject = frozen.length > 1 ? "Both predictors were" : `${capitalize(name(frozen[0]?.key ?? "", frozen[0]?.label ?? "The predictor"))} was`;
    const then = on === meta.live_window.start ? ", the day the live test began" : `; the live test began on ${start}`;
    return `${subject} frozen on ${day(on)}${then}.`;
  }
  const clauses = frozen.map((m) => `${name(m.key, m.label)} was frozen on ${day(m.frozen_on)}`);
  return `${capitalize(list(clauses))}; the live test began on ${start}.`;
}

/** The sentence that says the test years stay sealed, with their years from the events. */
export function sealedSentence(events: EventsPayload): string {
  const test = timeParts(eventRows(events)).find((p) => p.split === "test");
  if (!test) return "No reports are held back for a final test.";
  return `The ${yearsText(test)} reports stay sealed: no comparison on this site uses them, and they are scored once, after the final model is frozen.`;
}

// ---- 6. What held up

/** The result for H1 and H2 in words, from the validation tables: whether a model beat the baseline, and whether technology names move more. */
export function heldUpLede(validation: ValidationPayload | null): string | null {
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
  const h2 = validation.tests.find((t) => t.family === "H2" && t.comparison.startsWith("abs_move") && t.mean_diff !== null && t.p_holm !== null);
  const second = !h2 ? null : (h2.p_holm ?? 1) >= 0.05 ? "technology stocks do not clearly move more or less than the rest" : (h2.mean_diff ?? 0) > 0 ? "technology stocks do move more than the rest" : "technology stocks move less than the rest";
  if (first && second) return `On the validation years, ${first}, and ${second}.`;
  if (first) return `On the validation years, ${first}.`;
  if (second) return `${capitalize(second)}.`;
  return null;
}

/** How many models are compared against the baseline at once (the seven that make the adjusted p-value necessary). */
export function modelsCompared(validation: ValidationPayload | null): number {
  return validation ? baselineRows(validation).length : 0;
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
  if (w && w.today < w.start) return `The live test starts on ${day(w.start)}; no prediction is locked yet.`;
  if (w && w.today > w.end) return `The live test is over: ${count(scored, "report")} scored.`;
  const days = w ? `${w.sessions_done}${NBSP}of${NBSP}${w.sessions} trading${NBSP}days` : null;
  if (locked === 0) return `No prediction is locked yet${days ? `; the test is ${days} in` : ""}.`;
  return `${count(locked, "prediction is", "predictions are")} locked and ${scored}${NBSP}of them ${scored === 1 ? "is" : "are"} scored${days ? `, ${days} into the test` : ""}.`;
}

/** The earliest lock time among the reports, for the one seal the chapter shows; null when there is none. */
export function firstLock(live: Pick<LivePayload, "reports">): { ticker: string; lockedAt: string } | null {
  const sorted = [...live.reports].filter((r) => r.locked_at_utc).sort((a, b) => a.locked_at_utc.localeCompare(b.locked_at_utc));
  const first = sorted[0];
  return first ? { ticker: first.ticker, lockedAt: first.locked_at_utc } : null;
}

// ---- 8. Limits

export type Limit = { id: string; text: string };

/**
 * The limits the payloads can size, each as one sentence: how few reports are scored, how many days an official filing does not
 * confirm, how many reports the like-for-like comparison leaves out, how much of the options grid is modelled, whose companies are
 * studied, and that the scores are provisional. A limit whose size is zero, or whose payload is missing, is left out.
 */
export function limits(input: { live: LivePayload | null; meta: MetaPayload | null; health: Health | null; surface: Surface | null }): Limit[] {
  const { live, meta, health, surface } = input;
  const out: Limit[] = [];
  if (live) {
    const scored = live.reports.filter(isScored);
    const end = meta?.live_window.end;
    out.push({
      id: "sample",
      text: `Few reports. ${scored.length === 0 ? "None is" : `${formatCount(scored.length)} ${scored.length === 1 ? "is" : "are"}`} scored so far${end ? ` and the live test ends on ${day(end)}` : ""}, so the comparison with the options market rests on a small sample.`,
    });
    const unconfirmed = scored.filter((r) => !r.confirmed).length;
    if (unconfirmed > 0) {
      const who = scored.length === 1 ? "The one scored report has" : `${formatCount(unconfirmed)} of the ${formatCount(scored.length)} scored reports ${unconfirmed === 1 ? "has" : "have"}`;
      out.push({ id: "filings", text: `Some days are not confirmed. ${who} no official filing to check the report day against, so the earnings calendar’s day is used.` });
    }
    const { common } = live.scoreboard;
    if (common.excluded.length > 0) out.push({ id: "likeforlike", text: `Not every report can be compared. ${formatCount(common.excluded.length)} of the ${formatCount(common.n_scored)} scored reports lack a prediction from one of the three sources, so the scoreboard compares the other ${formatCount(common.n)}.` });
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
