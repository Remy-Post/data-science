// What the company page says about itself, computed from its payload (docs/v1/PAGES.md, `/company/:ticker`): the lede, the
// notes on the company's place in the live test, the rows of its past reports, and its neighbours by ticker. Pure
// functions, so every branch is tested.

import type { PayloadOf } from "../api";
import { sessionText } from "../charts/parts";
import { signedPercent } from "../charts/text";
import { formatCount, formatDayIn, formatDayYear, formatFixed, MISSING, NBSP } from "./format";
import { daysLater, resultsMoment, type DayPart } from "../charts/ledger";
import { releasePassed } from "./liveStatus";

type Company = PayloadOf<"companies/AAPL">;
export type PastEvent = Company["events"][number];
export type LockedReport = Company["live"][number];
export type UpcomingReport = Company["upcoming"][number];
export type CompanyRow = PayloadOf<"companies">["companies"][number];

/** The past reports shown before "All {n} reports". */
export const OPEN_ROWS = 12;

/** A name's possessive: "Apple’s", "Cisco Systems’". */
export const possessive = (name: string): string => (name.endsWith("s") ? `${name}’` : `${name}’s`);

/** Newest report first (the API sends them so; the order is made sure of here, because the lede takes "the last eight"). */
export function newestFirst(events: readonly PastEvent[]): PastEvent[] {
  return [...events].sort((a, b) => b.report_date.localeCompare(a.report_date) || b.reaction_day.localeCompare(a.reaction_day));
}

/** A day with its year: "Thu, Feb 12, 2021". (The formatters bind the weekday, the date and the year with non-breaking spaces.) */
const dayYear = (day: string): string => formatDayYear(day);

/**
 * The lede under the company's name, from its past reports (docs/v1/PAGES.md). It does not repeat the gap paths' title, which keeps
 * the median: it says how many reports are on file and the largest move, with its day and year (the day the move happened).
 *
 * - "Cisco Systems has 88 earnings reports on file since 2004. The largest moved the stock −12.3% on Thu, Feb 12, 2021."
 * - One: "Arm Holdings has one earnings report on file: Thu, Nov 5, 2026, a move of +13.1%."
 * - None: "Arm Holdings has no past reports in the event data." (a foreign filer, when the live report's note says so: "...: it files as a foreign company, without the US earnings filing the history is built from.")
 *
 * The count is bound to its noun ("88 earnings", never "88" alone at a line end); "reports" may wrap, so a long name and the count do
 * not leave a short first line on a phone.
 * `name` is the name as the subject of a sentence (no legal form). A tie for largest goes to the newest report.
 */
export function companyLede(name: string, events: readonly PastEvent[], live: readonly Pick<LockedReport, "basis_note">[] = []): string {
  const all = newestFirst(events);
  const n = all.length;
  const largest = all.reduce<PastEvent | null>((best, e) => (best === null || e.abs_move > best.abs_move ? e : best), null);
  if (n === 0 || largest === null) {
    // When the payload says why (a foreign filer: no US earnings filing for the history to be built from), the lede says it too.
    const foreign = live.some((r) => /foreign private issuer/i.test(r.basis_note ?? ""));
    return foreign ? `${name} has no past reports in the event data: it files as a foreign company, without the US earnings filing the history is built from.` : `${name} has no past reports in the event data.`;
  }
  if (n === 1) return `${name} has one earnings report on file: ${dayYear(largest.reaction_day)}, a move of ${signedPercent(largest.move * 100)}.`;
  const since = (all[n - 1]?.report_date ?? "").slice(0, 4);
  return `${name} has ${formatCount(n)}${NBSP}earnings reports on file since ${since}. The largest moved the stock ${signedPercent(largest.move * 100)} on ${dayYear(largest.reaction_day)}.`;
}

/** A report whose outcome is known: the same test the ledger and the live page use. */
const isScored = (r: Pick<LockedReport, "status" | "realized">): boolean => r.status === "scored" && r.realized !== null;

/** A day under the house rule: its year when it is not this year. */
const dayIn = (day: string, year: number): string => formatDayIn(day, year);

/** "Wed, Nov 18, after close": the day kept whole, then the part of the day. */
const when = (day: string, session: string, year: number): string => `${dayIn(day, year)}, ${sessionText(session)}`;

const capital = (text: string): string => text.replace(/^./, (c) => c.toUpperCase());
/** A size of move in percent, one decimal, from a fraction. */
const pct = (fraction: number): string => `${formatFixed(fraction * 100, 1)}%`;

/** The three sources, in the order the live test names them: how a sentence refers to each, the same words as the ledger's key. */
const SOURCES = [
  { key: "B0", short: "its own history (B0)", plain: "its own history", plural: false },
  { key: "v0", short: "the model (v0)", plain: "the model", plural: false },
  { key: "implied", short: "options", plain: "options", plural: true },
] as const;

const predicted = (r: LockedReport, key: (typeof SOURCES)[number]["key"]): number | null => (key === "implied" ? r.implied : (r.predictions[key] ?? null));

/** A locked report as the page uses it: a row that came without its `predictions` is read as one with none (it is shown without them, never a crash). */
const normalized = (r: LockedReport): LockedReport => ({ ...r, predictions: Object.assign({}, r.predictions) });

/**
 * "rose" or "fell" from the sign of the move in the report's price path (the close on the reaction day against the last close before the
 * report, which the path indexes to 100); "moved" when the path does not have it, because the size alone carries no sign.
 */
function moveVerb(r: LockedReport): "rose" | "fell" | "moved" {
  const close = (r.price_path ?? []).find((p) => p.day === 0)?.close ?? null;
  if (close === null || Math.round((close - 100) * 10) === 0) return "moved";
  return close > 100 ? "rose" : "fell";
}

/**
 * What a scored report was, in one sentence: how far the stock moved, what each source said, and who was closest.
 * "Cisco Systems rose 6.2% on Fri, Nov 13. Its own history (B0) said 6.2%, the model (v0) 7.2% and options 8.9%; its own history was closest."
 * A tie is "its own history and the model were equally close" ("all three were equally close"). A source with no prediction is left out
 * of the sentence and named after it ("The model made no prediction."; for options, "There was no options estimate."). One source
 * alone cannot be closest, so no one is named. (The day the filing did not confirm, or that came later than scheduled, is said by {@link shiftNote}, once.)
 */
export function scoredSentence(name: string, r: LockedReport, year: number): string {
  const realized = r.realized ?? 0;
  const present = SOURCES.flatMap((s) => {
    const value = predicted(r, s.key);
    return value === null ? [] : [{ ...s, value }];
  });
  const missing = SOURCES.filter((s) => predicted(r, s.key) === null);
  const day = dayIn(r.reaction_day, year);
  const verb = moveVerb(r);
  const moved = `${name} ${verb} ${pct(realized)} on ${day}.`;
  const said = present.map((s, i) => (i === 0 ? `${capital(s.short)} said ${pct(s.value)}` : `${s.short} ${pct(s.value)}`));
  const list = said.length <= 1 ? said.join("") : `${said.slice(0, -1).join(", ")} and ${said[said.length - 1]}`;
  // Closest: the smallest distance from the outcome, to a thousandth of a point so that equal numbers tie.
  const away = present.map((s) => ({ s, d: Math.round(Math.abs(s.value - realized) * 1e5) }));
  const best = Math.min(...away.map((a) => a.d));
  const nearest = away.filter((a) => a.d === best).map((a) => a.s);
  const closest =
    present.length < 2
      ? ""
      : nearest.length === 1
        ? `; ${nearest[0]?.plain} ${nearest[0]?.plural ? "were" : "was"} closest`
        : nearest.length === present.length && present.length === 3
          ? "; all three were equally close"
          : `; ${nearest.map((s) => s.plain).join(" and ")} were equally close`;
  const said_ = present.length === 0 ? " No source made a prediction." : ` ${list}${closest}.`;
  const left = missing.filter(() => present.length > 0).map((s) => (s.key === "implied" ? " There was no options estimate." : ` ${capital(s.plain)} made no prediction.`));
  return `${moved}${said_}${left.join("")}`;
}

export type LiveTestView = {
  /** The locked reports, for the ledger strip. Empty when the company only reports later in the window. */
  reports: LockedReport[];
  /** What the section says in words: where the company stands in the test. One paragraph. */
  lead: string;
  /** At least one locked report is scored: the block's note says scoring is provisional. */
  scored: boolean;
  /** The seal line of the newest locked report: when it was locked and what it was locked before. Null without a locked report. */
  lock: { lockedAt: string; text: string } | null;
};

/** "before its report on Wed, Nov 11, after close": what the lock came before. */
const lockLine = (r: LockedReport, year: number): { lockedAt: string; text: string } => ({ lockedAt: r.locked_at_utc, text: `before its report on ${when(r.report_date, r.session, year)}.` });

/** The part of the day in the words a sentence uses. */
const PART_WORDS: Record<DayPart, string> = { "before open": "before the open", "after close": "after the close", "during trading hours": "during trading hours" };

/**
 * One plain sentence on why the day the move is measured on is not the day the report was due, for the newest locked report, or null when it
 * needs none: "It was due Wed, Nov 11; the results came a day later, after the close on Thu, Nov 12." (the same day but another part of it:
 * "It was due Wed, Nov 11; the results came before the open the same day."), or, for a scored report no filing confirms: "No official filing was
 * found, so the day is the earnings calendar’s." `sessions` is the live window's, for counting trading days.
 */
export function shiftNote(r: LockedReport, sessions: readonly string[], year: number): string | null {
  const came = resultsMoment(r.filing_accepted_utc);
  if (came && r.reaction_day_filed !== null && r.reaction_day_filed !== r.reaction_day_expected) {
    const shift = daysLater(r.report_date, came.day, sessions);
    const due = dayIn(r.report_date, year);
    return shift ? `It was due ${due}; the results came ${shift}, ${PART_WORDS[came.part]} on ${dayIn(came.day, year)}.` : `It was due ${due}; the results came ${PART_WORDS[came.part]} the same day.`;
  }
  return isScored(r) && !r.confirmed ? "No official filing was found, so the day is the earnings calendar’s." : null;
}

/**
 * The company's place in the live test, or null when it has none (no locked report, and no report later in the window): the page
 * then has no such section.
 *
 * `name` is the plain company name; `year` the current year (a day in another year carries its own); `now` is the wall clock and `live`
 * says the data is live: whether a report has come out is decided by the API's `expected_release_passed` for live data, and by the clock
 * for a copy (an older copy cannot know), the way the live page decides it (`releasePassed`). The sentence is for the newest locked report
 * (the strip shows them all):
 * - scored: {@link scoredSentence};
 * - locked, not scored: "A prediction is locked for Cisco Systems’ report on Wed, Nov 18, after close." and, once its release has passed,
 *   "It is out but not scored yet: the move is measured on Thu, Nov 19." (or "Thu, Nov 19 has closed but its price is not in the data yet.");
 * then, for the others: an older locked report that is out and not scored, a report later in the window ("Reports Wed, Nov 18, after close. Not
 * locked yet."), and one whose release has passed with nothing locked ("Was due ... No prediction was locked first, so it is not in the test.").
 */
export function liveTestView(company: Pick<Company, "live" | "upcoming">, name: string, now: Date, live: boolean, year: number): LiveTestView | null {
  const reports = company.live.map(normalized).sort((a, b) => b.reaction_day.localeCompare(a.reaction_day));
  const upcoming = [...company.upcoming].sort((a, b) => a.report_date.localeCompare(b.report_date));
  const lockedDays = new Set(reports.map((r) => r.report_date));
  const sentences: string[] = [];

  const outNote = (r: LockedReport): string | null => {
    const match = upcoming.find((u) => u.report_date === r.report_date);
    if (!releasePassed(match ?? r, now, live)) return null;
    const day = dayIn(r.reaction_day, year);
    return r.status === "bar missing" ? `${day} has closed but its price is not in the data yet.` : `the move is measured on ${day}.`;
  };
  // "Reported" is said only when a filing confirms the results are out; from the calendar alone a report was due.
  const reportedWord = (r: LockedReport): string => (r.reaction_day_filed === null ? "Was due" : "Reported");

  reports.forEach((r, i) => {
    if (i === 0 && isScored(r)) sentences.push(scoredSentence(name, r, year));
    else if (i === 0) {
      const out = outNote(r);
      sentences.push(`A prediction is locked for ${possessive(name)} report.${out ? ` ${r.reaction_day_filed === null ? "It was due and is not scored yet" : "It is out but not scored yet"}: ${out}` : ""}`);
    } else if (!isScored(r)) {
      const out = outNote(r);
      if (out) sentences.push(`${reportedWord(r)} ${when(r.report_date, r.session, year)}. Not scored yet: ${out}`);
    }
  });
  for (const u of upcoming.filter((x) => !lockedDays.has(x.report_date))) {
    // A report the API says is locked whose row is not among the locked ones (its lock time is not on file): said as it is.
    if (u.registered) sentences.push(`Reports ${when(u.report_date, u.session, year)}. A prediction is locked.`);
    else if (releasePassed(u, now, live)) sentences.push(`Was due ${when(u.report_date, u.session, year)}. No prediction was locked first, so it is not in the test.`);
    else sentences.push(`Reports ${when(u.report_date, u.session, year)}. Not locked yet.`);
  }
  return sentences.length === 0 ? null : { reports, lead: sentences.join(" "), scored: reports.some(isScored), lock: reports[0] ? lockLine(reports[0], year) : null };
}

/** One row of the past-reports table. */
export type PastRow = {
  event: PastEvent;
  /** The year of the day the move happened: the table's group label. */
  year: string;
  /** The part of the day the report came out in when it is not the company's usual one ("before open"), else null: the row's only sub-line. */
  unusual: PastEvent["session"] | null;
  /** The move as a signed percent ("−6.2%"), and the typical day before the report as percent; `MISSING` where it is not known. */
  move: string;
  typical: string;
  /** How many typical days the move was ("3.4×"), or `MISSING` without a typical day. */
  times: string;
};

/** The rows of the table, newest first, each in the year of its day (the move's day). */
export function pastRows(events: readonly PastEvent[]): PastRow[] {
  const usual = usualSession(events);
  return newestFirst(events).map((event) => {
    // A typical day of zero is no typical day: dividing by it would say infinity.
    const known = event.sigma20 !== null && event.sigma20 > 0;
    return {
      event,
      year: event.reaction_day.slice(0, 4),
      unusual: event.session === usual ? null : event.session,
      move: signedPercent(event.move * 100),
      typical: known ? `${formatFixed((event.sigma20 ?? 0) * 100, 1)}%` : MISSING,
      times: known ? `${formatFixed(event.abs_move / (event.sigma20 ?? 1), 1)}×` : MISSING,
    };
  });
}

const SESSION_WORDS: Record<PastEvent["session"], string> = { pre_market: "before the open", intraday: "during trading hours", after_close: "after the close" };

/** The part of the day most of the company's reports came out in (a tie goes to the newer): said once above the table, so only a report that differs is marked. */
export function usualSession(events: readonly PastEvent[]): PastEvent["session"] {
  const count = new Map<PastEvent["session"], number>();
  for (const e of newestFirst(events)) count.set(e.session, (count.get(e.session) ?? 0) + 1);
  let best: PastEvent["session"] = "after_close";
  let most = 0;
  for (const [session, n] of count) if (n > most) [best, most] = [session, n];
  return best;
}

/** What the past-reports section says above its table: how many reports and over what years. */
export function pastReportsLead(events: readonly PastEvent[]): string {
  const days = events.map((e) => e.reaction_day).sort();
  const [first, last] = [days[0], days[days.length - 1]];
  if (first === undefined || last === undefined) return "";
  const n = events.length;
  if (n === 1) return `One report on file, ${dayYear(first)}, ${SESSION_WORDS[usualSession(events)]}.`;
  return `${formatCount(n)}${NBSP}reports on file, ${dayYear(first)} to ${dayYear(last)}; ${SESSION_WORDS[usualSession(events)]} unless marked.`;
}

/**
 * The days of the company's live-test reports that are later than the newest report in the table, oldest first: the table stops at the last rebuild
 * of the history, so a report scored in the live test is not in it yet.
 */
export function laterThanTable(events: readonly PastEvent[], live: readonly Pick<LockedReport, "reaction_day">[]): string[] {
  const newest = events.reduce((best, e) => (e.reaction_day > best ? e.reaction_day : best), "");
  return [...new Set(live.map((r) => r.reaction_day).filter((d) => d > newest))].sort();
}

/** What the table's note says of those: "Its Fri, Nov 13 report is in the live test above and joins this table when the history is next rebuilt." Empty when there are none. */
export function joinNote(days: readonly string[], year: number): string {
  if (days.length === 0) return "";
  const list = days.map((d) => dayIn(d, year));
  const named = list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
  return days.length === 1
    ? `Its ${named} report is in the live test above and joins this table when the history is next rebuilt.`
    : `Its ${named} reports are in the live test above and join this table when the history is next rebuilt.`;
}

/** The companies before and after `ticker` in ticker order; null at either end of the list, or when the ticker is not in it. */
export function neighbours(companies: readonly Pick<CompanyRow, "ticker" | "company">[], ticker: string): { previous: Pick<CompanyRow, "ticker" | "company"> | null; next: Pick<CompanyRow, "ticker" | "company"> | null } | null {
  const list = [...companies].sort((a, b) => (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0));
  const at = list.findIndex((c) => c.ticker === ticker);
  if (at === -1) return null;
  return { previous: list[at - 1] ?? null, next: list[at + 1] ?? null };
}
