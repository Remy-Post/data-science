// The sentences and rows the data page builds from the health payload (docs/v1/PAGES.md, `/health`). Pure functions with
// tests. The payload is read defensively: a section the API left out or sent as null is "missing", never a crash and never
// a zero.

import type { components } from "../api/schema";
import { formatCount, formatDay, formatPercent, NBSP, nbDay, parseCalendarDate, parseInstant } from "./format";

export type Health = components["schemas"]["HealthPayload"];

/** An object whose every field may be missing or null: the payload as it can arrive, not as its schema promises. */
type Loose<T> = { [K in keyof T]?: T[K] | null | undefined };
/** A section of the payload as it can arrive: absent, null, or (for an object) with fields missing. */
export type Section<T> = T extends readonly unknown[] ? T | null : T extends object ? Loose<T> | null : T | null;

/**
 * One section of the health payload, or null when the API left it out or sent null. The payload check at the client only
 * looks at the top-level names, so a section can be null, and the page shows an empty state for it rather than throwing.
 */
export function sectionOf<K extends keyof Health>(health: Health, key: K): Section<Health[K]> {
  const value = (health as Partial<Record<K, unknown>>)[key];
  return (value ?? null) as Section<Health[K]>;
}

const files = (n: number) => `${formatCount(n)}${NBSP}price ${n === 1 ? "file" : "files"}`;

/** A price file that ends this many calendar days before the last market day has stopped updating: weeks, not "waiting for its report". */
export const STOPPED_DAYS = 21;

export type PriceDay = {
  /** The last bar's day, as the API writes it (a calendar date). */
  day: string;
  files: number;
  /** The tickers whose file ends on this day, when it is more than five trading days behind; empty otherwise. */
  behind: string[];
  /** The newest market day. */
  newest: boolean;
  /** The files that end here have had no new price for weeks: not just waiting for a report. */
  stopped: boolean;
};

const daysBetween = (later: string, earlier: string): number => ((parseCalendarDate(later)?.getTime() ?? 0) - (parseCalendarDate(earlier)?.getTime() ?? 0)) / 86_400_000;

/**
 * One row per last-bar day, newest first, with the tickers of the files that are more than five sessions behind (the
 * API's `old` list) under the day they end on. Days that are not valid dates are left out.
 */
export function priceDays(prices: Loose<Health["prices"]>): PriceDay[] {
  const old = prices.old ?? [];
  return Object.entries(prices.by_last_date ?? {})
    .filter(([day]) => parseCalendarDate(day) !== null)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, n]) => ({
      day,
      files: n,
      behind: old.filter((o) => o.last === day).map((o) => o.ticker),
      newest: day === prices.market_last,
      stopped: parseCalendarDate(prices.market_last) !== null && daysBetween(prices.market_last ?? "", day) > STOPPED_DAYS && old.some((o) => o.last === day),
    }));
}

/**
 * The sentence above the price table: "7 of 112 price files end on the last market day, Fri, Nov 13. 91 end earlier by design:
 * prices are kept current only for companies about to report. 2 have not had a new price for weeks and are marked below." The count
 * "by design" leaves out the files that stopped updating, so the sentence does not excuse what it cannot.
 */
export function pricesLead(prices: Loose<Health["prices"]>): string {
  const total = prices.files ?? 0;
  const old = prices.old ?? [];
  if (total === 0) return "No price files are on record.";
  if (!parseCalendarDate(prices.market_last)) return `${files(total)} are on record; the last market day is not known.`;
  const onLast = prices.by_last_date?.[prices.market_last ?? ""] ?? 0;
  const stopped = old.filter((o) => daysBetween(prices.market_last ?? "", o.last) > STOPPED_DAYS).length;
  const byDesign = old.length - stopped;
  const head = `${formatCount(onLast)} of ${files(total)} end on the last market day, ${nbDay(formatDay(prices.market_last))}.`;
  const earlier = byDesign === 0 ? "None ends more than five trading days earlier." : `${formatCount(byDesign)} end more than five trading days earlier, by design: prices are kept current only for companies about to report.`;
  const gone = stopped === 0 ? "" : ` ${formatCount(stopped)} ${stopped === 1 ? "has" : "have"} had no new price for weeks and ${stopped === 1 ? "is" : "are"} marked below.`;
  return `${head} ${earlier}${gone}`;
}

/** "calendar_2026-11-04.csv" is the calendar fetched on Wed, Nov 4; any other name is shown as it is. */
export function calendarDay(file: string | null | undefined): { day: string } | { name: string } | null {
  if (!file) return null;
  const m = /^calendar_(\d{4}-\d{2}-\d{2})\.csv$/.exec(file);
  return m?.[1] && parseCalendarDate(m[1]) ? { day: m[1] } : { name: file };
}

/** "109 of 110 earnings histories are in." and, when some are not, how many are missing. */
export function coverageLead(av: Loose<Health["alpha_vantage"]>): string {
  const universe = av.universe ?? 0;
  if (universe === 0) return "No earnings histories are expected yet.";
  const missing = (av.missing ?? []).length;
  const base = `${formatCount(av.have ?? 0)} of ${formatCount(universe)} earnings histories are in.`;
  return missing === 0 ? `${base} None is missing.` : `${base} ${formatCount(missing)} ${missing === 1 ? "is" : "are"} missing.`;
}

/**
 * What the processed data needs, in a sentence. `table_present` (the API's) says whether there is a processed table to compare at all:
 * when it is false, "no rebuild needed" would only mean there was nothing to check, so the sentence says the table is missing. An
 * older copy has no `table_present`, and then "no rebuild" is only said as far as it is known: "No rebuild is flagged."
 * When a rebuild is needed, the validation tables predate the waiting histories, because they are computed from the processed files.
 * The count of tickers is in the table, not repeated here.
 */
export function processedLead(processed: Loose<Health["processed"]>): string {
  if (processed.table_present === false) return "The processed table is missing, so nothing can be checked and the validation tables have no data behind them here.";
  if (processed.rebuild_needed) return "The processed data needs a rebuild: earnings histories have arrived since it was built, so the validation tables predate them.";
  return processed.table_present === true ? "No rebuild is needed: no earnings history has arrived since the processed data was built." : "No rebuild is flagged.";
}

/**
 * The data page's lede: what the page is, then the verdict, which agrees with every table below. `jobs` is the jobs sentence
 * (pipelineVerdict); the processed clause is left out when the payload has no processed section.
 */
export function healthLede(jobs: string, processed: Loose<Health["processed"]> | null): string {
  const intro = "Where the numbers come from and how fresh they are.";
  const first = jobs.replace(/\.$/, "");
  if (processed === null) return `${intro} ${first}.`;
  const clause =
    processed.table_present === false
      ? "the processed table is missing"
      : processed.rebuild_needed
        ? "the processed tables need a rebuild"
        : processed.table_present === true
          ? "the processed tables are current"
          : "no rebuild of the processed tables is flagged";
  return `${intro} ${first}; ${clause}.`;
}

const range = (a: number, b: number): string => (a === b ? formatCount(a) : `${formatCount(a)} to ${formatCount(b)}`);

/**
 * One sentence on the option snapshot runs listed: "110 of 112 tickers in each of the last 12 runs." When the runs differ, the
 * ranges. The payload does not name the tickers that were missing, so the sentence does not.
 */
export function snapshotSummary(runs: Health["snapshots"]): string {
  if (runs.length === 0) return "No option snapshot runs are on record.";
  const ok = runs.map((r) => r.ok);
  const total = runs.map((r) => r.total);
  const each = runs.length === 1 ? "the last run" : `each of the last ${formatCount(runs.length)} runs`;
  return `${range(Math.min(...ok), Math.max(...ok))} of ${range(Math.min(...total), Math.max(...total))} tickers in ${each}.`;
}

/** How much later than a snapshot run's start its commit can come (the run takes minutes, then pulls and pushes). */
const COMMIT_LAG_MS = 30 * 60_000;

/**
 * Whether the job's last commit is later than the newest snapshot run in this payload's data: the job table (from the repository's
 * history) and the snapshot table (from the data files on this machine) are built from different places, and a data folder that has
 * not caught up shows an older newest run than the job's last commit. True only when the gap is more than a run's own lag.
 */
export function snapshotsBehindJob(newestRunStarted: string | null | undefined, jobLastRun: Date | null): boolean {
  const started = parseInstant(newestRunStarted);
  return started !== null && jobLastRun !== null && jobLastRun.getTime() - started.getTime() > COMMIT_LAG_MS;
}

/** The sentence above the events table: how often the SEC filing and Alpha Vantage name the same reaction day, or null when it was not measured. */
export function eventsLead(rate: number | null | undefined): string | null {
  const text = agreementText(rate);
  return text === null ? null : `The SEC filing and Alpha Vantage name the same reaction day for ${text} of the events they both cover.`;
}

/** The share of events where the SEC filing and Alpha Vantage name the same reaction day, as "92.6%", or null when it was not measured. */
export function agreementText(rate: number | null | undefined): string | null {
  return typeof rate === "number" && Number.isFinite(rate) ? formatPercent(rate * 100, 1) : null;
}
