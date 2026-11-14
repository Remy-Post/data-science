import { describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures";
import { RUNNING, layoutRunning, seriesPath, shortDay, windowSessions } from "./running";
import type { LiveReport } from "./types";

describe("windowSessions", () => {
  it("has as many sessions as the API says the live window has", () => {
    const w = FIXTURES.meta.live_window;
    expect(windowSessions(w)).toHaveLength(w.sessions);
  });
  it("skips weekends and Thanksgiving", () => {
    const s = windowSessions({ start: "2026-11-20", end: "2026-11-30" });
    expect(s).toEqual(["2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-27", "2026-11-30"]);
  });
  it("starts on the start day and ends on the end day when they are sessions", () => {
    const s = windowSessions(FIXTURES.meta.live_window);
    expect(s[0]).toBe("2026-11-04");
    expect(s[s.length - 1]).toBe("2026-12-11");
  });
});

describe("seriesPath", () => {
  it("draws straight segments between consecutive sessions", () => {
    expect(seriesPath([{ index: 1, x: 10, y: 50 }, { index: 2, x: 20, y: 40 }, { index: 3, x: 30, y: 45 }])).toBe("M10 50L20 40L30 45");
  });
  it("steps across a session that added no report: horizontal first, then vertical", () => {
    expect(seriesPath([{ index: 1, x: 10, y: 50 }, { index: 3, x: 30, y: 40 }])).toBe("M10 50H30V40");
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
  const l = layoutRunning(points, sessions, 300);
  it("runs the y axis from zero to the largest score rounded up to a whole point, and the x axis over every session", () => {
    expect(l.upper).toBe(4);
    expect(l.yTicks).toEqual([1, 2, 3, 4]);
    expect(l.plot).toEqual({ left: 36, right: 292, top: 40, bottom: 236 });
    expect(l.x(0)).toBe(36);
    expect(l.x(2)).toBe(292);
    expect(l.y(0)).toBe(236);
    expect(l.y(4)).toBe(40);
  });
  it("puts each mark at its session and score", () => {
    const d = l.days[0]!;
    expect(d.index).toBe(1);
    expect(d.x).toBe(36 + 128);
    expect(d.values.B0.y).toBeCloseTo(236 - (2 / 4) * 196, 8);
    expect(d.values.implied.y).toBeCloseTo(236 - (4 / 4) * 196, 8);
  });
  it("labels each line at its last point, 10px to the right", () => {
    const b0 = l.series.find((s) => s.key === "B0")!;
    expect(b0.label.text).toBe("B0 2.00");
    expect(b0.label.x).toBe(l.days[0]!.x + 10);
  });
  it("shades the stretch before twenty reports, up to the last day while it has not been reached", () => {
    expect(l.tooFew).toEqual({ x1: 36, x2: 164 });
  });
});

describe("layoutRunning on the real payload", () => {
  const sessions = windowSessions(FIXTURES.meta.live_window);
  const l = layoutRunning(FIXTURES.live.running_error, sessions, 300);
  it("has a mark for every report day, at the right session", () => {
    expect(l.days.map((d) => d.day)).toEqual(FIXTURES.live.running_error.map((p) => p.reaction_day));
    for (const d of l.days) expect(sessions[d.index]).toBe(d.day);
  });
  it("leaves the days to come as empty room: the last mark is well left of the right edge", () => {
    expect(l.days[l.days.length - 1]!.x).toBeLessThan(l.plot.right - 100);
  });
  it("shows the cumulative scores the payload carries, in percentage points", () => {
    const last = FIXTURES.live.running_error[FIXTURES.live.running_error.length - 1]!;
    for (const s of l.series) expect(s.label.value).toBeCloseTo((last.mae[s.key] ?? NaN) * 100, 8);
  });
  it("names a line to the left of its end when there is no room to its right", () => {
    const late = layoutRunning([{ reaction_day: "2026-12-11", n: 3, mae: { B0: 0.02, v0: 0.03, implied: 0.04 } }], windowSessions(FIXTURES.meta.live_window), 300);
    for (const s of late.series) {
      expect(s.label.anchor).toBe("end");
      expect(s.label.x).toBe(late.days[0]!.x - 10);
    }
    expect(l.series.every((s) => s.label.anchor === "start")).toBe(true);
  });
  it("keeps the end labels at least 14px apart", () => {
    const ys = l.series.map((s) => s.label.y).sort((a, b) => a - b);
    expect(ys[1]! - ys[0]!).toBeGreaterThanOrEqual(RUNNING.labelGap);
    expect(ys[2]! - ys[1]!).toBeGreaterThanOrEqual(RUNNING.labelGap);
  });
  it("labels the axis on Mondays, evenly, 48px or more apart", () => {
    expect(l.xTicks.map((t) => t.text)).toEqual(["Nov 9", "Nov 23", "Dec 7"]);
    const xs = l.xTicks.map((t) => t.x);
    for (let i = 1; i < xs.length; i += 1) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(48);
  });
  it("labels every week, and the first session, when the chart is wide enough", () => {
    const wide = layoutRunning(FIXTURES.live.running_error, sessions, 1152);
    expect(wide.xTicks.map((t) => t.text)).toEqual(["Nov 4", "Nov 9", "Nov 16", "Nov 23", "Nov 30", "Dec 7"]);
  });
  it("stops the shaded region where the common set reaches twenty reports when it does", () => {
    const ranked = FIXTURES.liveEdge["Twenty or more reports (ranked)"];
    const rl = layoutRunning(ranked.running_error, windowSessions(FIXTURES.meta.live_window), 300);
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
    const l = layoutRunning([], windowSessions(FIXTURES.meta.live_window), 300);
    expect(l.days).toEqual([]);
    expect(l.tooFew).toBeNull();
    expect(l.series.every((s) => s.path === "")).toBe(true);
  });
});
