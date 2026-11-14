import { formatFixed } from "../lib/format";
import { axisTicks, linear, niceUpper, toPoints, type LinearScale } from "./geometry";
import { MODEL_KEYS, type LiveReport, type ModelKey } from "./types";

// Chart 1, the ledger strip (docs/v1/CHARTS.md): one row per report, newest reaction day first, with a day label where
// the day changes. Per row: a hairline from the smallest to the largest value, the three claims each in its own lane
// (B0 8px above the centre line, v0 on it, options 8px below), the realized bar last, and its value at the right.

export const LEDGER = {
  /** Row height, and the offset of the claim lanes from the row's centre line. */
  row: 36,
  lane: 8,
  /** Half the realized bar's height: it spans all three lanes (lane + half a mark + 4). */
  barHalf: 12,
  /** The strip of day labels that starts each group of rows. */
  dayRow: 28,
  /** Width of the ticker column, and of the value column at the right, and the gap beside each. */
  tickerCol: 52,
  valueCol: 44,
  gap: 8,
  /** Room above the first row for tick labels, and below the last for the axis and its title. */
  top: 24,
  bottom: 52,
} as const;

export type LedgerRow = {
  report: LiveReport;
  /** Values in percentage points; null where the predictor made no prediction, or nothing has been scored. */
  values: Record<ModelKey, number | null>;
  realized: number | null;
  scored: boolean;
  confirmed: boolean;
};

/** Newest reaction day first; within a day, by ticker. */
export function ledgerRows(reports: readonly LiveReport[]): LedgerRow[] {
  return [...reports]
    .sort((a, b) => b.reaction_day.localeCompare(a.reaction_day) || a.ticker.localeCompare(b.ticker))
    .map((report) => {
      const pts = (v: number | null | undefined) => (typeof v === "number" ? toPoints(v) : null);
      const scored = report.status === "scored" && report.realized !== null;
      return {
        report,
        values: { B0: pts(report.predictions["B0"]), v0: pts(report.predictions["v0"]), implied: pts(report.implied) },
        realized: scored ? pts(report.realized) : null,
        scored,
        confirmed: report.confirmed,
      };
    });
}

export type ClaimMark = { key: ModelKey; x: number; y: number; value: number };

export type LedgerRowLayout = {
  index: number;
  row: LedgerRow;
  /** Top of the row, and its centre line. */
  top: number;
  cy: number;
  /** A day label starts this row's group. */
  dayLabel: { text: string; y: number } | null;
  claims: ClaimMark[];
  /** The hairline from the smallest to the largest value present. */
  range: { x1: number; x2: number; y: number } | null;
  bar: { x: number; y1: number; y2: number; confirmed: boolean } | null;
  /** The realized value at the right, or a dash while nothing is scored. */
  value: { text: string; x: number; y: number };
};

export type LedgerLayout = {
  width: number;
  height: number;
  xMax: number;
  ticks: number[];
  x: LinearScale;
  plot: { left: number; right: number; top: number; bottom: number };
  rows: LedgerRowLayout[];
};

/** Where every mark of the ledger goes at a given width. */
export function layoutLedger(rows: readonly LedgerRow[], width: number, dayLabel: (reactionDay: string) => string): LedgerLayout {
  const largest = Math.max(
    0,
    ...rows.flatMap((r) => [r.realized, ...MODEL_KEYS.map((k) => r.values[k])]).filter((v): v is number => v !== null),
  );
  const xMax = niceUpper(largest, 5);
  const left = LEDGER.tickerCol + LEDGER.gap;
  const right = Math.max(left + 1, width - LEDGER.valueCol - LEDGER.gap);
  const x = linear([0, xMax], [left, right]);

  let y = LEDGER.top;
  let previousDay: string | null = null;
  const out: LedgerRowLayout[] = rows.map((row, index) => {
    let label: LedgerRowLayout["dayLabel"] = null;
    if (row.report.reaction_day !== previousDay) {
      label = { text: dayLabel(row.report.reaction_day), y: y + LEDGER.dayRow - 8 };
      y += LEDGER.dayRow;
      previousDay = row.report.reaction_day;
    }
    const top = y;
    const cy = top + LEDGER.row / 2;
    y += LEDGER.row;
    const lane: Record<ModelKey, number> = { B0: -LEDGER.lane, v0: 0, implied: LEDGER.lane };
    const claims = MODEL_KEYS.flatMap((key) => {
      const value = row.values[key];
      return value === null ? [] : [{ key, x: x(value), y: cy + lane[key], value }];
    });
    const present = [row.realized, ...MODEL_KEYS.map((k) => row.values[k])].filter((v): v is number => v !== null);
    return {
      index,
      row,
      top,
      cy,
      dayLabel: label,
      claims,
      range: present.length > 1 ? { x1: x(Math.min(...present)), x2: x(Math.max(...present)), y: cy } : null,
      bar: row.realized === null ? null : { x: x(row.realized), y1: cy - LEDGER.barHalf, y2: cy + LEDGER.barHalf, confirmed: row.confirmed },
      value: { text: row.realized === null ? "–" : formatFixed(row.realized, 1), x: width, y: cy },
    };
  });
  return { width, height: y + LEDGER.bottom, xMax, ticks: axisTicks(xMax), x, plot: { left, right, top: LEDGER.top, bottom: y }, rows: out };
}

/** The row under a y coordinate, or null between rows (on a day label). */
export function ledgerRowAt(layout: LedgerLayout, y: number): number | null {
  const hit = layout.rows.find((r) => y >= r.top && y < r.top + LEDGER.row);
  return hit ? hit.index : null;
}
