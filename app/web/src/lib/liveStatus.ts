// What the live page says about itself, computed from the payloads (docs/v1/PAGES.md, `/live`): the lede, and the reports
// still to come grouped by day. Pure functions, so every branch is tested.

import type { LivePayload, MetaPayload } from "../charts/types";
import { formatDay, NBSP } from "./format";

type Report = LivePayload["reports"][number];
type Upcoming = LivePayload["upcoming"][number];

const count = (n: number, one: string, many: string): string => `${n}${NBSP}${n === 1 ? one : many}`;

/** A report with an outcome: the same test the ledger uses, so the lede and the ledger's counts agree. */
const isScored = (r: Report): boolean => r.status === "scored" && r.realized !== null;

/**
 * The one sentence under the page title: where the pre-registered test stands.
 *
 * - Before the window: "Starts Wed, Nov 4."
 * - In it: "19 predictions locked, 19 scored, 9 of 27 trading days done." The days are the sessions before today
 *   (`live_window.sessions_done`): today's own session is not counted until it has happened, so the sentence never says
 *   "day 9" on the tenth.
 * - After it: "Finished: 19 reports scored."
 *
 * Without `meta` (it failed to load) the window is unknown and the sentence gives the counts alone. The counts come from
 * the reports themselves, as the ledger's do, not from `meta.progress`.
 */
export function liveLede(live: Pick<LivePayload, "reports">, meta: Pick<MetaPayload, "live_window"> | null): string {
  const locked = live.reports.length;
  const scored = live.reports.filter(isScored).length;
  const window = meta?.live_window ?? null;

  if (window && window.today < window.start) return `Starts ${formatDay(window.start)}.`;
  if (window && window.today > window.end) return `Finished: ${count(scored, "report", "reports")} scored.`;

  const counts =
    locked === 0
      ? "No predictions locked yet"
      : `${count(locked, "prediction", "predictions")} locked, ${scored === 0 ? "none" : scored} scored`;
  if (!window) return `${counts}.`;
  return `${counts}, ${window.sessions_done}${NBSP}of${NBSP}${window.sessions} trading${NBSP}days${NBSP}done.`;
}

export type UpcomingRow = {
  ticker: string;
  company: string | null;
  session: Upcoming["session"];
  /** When the prediction was locked, or null when it is not locked yet (or the lock time is not on file). */
  lockedAt: string | null;
  /** The API says a prediction is locked, whether or not its lock time could be found. */
  locked: boolean;
};

export type UpcomingDay = { day: string; rows: UpcomingRow[] };

const SESSION_ORDER: Record<string, number> = { pre_market: 0, intraday: 1, after_close: 2 };

/**
 * The reports still to come, grouped by report day (a day label row each), in day order; inside a day before open, then
 * during the day, then after close, then by ticker. A locked report carries its lock time, found in `reports` by ticker
 * and report day.
 */
export function upcomingByDay(upcoming: readonly Upcoming[] | null | undefined, reports: readonly Pick<Report, "ticker" | "report_date" | "locked_at_utc">[]): UpcomingDay[] {
  const lockTimes = new Map(reports.map((r) => [`${r.ticker}|${r.report_date}`, r.locked_at_utc]));
  const days = new Map<string, UpcomingRow[]>();
  for (const u of [...(upcoming ?? [])].sort(
    (a, b) => a.report_date.localeCompare(b.report_date) || (SESSION_ORDER[a.session] ?? 9) - (SESSION_ORDER[b.session] ?? 9) || a.ticker.localeCompare(b.ticker),
  )) {
    const rows = days.get(u.report_date) ?? [];
    rows.push({ ticker: u.ticker, company: u.company, session: u.session, lockedAt: u.registered ? (lockTimes.get(`${u.ticker}|${u.report_date}`) ?? null) : null, locked: u.registered });
    days.set(u.report_date, rows);
  }
  return [...days].map(([day, rows]) => ({ day, rows }));
}

/** The days shown open and the rest behind one disclosure: `open` is the first `openDays` days, `later` the rest and `laterReports` how many reports they hold. */
export function splitUpcoming(days: readonly UpcomingDay[], openDays = 3): { open: UpcomingDay[]; later: UpcomingDay[]; laterReports: number } {
  const later = days.slice(openDays);
  return { open: days.slice(0, openDays), later, laterReports: later.reduce((n, d) => n + d.rows.length, 0) };
}
