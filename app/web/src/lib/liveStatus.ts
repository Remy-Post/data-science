// What the live page says about itself, computed from the payloads (docs/v1/PAGES.md, `/live`): the lede, and the reports
// still to come grouped by day. Pure functions, so every branch is tested.

import type { LivePayload, MetaPayload } from "../charts/types";
import { leaders } from "../charts/findings";
import { MODELS, RANKING_MINIMUM, type ModelKey } from "../charts/types";
import { formatDay, MARKET_ZONE, NBSP, nbDay } from "./format";

type Report = LivePayload["reports"][number];
type Upcoming = LivePayload["upcoming"][number];

const count = (n: number, one: string, many: string): string => `${n}${NBSP}${n === 1 ? one : many}`;

/** A report with an outcome: the same test the ledger uses, so the lede and the ledger's counts agree. */
const isScored = (r: Report): boolean => r.status === "scored" && r.realized !== null;

/** "Nasdaq-100" with a non-breaking hyphen: a compound name never breaks. */
const NASDAQ = "Nasdaq\u2011100";
const WHAT = `Predictions of how far ${NASDAQ} stocks move on earnings day, each locked before its report.`;

/** Who is closest on the reports all three called, in words, as "is closest so far" needs it; null when nobody has a score. */
function closest(common: Pick<LivePayload["scoreboard"]["common"], "mae">): { names: string; level: boolean } | null {
  const keys = leaders(common.mae);
  if (keys.length === 0) return null;
  return { names: keys.map((k) => (k in MODELS ? MODELS[k as ModelKey].plain : k)).join(" and "), level: keys.length > 1 };
}

/**
 * The lede under the page title: what is tested, and where it stands (docs/v1/PAGES.md).
 *
 * - In the window: "Predictions of how far Nasdaq-100 stocks move on earnings day, each locked before its report. 19 of 19 are
 *   scored after 9 of 27 trading days; it is too early to rank the three sources." From 20 common reports the last clause is
 *   "{leader} is closest so far." The days are the sessions before today (`live_window.sessions_done`).
 * - Before the window: "...The test starts Wed, Nov 4." After it: "...The test is finished: 19 reports scored; {leader} was closest."
 *
 * Numbers stay with their nouns (non-breaking spaces). Without `meta` (it failed to load) the window is unknown and the
 * sentence leaves it out. Counts come from the reports themselves, as the ledger's do, not from `meta.progress`.
 */
export function liveLede(live: Pick<LivePayload, "reports" | "scoreboard">, meta: Pick<MetaPayload, "live_window"> | null): string {
  const locked = live.reports.length;
  const scored = live.reports.filter(isScored).length;
  const window = meta?.live_window ?? null;
  const { common } = live.scoreboard;
  const lead = closest(common);
  const ranked = common.n >= RANKING_MINIMUM && lead !== null;

  if (window && window.today < window.start) return `${WHAT} The test starts ${nbDay(formatDay(window.start))}.`;
  if (window && window.today > window.end) {
    const who = ranked ? `; ${lead.names} ${lead.level ? "were level and closest" : "was closest"}` : "";
    return `${WHAT} The test is finished: ${count(scored, "report", "reports")} scored${who}.`;
  }

  const days = window ? ` after ${window.sessions_done}${NBSP}of${NBSP}${window.sessions} trading${NBSP}days` : "";
  if (locked === 0) return `${WHAT} None is locked yet${window ? `; ${window.sessions_done}${NBSP}of${NBSP}${window.sessions} trading${NBSP}days have passed` : ""}.`;
  const tail = ranked ? `${lead.names} ${lead.level ? "are level and closest" : "is closest"} so far` : "it is too early to rank the three sources";
  return `${WHAT} ${scored}${NBSP}of${NBSP}${locked} ${locked === 1 ? "is" : "are"} scored${days}; ${tail}.`;
}

/** The market's clock: the New York day (YYYY-MM-DD) and the minutes since midnight at `now`. */
function marketClock(now: Date): { day: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: MARKET_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

/**
 * From when a report's expected release counts as out, in New York minutes: the project's own rule (`src.live.release_deadline`, the one
 * that stops a late prediction), which the API applies to every upcoming row as `expected_release_passed`: before open from 06:00,
 * during the day from 09:30, after close from 16:00 (an early-close day, 13:00, is not known here).
 */
const OUT_FROM: Record<string, number> = { pre_market: 6 * 60, intraday: 9 * 60 + 30, after_close: 16 * 60 };

/**
 * Whether a calendar report's expected release has passed at `now`. One helper for every page.
 *
 * The API sends `expected_release_passed` on each upcoming row, computed when the payload was built. For live data that is the answer. A
 * copy (offline, or live data kept after the API stopped) is older than the clock: its flag can only say "passed" for sure, so a row
 * flagged false is checked against the clock too, by the same times. A row without the flag (an older copy) is judged by the clock alone:
 * dated before today is out; dated today it is out from the time above.
 */
export function releasePassed(row: Pick<Upcoming, "report_date" | "session">, now: Date, live = false): boolean {
  const own = (row as { expected_release_passed?: unknown }).expected_release_passed;
  if (typeof own === "boolean" && (live || own)) return own;
  const clock = marketClock(now);
  if (row.report_date < clock.day) return true;
  return row.report_date === clock.day && clock.minutes >= (OUT_FROM[row.session] ?? OUT_FROM["after_close"] ?? 960);
}

/**
 * The upcoming reports split into those still to come and those whose release has passed at `now`. A report that already has
 * a scored row in the ledger is in neither (it is shown there). `live` says the data is live, so the API's flag is trusted as it is.
 */
export function partitionUpcoming(
  upcoming: readonly Upcoming[] | null | undefined,
  reports: readonly Pick<Report, "ticker" | "report_date" | "status" | "realized">[],
  now: Date,
  live = false,
): { coming: Upcoming[]; out: Upcoming[] } {
  const scored = new Set(reports.filter((r) => r.status === "scored" && r.realized !== null).map((r) => `${r.ticker}|${r.report_date}`));
  const open = (upcoming ?? []).filter((u) => !scored.has(`${u.ticker}|${u.report_date}`));
  return { coming: open.filter((u) => !releasePassed(u, now, live)), out: open.filter((u) => releasePassed(u, now, live)) };
}

/**
 * The reports that have come out and are not scored yet, in one short line each for today and for earlier days: "Reported today,
 * not yet scored: PDD." The tickers are the line's `tickers`; an empty list has no line.
 */
export function outLines(out: readonly Upcoming[], now: Date): { label: string; tickers: string[] }[] {
  const today = marketClock(now).day;
  const todays = out.filter((u) => u.report_date === today).map((u) => u.ticker);
  const earlier = out.filter((u) => u.report_date !== today).map((u) => u.ticker);
  return [
    ...(todays.length > 0 ? [{ label: "Reported today, not yet scored", tickers: todays }] : []),
    ...(earlier.length > 0 ? [{ label: "Reported earlier, not yet scored", tickers: earlier }] : []),
  ];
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
