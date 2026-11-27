import { describe, expect, it } from "vitest";
import { sessionLabels } from "./axisDays";
import { FIXTURES } from "./fixtures";
import { HEAT, STEP_LABELS, THRESHOLDS, defaultCell, heatHit, heatRows, heatScope, heatStat, layoutHeat, plainReason, stepOf, visibleRows } from "./heatmap";

const { surface, surfaceEdge } = FIXTURES;
const small = surfaceEdge["A small grid"];

describe("stepOf, the fixed thresholds", () => {
  it("has the thresholds 2, 4, 6 and 9 percent a day, and five labelled steps", () => {
    expect(THRESHOLDS).toEqual([2, 4, 6, 9]);
    expect(STEP_LABELS).toHaveLength(5);
  });
  it("puts a value on an edge in the step above it", () => {
    expect([0, 1.99, 2, 3.99, 4, 5.99, 6, 8.99, 9, 40].map(stepOf)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });
});

describe("heatRows", () => {
  const rows = heatRows(surface);
  it("keeps the payload's order and one cell per session", () => {
    expect(rows.map((r) => r.ticker)).toEqual(surface.tickers.map((t) => t.ticker));
    expect(rows.every((r) => r.cells.length === surface.meta.sessions.length)).toBe(true);
  });
  it("turns each value into percent a day and a step, null into no step, and marks theoretical cells", () => {
    surface.tickers.forEach((t, i) => {
      t.h_norm.forEach((v, j) => {
        const cell = rows[i]?.cells[j];
        if (v === null) {
          expect(cell?.value).toBeNull();
          expect(cell?.step).toBeNull();
        } else {
          expect(cell?.value).toBeCloseTo(v * 100, 9);
          expect(cell?.step).toBe(stepOf(v * 100));
        }
        expect(cell?.theo).toBe(t.quality[j] === "theo");
      });
    });
  });
  it("counts the cells the payload counts: quotes, theoretical and null", () => {
    const cells = rows.flatMap((r) => r.cells);
    expect(cells.filter((c) => c.value === null)).toHaveLength(surface.meta.cells["null"] ?? -1);
    expect(cells.filter((c) => c.theo)).toHaveLength(surface.meta.cells["theo"] ?? -1);
    expect(cells).toHaveLength(surface.meta.cells["total"] ?? -1);
  });
});

describe("heatStat", () => {
  it("by hand on the small grid: three companies can be compared and all three had the bigger move before the report", () => {
    // AAA 0.082 before and 0.021 after; BBB 0.041 and 0.012; CCC 0.04 and 0.03; DDD has no value after; EEE has no cell after.
    // Ratios 3.905, 3.417 and 1.333: the median is 3.417.
    const s = heatStat(small);
    expect(s.n).toBe(3);
    expect(s.higher).toBe(3);
    expect(s.ratio).toBeCloseTo(0.041 / 0.012, 9);
    expect(s.skipped).toBe(2);
  });
  it("counts only those that were higher before, and takes the median over the same companies", () => {
    const lower = structuredClone(small);
    const ccc = lower.tickers.find((t) => t.ticker === "CCC");
    if (ccc) ccc.h_norm = [0.02, 0.09, 0.05, 0.02, 0.03];
    // CCC now has 0.02 before and 0.03 after: lower, so it is in n but not in k. The median of 3.905 and 3.417 is 3.661.
    const s = heatStat(lower);
    expect(s.n).toBe(3);
    expect(s.higher).toBe(2);
    expect(s.ratio).toBeCloseTo((0.082 / 0.021 + 0.041 / 0.012) / 2, 9);
  });
  it("has no ratio when none was higher", () => {
    const none = structuredClone(small);
    for (const t of none.tickers) if (t.group === "reported" && t.last_pre_session_index !== null) t.h_norm = t.h_norm.map((_, i) => (i === t.last_pre_session_index ? 0.01 : 0.05));
    expect(heatStat(none)).toMatchObject({ n: 4, higher: 0, ratio: null });
  });
  it("recomputes on the real payload: every one of the 19 was higher at the last close before the report than on the first trading day after it", () => {
    let n = 0;
    const ratios: number[] = [];
    for (const t of surface.tickers.filter((x) => x.group === "reported")) {
      const pre = t.last_pre_session_index === null ? null : t.h_norm[t.last_pre_session_index];
      const post = t.reaction_session_index === null ? null : t.h_norm[t.reaction_session_index];
      if (typeof pre !== "number" || typeof post !== "number") continue;
      n += 1;
      if (pre > post) ratios.push(pre / post);
    }
    ratios.sort((a, b) => a - b);
    const mid = ratios.length % 2 ? (ratios[(ratios.length - 1) / 2] ?? 0) : ((ratios[ratios.length / 2 - 1] ?? 0) + (ratios[ratios.length / 2] ?? 0)) / 2;
    const s = heatStat(surface);
    expect(s.n).toBe(n);
    expect(s.higher).toBe(ratios.length);
    expect(s.ratio).toBeCloseTo(mid, 9);
    expect(s.n).toBe(19);
    expect(s.higher).toBe(19);
    expect(s.ratio).toBeCloseTo(1.8, 1);
  });
  it("has nothing to count when nobody has reported", () => {
    expect(heatStat(surfaceEdge["Nobody has reported"])).toMatchObject({ n: 0, higher: 0, ratio: null, skipped: 0 });
  });
});

describe("plainReason", () => {
  it("says why in plain words, never the pipeline's text", () => {
    expect(plainReason("005925Z quotes: no strike with two-sided quotes within spread limit; 234847Z quotes: only an off-the-money strike had usable quotes (32.5)")).toBe("No usable option quote in either snapshot that day.");
    expect(plainReason("011944Z: cboe_timestamp_before_session_open,stale_chain_older_than_30min,underlying_last_t")).toBe("The option quotes that day were stale or came before the market opened.");
    expect(plainReason("005925Z: ticker_status_no_options; 234847Z: ticker_status_no_options")).toBe("This company has no listed options.");
    expect(plainReason("013217Z: ticker_status_http_403; 003121Z: ticker_status_http_403")).toBe("The options source did not return this company that day.");
    expect(plainReason(null)).toBe("No value.");
  });
  it("is what every missing cell of the real payload carries: short, no snapshot codes", () => {
    const reasons = heatRows(surface).flatMap((r) => r.cells.flatMap((c) => (c.reason === null ? [] : [c.reason])));
    expect(reasons.length).toBeGreaterThan(50);
    for (const r of reasons) {
      expect(r.length).toBeLessThan(90);
      expect(r).not.toMatch(/\dZ|_|http|quotes:/);
    }
  });
});

describe("defaultCell", () => {
  it("is the newest company to have reported, at its last session before the report", () => {
    const rows = heatRows(surface);
    const csco = rows.findIndex((r) => r.ticker === "CSCO");
    const t = surface.tickers.find((x) => x.ticker === "CSCO");
    expect(defaultCell(rows, surface)).toBe(csco * surface.meta.sessions.length + (t?.last_pre_session_index ?? -1));
  });
  it("is the first cell when nobody has reported", () => {
    expect(defaultCell(heatRows(surfaceEdge["Nobody has reported"]), surfaceEdge["Nobody has reported"])).toBe(0);
  });
});

describe("layoutHeat, to the pixel", () => {
  const rows = heatRows(small);
  const layout = layoutHeat(rows, small.meta.sessions, 300);
  it("fits the cells to the room, up to 64px wide, after the ticker column", () => {
    // 52px of tickers and 8px beside them; 5 sessions share the other 240px: 48px each.
    expect(layout.gridLeft).toBe(60);
    expect(layout.cellWidth).toBe(48);
    expect(layout.x(0)).toBe(84);
    expect(layout.x(4)).toBe(276);
    expect(layoutHeat(rows, small.meta.sessions, 1000).cellWidth).toBe(HEAT.cellMax);
  });
  it("stacks the rows in the payload's order, group headings between, 20px a row", () => {
    expect(layout.headings.map((h) => [h.text, h.top])).toEqual([
      ["Reported, 5", 28],
      ["Reporting soon, 2", 160],
      ["The rest, 2", 232],
    ]);
    expect(layout.rows.map((r) => r.top)).toEqual([60, 80, 100, 120, 140, 192, 212, 264, 284]);
    expect(layout.height).toBe(284 + 20 + HEAT.below);
  });
  it("labels every session when there is room for each", () => {
    expect(layout.xLabels.map((l) => l.text)).toEqual(["Nov 4", "Nov 5", "Nov 6", "Nov 9", "Nov 10"]);
    expect(layout.xLabels[0]?.x).toBe(84);
  });
  it("picks the cell under a point, with a thumb's reach: row by its centre, column by its band", () => {
    expect(heatHit(layout, 84, 70)).toBe(0);
    expect(heatHit(layout, 180, 110)).toBe(2 * 5 + 2);
    expect(heatHit(layout, 276, 294)).toBe(8 * 5 + 4);
    expect(heatHit(layout, 84, 2000)).toBeNull();
    expect(heatHit(layout, 900, 70)).toBeNull();
  });
});

describe("visibleRows", () => {
  const rows = heatRows(surface);
  it("shows everything wide, and on a phone only the reported and reporting-soon groups until the reader asks for the rest", () => {
    expect(visibleRows(rows, false, false)).toHaveLength(110);
    expect(visibleRows(rows, true, false)).toHaveLength(36);
    expect(visibleRows(rows, true, true)).toHaveLength(110);
    expect(visibleRows(rows, true, false).some((r) => r.group === "rest")).toBe(false);
  });
});

describe("heatScope, the caption of what the grid covers", () => {
  const withGroups = (reported: number, soon: number, sessions = surface.meta.sessions) => {
    const groupOf = (i: number): (typeof surface.tickers)[number]["group"] => (i < reported ? "reported" : i < reported + soon ? "soon" : "rest");
    const tickers = surface.tickers.map((t, i) => ({ ...t, group: groupOf(i) }));
    return { ...surface, tickers, meta: { ...surface.meta, sessions } };
  };
  const n = surface.tickers.length;
  it("says how many companies over how many trading days, between which days, and who has reported", () => {
    const days = surface.meta.sessions.length;
    const text = heatScope(withGroups(19, 17)).replaceAll(" ", " ");
    expect(text).toMatch(new RegExp(`^${n} companies over ${days} trading days, \\w{3}, \\w{3} \\d+ to \\w{3}, \\w{3} \\d+: 19 have reported and 17 report soon\\.$`));
  });
  it("stays true and readable as the sessions grow: the span names the first and last day, the counts keep their grammar", () => {
    const more = [...surface.meta.sessions, "2026-11-30", "2026-12-01", "2026-12-02"];
    expect(heatScope(withGroups(19, 17, more)).replaceAll(" ", " ")).toContain(`${more.length} trading days`);
    expect(heatScope(withGroups(19, 17, more)).replaceAll(" ", " ")).toContain("to Wed, Dec 2");
    expect(heatScope(withGroups(1, 1))).toMatch(/: 1 has reported and 1 reports soon\.$/);
    expect(heatScope(withGroups(0, 0))).toMatch(/: none have reported and none report soon\.$/);
    expect(heatScope(withGroups(n, 0))).toMatch(new RegExp(`: ${n} have reported and none report soon\\.$`));
  });
});

describe("the column heads on a phone with eleven trading days (Nov 4 to Nov 18)", () => {
  const sessions = ["2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16", "2026-11-17", "2026-11-18"];
  // A label is about 6.2px a character in 12px Hanken Grotesk.
  const measure = (t: string) => 6.2 * t.length;
  const heads = (plate: number) => {
    const layout = layoutHeat([], sessions, plate);
    return sessionLabels(sessions, layout.x, 0, measure);
  };
  it.each([280, 320, 350, 390])("never lets two heads touch at a plate %ipx wide: at least 6px between neighbours, and the first day is always named", (plate) => {
    const labels = heads(plate);
    expect(labels[0]?.text).toBe("Nov 4");
    for (let i = 1; i < labels.length; i += 1) {
      const a = labels[i - 1];
      const b = labels[i];
      if (a && b) expect(b.x - measure(b.text) / 2 - (a.x + measure(a.text) / 2)).toBeGreaterThanOrEqual(6);
    }
  });
  it("thins the heads to the first day and the Mondays where the days are too narrow for a head each, and keeps a head for every day where there is room", () => {
    expect(heads(280).map((l) => l.text)).toEqual(["Nov 4", "Nov 9", "Nov 16"]);
    expect(heads(350)).toHaveLength(sessions.length);
  });
});
