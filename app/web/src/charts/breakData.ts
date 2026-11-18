import { parseCalendarDate } from "../lib/format";
import { isScored } from "./findings";
import type { LivePayload, LiveReport } from "./types";

// Chart 10, the break (docs/v1/CHARTS.md): which reports it can draw, and the checks it makes before drawing one. The data is
// `live.reports[]`: `price_path` (closes for trading days -20 to +3 around the reaction day, indexed to the last close before the
// report = 100, as {day, date, close}), `sigma20_preclose` (the typical day on that close), `results_day` and `results_session`.

export type PricePoint = NonNullable<LiveReport["price_path"]>[number];
/** A report with a price path that has passed {@link breakReports}. */
export type BreakReport = LiveReport & { price_path: PricePoint[] };

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A path of whole-number days in order, each with a calendar date and a close that is a number or null. */
export function isPricePath(path: unknown): path is PricePoint[] {
  return (
    Array.isArray(path) &&
    path.length > 0 &&
    path.every(
      (p: unknown, i: number) =>
        typeof p === "object" &&
        p !== null &&
        "day" in p &&
        "date" in p &&
        "close" in p &&
        typeof p.day === "number" &&
        Number.isInteger(p.day) &&
        (i === 0 || p.day > ((path[i - 1] as { day?: unknown }).day as number)) &&
        parseCalendarDate(p.date) !== null &&
        (p.close === null || isNum(p.close)),
    )
  );
}

/** The close on a trading day of the path, or null. */
export const closeOn = (path: readonly PricePoint[], day: number): number | null => path.find((p) => p.day === day)?.close ?? null;

/** The base of the index must be 100 (the last close before the report) for the picture to mean what it says. */
const BASE_TOLERANCE = 0.01;
/** The move the path shows may differ from the API's realized move by this many points of rounding and no more. */
const AGREE_WITHIN = 0.5;

export type BreakSkip = { ticker: string; reportDate: string; why: string };

/**
 * The scored reports the break can draw, oldest reaction day first, and the scored ones it cannot (with the reason), so the
 * chart can say how many it left out and why.
 */
export function breakReports(live: LivePayload): { shown: BreakReport[]; skipped: BreakSkip[] } {
  const shown: BreakReport[] = [];
  const skipped: BreakSkip[] = [];
  for (const r of live.reports) {
    if (!isScored(r)) continue;
    const skip = (why: string) => skipped.push({ ticker: r.ticker, reportDate: r.report_date, why });
    // A payload from an older build has no path at all; the type says it always has the field.
    const path: unknown = (r as { price_path?: unknown }).price_path;
    if (path === null || path === undefined) {
      skip("no price path in the data");
      continue;
    }
    if (!isPricePath(path)) {
      skip("its price path is not readable");
      continue;
    }
    const base = closeOn(path, -1);
    const after = closeOn(path, 0);
    if (base === null || Math.abs(base - 100) > BASE_TOLERANCE) skip("no close before the report");
    else if (after === null) skip("no close on the reaction day");
    else if (r.realized !== null && Math.abs(Math.abs(after - 100) - r.realized * 100) > AGREE_WITHIN) skip("the path and the realized move disagree");
    else shown.push({ ...r, price_path: path });
  }
  const order = (a: BreakReport, b: BreakReport) => a.reaction_day.localeCompare(b.reaction_day) || a.report_date.localeCompare(b.report_date) || a.ticker.localeCompare(b.ticker);
  return { shown: shown.sort(order), skipped };
}
