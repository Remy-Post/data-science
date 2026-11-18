import { NBSP, formatCount } from "../lib/format";
import { linear, type LinearScale } from "./geometry";
import { splitSpans, yearSpan, type EventRow, type Split } from "./events";

// The time split of the story's "models" chapter: one bar from the first year of the history to the last, cut where each part
// begins, with the number of reports in each part. The pure part: the parts, their years and counts, where every mark goes, and
// the finding. The chart itself is TimeSplit.tsx.

/** What each part is for, in the words of the plan (training to 2021, validation 2022 to 2023, the final test from 2024). */
export const PART_NAME: Record<Split, string> = { train: "Training", val: "Validation", test: "Sealed test" };

/** One part of the bar. `from` and `to` are years on the axis: the part covers [from, to), so `to` is the first year of what follows. */
export type Part = {
  split: Split;
  name: string;
  n: number;
  /** The first and last calendar year with a report in this part. */
  firstYear: number;
  lastYear: number;
  from: number;
  to: number;
  /** This part's share of all the reports, in percent. */
  share: number;
};

/**
 * The parts, in time order, from the events themselves: a part exists when it has reports, begins in the year of its first
 * report and runs to the year its successor begins (the last one to the end of its own last year). Nothing about the cut-offs is
 * assumed: if the payload had no validation years, the training bar would run to the first test year.
 */
export function timeParts(rows: readonly EventRow[]): Part[] {
  const spans = splitSpans(rows);
  const total = rows.length;
  return spans.map((s, k) => {
    const next = spans[k + 1];
    const n = rows.filter((r) => r.split === s.split).length;
    return { split: s.split, name: PART_NAME[s.split], n, firstYear: s.first, lastYear: s.last, from: s.first, to: next ? next.first : s.last + 1, share: total === 0 ? 0 : (n / total) * 100 };
  });
}

/** The years the parts span, as the axis covers them: from the first year to the end of the last. */
export function timeDomain(rows: readonly EventRow[]): readonly [number, number] {
  const { first, last } = yearSpan(rows);
  return [first, last + 1];
}

/** "2004 to 2021", or "2022" for a single year. */
export function yearsText(p: Pick<Part, "firstYear" | "lastYear">): string {
  return p.firstYear === p.lastYear ? String(p.firstYear) : `${p.firstYear} to ${p.lastYear}`;
}

/** "5,129 reports": the count with its noun, bound by a non-breaking space. */
export const reportsText = (n: number): string => `${formatCount(n)}${NBSP}${n === 1 ? "report" : "reports"}`;

/**
 * The title: what each part is for and how many reports it holds. The test years are described as held back for the final
 * test, which is the plan's rule, not a claim about any model.
 */
export function timeSplitFinding(parts: readonly Pick<Part, "split" | "n">[]): string {
  const n = (split: Split): number => parts.find((p) => p.split === split)?.n ?? 0;
  const [train, val, test] = [n("train"), n("val"), n("test")];
  if (train + val + test === 0) return "There are no earnings reports to split.";
  const held = `${formatCount(test)} ${test === 1 ? "is" : "are"} held back for the final test`;
  if (train > 0 && val > 0 && test > 0) return `Models learn from ${reportsText(train)}, are compared on ${formatCount(val)}, and ${held}.`;
  if (train > 0 && val > 0) return `Models learn from ${reportsText(train)} and are compared on ${formatCount(val)}; none are held back for a final test.`;
  if (train > 0 && test > 0) return `Models learn from ${reportsText(train)}; none are set aside for comparison, and ${held}.`;
  if (train > 0) return `All ${reportsText(train)} ${train === 1 ? "is" : "are"} in the training years: none are set aside for comparison or a final test.`;
  const left = val + test;
  return `No reports fall in the training years. ${reportsText(left)} ${left === 1 ? "is" : "are"} left for comparison and the final test.`;
}

/** Layout constants, CSS px. */
export const SPLIT = { bar: 40, top: 8, tick: 4, labelY: 20, below: 36 } as const;

export type SplitLayout = {
  height: number;
  /** The one scale: years to px. */
  x: LinearScale;
  plot: { x1: number; x2: number; y1: number; y2: number };
  /** Each part's rectangle on the bar. */
  segments: { part: Part; x1: number; x2: number }[];
  /** Year ticks on the axis under the bar: every five years that fall inside it. */
  ticks: { year: number; x: number; anchor: "start" | "middle" | "end" }[];
};

/** The years that carry a tick: every multiple of five inside the axis (2005, 2010 ... 2025 for 2004 to 2026). */
export function yearTicksOf(domain: readonly [number, number]): number[] {
  const [lo, hi] = domain;
  const out: number[] = [];
  for (let y = Math.ceil(lo / 5) * 5; y <= hi; y += 5) out.push(y);
  return out;
}

/**
 * Where everything goes at width `width`: the bar spans the plot, one scale from the first year to the end of the last, the parts
 * are cut where the data says, and a tick every five years. A tick label never leaves the plot's edges.
 */
export function layoutTimeSplit(rows: readonly EventRow[], width: number): SplitLayout {
  const domain = timeDomain(rows);
  const plot = { x1: 0, x2: Math.max(0, width), y1: SPLIT.top, y2: SPLIT.top + SPLIT.bar };
  const x = linear(domain, [plot.x1, plot.x2]);
  const parts = timeParts(rows);
  const segments = parts.map((part) => ({ part, x1: x(part.from), x2: x(part.to) }));
  const ticks = yearTicksOf(domain).map((year) => {
    const px = x(year);
    // A label wider than the room to an edge is set against that edge (a four-digit label is about 30px wide).
    const anchor: "start" | "middle" | "end" = px < 18 ? "start" : px > plot.x2 - 18 ? "end" : "middle";
    return { year, x: px, anchor };
  });
  return { height: plot.y2 + SPLIT.tick + SPLIT.below, x, plot, segments, ticks };
}
