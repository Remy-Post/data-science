import { parseCalendarDate } from "../lib/format";
import { isScored } from "./findings";
import type { LivePayload, LiveReport } from "./types";

// Chart 10, the break (docs/v1/CHARTS.md): the data it reads, and the checks it makes before drawing a report.
//
// TODO(price-path): the API does not send these four fields yet (they are being added to `live.reports[]`). They
// are typed and checked here, and the fixture in __fixtures__/provisional/ is shaped like CHARTS.md says they will be. When
// `src/api/schema.d.ts` carries them, delete `BreakExtra` and `isBreakReport`'s field checks, take `LiveReport` as it is, and
// switch the gallery from FIXTURES.breakLive to the live payload.

export type PricePoint = { offset: number; date: string | null; close: number | null };

export type BreakExtra = {
  /** Closes for trading days -20 to +3 around the reaction day, indexed to the last close before the report = 100; null where a bar is missing. */
  price_path: PricePoint[];
  /** The size of a typical day before the report (standard deviation of daily moves over 20 sessions), a fraction. */
  sigma20: number | null;
  /** The day and part of day the results came, by the project's calendar rules; null without a filing. */
  results_day: string | null;
  results_session: "pre_market" | "intraday" | "after_close" | null;
};

export type BreakReport = LiveReport & BreakExtra;
export type BreakPayload = Omit<LivePayload, "reports"> & { reports: (LiveReport & Partial<BreakExtra>)[] };

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A report that carries a well-formed price path: whole-number days in order, closes that are numbers or null, and the other three fields. */
export function isBreakReport(r: LiveReport & Partial<BreakExtra>): r is BreakReport {
  const path = r.price_path;
  return (
    Array.isArray(path) &&
    path.length > 0 &&
    path.every((p, i) => Number.isInteger(p.offset) && (i === 0 || p.offset > (path[i - 1]?.offset ?? 0)) && (p.date === null || parseCalendarDate(p.date) !== null) && (p.close === null || isNum(p.close))) &&
    (r.sigma20 === null || isNum(r.sigma20)) &&
    (r.results_day === null || parseCalendarDate(r.results_day) !== null) &&
    (r.results_session === null || r.results_session === "pre_market" || r.results_session === "intraday" || r.results_session === "after_close")
  );
}

/** The close on a trading day of the path, or null. */
export const closeOn = (r: BreakReport, offset: number): number | null => r.price_path.find((p) => p.offset === offset)?.close ?? null;

/** The base of the index must be 100 (the last close before the report) for the picture to mean what it says. */
const BASE_TOLERANCE = 0.01;
/** The move the path shows may differ from the API's realized move by this many points of rounding and no more. */
const AGREE_WITHIN = 0.5;

export type BreakSkip = { ticker: string; reportDate: string; why: string };

/**
 * The scored reports the break can draw, oldest reaction day first, and the scored ones it cannot (with the reason), so
 * the chart can say how many it left out and why.
 */
export function breakReports(live: BreakPayload): { shown: BreakReport[]; skipped: BreakSkip[] } {
  const shown: BreakReport[] = [];
  const skipped: BreakSkip[] = [];
  for (const r of live.reports) {
    if (!isScored(r)) continue;
    const skip = (why: string) => skipped.push({ ticker: r.ticker, reportDate: r.report_date, why });
    if (!isBreakReport(r)) {
      skip("no price path in the data");
      continue;
    }
    const base = closeOn(r, -1);
    const after = closeOn(r, 0);
    if (base === null || Math.abs(base - 100) > BASE_TOLERANCE) skip("no close before the report");
    else if (after === null) skip("no close on the reaction day");
    else if (r.realized !== null && Math.abs(Math.abs(after - 100) - r.realized * 100) > AGREE_WITHIN) skip("the path and the realized move disagree");
    else shown.push(r);
  }
  const order = (a: BreakReport, b: BreakReport) => a.reaction_day.localeCompare(b.reaction_day) || a.report_date.localeCompare(b.report_date) || a.ticker.localeCompare(b.ticker);
  return { shown: shown.sort(order), skipped };
}
