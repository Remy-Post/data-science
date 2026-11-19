import { FONT, textWidth } from "../lib/textWidth";
import { formatFixed } from "../lib/format";
import { HIT, axisTicks, linear, niceUpper, type LinearScale } from "./geometry";
import { type EventRow, moveStats } from "./events";
import { median, quantile, sorted } from "./stats";

// Chart 6, technology against the rest: two histograms of the size of the earnings-day move, one above the other on one x axis
// and one y scale, so a bar of the same height is the same share of its own group.

export type GroupKey = "tech" | "non-tech";
export const GROUP_NAME: Record<GroupKey, string> = { tech: "Technology", "non-tech": "Non\u2011technology" };

export type Group = {
  key: GroupKey;
  name: string;
  n: number;
  /** Reports per 1-point bin from 0 up to the axis's end, and each bin's share of the group's reports, in percent. */
  counts: number[];
  shares: number[];
  /** Reports whose move is at or beyond the end of the axis: not drawn, counted in the note. */
  over: number;
  median: number | null;
  p90: number | null;
};

/** The x axis ends at the 99th percentile of all moves, rounded up to the next 5 points. */
export function techUpper(rows: readonly EventRow[]): number {
  return niceUpper(quantile(sorted(rows.map((r) => r.move)), 0.99) ?? 0, 5);
}

export function techGroups(rows: readonly EventRow[], upper: number): Group[] {
  return (["tech", "non-tech"] as const).map((key) => {
    const mine = rows.filter((r) => r.tech === (key === "tech"));
    const counts = new Array<number>(upper).fill(0);
    let over = 0;
    for (const r of mine) {
      const bin = Math.floor(r.move);
      if (bin >= upper) over += 1;
      else counts[bin] = (counts[bin] ?? 0) + 1;
    }
    const s = sorted(mine.map((r) => r.move));
    return { key, name: GROUP_NAME[key], n: mine.length, counts, shares: counts.map((c) => (mine.length === 0 ? 0 : (c / mine.length) * 100)), over, median: median(s), p90: quantile(s, 0.9) };
  });
}

export const TECH = {
  left: 32,
  right: 8,
  /** A row: its name, the band the median and the 90th percentile are written in, and the bars. */
  name: 22,
  band: 40,
  bars: 104,
  gap: 24,
  top: 20,
  axis: 52,
} as const;
export const TECH_ROW = TECH.name + TECH.band + TECH.bars;

/** A median or 90th-percentile tick: its x, its label, and where its stem ends (the top of the bar it stands over, so the stem never cuts a bar). */
type Tick = { x: number; text: string; labelX: number; anchor: "start" | "end"; y: number; stemEnd: number };

export type TechLayout = {
  width: number;
  height: number;
  upper: number;
  x: LinearScale;
  /** The share axis: from 0 to `shareMax` percent over the bars' height. */
  shareMax: number;
  shareTicks: number[];
  xTicks: number[];
  groups: Group[];
  rows: {
    group: Group;
    top: number;
    barsTop: number;
    barsBottom: number;
    bars: { bin: number; x: number; width: number; y: number; height: number }[];
    median: Tick | null;
    p90: Tick | null;
  }[];
  axisY: number;
  plot: { left: number; right: number };
};

/** The label of a tick that stands at x: to its right where it fits before `edge`, else a short form, else to its left. */
function place(x: number, forms: readonly string[], edge: number, measure: (t: string) => number): { text: string; labelX: number; anchor: "start" | "end" } {
  for (const text of forms) if (x + 6 + measure(text) <= edge) return { text, labelX: x + 6, anchor: "start" };
  const text = forms[forms.length - 1] ?? "";
  return { text, labelX: x - 6, anchor: "end" };
}

const percent = (v: number): string => `${formatFixed(v, 1)}%`;

export function layoutTech(rows: readonly EventRow[], width: number, measure: (t: string) => number = (t) => textWidth(t, FONT.sans(600, 12))): TechLayout {
  const upper = techUpper(rows);
  const groups = techGroups(rows, upper);
  const left = TECH.left;
  const right = Math.max(left + 1, width - TECH.right);
  const x = linear([0, upper], [left, right]);
  const binPx = (right - left) / upper;
  const largest = Math.max(0, ...groups.flatMap((g) => g.shares));
  const shareMax = niceUpper(largest, 5);
  const out = groups.map((group, r) => {
    const top = TECH.top + r * (TECH_ROW + TECH.gap);
    const barsTop = top + TECH.name + TECH.band;
    const barsBottom = barsTop + TECH.bars;
    const y = linear([0, shareMax], [barsBottom, barsTop]);
    const bars = group.shares.map((share, bin) => ({ bin, x: x(bin) + Math.min(0.75, binPx / 4), width: Math.max(1, binPx - Math.min(1.5, binPx / 2)), y: y(share), height: barsBottom - y(share) }));
    const stemEnd = (value: number): number => bars[Math.min(upper - 1, Math.floor(value))]?.y ?? barsBottom;
    const med = group.median === null ? null : { x: x(Math.min(group.median, upper)), ...place(x(Math.min(group.median, upper)), [`Median ${percent(group.median)}`], width, measure), y: top + TECH.name + 9, stemEnd: stemEnd(group.median) };
    const p = group.p90 === null ? null : { x: x(Math.min(group.p90, upper)), ...place(x(Math.min(group.p90, upper)), [`90th percentile ${percent(group.p90)}`, `90th ${percent(group.p90)}`], width, measure), y: top + TECH.name + 27, stemEnd: stemEnd(group.p90) };
    return { group, top, barsTop, barsBottom, bars, median: med, p90: p };
  });
  const axisY = TECH.top + 2 * TECH_ROW + TECH.gap;
  return { width, height: axisY + TECH.axis, upper, x, shareMax, shareTicks: axisTicks(shareMax), xTicks: axisTicks(upper), groups, rows: out, axisY, plot: { left, right } };
}

/** The bin under a point, as the index of the chart's items (the technology row's bins, then the other row's): the row whose band holds y, the bin nearest x within HIT. */
export function techHit(layout: TechLayout, px: number, py: number): number | null {
  const bins = layout.upper;
  const rowIndex = layout.rows.findIndex((r) => py >= r.top - TECH.gap / 2 && py < r.barsBottom + TECH.gap / 2);
  if (rowIndex === -1) return null;
  const { left, right } = layout.plot;
  if (px < left - HIT || px > right + HIT) return null;
  const bin = Math.max(0, Math.min(bins - 1, Math.floor((px - left) / ((right - left) / bins))));
  return rowIndex * bins + bin;
}

export const techStats = (rows: readonly EventRow[]) => ({ tech: moveStats(rows.filter((r) => r.tech)), non: moveStats(rows.filter((r) => !r.tech)) });
