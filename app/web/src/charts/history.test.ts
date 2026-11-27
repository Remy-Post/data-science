import { describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures";
import { HISTORY, historyHit, historyPoints, impliedStat, layoutHistory, releaseOf, reportOf, type History } from "./history";

const { CSCO, PANW, AAPL } = FIXTURES.companies;
const edge = FIXTURES.companyEdge;
const history = (c: { implied_history: History | null }): History => {
  if (!c.implied_history) throw new Error("no history");
  return c.implied_history;
};

describe("historyPoints: the pipeline's reason is never shown as it is", () => {
  const LONG = "014000Z quotes: only an off-the-money strike had usable quotes (67.5); 003223Z quotes: only an off-the-money strike had usable quotes (67.5); 233000Z: cboe_timestamp_before_session_open,stale_chain_older_than_30min,underlying_last_trade_predates_trading";
  const h = { sessions: ["2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09"], h_norm: [null, null, null, null], h_raw: [null, null, null, null], dte: [null, null, null, null], quality: [null, null, null, null], null_reason: [LONG, "013217Z: ticker_status_http_403; 003121Z: ticker_status_http_403", "005925Z: ticker_status_no_options", null] } as never;
  it("maps a long multi-clause reason to one short plain sentence, and a missing reason to no reason", () => {
    const points = historyPoints(h);
    expect(points.map((p) => p.reason)).toEqual(["The option quotes that day were stale or came before the market opened.", "The options source did not return this company that day.", "This company has no listed options.", null]);
    for (const p of points) expect(p.reason ?? "").not.toMatch(/Z[: ]|_|\d{6}/);
  });
});

describe("historyPoints", () => {
  it("turns the real cells into percent a day, with expiry, quality and reason", () => {
    const h = history(CSCO);
    const points = historyPoints(h);
    expect(points).toHaveLength(h.sessions.length);
    points.forEach((p, i) => {
      expect(p.session).toBe(h.sessions[i]);
      expect(p.value).toBeCloseTo((h.h_norm[i] ?? 0) * 100, 9);
      expect(p.raw).toBeCloseTo((h.h_raw[i] ?? 0) * 100, 9);
      expect(p.dte).toBe(h.dte[i]);
      expect(p.theo).toBe(h.quality[i] === "theo");
    });
  });
  it("keeps a null as null with its reason, and a theoretical cell as such", () => {
    const points = historyPoints(history(edge["A gap and theoretical cells in the implied history"]));
    expect(points[2]).toMatchObject({ value: null, raw: null, reason: "No usable option quote in either snapshot that day.", theo: false });
    expect(points[4]?.theo).toBe(true);
  });
});

describe("reportOf and releaseOf", () => {
  const sessions = history(CSCO).sessions;
  it("takes the newest locked report, else the next on the calendar, else none", () => {
    expect(reportOf(CSCO)).toMatchObject({ reactionDay: "2026-11-13", session: "after_close", reportDay: CSCO.live[0]?.report_date });
    expect(reportOf(PANW)).toMatchObject({ reactionDay: "2026-11-19", session: "after_close", reportDay: PANW.upcoming[0]?.report_date });
    expect(reportOf(AAPL)).toBeNull();
  });
  it("puts the release on the report's own day when it came out after the close of the grid's last day and its reaction day is not a column yet", () => {
    const days = ["2026-11-16", "2026-11-17", "2026-11-18"];
    const r = releaseOf({ reactionDay: "2026-11-19", session: "after_close", reportDay: "2026-11-18" }, days);
    expect(r).toMatchObject({ releaseIndex: 2, reactionIndex: null, upcoming: true, text: "Report, after close" });
    // A report day that is not a column leaves the release off the chart, as before.
    expect(releaseOf({ reactionDay: "2026-11-24", session: "after_close", reportDay: "2026-11-23" }, days)).toMatchObject({ releaseIndex: null, upcoming: true });
    // And a report day is not guessed when the payload does not say it.
    expect(releaseOf({ reactionDay: "2026-11-19", session: "after_close" }, days)?.releaseIndex).toBeNull();
  });
  it("puts an after-close release in the session before its reaction day", () => {
    const r = releaseOf({ reactionDay: "2026-11-13", session: "after_close" }, sessions);
    expect(r).toMatchObject({ releaseIndex: 6, reactionIndex: 7, upcoming: false, text: "Report, after close" });
  });
  it("puts a before-open release in the reaction day itself", () => {
    expect(releaseOf({ reactionDay: "2026-11-10", session: "pre_market" }, sessions)).toMatchObject({ releaseIndex: 4, reactionIndex: 4, text: "Report, before open" });
  });
  it("says the report is still to come when its reaction day is past the last session", () => {
    expect(releaseOf({ reactionDay: "2026-11-18", session: "after_close" }, sessions)).toMatchObject({ releaseIndex: null, reactionIndex: null, upcoming: true });
  });
  it("has no release without a report, and none when the release is before the first session", () => {
    expect(releaseOf(null, sessions)).toBeNull();
    expect(releaseOf({ reactionDay: "2026-11-04", session: "after_close" }, sessions)?.releaseIndex).toBeNull();
  });
});

describe("impliedStat", () => {
  it("after a report: the peak before it and the level on the first session after (Cisco)", () => {
    const h = history(CSCO);
    const stat = impliedStat(historyPoints(h), releaseOf(reportOf(CSCO), h.sessions));
    expect(stat.kind).toBe("after");
    if (stat.kind !== "after") return;
    expect(stat.peak).toBeCloseTo(Math.max(...h.h_norm.slice(0, 7).map((v) => (v ?? 0) * 100)), 9);
    expect(stat.after).toBeCloseTo((h.h_norm[7] ?? 0) * 100, 9);
  });
  it("before a report: where it is now and where it began (Palo Alto Networks)", () => {
    const h = history(PANW);
    const stat = impliedStat(historyPoints(h), releaseOf(reportOf(PANW), h.sessions));
    expect(stat).toMatchObject({ kind: "before", thenDay: h.sessions[0] });
    if (stat.kind !== "before") return;
    expect(stat.now).toBeCloseTo((h.h_norm[7] ?? 0) * 100, 9);
    expect(stat.then).toBeCloseTo((h.h_norm[0] ?? 0) * 100, 9);
  });
  it("the range when there is no report in the window (Apple)", () => {
    const h = history(AAPL);
    const stat = impliedStat(historyPoints(h), releaseOf(reportOf(AAPL), h.sessions));
    expect(stat).toMatchObject({ kind: "range", n: 8 });
    if (stat.kind !== "range") return;
    expect(stat.min).toBeCloseTo(Math.min(...h.h_norm.map((v) => (v ?? 0) * 100)), 9);
    expect(stat.max).toBeCloseTo(Math.max(...h.h_norm.map((v) => (v ?? 0) * 100)), 9);
  });
  it("the range when the report is on the first day: nothing before it to compare", () => {
    const early = edge["A report on the first day of the history"];
    const h = history(early);
    expect(impliedStat(historyPoints(h), releaseOf(reportOf(early), h.sessions)).kind).toBe("range");
  });
  it("none when no cell has a value", () => {
    const h = history(CSCO);
    const empty = { ...h, h_norm: h.h_norm.map(() => null) };
    expect(impliedStat(historyPoints(empty), null)).toEqual({ kind: "none" });
  });
  it("leaves out a session without a value", () => {
    const company = edge["A gap and theoretical cells in the implied history"];
    const h = history(company);
    const stat = impliedStat(historyPoints(h), releaseOf(reportOf(company), h.sessions));
    expect(stat.kind).toBe("after");
  });
});

describe("layoutHistory, to the pixel", () => {
  // Three sessions at 2, 4 and 3 percent a day; the release in the second.
  const h: History = { sessions: ["2026-11-04", "2026-11-05", "2026-11-06"], h_norm: [0.02, 0.04, 0.03], h_raw: [0.02, 0.04, 0.03], dte: [1, 1, 1], quality: ["quotes", "quotes", "quotes"], null_reason: [null, null, null] };
  const points = historyPoints(h);
  const release = releaseOf({ reactionDay: "2026-11-06", session: "after_close" }, h.sessions);
  const layout = layoutHistory(points, h.sessions, release, 400, false);
  it("runs the axis from zero to a whole number above the largest value with headroom", () => {
    // 4 * 1.08 = 4.32, over 3: whole steps of 1: the axis ends at 5.
    expect(layout.upper).toBe(5);
    expect(layout.y(0)).toBe(layout.plot.bottom);
    expect(layout.y(5)).toBe(layout.plot.top);
    expect(layout.plot.bottom - layout.plot.top).toBe(240);
  });
  it("spaces the sessions evenly inside the plot", () => {
    expect(layout.xs).toEqual([HISTORY.left + HISTORY.inset, (HISTORY.left + HISTORY.inset + 388 - HISTORY.inset) / 2, 388 - HISTORY.inset]);
  });
  it("places each value by the one scale", () => {
    expect(layout.points[1]?.y).toBeCloseTo(284 - 4 * 48, 9);
    expect(layout.path).toMatch(/^M50 /);
  });
  it("never puts the report marker on the y axis: the first session is inset, and a marker on it keeps its label to the right", () => {
    const first = layoutHistory(points, h.sessions, { releaseIndex: 0, reactionIndex: 1, upcoming: false, text: "Report, after close" }, 400, false);
    expect(first.marker?.x).toBeGreaterThanOrEqual(first.plot.left + 12);
    expect(first.marker?.anchor).toBe("start");
  });
  it("marks the report session with a vertical line", () => {
    expect(layout.marker?.x).toBe(layout.xs[1]);
    expect(layout.marker?.text).toBe("Report, after close");
  });
  it("leaves a gap where a value is missing", () => {
    const gappy = layoutHistory(historyPoints({ ...h, h_norm: [0.02, null, 0.03] }), h.sessions, null, 400, false);
    expect(gappy.path.match(/M/g)).toHaveLength(2);
    expect(gappy.points[1]?.y).toBeNull();
  });
  it("takes less height on a phone", () => {
    const phone = layoutHistory(points, h.sessions, release, 320, true);
    expect(phone.plot.bottom - phone.plot.top).toBe(HISTORY.plotPhone);
  });
  it("picks the session nearest in x within 24px", () => {
    expect(historyHit(layout, layout.xs[1] ?? 0, 100)).toBe(1);
    expect(historyHit(layout, (layout.xs[1] ?? 0) + 60, 100)).toBeNull();
  });
});
