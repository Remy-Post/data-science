import { FONT, textWidth } from "../lib/textWidth";
import { closeOn, type BreakReport } from "./breakData";
import { dodge, divergingTicks, linear, niceBound, polylineNear, textBox, toPoints, type Box, type LinearScale, type Point } from "./geometry";
import { signedPercent } from "./text";
import { MODELS, MODEL_KEYS, type ModelKey } from "./types";

// Chart 10, the break: where every line, bracket, band and label goes. The x axis is trading days, evenly spaced before the
// report and after it, with a gap between day -1 and day 0 that stands for the report itself (the axis is broken there and
// says so). The three brackets of what each source expected stand in that gap, centred on 100; the realized move is the ink
// bar where the line resumes.

export const BREAK = {
  left: 40,
  /** The right edge kept clear when nothing sits beyond it. */
  edge: 4,
  /** Gap between the plot's right edge and the labels, and the labels' own padding. */
  labelGap: 14,
  top: 28,
  plot: 360,
  plotPhone: 280,
  below: 56,
  titleY: 12,
  /** The break lives in a gap of this many px between day -1 and day 0: a lane per source and room beside them. */
  laneSpace: 44,
  laneSpacePhone: 22,
  /** Wide screens spend at most this on the gap. */
  gapMax: 300,
  /** Days shown before the report. */
  daysBefore: 20,
  daysBeforePhone: 10,
  daysAfter: 3,
  phoneBelow: 640,
  /** Label line spacing: a one-line label (wide) and a two-line label (phone). */
  gapOneLine: 16,
  gapTwoLines: 38,
} as const;

const font = (px: number, weight = 600) => FONT.sans(weight, px);
/** The realized move is the one large figure of the chart: Source Serif 4, 24px wide and 20px on a phone. */
const SERIF = (px: number) => `400 ${px}px "Source Serif 4", Georgia, serif`;
export const VALUE_PX = { wide: 24, phone: 20 } as const;

export type Lane = {
  key: ModelKey;
  /** The predicted size of the move in percentage points; null when this source made no prediction. */
  value: number | null;
  /** x of its bracket. */
  x: number;
  /** The bracket's two ends in y (top end first); null with no prediction. */
  y1: number | null;
  y2: number | null;
  /** The label in the right margin, one string a line; and a hairline from the bracket's top end to it. */
  label: { lines: string[]; x: number; y: number; missing: boolean };
  leader: { x1: number; y1: number; x2: number; y2: number } | null;
};

export type BreakLayout = {
  width: number;
  height: number;
  phone: boolean;
  plot: Box;
  x: (offset: number) => number;
  y: LinearScale;
  xBefore: number;
  xAfter: number;
  bound: number;
  yTicks: { value: number; y: number }[];
  beforePath: string;
  afterPath: string;
  before: Point | null;
  after: Point | null;
  band: Box | null;
  bandLabel: { text: string; x: number; y: number } | null;
  lanes: Lane[];
  realized: { x: number; yBase: number; yEnd: number; move: number; up: boolean; label: { lines: string[]; x: number; y: number; anchor: "start" | "middle" | "end"; inMargin: boolean }; leader: { x1: number; y1: number; x2: number; y2: number } | null };
  xTicks: { offset: number; x: number; text: string }[];
  breakLabel: { text: string; x: number; y: number };
  /** The days drawn: from this offset to +3. */
  firstDay: number;
};

const dayText = (offset: number): string => (offset > 0 ? `+${offset}` : offset < 0 ? `−${Math.abs(offset)}` : "0");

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
export function pickDayLabels(order: readonly number[], x: (offset: number) => number, measure: (t: string) => number = (t) => textWidth(t, font(12, 400))): number[] {
  const kept: { offset: number; x: number; w: number }[] = [];
  for (const offset of order) {
    const w = measure(dayText(offset));
    const px = x(offset);
    if (kept.every((k) => Math.abs(k.x - px) >= (k.w + w) / 2 + 6)) kept.push({ offset, x: px, w });
  }
  return kept.sort((a, b) => a.x - b.x).map((k) => k.offset);
}

const nameOf = (key: ModelKey): string => MODELS[key].name;
const missingText = (key: ModelKey): string => (key === "implied" ? "no estimate" : "no prediction");

/** The text of a source's label: wide "Options, 8.9% either way"; phone two lines, "Options" and "8.9% either way". */
export function laneLabel(key: ModelKey, value: number | null, phone: boolean): string[] {
  const what = value === null ? missingText(key) : `${value.toFixed(1)}% either way`;
  return phone ? [nameOf(key), what] : [`${nameOf(key)}, ${what}`];
}

export function layoutBreak(report: BreakReport, width: number, phone: boolean): BreakLayout {
  const first = phone ? -BREAK.daysBeforePhone : -BREAK.daysBefore;
  const last = BREAK.daysAfter;
  const days = report.price_path.filter((p) => p.offset >= first && p.offset <= last);

  // What each source said, in percentage points (predictions are sizes of move).
  const asked = MODEL_KEYS.map((key) => {
    const raw = key === "implied" ? report.implied : (report.predictions[key] ?? null);
    return { key, value: raw === null ? null : toPoints(raw) };
  });
  // The tallest bracket stands leftmost and a source with no prediction last: every hairline from a bracket's top to its
  // label then runs over shorter brackets only, so no leader crosses a bracket.
  const claims = [...asked].sort((a, b) => (a.value === null ? 1 : 0) - (b.value === null ? 1 : 0) || (b.value ?? 0) - (a.value ?? 0));
  const sigma = report.sigma20 === null ? null : toPoints(report.sigma20);
  const base = closeOn(report, -1) ?? 100;
  const closeZero = closeOn(report, 0) ?? base;
  const deviations = [...days.flatMap((d) => (d.close === null ? [] : [Math.abs(d.close - 100)])), ...claims.flatMap((c) => (c.value === null ? [] : [c.value])), ...(sigma === null ? [] : [sigma])];
  // A symmetric window around 100, so the brackets (centred on 100) read as centred; room for the labels beyond the data.
  const bound = niceBound(Math.max(1, ...deviations) * 1.08, 3);

  const labelLines = claims.map((c) => laneLabel(c.key, c.value, phone));
  const labelWidth = Math.max(...labelLines.flatMap((lines) => lines.map((l) => textWidth(l, font(12, 600)))), phone ? textWidth("−00.0%", SERIF(VALUE_PX.phone)) : 0);
  const right = Math.max(BREAK.left + 60, width - BREAK.labelGap - labelWidth - BREAK.edge);
  const top = BREAK.top;
  const bottom = top + (phone ? BREAK.plotPhone : BREAK.plot);
  const plot: Box = { x1: BREAK.left, x2: right, y1: top, y2: bottom };
  const y = linear([100 - bound, 100 + bound], [bottom, top]);

  const space = phone ? BREAK.laneSpacePhone : BREAK.laneSpace;
  const preSteps = -1 - first;
  const steps = preSteps + last;
  // The gap holds three lanes and a lane's width on each side; on a wide screen it also takes a share of the plot.
  const gapMin = 3 * space + (phone ? 12 : 24);
  const gap = phone ? gapMin : Math.min(BREAK.gapMax, Math.max(gapMin, (right - BREAK.left) * 0.3));
  const d = Math.max(2, (right - BREAK.left - gap) / steps);
  const xBefore = BREAK.left + preSteps * d;
  const xAfter = xBefore + gap;
  const x = (offset: number): number => (offset < 0 ? BREAK.left + (offset - first) * d : xAfter + offset * d);

  const pt = (p: (typeof days)[number]): Point | null => (p.close === null ? null : { x: x(p.offset), y: y(p.close) });
  const beforePoints = days.filter((p) => p.offset < 0).map(pt);
  const afterPoints = days.filter((p) => p.offset >= 0).map(pt);
  const y100 = y(100);

  const band: Box | null = sigma === null ? null : { x1: BREAK.left, x2: xBefore, y1: y(100 + sigma), y2: y(100 - sigma) };
  let bandLabel: BreakLayout["bandLabel"] = null;
  if (band && sigma !== null) {
    const text = `One typical day, ${sigma.toFixed(1)}% either way`;
    const w = textWidth(text, font(12, 400));
    if (band.x2 - band.x1 >= w + 16) {
      const line = beforePoints.flatMap((p) => (p ? [p] : []));
      const candidates = [band.y1 - 9, band.y2 + 11].map((cy) => ({ x: BREAK.left + 6, y: cy }));
      const free = candidates.find((c) => c.y > top + 6 && c.y < bottom - 6 && !polylineNear(line, textBox(c.x, c.y, w, 12, "start"), 3));
      bandLabel = free ? { text, ...free } : null;
    }
  }

  // The brackets: three lanes in the gap, in the order of the legend.
  const lanesRaw = claims.map((c, k) => {
    const lx = xBefore + (gap * (k + 1)) / 4;
    const y1 = c.value === null ? null : y(100 + c.value);
    const y2 = c.value === null ? null : y(100 - c.value);
    return { c, lx, y1, y2 };
  });
  const labelX = right + BREAK.labelGap;
  const spacing = phone ? BREAK.gapTwoLines : BREAK.gapOneLine;
  const lineH = 15;
  const yEnd = y(closeZero);
  const up = closeZero > base;
  const move = (closeZero / base - 1) * 100;
  const text = signedPercent(move);
  // On a phone the realized value is named in the margin with the sources (there is no room beside the bar); wide, it sits beside the bar.
  const natural = [...lanesRaw.map((l) => l.y1 ?? y100), ...(phone ? [yEnd] : [])];
  const centres = dodge(natural, spacing, top + (phone ? 14 : 7), bottom - (phone ? 14 : 7));
  const lanes: Lane[] = lanesRaw.map((l, k) => {
    const lines = labelLines[k] ?? [];
    const cy = centres[k] ?? y100;
    return {
      key: l.c.key,
      value: l.c.value,
      x: l.lx,
      y1: l.y1,
      y2: l.y2,
      label: { lines, x: labelX, y: cy - ((lines.length - 1) * lineH) / 2, missing: l.c.value === null },
      leader: l.y1 === null ? null : { x1: l.lx + 6, y1: l.y1, x2: labelX - 5, y2: cy },
    };
  });
  const realizedCentre = phone ? (centres[lanesRaw.length] ?? yEnd) : yEnd;

  // The realized move: an ink bar from 100 to the first close after, where the line resumes. Its value sits beside the bar
  // where no line or bracket is: right of it at mid-height, else beyond its end.
  const valuePx = phone ? VALUE_PX.phone : VALUE_PX.wide;
  const valueW = textWidth(text, SERIF(valuePx));
  const afterLine = afterPoints.flatMap((p) => (p ? [p] : []));
  const beforeLine = beforePoints.flatMap((p) => (p ? [p] : []));
  const bracketLines = lanes.flatMap((l) => (l.y1 === null || l.y2 === null ? [] : [[{ x: l.x, y: l.y1 }, { x: l.x, y: l.y2 }]]));
  const mid = (y100 + yEnd) / 2;
  const sideLines = [text];
  const candidates: { x: number; y: number; anchor: "start" | "end" | "middle" }[] = [
    { x: xAfter + 12, y: mid, anchor: "start" },
    { x: xAfter + 12, y: up ? yEnd - valuePx / 2 - 4 : yEnd + valuePx / 2 + 4, anchor: "start" },
    { x: xAfter - 12, y: mid, anchor: "end" },
  ];
  const clear = (c: (typeof candidates)[number]) => {
    const box = textBox(c.x, c.y, valueW, valuePx + 4, c.anchor);
    const inside = box.x1 >= BREAK.left && box.x2 <= right + 2 && box.y1 >= top - 2 && box.y2 <= bottom + 2;
    return inside && !polylineNear(afterLine, box, 3) && !polylineNear(beforeLine, box, 3) && !bracketLines.some((seg) => polylineNear(seg, box, 3));
  };
  const place = candidates.find(clear) ?? { x: xAfter + 12, y: mid, anchor: "start" as const };

  const order = [-1, 0, 3, -10, -5, -20, -15, 1, 2];
  const shown = pickDayLabels(order.filter((o) => o >= first && o <= last), x);
  return {
    width,
    height: bottom + BREAK.below,
    phone,
    plot,
    x,
    y,
    xBefore,
    xAfter,
    bound,
    yTicks: divergingTicks(bound, 3).map((t) => ({ value: 100 + t, y: y(100 + t) })),
    beforePath: pathOf(beforePoints),
    afterPath: pathOf(afterPoints),
    before: days.some((p) => p.offset === -1) && closeOn(report, -1) !== null ? { x: xBefore, y: y(base) } : null,
    after: closeOn(report, 0) !== null ? { x: xAfter, y: yEnd } : null,
    band,
    bandLabel,
    lanes,
    realized: {
      x: xAfter,
      yBase: y(base),
      yEnd,
      move,
      up,
      label: phone ? { lines: ["Realized", text], x: labelX, y: realizedCentre - lineH / 2, anchor: "start", inMargin: true } : { lines: sideLines, x: place.x, y: place.y, anchor: place.anchor, inMargin: false },
      leader: phone ? { x1: xAfter + 8, y1: yEnd, x2: labelX - 5, y2: realizedCentre } : null,
    },
    xTicks: shown.map((offset) => ({ offset, x: x(offset), text: dayText(offset) })),
    breakLabel: { text: "Report", x: (xBefore + xAfter) / 2, y: bottom + 18 },
    firstDay: first,
  };
}
