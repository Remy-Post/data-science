// The sentences and rows the data page builds from the health payload (docs/v1/PAGES.md, `/health`). Pure functions with
// tests. The payload is read defensively: a section the API left out or sent as null is "missing", never a crash and never
// a zero.

import type { components } from "../api/schema";
import { formatCount, formatDay, formatPercent, NBSP, parseCalendarDate } from "./format";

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

export type PriceDay = {
  /** The last bar's day, as the API writes it (a calendar date). */
  day: string;
  files: number;
  /** The tickers whose file ends on this day, when it is more than five sessions behind; empty otherwise. */
  behind: string[];
  /** The newest market day. */
  newest: boolean;
};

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
    }));
}

/**
 * "7 of 112 price files end on the last market day, Fri, Nov 13. 93 are more than five sessions behind." Says so when the
 * last market day is unknown, or when none is behind.
 */
export function pricesLead(prices: Loose<Health["prices"]>): string {
  const total = prices.files ?? 0;
  const behind = (prices.old ?? []).length;
  if (total === 0) return "No price files are on record.";
  if (!parseCalendarDate(prices.market_last)) return `${files(total)} are on record; the last market day is not known.`;
  const onLast = prices.by_last_date?.[prices.market_last ?? ""] ?? 0;
  const tail = behind === 0 ? "None is more than five sessions behind." : `${formatCount(behind)} ${behind === 1 ? "is" : "are"} more than five sessions behind.`;
  return `${formatCount(onLast)} of ${files(total)} end on the last market day, ${formatDay(prices.market_last)}. ${tail}`;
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
 * Whether the processed files are out of date. When they are, the validation tables predate the waiting histories,
 * because they are computed from the processed files. The count of tickers is in the table, not repeated here.
 */
export function processedLead(processed: Loose<Health["processed"]>): string {
  return processed.rebuild_needed
    ? "The processed data needs a rebuild: earnings histories have arrived since it was built, so the validation tables predate them."
    : "The processed data is up to date.";
}

/** The share of events where the SEC filing and Alpha Vantage name the same reaction day, as "92.6%", or null when it was not measured. */
export function agreementText(rate: number | null | undefined): string | null {
  return typeof rate === "number" && Number.isFinite(rate) ? formatPercent(rate * 100, 1) : null;
}
