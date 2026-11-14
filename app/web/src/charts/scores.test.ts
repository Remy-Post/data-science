import { describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures";
import { SCORE_AXIS, layoutScoreAxis, scoreItems } from "./scores";
import type { LiveReport } from "./types";

/** The common set and its means, recomputed from the reports the way the API defines them: scored, with every predictor present. */
function recompute(reports: readonly LiveReport[]) {
  const scored = reports.filter((r) => r.status === "scored" && r.realized !== null);
  const value = (r: LiveReport, k: string) => (k === "implied" ? r.implied : (r.predictions[k] ?? null));
  const common = scored.filter((r) => ["B0", "v0", "implied"].every((k) => value(r, k) !== null));
  const mae = Object.fromEntries(["B0", "v0", "implied"].map((k) => [k, common.length ? common.reduce((s, r) => s + Math.abs(value(r, k)! - r.realized!), 0) / common.length : null]));
  return { n: common.length, mae, unconfirmed: common.filter((r) => !r.confirmed).length, excluded: scored.length - common.length };
}

describe("scoreItems", () => {
  it("shows the common-set means the reports give, in percentage points", () => {
    for (const payload of [FIXTURES.live, FIXTURES.liveEdge["A missing model prediction"], FIXTURES.liveEdge["Twenty or more reports (ranked)"], FIXTURES.liveEdge.Ties]) {
      const want = recompute(payload.reports);
      expect(payload.scoreboard.common.n).toBe(want.n);
      expect(payload.scoreboard.common.n_unconfirmed).toBe(want.unconfirmed);
      expect(payload.scoreboard.common.excluded.length).toBe(want.excluded);
      const items = scoreItems(payload.scoreboard);
      for (const item of items) expect(item.mae).toBeCloseTo((want.mae[item.key] ?? NaN) * 100, 8);
    }
  });
  it("keeps the fixed order and flags no best under twenty common reports", () => {
    const items = scoreItems(FIXTURES.live.scoreboard);
    expect(FIXTURES.live.scoreboard.common.n).toBeLessThan(20);
    expect(items.map((i) => i.key)).toEqual(["B0", "v0", "implied"]);
    expect(items.some((i) => i.best)).toBe(false);
  });
  it("sorts best first and flags the best from twenty on", () => {
    const board = FIXTURES.liveEdge["Twenty or more reports (ranked)"].scoreboard;
    expect(board.common.n).toBeGreaterThanOrEqual(20);
    const items = scoreItems(board);
    expect(items.map((i) => i.key)).toEqual(["v0", "B0", "implied"]);
    expect(items.map((i) => i.best)).toEqual([true, false, false]);
  });
  it("flags every predictor tied for the best", () => {
    const board = structuredClone(FIXTURES.liveEdge["Twenty or more reports (ranked)"].scoreboard);
    board.common.mae["B0"] = board.common.mae["v0"] ?? null;
    expect(scoreItems(board).filter((i) => i.best).map((i) => i.key).sort()).toEqual(["B0", "v0"]);
  });
  it("carries each predictor's own-set figures (n, mean miss, unconfirmed)", () => {
    const own = FIXTURES.live.scoreboard.own;
    const items = scoreItems(FIXTURES.live.scoreboard);
    expect(items.map((i) => i.own.n)).toEqual([own["B0"]!.n, own["v0"]!.n, own["implied"]!.n]);
    expect(items[1]!.own.mae).toBeCloseTo(own["v0"]!.mae! * 100, 8);
    expect(items[0]!.own.unconfirmed).toBe(own["B0"]!.n_unconfirmed);
  });
  it("has no mean for an empty common set", () => {
    const items = scoreItems(FIXTURES.liveEdge["Nothing scored yet"].scoreboard);
    expect(items.every((i) => i.mae === null)).toBe(true);
  });
});

describe("layoutScoreAxis at 300px", () => {
  const items = scoreItems(FIXTURES.live.scoreboard);
  const axis = layoutScoreAxis(items, 300);
  it("runs from zero to the largest score rounded up to a whole point", () => {
    // B0 3.4436, v0 3.7840, options 3.9100 -> 4.
    expect(axis.upper).toBe(4);
    expect(axis.ticks).toEqual([1, 2, 3, 4]);
    expect(axis.x(0)).toBe(SCORE_AXIS.inset);
    expect(axis.x(4)).toBe(300 - SCORE_AXIS.inset);
  });
  it("places each mark at its true position on the one scale", () => {
    for (const m of axis.marks) {
      expect(m.x).toBeCloseTo(8 + (m.value / 4) * 284, 8);
    }
    expect(axis.marks.map((m) => m.y)).toEqual([SCORE_AXIS.markY - 8, SCORE_AXIS.markY, SCORE_AXIS.markY + 8]);
    expect(axis.marks.map((m) => m.key)).toEqual(["B0", "v0", "implied"]);
  });
  it("keeps the three marks in lanes 8px apart, so even a tie shows all three", () => {
    const tie = layoutScoreAxis(scoreItems(FIXTURES.liveEdge.Ties.scoreboard), 300);
    const [b0, v0] = tie.marks;
    expect(b0!.x).toBe(v0!.x);
    expect(Math.abs(b0!.y - v0!.y)).toBe(8);
  });
  it("draws no mark for a predictor with no score", () => {
    const empty = layoutScoreAxis(scoreItems(FIXTURES.liveEdge["Nothing scored yet"].scoreboard), 300);
    expect(empty.marks).toEqual([]);
    expect(empty.upper).toBe(1);
  });
});
