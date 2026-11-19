import { FONT, textWidth } from "../lib/textWidth";
import { HIT, divergingTicks, gridStep, linear, niceBound, type LinearScale } from "./geometry";
import type { BaselineRow } from "./baseline";

// Chart 7, error against the baseline (docs/v1/CHARTS.md): a forest plot. One row per model on a diverging axis centred
// on a labelled zero line; left of zero is better. From 768px the name is a column at the left, the dot and its interval
// on the same line, and the p-value a column at the right under its own header; below 768px the name sits 6px above its
// own dot, rows are 20px or more apart and separated by a hairline, and the p-value stays at the right.

/** The viewport width from which the forest plot has its name and p-value columns. */
export const FOREST_FROM = 768;

export const BASELINE = {
  /** Header line (Better, Same as baseline, Worse, p-value): its baseline, and where the first row starts. */
  headerY: 14,
  top: 34,
  /** Stacked: the "p (unadjusted)" header has a line of its own under Better, Same as baseline and Worse, which fill the first. */
  stackedHeader: 18,
  /** Forest: row height, name column, gap between columns, p-value column. */
  row: 40,
  nameCol: 208,
  gap: 20,
  pCol: 88,
  /** Stacked: row height without and with the "frozen" line, name baseline, and the dot's centre line from a row's top. */
  stackedRow: 52,
  frozenExtra: 16,
  stackedName: 18,
  stackedDot: 36,
  inset: 16,
  /** Room under the last row for the axis line, tick labels and title. */
  bottom: 52,
  /** Half the height of a stacked row's gridline strip. */
  strip: 14,
} as const;

export type BaselineRowLayout = {
  index: number;
  row: BaselineRow;
  top: number;
  height: number;
  /** The centre line of the dot and its interval. */
  cy: number;
  /** Baseline of the name, and of the "frozen for the live test" line under it (frozen row only). */
  nameY: number;
  noteY: number | null;
  /** Where the p-value is written: right-aligned at x on the baseline y. */
  p: { x: number; y: number };
  dot: { x: number; y: number };
  interval: { x1: number; x2: number; y: number } | null;
};

export type BaselineLayout = {
  forest: boolean;
  width: number;
  height: number;
  bound: number;
  ticks: number[];
  x: LinearScale;
  zero: number;
  /** left, right: the axis; top, bottom: the rows' extent (the axis line is at bottom). */
  plot: { left: number; right: number; top: number; bottom: number };
  rows: BaselineRowLayout[];
};

/** Decimal places for tick labels on a step. */
export function tickDecimals(bound: number): number {
  const step = gridStep(bound, 3);
  return step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
}

export function layoutBaseline(rows: readonly BaselineRow[], width: number, forest: boolean): BaselineLayout {
  const extent = Math.max(0, ...rows.flatMap((r) => [Math.abs(r.diff), Math.abs(r.low ?? 0), Math.abs(r.high ?? 0)]));
  const bound = niceBound(extent);
  const left = forest ? BASELINE.nameCol + BASELINE.gap : BASELINE.inset;
  const right = Math.max(left + 1, forest ? width - BASELINE.pCol - BASELINE.gap : width - BASELINE.inset);
  const x = linear([-bound, bound], [left, right]);
  const top0 = forest ? BASELINE.top : BASELINE.top + BASELINE.stackedHeader;
  let y: number = top0;
  const out = rows.map((row, index): BaselineRowLayout => {
    const top = y;
    const height = forest ? BASELINE.row : BASELINE.stackedRow + (row.frozen ? BASELINE.frozenExtra : 0);
    y += height;
    const cy = forest ? top + height / 2 : top + BASELINE.stackedDot + (row.frozen ? BASELINE.frozenExtra : 0);
    const nameY = forest ? (row.frozen ? cy - 6 : cy) : top + BASELINE.stackedName;
    const noteY = row.frozen ? (forest ? cy + 10 : nameY + 16) : null;
    return {
      index,
      row,
      top,
      height,
      cy,
      nameY,
      noteY,
      p: { x: forest ? width : width - BASELINE.inset, y: forest ? cy : nameY },
      dot: { x: x(row.diff), y: cy },
      interval: row.low !== null && row.high !== null ? { x1: x(row.low), x2: x(row.high), y: cy } : null,
    };
  });
  return {
    forest,
    width,
    height: y + BASELINE.bottom,
    bound,
    ticks: divergingTicks(bound),
    x,
    zero: x(0),
    plot: { left, right, top: top0, bottom: y },
    rows: out,
  };
}

/** How far a model's name reaches, as the browser draws it (13px, medium). */
const nameReach = (label: string): number => textWidth(label, FONT.sans(500, 13));

/**
 * The row a pointer picks: the row whose dot or interval is within 24px, or whose own name text is under the pointer.
 * Nothing else (its p-value and the empty room around it pick nothing).
 */
export function baselineHit(layout: BaselineLayout, px: number, py: number): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const r of layout.rows) {
    const onName = px <= nameReach(r.row.label) && py >= r.nameY - 12 && py <= r.nameY + 4 + (layout.forest ? 4 : 0);
    let d = onName ? 0 : Infinity;
    d = Math.min(d, Math.hypot(r.dot.x - px, r.dot.y - py));
    if (r.interval) {
      const x = Math.min(r.interval.x2, Math.max(r.interval.x1, px));
      d = Math.min(d, Math.hypot(px - x, py - r.interval.y));
    }
    if (d < bestD) {
      best = r.index;
      bestD = d;
    }
  }
  return best !== null && bestD <= HIT ? best : null;
}
