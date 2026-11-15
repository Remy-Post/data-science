import { describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures";
import { RUNNING, RUNNING_HEIGHT, layoutRunning, runningHit, seriesPath, shortDay } from "./running";
import type { LiveReport } from "./types";

const SESSIONS = FIXTURES.meta.live_window.session_dates;

describe("the session list", () => {
  it("is the API's list: as long as the count it states, in date order, with Thanksgiving closed", () => {
    expect(SESSIONS).toHaveLength(FIXTURES.meta.live_window.sessions);
    expect([...SESSIONS].sort()).toEqual(SESSIONS);
    expect(SESSIONS).not.toContain("2026-11-26");
    expect(SESSIONS[0]).toBe("2026-11-04");
    expect(SESSIONS[SESSIONS.length - 1]).toBe("2026-12-11");
  });
});

describe("seriesPath", () => {
  it("draws straight segments between the points", () => {
    expect(seriesPath([{ x: 10, y: 50 }, { x: 20, y: 40 }, { x: 30, y: 45 }])).toBe("M10 50L20 40L30 45");
  });
  it("draws straight, not stepped, across sessions that added no report", () => {
    expect(seriesPath([{ x: 10, y: 50 }, { x: 30, y: 40 }])).toBe("M10 50L30 40");
  });
  it("breaks the line at a gap and starts it again after it", () => {
    expect(seriesPath([{ x: 10, y: 50 }, null, { x: 30, y: 40 }, { x: 40, y: 41 }])).toBe("M10 50M30 40L40 41");
  });
  it("is empty for no points", () => {
    expect(seriesPath([])).toBe("");
  });
});

describe("shortDay", () => {
  it("writes an axis label", () => {
    expect(shortDay("2026-11-09")).toBe("Nov 9");
    expect(shortDay("2026-12-11")).toBe("Dec 11");
  });
});

describe("layoutRunning, one hand-made day at 300px", () => {
  const sessions = ["2026-11-05", "2026-11-06", "2026-11-09"];
  const points = [{ reaction_day: "2026-11-06", n: 3, mae: { B0: 0.02, v0: 0.03, implied: 0.04 } }];
  const l = layoutRunning(points, sessions, 300, false);
  it("runs the y axis from zero to the largest score plus 8% headroom, rounded up to a whole point, 240px tall", () => {
    // The largest score is 4.00; 4.32 rounds up to 5, so a line at 4 does not sit on the top gridline.
    expect(l.upper).toBe(5);
    expect(l.yTicks).toEqual([1, 2, 3, 4, 5]);
    expect(l.plot).toEqual({ left: 36, right: 208, top: 36, bottom: 276 });
    expect(l.plot.bottom - l.plot.top).toBeGreaterThanOrEqual(240);
    expect(l.height).toBe(RUNNING_HEIGHT);
    expect(l.x(0)).toBe(36);
    expect(l.x(2)).toBe(208);
    expect(l.y(0)).toBe(276);
    expect(l.y(5)).toBe(36);
  });
  it("puts each mark at its session and score", () => {
    const d = l.days[0]!;
    expect(d.index).toBe(1);
    expect(d.x).toBe(36 + 86);
    expect(d.values.B0!.y).toBeCloseTo(276 - (2 / 5) * 240, 8);
    expect(d.values.implied!.y).toBeCloseTo(276 - (4 / 5) * 240, 8);
  });
  it("names each line in the right margin, 8px past the plot's edge, with a hairline from its last point", () => {
    const b0 = l.series.find((s) => s.key === "B0")!;
    expect(b0.label.text).toBe("B0 2.00");
    expect(b0.label.x).toBe(l.plot.right + 8);
    expect(b0.label.leader).toEqual({ x1: l.days[0]!.x + 6, y1: b0.points[0]!.y, x2: l.plot.right + 4, y2: b0.label.y });
  });
  it("shades through the right edge while the common set has not reached twenty reports", () => {
    expect(l.tooFew).toEqual({ x1: 36, x2: 208 });
  });
  it("makes every session a tick and labels the first day with data", () => {
    expect(l.sessionTicks).toEqual([36, 122, 208]);
    expect(l.xTicks).toEqual([{ text: "Nov 6", x: 122 }, { text: "Nov 9", x: 208 }]);
  });
});

describe("layoutRunning, gaps and days it cannot place", () => {
  const sessions = ["2026-11-05", "2026-11-06", "2026-11-09", "2026-11-10"];
  const full = (d: string, n: number) => ({ reaction_day: d, n, mae: { B0: 0.02, v0: 0.03, implied: 0.04 } });
  it("leaves a gap, not a zero, for a predictor with no score on a day", () => {
    const l = layoutRunning([full("2026-11-05", 1), { reaction_day: "2026-11-06", n: 2, mae: { B0: 0.025, implied: 0.035 } }, full("2026-11-09", 3)], sessions, 600, true);
    expect(l.days[1]!.values.v0).toBeNull();
    const v0 = l.series.find((s) => s.key === "v0")!;
    expect(v0.points.map((p) => p.day)).toEqual(["2026-11-05", "2026-11-09"]);
    expect(v0.path.match(/M/g)).toHaveLength(2);
    expect(l.series.find((s) => s.key === "B0")!.path.match(/M/g)).toHaveLength(1);
  });
  it("does not let a missing score pull the axis to zero or move the other lines", () => {
    const l = layoutRunning([{ reaction_day: "2026-11-05", n: 1, mae: { B0: 0.02 } }], sessions, 600, true);
    expect(l.upper).toBe(3);
    expect(l.series.find((s) => s.key === "v0")!.points).toEqual([]);
  });
  it("reports a scored day outside the session list instead of dropping it", () => {
    const l = layoutRunning([full("2026-11-05", 1), full("2026-11-30", 2)], sessions, 600, true);
    expect(l.unplaced).toEqual(["2026-11-30"]);
  });
  it("has nothing unplaced on the real payload", () => {
    expect(layoutRunning(FIXTURES.live.running_error, SESSIONS, 600, true).unplaced).toEqual([]);
  });
});

describe("layoutRunning on the real payload", () => {
  it("leaves headroom: the highest line (3.97) is a gridline below the top", () => {
    const real = layoutRunning(FIXTURES.live.running_error, SESSIONS, 600, true);
    const highest = Math.max(...real.days.flatMap((d) => [d.values.B0, d.values.v0, d.values.implied].map((v) => v?.value ?? 0)));
    expect(highest).toBeGreaterThan(3.9);
    expect(real.upper).toBeGreaterThan(highest);
    expect(real.y(highest) - real.plot.top).toBeGreaterThan(20);
  });
  const sessions = SESSIONS;
  const l = layoutRunning(FIXTURES.live.running_error, sessions, 300, false);
  it("has a mark for every report day, at the right session", () => {
    expect(l.days.map((d) => d.day)).toEqual(FIXTURES.live.running_error.map((p) => p.reaction_day));
    for (const d of l.days) expect(sessions[d.index]).toBe(d.day);
  });
  it("leaves the days to come as empty room on a wide chart: the last mark is well left of the right edge", () => {
    const wide = layoutRunning(FIXTURES.live.running_error, sessions, 700, true);
    expect(wide.sessions).toHaveLength(27);
    expect(wide.days[wide.days.length - 1]!.x).toBeLessThan(wide.plot.right - 200);
  });
  it("below 480px covers the sessions with data plus two empty ones, and draws only the end marks", () => {
    expect(l.sessions).toHaveLength(8 + 2);
    expect(l.series.every((s) => s.marks.length === 1 && s.marks[0]!.day === "2026-11-13")).toBe(true);
    const wide = layoutRunning(FIXTURES.live.running_error, sessions, 480, true);
    expect(wide.series.every((s) => s.marks.length === FIXTURES.live.running_error.length)).toBe(true);
  });
  it("shows the cumulative scores the payload carries, in percentage points", () => {
    const last = FIXTURES.live.running_error[FIXTURES.live.running_error.length - 1]!;
    for (const s of l.series) expect(s.label.value).toBeCloseTo((last.mae[s.key] ?? NaN) * 100, 8);
  });
  it("keeps every end label wholly inside the right margin, at every width and wherever the last day falls", () => {
    const late = layoutRunning([{ reaction_day: "2026-12-11", n: 3, mae: { B0: 0.02, v0: 0.03, implied: 0.04 } }], SESSIONS, 480, true);
    for (const s of late.series) {
      expect(s.label.anchor).toBe("start");
      expect(s.label.x).toBeGreaterThan(late.plot.right);
      expect(s.label.x + 80).toBeLessThanOrEqual(480);
    }
    for (const width of [280, 320, 350, 390, 720]) {
      const at = layoutRunning(FIXTURES.live.running_error, sessions, width, width >= 480);
      for (const s of at.series) {
        expect(s.label.x).toBeGreaterThan(at.plot.right);
        expect(s.label.x + 80).toBeLessThanOrEqual(width);
      }
    }
  });
  it("keeps the end labels at least 14px apart", () => {
    const ys = l.series.map((s) => s.label.y).sort((a, b) => a - b);
    expect(ys[1]! - ys[0]!).toBeGreaterThanOrEqual(RUNNING.labelGap);
    expect(ys[2]! - ys[1]!).toBeGreaterThanOrEqual(RUNNING.labelGap);
  });
  it("labels the first day with data and every Monday where the labels do not touch", () => {
    expect(l.xTicks.map((t) => t.text)).toEqual(["Nov 5", "Nov 9", "Nov 16"]);
    const phone = layoutRunning(FIXTURES.live.running_error, sessions, 390, false);
    expect(phone.xTicks.map((t) => t.text)).toEqual(["Nov 5", "Nov 9", "Nov 16"]);
    const xs = l.xTicks.map((t) => t.x);
    for (let i = 1; i < xs.length; i += 1) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(36);
  });
  it("labels every week, and the first day with data, when the chart is wide enough", () => {
    const wide = layoutRunning(FIXTURES.live.running_error, sessions, 1152, true);
    expect(wide.xTicks.map((t) => t.text)).toEqual(["Nov 5", "Nov 9", "Nov 16", "Nov 23", "Nov 30", "Dec 7"]);
  });
  it("labels the first data day and every Monday at 390, 768 and 1440 (Nov 9 included)", () => {
    for (const [width, wide] of [[350, false], [720, true], [720, false], [1100, true]] as const) {
      const labels = layoutRunning(FIXTURES.live.running_error, sessions, width, wide).xTicks.map((t) => t.text);
      expect(labels).toContain("Nov 5");
      expect(labels).toContain("Nov 9");
    }
  });
  it("stops the shaded region where the common set reaches twenty reports when it does", () => {
    const ranked = FIXTURES.liveEdge["Twenty or more reports (ranked)"];
    const rl = layoutRunning(ranked.running_error, SESSIONS, 600, true);
    const crossing = rl.days.find((d) => d.n >= 20)!;
    expect(rl.tooFew!.x2).toBe(crossing.x);
  });
  it("recomputes: the running mean on the last day equals the common-set mean (the scoreboard)", () => {
    const last = FIXTURES.live.running_error[FIXTURES.live.running_error.length - 1]!;
    expect(last.n).toBe(FIXTURES.live.scoreboard.common.n);
    for (const k of ["B0", "v0", "implied"]) expect(last.mae[k]).toBeCloseTo(FIXTURES.live.scoreboard.common.mae[k] ?? NaN, 10);
  });
  it("recomputes the running means from the reports", () => {
    const value = (r: LiveReport, k: string) => (k === "implied" ? r.implied : (r.predictions[k] ?? null));
    const common = FIXTURES.live.reports.filter((r) => r.status === "scored" && r.realized !== null && ["B0", "v0", "implied"].every((k) => value(r, k) !== null));
    for (const p of FIXTURES.live.running_error) {
      const upto = common.filter((r) => r.reaction_day <= p.reaction_day);
      expect(p.n).toBe(upto.length);
      for (const k of ["B0", "v0", "implied"]) expect(p.mae[k]).toBeCloseTo(upto.reduce((s, r) => s + Math.abs(value(r, k)! - r.realized!), 0) / upto.length, 9);
    }
  });
});

describe("layoutRunning, no data", () => {
  it("draws nothing for no days and no shaded region", () => {
    const l = layoutRunning([], SESSIONS, 300, false);
    expect(l.days).toEqual([]);
    expect(l.tooFew).toBeNull();
    expect(l.tooFewLabel).toBeNull();
    expect(l.series.every((s) => s.path === "")).toBe(true);
  });
});

describe("the \"Too few to rank\" label", () => {
  it("is written inside the shading, in a spot no line passes within 10px of", () => {
    const l = layoutRunning(FIXTURES.live.running_error, SESSIONS, 600, true);
    expect(l.tooFewLabel).not.toBeNull();
    const { x, y } = l.tooFewLabel!;
    expect(x).toBeGreaterThanOrEqual(l.tooFew!.x1);
    expect(y).toBeGreaterThan(l.plot.top);
    expect(y).toBeLessThan(l.plot.bottom);
    for (const s of l.series) for (const p of s.points) expect(p.x < x || p.x > x + 104 || Math.abs(p.y - y) > 10).toBe(true);
  });
});

describe("runningHit (within 24px of a day's marks)", () => {
  const l = layoutRunning(FIXTURES.live.running_error, SESSIONS, 600, true);
  const d = l.days[3]!;
  it("picks the day from its marks, or within 24px of them", () => {
    expect(runningHit(l, d.x, d.values.B0!.y)).toBe(3);
    expect(runningHit(l, d.x + 15, d.values.B0!.y + 10)).toBe(3);
  });
  it("picks nothing in empty room", () => {
    expect(runningHit(l, l.plot.right, l.plot.top)).toBeNull();
    expect(runningHit(l, d.x, l.plot.bottom + 2)).toBeNull();
  });
});
