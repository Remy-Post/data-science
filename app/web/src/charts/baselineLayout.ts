import { divergingTicks, gridStep, linear, niceBound, type LinearScale } from "./geometry";
import type { BaselineRow } from "./baseline";

// Chart 7, error against the baseline (docs/v1/CHARTS.md): one row per model on a diverging axis centred on a labelled
// zero line; left of zero is better. A dot at the difference, a 95% interval where the API supplies one, the p-value at
// the right. Each row is a label line above a strip.

export const BASELINE = { row: 60, strip: 34, top: 28, bottom: 52, inset: 12 } as const;

export type BaselineRowLayout = {
  index: number;
  row: BaselineRow;
  top: number;
  /** The centre line of the strip. */
  cy: number;
  /** Baseline of the label line. */
  labelY: number;
  dot: { x: number; y: number };
  interval: { x1: number; x2: number; y: number } | null;
};

export type BaselineLayout = {
  width: number;
  height: number;
  bound: number;
  ticks: number[];
  x: LinearScale;
  zero: number;
  plot: { left: number; right: number; top: number; bottom: number };
  rows: BaselineRowLayout[];
};

/** Decimal places for tick labels on a step. */
export function tickDecimals(bound: number): number {
  const step = gridStep(bound, 3);
  return step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
}

export function layoutBaseline(rows: readonly BaselineRow[], width: number): BaselineLayout {
  const extent = Math.max(0, ...rows.flatMap((r) => [Math.abs(r.diff), Math.abs(r.low ?? 0), Math.abs(r.high ?? 0)]));
  const bound = niceBound(extent);
  const left = BASELINE.inset;
  const right = Math.max(left + 1, width - BASELINE.inset);
  const x = linear([-bound, bound], [left, right]);
  const out = rows.map((row, index): BaselineRowLayout => {
    const top = BASELINE.top + index * BASELINE.row;
    const cy = top + BASELINE.row - BASELINE.strip / 2;
    return {
      index,
      row,
      top,
      cy,
      labelY: top + 16,
      dot: { x: x(row.diff), y: cy },
      interval: row.low !== null && row.high !== null ? { x1: x(row.low), x2: x(row.high), y: cy } : null,
    };
  });
  const bottom = BASELINE.top + rows.length * BASELINE.row;
  return { width, height: bottom + BASELINE.bottom, bound, ticks: divergingTicks(bound), x, zero: x(0), plot: { left, right, top: BASELINE.top, bottom }, rows: out };
}

export function baselineRowAt(layout: BaselineLayout, y: number): number | null {
  const hit = layout.rows.find((r) => y >= r.top && y < r.top + BASELINE.row);
  return hit ? hit.index : null;
}
