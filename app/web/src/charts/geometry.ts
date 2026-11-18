import { scaleLinear } from "@visx/scale";

// Shared geometry for every chart: one linear scale per axis, nice upper bounds, 3 to 5 hairline gridlines, label
// spacing and nearest-mark picking. All of it is pure, so tests can pin it to the pixel.

/** Percent values arrive as fractions (0.062); charts and tables show percentage points (6.2). */
export function toPoints(fraction: number): number {
  return fraction * 100;
}

/** The next multiple of `step` at or above `value` (never below one step): a nice top for a zero-based axis. */
export function niceUpper(value: number, step: number): number {
  if (!Number.isFinite(value) || value <= 0) return step;
  return Math.max(step, Math.ceil(Math.round((value / step) * 1e6) / 1e6) * step);
}

const STEPS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000] as const;

/** The step between gridlines on a zero-based axis from 0 to `upper`: the smallest step that gives at most `maxLines` gridlines (five by default). */
export function gridStep(upper: number, maxLines = 5): number {
  for (const step of STEPS) {
    if (Math.floor(Math.round((upper / step) * 1e6) / 1e6) <= maxLines) return step;
  }
  return STEPS[STEPS.length - 1] ?? 10000;
}

/**
 * Gridline values above zero on a zero-based axis from 0 to `upper`: three to five of them whenever the range allows
 * (zero is the axis itself). `axisTicks(35)` is [10, 20, 30].
 */
export function axisTicks(upper: number, maxLines = 5): number[] {
  const step = gridStep(upper, maxLines);
  const count = Math.floor(Math.round((upper / step) * 1e6) / 1e6);
  return Array.from({ length: count }, (_, i) => Math.round((i + 1) * step * 1e6) / 1e6);
}

/** The ticks of a diverging axis from -`bound` to +`bound`: the negative ticks, zero and the positive ones (three a side at most: labels need the room). */
export function divergingTicks(bound: number, maxLines = 3): number[] {
  const positive = axisTicks(bound, maxLines);
  return [...positive.map((t) => 0 - t).reverse(), 0, ...positive];
}

/** A nice symmetric bound for a diverging axis that must hold `maxAbs`: the next gridline step above it. */
export function niceBound(maxAbs: number, maxLines = 3): number {
  if (!Number.isFinite(maxAbs) || maxAbs <= 0) return 1;
  for (const step of STEPS) {
    // Whole multiples of the step, so floating-point error cannot push a bound over the limit.
    const multiples = Math.ceil(Math.round((maxAbs / step) * 1e6) / 1e6);
    if (multiples <= maxLines || step === STEPS[STEPS.length - 1]) return Math.round(multiples * step * 1e6) / 1e6;
  }
  return maxAbs;
}

/** The decimals every tick label of an axis uses: as many as the finest tick needs, so the labels are consistent (0.0, 0.5, 1.0). */
export function tickDecimalsOf(ticks: readonly number[]): number {
  return Math.max(0, ...ticks.map((t) => (Math.round(t * 100) / 100).toString().split(".")[1]?.length ?? 0));
}

/** A tick label with a fixed number of decimals. */
export function tickText(value: number, decimals: number): string {
  return (Math.round(value * 100) / 100).toFixed(decimals);
}

export type LinearScale = (value: number) => number;

/** The one linear scale an axis uses: every mark, tick and gridline on it goes through the same function. */
export function linear(domain: readonly [number, number], range: readonly [number, number]): LinearScale {
  const scale = scaleLinear<number>({ domain: [...domain], range: [...range] });
  return (value) => scale(value);
}

/**
 * Moves labels apart so that no two are closer than `gap`, keeping their order and staying inside [lo, hi]. Labels
 * that already clear each other do not move. `positions` are in any order; the result is in the same order.
 */
export function dodge(positions: readonly number[], gap: number, lo: number, hi: number): number[] {
  const order = positions.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p || a.i - b.i);
  const out = order.map((o) => Math.min(hi, Math.max(lo, o.p)));
  // Push down, then pull back up from the end, until everything is at least `gap` apart.
  for (let k = 1; k < out.length; k += 1) out[k] = Math.max(out[k] ?? 0, (out[k - 1] ?? 0) + gap);
  const overflow = (out[out.length - 1] ?? 0) - hi;
  if (overflow > 0) {
    out[out.length - 1] = hi;
    for (let k = out.length - 2; k >= 0; k -= 1) out[k] = Math.min(out[k] ?? 0, (out[k + 1] ?? 0) - gap);
  }
  const result = new Array<number>(positions.length).fill(0);
  order.forEach((o, rank) => {
    result[o.i] = out[rank] ?? 0;
  });
  return result;
}

/** A pick needs the pointer within this many pixels of a mark (a thumb is 24px wide); anywhere farther picks nothing. */
export const HIT = 24;

export type Point = { x: number; y: number };

/**
 * The index of the point nearest to (px, py), or null when there are none or the nearest is farther than `maxDistance`.
 * Ties go to the earlier point.
 */
export function nearestIndex(points: readonly Point[], px: number, py: number, maxDistance = Infinity): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const [i, p] of points.entries()) {
    const d = Math.hypot(p.x - px, p.y - py);
    if (d < bestD) {
      best = i;
      bestD = d;
    }
  }
  return best !== null && bestD <= maxDistance ? best : null;
}

/** The index of the entry of `xs` nearest to `px` (ties to the earlier entry), or null when there are none. */
export function nearestByX(xs: readonly number[], px: number): number | null {
  return nearestIndex(
    xs.map((x) => ({ x, y: 0 })),
    px,
    0,
  );
}

/** The index of the row that contains y, for rows stacked from `top` with the given heights, or null above, below or between. */
export function rowAt(y: number, tops: readonly number[], height: number): number | null {
  const i = tops.findIndex((t) => y >= t && y < t + height);
  return i === -1 ? null : i;
}

/** The distance from (px, py) to the vertical segment x, y1..y2: how far a pointer is from a bar. */
export function distanceToBar(px: number, py: number, x: number, y1: number, y2: number): number {
  const y = Math.min(y2, Math.max(y1, py));
  return Math.hypot(px - x, py - y);
}

/** Charts of rows were drawn at most this wide before every figure shared the 45rem measure; kept until the remaining charts drop it. */
export const ROW_CHART_MAX = 720;

/** The width a chart draws at: the container's, but no wider than `max`. 0 while the container is not measured yet. */
export function capWidth(width: number, max: number): number {
  return Math.max(0, Math.min(width, max));
}

/**
 * A window for an axis that does not start at zero (an index, a price): `lo` and `hi` pushed out to whole steps, with the
 * smallest step that keeps the window to `maxIntervals` gridline intervals. `ticks` are every multiple of the step in it.
 */
export function niceRange(lo: number, hi: number, maxIntervals = 4): { lo: number; hi: number; step: number; ticks: number[] } {
  const a = Number.isFinite(lo) ? lo : 0;
  const b = Number.isFinite(hi) && hi > a ? hi : a + 1;
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  for (const step of STEPS) {
    const first = Math.floor(round(a / step));
    const last = Math.ceil(round(b / step));
    if (last - first <= maxIntervals || step === STEPS[STEPS.length - 1]) {
      return { lo: round(first * step), hi: round(last * step), step, ticks: Array.from({ length: last - first + 1 }, (_, i) => round((first + i) * step)) };
    }
  }
  return { lo: a, hi: b, step: b - a, ticks: [a, b] };
}

export type Box = { x1: number; y1: number; x2: number; y2: number };

/** Does any part of the polyline (straight segments between the points) come within `clear` px of `box`? A label is placed only where this is false. */
export function polylineNear(points: readonly Point[], box: Box, clear: number): boolean {
  const near = (px: number, py: number) => px >= box.x1 - clear && px <= box.x2 + clear && py >= box.y1 - clear && py <= box.y2 + clear;
  return points.some((p, i) => {
    if (near(p.x, p.y)) return true;
    const q = points[i + 1];
    if (!q) return false;
    const steps = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 2));
    for (let s = 1; s < steps; s += 1) if (near(p.x + ((q.x - p.x) * s) / steps, p.y + ((q.y - p.y) * s) / steps)) return true;
    return false;
  });
}

/** A text box's extent from where it is anchored: `anchor` start, middle or end at x, centred vertically on y. */
export function textBox(x: number, y: number, width: number, height: number, anchor: "start" | "middle" | "end"): Box {
  const x1 = anchor === "start" ? x : anchor === "end" ? x - width : x - width / 2;
  return { x1, x2: x1 + width, y1: y - height / 2, y2: y + height / 2 };
}

/**
 * A y axis centred on a base value (100) that is tight to the data: it reaches `headroom` times the largest distance from the
 * centre (1.2 gives a fifth of room beyond the largest mark), with gridlines every whole step of 1, 2, 5, 10 ... that give at most
 * `maxPerSide` of them each side. `ticks` are distances from the centre (negative, zero, positive).
 */
export function symmetricAxis(maxDeviation: number, headroom = 1.2, maxPerSide = 3): { bound: number; step: number; ticks: number[] } {
  const bound = Math.max(1, Number.isFinite(maxDeviation) ? maxDeviation : 1) * headroom;
  const step = ([1, 2, 5, 10, 20, 50, 100, 200] as const).find((s) => Math.floor(bound / s) <= maxPerSide) ?? 200;
  const n = Math.floor(bound / step);
  return { bound, step, ticks: Array.from({ length: 2 * n + 1 }, (_, i) => (i - n) * step) };
}
