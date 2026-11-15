import { describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures";
import { SCORE, layoutScores, scoreHit, scoreItems } from "./scores";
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

describe("layoutScores at 300px", () => {
  const items = scoreItems(FIXTURES.live.scoreboard);
  const layout = layoutScores(items, 300);
  // Plot: inset 8 on the left, the value column (108) on the right: x 8 to 192.
  it("runs from zero to the largest score rounded up to a whole point", () => {
    // B0 3.4436, v0 3.7840, options 3.9100 -> 4.
    expect(layout.upper).toBe(4);
    expect(layout.ticks).toEqual([1, 2, 3, 4]);
    expect(layout.x(0)).toBe(SCORE.inset);
    expect(layout.x(4)).toBe(300 - SCORE.valueCol);
  });
  it("puts each mark at its true position on the one scale, one row each, best first", () => {
    for (const r of layout.rows) expect(r.mark!.x).toBeCloseTo(8 + (r.item.mae! / 4) * 184, 8);
    expect(layout.rows.map((r) => r.item.key)).toEqual(["B0", "v0", "implied"]);
    expect(layout.rows.map((r) => r.cy)).toEqual([4 + 52, 4 + 76 + 52, 4 + 152 + 52]);
    expect(layout.axisY).toBe(4 + 3 * 76);
    expect(layout.height).toBe(layout.axisY + SCORE.below);
  });
  it("shows three tied scores on their own rows, so a tie hides nothing", () => {
    const tie = layoutScores(scoreItems(FIXTURES.liveEdge.Ties.scoreboard), 300);
    expect(new Set(tie.rows.map((r) => r.mark!.x)).size).toBeLessThanOrEqual(3);
    expect(new Set(tie.rows.map((r) => r.mark!.y)).size).toBe(3);
  });
  it("draws no mark for a predictor with no score", () => {
    const empty = layoutScores(scoreItems(FIXTURES.liveEdge["Nothing scored yet"].scoreboard), 300);
    expect(empty.rows.every((r) => r.mark === null)).toBe(true);
    expect(empty.upper).toBe(1);
  });
});

describe("scoreHit (within 24px of a mark, or on a row's own name)", () => {
  const layout = layoutScores(scoreItems(FIXTURES.live.scoreboard), 300);
  const [first, second] = layout.rows;
  it("picks the row whose mark is within 24px", () => {
    expect(scoreHit(layout, first!.mark!.x + 10, first!.cy)).toBe(0);
    expect(scoreHit(layout, second!.mark!.x, second!.cy + 20)).toBe(1);
  });
  it("picks nothing in the empty room farther than 24px from every mark", () => {
    expect(scoreHit(layout, layout.x(0), first!.cy + 16)).toBeNull();
    expect(scoreHit(layout, 8, layout.axisY + 10)).toBeNull();
  });
  it("picks the row from its own name text, and nothing from its value", () => {
    expect(scoreHit(layout, 20, first!.nameY - 4)).toBe(0);
    expect(scoreHit(layout, 280, second!.cy)).toBeNull();
    expect(scoreHit(layout, 280, first!.nameY - 4)).toBeNull();
  });
});
