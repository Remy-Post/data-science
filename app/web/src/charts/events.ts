import type { PayloadOf } from "../api";
import { FONT, textWidth } from "../lib/textWidth";
import { HIT, axisTicks, linear, niceUpper, toPoints, type LinearScale } from "./geometry";
import { median, quantile, sorted } from "./stats";

// Chart 5, the event field (docs/v1/CHARTS.md): one dot per earnings report, year across and size of the move up, with the
// median and the 90th percentile of each year over it. The dots are drawn on a canvas (about 7,000 of them); everything
// else (axes, lines, labels, the pick) is SVG. This file is the pure part: the rows, the statistics and where every mark goes.

export type EventsPayload = PayloadOf<"events">;
export type Split = "train" | "val" | "test";
export type Lens = "all" | "tech" | "non-tech";

export type EventRow = {
  /** Position in the date-ordered list: the order the arrow keys walk. */
  i: number;
  date: string;
  year: number;
  ticker: string;
  /** Size of the move in percentage points. */
  move: number;
  tech: boolean;
  split: Split;
  session: "pre_market" | "intraday" | "after_close";
};

/** The payload's columns as rows, in date order (ties keep the payload's order). */
export function eventRows(p: EventsPayload): EventRow[] {
  const rows = p.date.map((date, k) => ({
    date,
    year: Number(date.slice(0, 4)),
    ticker: p.tickers[p.ticker_index[k] ?? 0] ?? "",
    move: toPoints(p.abs_move[k] ?? 0),
    tech: p.tech[k] === 1,
    split: p.split[k] ?? "train",
    session: p.session[k] ?? "after_close",
    k,
  }));
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.k - b.k);
  return rows.map((r, i) => ({ i, date: r.date, year: r.year, ticker: r.ticker, move: r.move, tech: r.tech, split: r.split, session: r.session }));
}

export const inLens = (row: EventRow, lens: Lens): boolean => lens === "all" || (lens === "tech" ? row.tech : !row.tech);

/** A number in [0, 1) for position `i`, the same every time: the seeded jitter that keeps a dot's place the same on every draw. */
export function hash01(i: number, seed = 4112): number {
  let h = (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(seed, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

/** What the title states about a set of moves. */
export type MoveStats = { n: number; median: number | null; p90: number | null };

export function moveStats(rows: readonly EventRow[]): MoveStats {
  const moves = sorted(rows.map((r) => r.move));
  return { n: moves.length, median: median(moves), p90: quantile(moves, 0.9) };
}

export type YearStat = { year: number; n: number; median: number; p90: number; max: number };

/** The median, the 90th percentile and the largest move of each year that has reports, oldest first. */
/**
 * The year the field opens on: the newest full calendar year, which is the newest year before the one the data ends in (the data's own
 * year is partial: a median over some months says less than one over twelve). With no earlier year, the newest there is.
 */
export function defaultYear(years: readonly number[], asOf: string | null): number {
  const current = asOf === null ? Number.POSITIVE_INFINITY : Number(asOf.slice(0, 4));
  const full = years.filter((y) => y < current);
  return full[full.length - 1] ?? years[years.length - 1] ?? 0;
}

export function yearStats(rows: readonly EventRow[]): YearStat[] {
  const byYear = new Map<number, number[]>();
  for (const r of rows) byYear.set(r.year, [...(byYear.get(r.year) ?? []), r.move]);
  return [...byYear.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([year, moves]) => {
      const s = sorted(moves);
      return { year, n: s.length, median: median(s) ?? 0, p90: quantile(s, 0.9) ?? 0, max: s[s.length - 1] ?? 0 };
    });
}

/** The reports' years as the axis covers them: from the first report's year to the last one's. */
export function yearSpan(rows: readonly EventRow[]): { first: number; last: number } {
  const first = rows[0]?.year ?? new Date().getUTCFullYear();
  const last = rows[rows.length - 1]?.year ?? first;
  return { first, last };
}

/** Where each split begins and ends, in years, from the rows themselves. */
export function splitSpans(rows: readonly EventRow[]): { split: Split; first: number; last: number }[] {
  const out: { split: Split; first: number; last: number }[] = [];
  for (const split of ["train", "val", "test"] as const) {
    const years = rows.filter((r) => r.split === split).map((r) => r.year);
    if (years.length > 0) out.push({ split, first: Math.min(...years), last: Math.max(...years) });
  }
  return out;
}

export const SPLIT_LABEL: Record<Split, string> = { train: "Train", val: "Validation", test: "Test" };

/** Layout constants of the event field, in CSS px. */
export const FIELD = {
  left: 32,
  /** The right margin the line labels sit in ("90th percentile"). */
  right: 104,
  rightPhone: 96,
  /** Dot radius and opacity: ink at low opacity, so density shows as darkness. */
  radius: 1.6,
  alpha: 0.3,
  /** Below 480px the dots are smaller and fainter: seven thousand of them in a narrow column are otherwise a black bar. */
  radiusSmall: 1.1,
  alphaSmall: 0.2,
  smallBelow: 480,
  /** The marks outside the chosen group keep their place at this fraction of their own opacity. */
  fade: 0.15,
  /** The title row, the labelled spans of the splits (per row), the top rail and the gap under it. */
  titleRow: 20,
  spanRow: 18,
  rail: 24,
  railGap: 6,
  plotPhone: 240,
  plot: 320,
  /** The axis labels under the plot. */
  below: 32,
  /** The break between phone and wide drawing. */
  wideFrom: 640,
} as const;

export type SpanLabel = { split: Split; text: string; x1: number; x2: number; row: number; lx: number; anchor: "start" | "middle" | "end"; w: number };

/** The shorter names, for a plot too narrow to hold the full ones side by side ("Valid." at 320px). */
const SPLIT_SHORT: Record<Split, string> = { train: "Train", val: "Valid.", test: "Test" };

/**
 * Names the splits along the top, all on one baseline: each label centred on its span (kept inside [left, right]) and at least 8px
 * from the next. Where the full names would touch, the names are shortened ("Valid.") rather than moved to another row; if even those
 * touch, the later one is pushed along, so the three always stand on one line.
 */
export function placeSpanLabels(spans: readonly { split: Split; x1: number; x2: number }[], left: number, right: number, measure: (t: string) => number = (t) => textWidth(t, FONT.sans(600, 12))): SpanLabel[] {
  const place = (names: Record<Split, string>): SpanLabel[] => {
    const placed: SpanLabel[] = [];
    for (const s of spans) {
      const text = names[s.split];
      const w = measure(text);
      const centre = Math.min(right - w / 2, Math.max(left + w / 2, (s.x1 + s.x2) / 2));
      placed.push({ split: s.split, text, x1: s.x1, x2: s.x2, row: 0, lx: centre, anchor: "middle", w });
    }
    return placed;
  };
  const clashes = (labels: readonly SpanLabel[]): boolean => labels.some((p, i) => i > 0 && Math.abs((labels[i - 1]?.lx ?? 0) - p.lx) < ((labels[i - 1]?.w ?? 0) + p.w) / 2 + 8);
  const full = place(SPLIT_LABEL);
  if (!clashes(full)) return full;
  const short = place(SPLIT_SHORT);
  // Still touching: each later label is pushed right of the one before it (and the last kept inside the plot).
  for (let i = 1; i < short.length; i += 1) {
    const prev = short[i - 1];
    const here = short[i];
    if (!prev || !here) continue;
    const least = prev.lx + (prev.w + here.w) / 2 + 8;
    if (here.lx < least) here.lx = Math.min(least, right - here.w / 2);
  }
  return short;
}

export type FieldLayout = {
  /** The dots' radius and opacity at this size. */
  radius: number;
  alpha: number;
  width: number;
  height: number;
  plot: { left: number; right: number; top: number; bottom: number };
  rail: { top: number; bottom: number };
  /** Where the labelled spans of the splits are, and how many label rows they took. */
  spansTop: number;
  spanRows: number;
  spans: SpanLabel[];
  first: number;
  last: number;
  slot: number;
  /** x of the left edge of a year's slot. */
  x: LinearScale;
  y: LinearScale;
  upper: number;
  yTicks: number[];
  xTicks: { year: number; x: number; text: string }[];
  /** The dot of every row (same order as the rows): centre in CSS px, and whether it is on the top rail. */
  marks: { x: number; y: number; rail: boolean }[];
  railCount: number;
  railMax: number | null;
  /** The median and 90th percentile of every year with reports, at the middle of its slot. */
  medianLine: { x: number; y: number }[];
  p90Line: { x: number; y: number }[];
  lineLabels: { text: string; x: number; y: number }[];
};

/** The labelled years of the axis: every one, every second or every fifth, whichever first leaves the labels 8px apart; multiples of the step only. */
export function yearTicks(first: number, last: number, slot: number, measure: (t: string) => number = (t) => textWidth(t, FONT.sans(400, 12))): number[] {
  const need = measure("2024") + 8;
  const step = [1, 2, 5].find((s) => slot * s >= need) ?? 5;
  const years: number[] = [];
  for (let y = first; y <= last; y += 1) if (y % step === 0) years.push(y);
  return years;
}

/** Where everything of the event field goes at a given width. `rows` are in date order. */
export function layoutField(rows: readonly EventRow[], width: number, narrow: boolean, small = false): FieldLayout {
  const radius = small ? FIELD.radiusSmall : FIELD.radius;
  const { first, last } = yearSpan(rows);
  const left = FIELD.left;
  const right = Math.max(left + 1, width - (narrow ? FIELD.rightPhone : FIELD.right));
  const slot = (right - left) / (last - first + 1);
  const x = linear([first, last + 1], [left, right]);

  const sortedMoves = sorted(rows.map((r) => r.move));
  const p995 = quantile(sortedMoves, 0.995) ?? 0;
  const upper = niceUpper(p995, 5);

  const spans = splitSpans(rows).map((s) => ({ split: s.split, x1: x(s.first), x2: x(s.last + 1) }));
  const labels = placeSpanLabels(spans, left, right);
  const spanRows = Math.max(1, ...labels.map((l) => l.row + 1));
  const spansTop = FIELD.titleRow;
  const railTop = spansTop + spanRows * FIELD.spanRow + 4;
  const railBottom = railTop + FIELD.rail;
  const top = railBottom + FIELD.railGap;
  const bottom = top + (narrow ? FIELD.plotPhone : FIELD.plot);
  const y = linear([0, upper], [bottom, top]);

  const marks = rows.map((r) => {
    const jx = hash01(r.i, 1);
    const px = x(r.year) + radius + jx * (slot - 2 * radius);
    if (r.move > upper) {
      const jy = hash01(r.i, 2);
      return { x: px, y: railTop + 4 + jy * (FIELD.rail - 8), rail: true };
    }
    return { x: px, y: y(r.move), rail: false };
  });
  const railMoves = rows.filter((r) => r.move > upper).map((r) => r.move);

  const stats = yearStats(rows);
  const medianLine = stats.map((s) => ({ x: x(s.year) + slot / 2, y: y(Math.min(s.median, upper)) }));
  const p90Line = stats.map((s) => ({ x: x(s.year) + slot / 2, y: y(Math.min(s.p90, upper)) }));
  const lastMedian = medianLine[medianLine.length - 1];
  const lastP90 = p90Line[p90Line.length - 1];
  const labelX = right + 8;
  const lineLabels: { text: string; x: number; y: number }[] = [];
  if (lastP90 && lastMedian) {
    // 14px apart at least; both stay inside the plot's height.
    const medianY = lastMedian.y;
    const p90Y = Math.min(lastP90.y, medianY - 14);
    lineLabels.push({ text: "90th percentile", x: labelX, y: p90Y }, { text: "Median", x: labelX, y: medianY });
  }

  return {
    radius,
    alpha: small ? FIELD.alphaSmall : FIELD.alpha,
    width,
    height: bottom + FIELD.below,
    plot: { left, right, top, bottom },
    rail: { top: railTop, bottom: railBottom },
    spansTop,
    spanRows,
    spans: labels,
    first,
    last,
    slot,
    x,
    y,
    upper,
    yTicks: axisTicks(upper),
    xTicks: yearTicks(first, last, slot).map((year) => ({ year, x: x(year) + slot / 2, text: String(year) })),
    marks,
    railCount: railMoves.length,
    railMax: railMoves.length > 0 ? Math.max(...railMoves) : null,
    medianLine,
    p90Line,
    lineLabels,
  };
}

/** A grid of the marks of the chosen group, for finding the nearest one to a point without looking at all of them. */
export class MarkGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly cols: number;
  constructor(
    private readonly marks: readonly { x: number; y: number }[],
    indices: readonly number[],
    width: number,
    private readonly cell = HIT,
  ) {
    this.cols = Math.ceil(width / cell) + 2;
    for (const i of indices) {
      const m = marks[i];
      if (!m) continue;
      const key = this.key(m.x, m.y);
      const list = this.cells.get(key);
      if (list) list.push(i);
      else this.cells.set(key, [i]);
    }
  }
  private key(x: number, y: number): number {
    return Math.floor(y / this.cell) * this.cols + Math.floor(x / this.cell);
  }
  /** The marks within `radius` of (px, py), nearest first (ties by position in the list). */
  near(px: number, py: number, radius: number = HIT): number[] {
    const found: { i: number; d: number }[] = [];
    const cx = Math.floor(px / this.cell);
    const cy = Math.floor(py / this.cell);
    const reach = Math.ceil(radius / this.cell);
    for (let gy = cy - reach; gy <= cy + reach; gy += 1) {
      for (let gx = cx - reach; gx <= cx + reach; gx += 1) {
        if (gx < 0 || gy < 0) continue;
        for (const i of this.cells.get(gy * this.cols + gx) ?? []) {
          const m = this.marks[i];
          if (!m) continue;
          const d = Math.hypot(m.x - px, m.y - py);
          if (d <= radius) found.push({ i, d });
        }
      }
    }
    return found.sort((a, b) => a.d - b.d || a.i - b.i).map((f) => f.i);
  }
}
