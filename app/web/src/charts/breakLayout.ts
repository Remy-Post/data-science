import { FONT, textWidth } from "../lib/textWidth";
import { closeOn, type BreakReport } from "./breakData";
import { linear, polylineNear, symmetricAxis, textBox, toPoints, type Box, type LinearScale, type Point } from "./geometry";
import { signedPercent } from "./text";
import { MODEL_KEYS, type ModelKey } from "./types";

// Chart 10, the break (docs/v1/CHARTS.md): where every mark of the picture goes. Trading days are evenly spaced on each side of
// a gap that stands for the report, and the axis is broken there. In the gap: three fixed slots (B0, v0, options, left to right)
// with the claims' brackets, then the landing column, where the ink stroke falls from 100 to the first close after the report.
// Only the outcome is ink and it is the heaviest mark (a 4px stroke, a large end dot, and one ink hairline from the landing back
// across the three slots, so a reader sees whether the price landed inside each bracket); the claims are quieter and never move.

export const BREAK = {
  left: 40,
  leftPhone: 32,
  edge: 8,
  edgePhone: 4,
  top: 28,
  topPhone: 44,
  plot: 240,
  plotPhone: 230,
  below: 48,
  titleY: 12,
  /** Width of a bracket's slot, and of the room before the first and after the last. */
  slot: 76,
  slotPhone: 44,
  slotPad: 16,
  slotPadPhone: 6,
  /** Days shown before the report, and after it. */
  daysBefore: 20,
  daysBeforePhone: 5,
  daysAfter: 3,
  phoneBelow: 640,
  /** A label above a bracket's top mark: its distance from the mark's centre, and its line height. */
  labelLift: 13,
  labelLine: 14,
  /** The dashed empty slot of a source that made no prediction reaches this far either side of 100, as a share of the axis. */
  emptyReach: 0.3,
  /** Wide: the signed move is 2rem; a phone has less room: 1.5rem, and 1.25rem under 340px. */
  valuePx: 32,
  valuePxPhone: 24,
  valuePxNarrow: 20,
  narrowBelow: 340,
  /** The ink stroke is 4px; the dots at its ends 5px (before) and 10px (the landing) across; the hairline across the slots 1px. */
  strokeWidth: 4,
  dotBefore: 2.5,
  dotLanding: 5,
  hairline: 1,
} as const;

const font = (px: number, weight = 600) => FONT.sans(weight, px);
/** The signed move is the one large figure: Source Serif 4. */
const serif = (px: number) => `400 ${px}px "Source Serif 4", Georgia, serif`;
const NO_PREDICTION = "no prediction";

export type Slot = {
  key: ModelKey;
  /** The predicted size of the move in percentage points; null when this source made no prediction. */
  value: number | null;
  /** x of its bracket (the centre of its slot). */
  x: number;
  /** The bracket's two ends (top first), or null for an empty slot. */
  y1: number | null;
  y2: number | null;
  /** The dashed empty slot of a missing prediction. */
  empty: { y1: number; y2: number } | null;
  /** The label above the top mark: name and number only, or the name over "no prediction". One string a line, first line top. */
  label: { lines: string[]; x: number; y: number };
};

export type BreakLayout = {
  width: number;
  height: number;
  phone: boolean;
  plot: Box;
  x: (day: number) => number;
  y: LinearScale;
  xBefore: number;
  xAfter: number;
  bound: number;
  yTicks: { value: number; y: number }[];
  beforePath: string;
  afterPath: string;
  /** The 5px ink dot at 100 where the line ends, and the 10px dot at the landing. */
  before: Point;
  landing: Point;
  /** The typical day either side of 100, before the report; null when it is not known. */
  band: Box | null;
  slots: Slot[];
  /** The ink hairline at the landing level, from the landing leftwards across the three slots. */
  landingLine: { x1: number; x2: number; y: number };
  /** The ink stroke from 100 to the landing, at the landing column. */
  stroke: { x: number; yBase: number; yEnd: number; up: boolean };
  /** The signed move beside the stroke, in the serif. */
  move: { value: number; text: string; x: number; y: number; anchor: "start" | "end"; px: number };
  xTicks: { day: number; x: number; text: string; anchor: "start" | "middle" | "end" }[];
  /** The first day drawn. */
  firstDay: number;
};

const dayText = (day: number): string => (day > 0 ? `+${day}` : day < 0 ? `−${Math.abs(day)}` : "0");

function pathOf(points: readonly (Point | null)[]): string {
  let pen = false;
  return points
    .map((p) => {
      if (!p) {
        pen = false;
        return "";
      }
      const cmd = pen ? "L" : "M";
      pen = true;
      return `${cmd}${Math.round(p.x * 100) / 100} ${Math.round(p.y * 100) / 100}`;
    })
    .join("");
}

/** Which day labels the axis shows: in this order of priority, each kept only if it clears the ones already kept by 6px. */
export function pickDayLabels(order: readonly number[], x: (day: number) => number, measure: (t: string) => number = (t) => textWidth(t, font(12, 400))): number[] {
  const kept: { day: number; x: number; w: number }[] = [];
  for (const day of order) {
    const w = measure(dayText(day));
    const px = x(day);
    if (kept.every((k) => Math.abs(k.x - px) >= (k.w + w) / 2 + 6)) kept.push({ day, x: px, w });
  }
  return kept.sort((a, b) => a.x - b.x).map((k) => k.day);
}

/** What each source is called on the break: words, not codes. */
export const BREAK_NAMES: Record<ModelKey, string> = { B0: "History", v0: "Model", implied: "Options" };

/**
 * The label of a bracket: the name with the size, sign and unit ("History ±6.5%") on one line wide; the name over the size on a phone,
 * where three of them side by side would touch. An empty slot has the name over "no prediction" ("none" on a phone).
 */
export function slotLabel(key: ModelKey, value: number | null, phone: boolean): string[] {
  const name = BREAK_NAMES[key];
  if (value === null) return [name, phone ? "none" : NO_PREDICTION];
  const size = `±${value.toFixed(1)}%`;
  return phone ? [name, size] : [`${name} ${size}`];
}

/**
 * Raises labels that would touch an earlier one (their widths overlapping, within `line` px vertically) by one line at a time,
 * from the left, so a crowded set of labels stays readable. `boxes` are labels' extents; returns the lift of each, in lines.
 */
export function liftOverlaps(boxes: readonly Box[], line: number): number[] {
  const placed: Box[] = [];
  return boxes.map((box) => {
    let lift = 0;
    const clash = (b: Box, dy: number) => b.x1 < box.x2 + 4 && box.x1 < b.x2 + 4 && Math.abs(b.y1 - (box.y1 - dy)) < line;
    while (placed.some((b) => clash(b, lift * line)) && lift < 6) lift += 1;
    placed.push({ x1: box.x1, x2: box.x2, y1: box.y1 - lift * line, y2: box.y2 - lift * line });
    return lift;
  });
}

export function layoutBreak(report: BreakReport, width: number, phone: boolean): BreakLayout {
  const path = report.price_path;
  const first = phone ? -BREAK.daysBeforePhone : -BREAK.daysBefore;
  const last = BREAK.daysAfter;
  const days = path.filter((p) => p.day >= first && p.day <= last);

  // What each source said, in percentage points (predictions are sizes of move), in the fixed order B0, v0, options.
  const claims = MODEL_KEYS.map((key) => {
    const raw = key === "implied" ? report.implied : (report.predictions[key] ?? null);
    return { key, value: raw === null ? null : toPoints(raw) };
  });
  const sigma = report.sigma20_preclose === null ? null : toPoints(report.sigma20_preclose);
  const base = closeOn(path, -1) ?? 100;
  const closeZero = closeOn(path, 0) ?? base;
  const deviations = [...days.flatMap((d) => (d.close === null ? [] : [Math.abs(d.close - 100)])), ...claims.flatMap((c) => (c.value === null ? [] : [c.value])), ...(sigma === null ? [] : [sigma])];
  const axis = symmetricAxis(Math.max(...deviations, 0));

  const px = phone ? (width >= BREAK.narrowBelow ? BREAK.valuePxPhone : BREAK.valuePxNarrow) : BREAK.valuePx;
  // The room after the landing is the signed move this report has, not the widest it could be: a phone has none to spare.
  const moveText = signedPercent((closeZero / base - 1) * 100);
  const labelRoom = textWidth(moveText, serif(px)) + 16;
  const left = phone ? BREAK.leftPhone : BREAK.left;
  const right = Math.max(left + 120, width - (phone ? BREAK.edgePhone : BREAK.edge));
  const top = phone ? BREAK.topPhone : BREAK.top;
  const bottom = top + (phone ? BREAK.plotPhone : BREAK.plot);
  const plot: Box = { x1: left, x2: right, y1: top, y2: bottom };
  const y = linear([100 - axis.bound, 100 + axis.bound], [bottom, top]);

  // A slot is as wide as the widest label it could ever carry, whatever this report predicted, so the slots never move between reports.
  const labelWidth = phone ? Math.max(textWidth("Options", font(12, 600)), textWidth("±00.0%", font(12, 600)), textWidth("none", font(12, 400))) : Math.max(textWidth("Options ±00.0%", font(12, 600)), textWidth(NO_PREDICTION, font(12, 400)));
  const slot = phone ? Math.max(BREAK.slotPhone, labelWidth + 2) : Math.max(BREAK.slot, labelWidth + 8);
  const pad = phone ? BREAK.slotPadPhone : BREAK.slotPad;
  const gap = 2 * pad + 3 * slot;
  const preSteps = -1 - first;
  const dPre = Math.max(2, (right - left - gap - labelRoom) / preSteps);
  const dPost = labelRoom / last;
  const xBefore = left + preSteps * dPre;
  const xAfter = xBefore + gap;
  const x = (day: number): number => (day < 0 ? left + (day - first) * dPre : xAfter + day * dPost);

  const pt = (p: (typeof days)[number]): Point | null => (p.close === null ? null : { x: x(p.day), y: y(p.close) });
  const beforeLine = days.filter((p) => p.day < 0).map(pt);
  const afterLine = days.filter((p) => p.day >= 0).map(pt);
  const y100 = y(100);
  const band: Box | null = sigma === null ? null : { x1: left, x2: xBefore, y1: y(100 + sigma), y2: y(100 - sigma) };

  // The slots: B0, v0, options from left to right, always.
  const reach = axis.bound * BREAK.emptyReach;
  const draft = claims.map((c, k) => {
    const sx = xBefore + pad + slot * (k + 0.5);
    const y1 = c.value === null ? null : y(100 + c.value);
    const y2 = c.value === null ? null : y(100 - c.value);
    const empty = c.value === null ? { y1: y(100 + reach), y2: y(100 - reach) } : null;
    const lines = slotLabel(c.key, c.value, phone);
    const topY = y1 ?? empty?.y1 ?? y100;
    // The label's last line sits above the top mark; an empty slot's name sits above its "no prediction".
    const baseline = topY - BREAK.labelLift;
    const w = Math.max(...lines.map((l) => textWidth(l, font(12, 600))));
    return { c, sx, y1, y2, empty, lines, baseline, w };
  });
  const boxes = draft.map((d) => textBox(d.sx, d.baseline - ((d.lines.length - 1) * BREAK.labelLine) / 2, d.w, d.lines.length * BREAK.labelLine, "middle"));
  const lifts = liftOverlaps(boxes, BREAK.labelLine);
  const slots: Slot[] = draft.map((d, k) => {
    const lift = (lifts[k] ?? 0) * BREAK.labelLine;
    const firstY = d.baseline - lift - (d.lines.length - 1) * BREAK.labelLine;
    return {
      key: d.c.key,
      value: d.c.value,
      x: d.sx,
      y1: d.y1,
      y2: d.y2,
      empty: d.empty,
      label: { lines: d.lines, x: d.sx, y: firstY },
    };
  });

  // The outcome: the ink stroke from 100 to the landing, and the signed move beside it in the serif, to its right where that
  // is clear of the line, else beyond the stroke's end, else to its left.
  const yEnd = y(closeZero);
  const up = closeZero > base;
  const move = (closeZero / base - 1) * 100;
  const text = signedPercent(move);
  const valueW = textWidth(text, serif(px));
  const mid = (y100 + yEnd) / 2;
  const lineAfter = afterLine.flatMap((p) => (p ? [p] : []));
  const candidates: { x: number; y: number; anchor: "start" | "end" }[] = [
    { x: xAfter + 12, y: mid, anchor: "start" },
    { x: xAfter + 12, y: up ? yEnd - px / 2 - 4 : yEnd + px / 2 + 4, anchor: "start" },
    { x: xAfter - 12, y: mid, anchor: "end" },
  ];
  const clear = (c: (typeof candidates)[number]) => {
    const area = textBox(c.x, c.y, valueW, px + 4, c.anchor);
    return area.x1 >= left && area.x2 <= width - 2 && area.y1 >= top - 2 && area.y2 <= bottom + 2 && !polylineNear(lineAfter, area, 3);
  };
  const place = candidates.find(clear) ?? { x: xAfter + 12, y: mid, anchor: "start" as const };

  const order = [-1, 0, 3, -5, -10, -20, -15, 1, 2];
  const shown = pickDayLabels(order.filter((d) => d >= first && d <= last), x);
  return {
    width,
    height: bottom + BREAK.below,
    phone,
    plot,
    x,
    y,
    xBefore,
    xAfter,
    bound: axis.bound,
    yTicks: axis.ticks.map((t) => ({ value: 100 + t, y: y(100 + t) })),
    beforePath: pathOf(beforeLine),
    afterPath: pathOf(afterLine),
    before: { x: xBefore, y: y100 },
    landing: { x: xAfter, y: yEnd },
    band,
    slots,
    landingLine: { x1: xBefore + 2, x2: xAfter - BREAK.dotLanding, y: yEnd },
    stroke: { x: xAfter, yBase: y100, yEnd, up },
    move: { value: move, text, x: place.x, y: place.y, anchor: place.anchor, px },
    xTicks: shown.map((day) => {
      const half = textWidth(dayText(day), font(12, 400)) / 2;
      const at = x(day);
      return { day, x: at, text: dayText(day), anchor: at + half > width - 1 ? ("end" as const) : at - half < 1 ? ("start" as const) : ("middle" as const) };
    }),
    firstDay: first,
  };
}
