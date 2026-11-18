// What the company page says about itself, computed from its payload (docs/v1/PAGES.md, `/company/:ticker`): the lede, the
// notes on the company's place in the live test, the rows of its past reports, and its neighbours by ticker. Pure
// functions, so every branch is tested.

import type { PayloadOf } from "../api";
import { median, sorted } from "../charts/stats";
import { sessionText } from "../charts/parts";
import { countWord, signedPercent } from "../charts/text";
import { formatDay, formatDayYear, formatFixed, MISSING, NBSP, nbDay } from "./format";
import { releasePassed } from "./liveStatus";

type Company = PayloadOf<"companies/AAPL">;
export type PastEvent = Company["events"][number];
export type LockedReport = Company["live"][number];
export type UpcomingReport = Company["upcoming"][number];
export type CompanyRow = PayloadOf<"companies">["companies"][number];

/** How many of the latest reports the lede and the gap paths speak of. */
export const RECENT_REPORTS = 8;
/** The past reports shown before "All {n} reports". */
export const OPEN_ROWS = 12;

/** A name's possessive: "Apple’s", "Cisco Systems’". */
export const possessive = (name: string): string => (name.endsWith("s") ? `${name}’` : `${name}’s`);

/** A fraction as percent with one decimal, the sign dropped: 0.0624 is "6.2%". Sizes of move are always shown without a sign. */
const size = (fraction: number): string => `${formatFixed(fraction * 100, 1)}%`;

/** Newest report first (the API sends them so; the order is made sure of here, because the lede takes "the last eight"). */
export function newestFirst(events: readonly PastEvent[]): PastEvent[] {
  return [...events].sort((a, b) => b.report_date.localeCompare(a.report_date) || b.reaction_day.localeCompare(a.reaction_day));
}

/**
 * The lede under the company's name, from its past reports (docs/v1/PAGES.md).
 *
 * - Eight or more: "Cisco Systems’ last eight reports moved it 6.9% at the median, from 1.2% to 13.4%."
 * - Two to seven: the same with their count in place of "last eight": "Intel’s five past reports moved it ...".
 * - One: "Arm has one past report in the data. It moved the stock 6.2%."
 * - None: "Arm has no past reports in the data yet."
 *
 * The sizes are the events' absolute moves (a size has no sign). `name` is the name as the subject of a sentence (no legal form).
 */
export function companyLede(name: string, events: readonly PastEvent[]): string {
  const latest = newestFirst(events).slice(0, RECENT_REPORTS);
  const n = latest.length;
  if (n === 0) return `${name} has no past reports in the data yet.`;
  const moves = sorted(latest.map((e) => e.abs_move));
  if (n === 1) return `${name} has one past report in the data. It moved the stock ${size(moves[0] ?? 0)}.`;
  const mid = median(moves) ?? 0;
  const which = n === RECENT_REPORTS ? `last ${countWord(n)}` : `${countWord(n)} past`;
  return `${possessive(name)} ${which} reports moved it ${size(mid)} at the median, from ${size(moves[0] ?? 0)} to ${size(moves[n - 1] ?? 0)}.`;
}

/** A report whose outcome is known: the same test the ledger and the live page use. */
const isScored = (r: Pick<LockedReport, "status" | "realized">): boolean => r.status === "scored" && r.realized !== null;

/** "Wed, Nov 18, after close": the day kept whole, then the part of the day. */
const when = (day: string, session: string): string => `${nbDay(formatDay(day))}, ${sessionText(session)}`;

export type LiveTestView = {
  /** The locked reports, for the ledger strip. Empty when the company only reports later in the window. */
  reports: LockedReport[];
  /** What the section says in words: where the company stands in the test. One paragraph. */
  lead: string;
};

/**
 * The company's place in the live test, or null when it has none (no locked report, and no report later in the window): the page
 * then has no such section.
 *
 * `name` is the plain company name. `now` is the wall clock and `live` says the data is live: whether a report has come out is
 * decided by the API's `expected_release_passed` for live data, and by the clock for a copy (an older copy cannot know), the way the
 * live page decides it (`releasePassed`). Sentences, in the order reports are met:
 * - the locked ones: "One prediction is locked for Cisco Systems, made before its report." ("Two predictions are locked ..., each made before its report."), and "Scoring is provisional." when one is scored;
 * - a locked report whose release has passed and is not scored: "Reported Wed, Nov 18, after close. Not scored yet: the move is measured on Thu, Nov 19." (or "... Thu, Nov 19 has closed but its price is not in the data yet.");
 * - a report later in the window with no prediction: "Reports Wed, Nov 18, after close. Not locked yet.";
 * - the same once its release has passed: "Was due Wed, Nov 18, after close. No prediction was locked first, so it is not in the test."
 */
export function liveTestView(company: Pick<Company, "live" | "upcoming">, name: string, now: Date, live: boolean): LiveTestView | null {
  const reports = [...company.live].sort((a, b) => b.reaction_day.localeCompare(a.reaction_day));
  const upcoming = [...company.upcoming].sort((a, b) => a.report_date.localeCompare(b.report_date));
  const lockedDays = new Set(reports.map((r) => r.report_date));
  const sentences: string[] = [];

  if (reports.length > 0) {
    const n = reports.length;
    sentences.push(n === 1 ? `One prediction is locked for ${name}, made before its report.` : `${countWord(n).replace(/^./, (c) => c.toUpperCase())} predictions are locked for ${name}, each made before its report.`);
    if (reports.some(isScored)) sentences.push("Scoring is provisional.");
  }
  for (const r of reports.filter((x) => !isScored(x))) {
    const match = upcoming.find((u) => u.report_date === r.report_date);
    if (!releasePassed(match ?? r, now, live)) continue;
    const after = r.status === "bar missing" ? `${nbDay(formatDay(r.reaction_day))} has closed but its price is not in the data yet.` : `the move is measured on ${nbDay(formatDay(r.reaction_day))}.`;
    sentences.push(`Reported ${when(r.report_date, r.session)}. Not scored yet: ${after}`);
  }
  for (const u of upcoming.filter((x) => !lockedDays.has(x.report_date))) {
    // A report the API says is locked whose row is not among the locked ones (its lock time is not on file): said as it is.
    if (u.registered) sentences.push(`Reports ${when(u.report_date, u.session)}. A prediction is locked.`);
    else if (releasePassed(u, now, live)) sentences.push(`Was due ${when(u.report_date, u.session)}. No prediction was locked first, so it is not in the test.`);
    else sentences.push(`Reports ${when(u.report_date, u.session)}. Not locked yet.`);
  }
  return sentences.length === 0 ? null : { reports, lead: sentences.join(" ") };
}

/** One row of the past-reports table. */
export type PastRow = {
  event: PastEvent;
  /** The move as a signed percent ("−6.2%"), and the typical day before the report as percent; `MISSING` where it is not known. */
  move: string;
  typical: string;
  /** How many typical days the move was ("3.4×"), or `MISSING` without a typical day. */
  times: string;
};

export function pastRows(events: readonly PastEvent[]): PastRow[] {
  return newestFirst(events).map((event) => {
    // A typical day of zero is no typical day: dividing by it would say infinity.
    const known = event.sigma20 !== null && event.sigma20 > 0;
    return {
      event,
      move: signedPercent(event.move * 100),
      typical: known ? `${formatFixed((event.sigma20 ?? 0) * 100, 1)}%` : MISSING,
      times: known ? `${formatFixed(event.abs_move / (event.sigma20 ?? 1), 1)}×` : MISSING,
    };
  });
}

/** A day with its year, the year bound to the date so it never breaks off alone: "Thu, Nov 12, 2020". */
const dayYear = (day: string): string => nbDay(formatDayYear(day)).replace(/, (\d{4})$/, `,${NBSP}$1`);

/** What the past-reports section says above its table: how many reports and over what years. */
export function pastReportsLead(events: readonly PastEvent[]): string {
  const days = events.map((e) => e.report_date).sort();
  const [first, last] = [days[0], days[days.length - 1]];
  if (first === undefined || last === undefined) return "";
  const n = events.length;
  if (n === 1) return `One report, on ${dayYear(first)}.`;
  return `${n} reports, from ${dayYear(first)} to ${dayYear(last)}.`;
}

/** The companies before and after `ticker` in ticker order; null at either end of the list, or when the ticker is not in it. */
export function neighbours(companies: readonly Pick<CompanyRow, "ticker" | "company">[], ticker: string): { previous: Pick<CompanyRow, "ticker" | "company"> | null; next: Pick<CompanyRow, "ticker" | "company"> | null } | null {
  const list = [...companies].sort((a, b) => (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0));
  const at = list.findIndex((c) => c.ticker === ticker);
  if (at === -1) return null;
  return { previous: list[at - 1] ?? null, next: list[at + 1] ?? null };
}
