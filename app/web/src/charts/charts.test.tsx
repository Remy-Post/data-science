import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../api";
import { BaselineChart } from "./BaselineChart";
import { LedgerStrip } from "./LedgerStrip";
import { RunningError } from "./RunningError";
import { Scoreboard } from "./Scoreboard";
import { FIXTURES } from "./fixtures";
import { LiveLedger, LiveRunningError, LiveScoreboard, ValidationBaseline } from "./loaders";
import { baselineRows } from "./baseline";
import { ledgerRows } from "./ledger";
import { scoreItems } from "./scores";

// The charts draw at the container's width, which jsdom cannot measure: fix it at 300px (the unit tests of layout do
// the pixel work; these check what reaches the DOM).
const chartWidth = vi.hoisted(() => ({ value: 300 }));
vi.mock("./useChartWidth", () => ({ useChartWidth: () => [{ current: null }, chartWidth.value, (h: number) => (chartWidth.value > 0 ? { width: chartWidth.value, height: h, viewBox: `0 0 ${chartWidth.value} ${h}`, "data-chart": "" } : { width: "100%", height: h, "data-chart": "" })] }));

const { live, meta, validation, liveEdge, validationEdge } = FIXTURES;

/** Stubs matchMedia for a viewport `px` wide: (min-width: N) matches when N <= px. */
const viewport = (px: number) =>
  vi.stubGlobal("matchMedia", (query: string) => {
    // A breakpoint in px or rem (useMinWidth writes rem: px / 16).
    const m = /min-width:\s*([\d.]+)(px|rem)/.exec(query);
    const min = m?.[1] === undefined ? undefined : Number(m[1]) * (m[2] === "rem" ? 16 : 1);
    return { matches: min !== undefined && min <= px, media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
  });

afterEach(() => {
  chartWidth.value = 300;
  vi.unstubAllGlobals();
});

const svgOf = (container: HTMLElement) => {
  const svg = container.querySelector("svg[role=group]");
  if (!svg) throw new Error("no chart svg");
  return svg;
};

describe("no chart writes a style string (the production CSP forbids it)", () => {
  it("has no style attribute anywhere in any chart on any fixture", () => {
    const all = [
      ...[live, ...Object.values(liveEdge)].flatMap((p) => [<LedgerStrip key="a" live={p} />, <Scoreboard key="b" live={p} />, <RunningError key="c" live={p} meta={meta} />]),
      ...[validation, ...Object.values(validationEdge)].map((v) => <BaselineChart key="d" validation={v} />),
    ];
    for (const node of all) {
      const { container, unmount } = render(node);
      expect(container.querySelectorAll("[style]")).toHaveLength(0);
      unmount();
    }
  });
});

describe("LedgerStrip", () => {
  it("marks the picked row by the surface band alone: no outline or capsule round it, whichever page draws it", () => {
    const { container } = render(<LedgerStrip live={live} />);
    const svg = svgOf(container);
    expect(svg.querySelectorAll("rect.fill-surface")).toHaveLength(1);
    expect([...svg.querySelectorAll("rect")].filter((r) => r.getAttribute("rx") !== null || r.getAttribute("fill") === "none" && r.classList.contains("stroke-ink") && Number(r.getAttribute("height")) >= 30)).toHaveLength(0);
  });

  it("states the finding as the title, and names the chart by it", () => {
    render(<LedgerStrip live={live} />);
    expect(screen.getByRole("figure", { name: /In 11 of 19 scored reports the stock moved more than options had priced/ })).toBeInTheDocument();
  });

  describe("one report, every mark at its hand-worked pixel (300px wide)", () => {
    // AAA: B0 5.0, v0 6.0, options 7.0, realized 6.5; axis 0 to 10 over x 60 to 248; day label row 40 to 68, so the row centre y = 86.
    const { container } = render(<LedgerStrip live={liveEdge["One report"]} />);
    const svg = svgOf(container);
    const num = (el: Element | null, name: string) => Number(el?.getAttribute(name));
    it("draws the B0 circle 8px above the centre line, 8.5px across", () => {
      const circle = svg.querySelector("circle.fill-b0");
      expect(num(circle, "cx")).toBeCloseTo(154, 6);
      expect(num(circle, "cy")).toBe(78);
      expect(num(circle, "r")).toBe(4.25);
      expect(circle).toHaveAttribute("stroke-width", "1");
      expect(circle).toHaveClass("stroke-bg");
    });
    it("draws the v0 square on the centre line, with a ground outline", () => {
      const rect = svg.querySelector("rect.fill-v0");
      expect(num(rect, "x")).toBeCloseTo(60 + 0.6 * 188 - 3.75, 6);
      expect(num(rect, "y")).toBe(82.25);
      expect(num(rect, "width")).toBe(7.5);
      expect(num(rect, "height")).toBe(7.5);
      expect(rect).toHaveClass("stroke-bg");
    });
    it("draws the options diamond 8px below the centre line", () => {
      const d = svg.querySelector("path.fill-implied")?.getAttribute("d") ?? "";
      expect(d).toBe("M191.6 88.7L196.9 94L191.6 99.3L186.3 94Z");
    });
    it("draws the realized bar 2px wide over all three lanes, with no outline", () => {
      const bar = svg.querySelector("rect.fill-real");
      expect(num(bar, "x")).toBeCloseTo(60 + 0.65 * 188 - 1, 6);
      expect(num(bar, "y")).toBe(74);
      expect(num(bar, "width")).toBe(2);
      expect(num(bar, "height")).toBe(24);
      expect(bar).not.toHaveClass("stroke-bg");
      expect(bar).not.toHaveAttribute("stroke");
    });
    it("prints the realized value in bold at the right edge", () => {
      const value = [...svg.querySelectorAll("text")].find((t) => t.textContent === "6.5");
      expect(value).toHaveAttribute("text-anchor", "end");
      expect(value).toHaveAttribute("x", "300");
      expect(value).toHaveClass("font-bold");
    });
    it("draws the bar last in its row, over the claims", () => {
      const row = svg.querySelector("rect.fill-real")?.parentElement;
      const kids = [...(row?.children ?? [])];
      const bar = kids.findIndex((k) => k.matches("rect.fill-real"));
      const claims = kids.map((k, i) => (k.matches("circle.fill-b0, rect.fill-v0, path.fill-implied") ? i : -1)).filter((i) => i >= 0);
      expect(claims.every((i) => i < bar)).toBe(true);
    });
  });

  it("draws a mark for every prediction there is and a bar for every scored report on the real payload", () => {
    const { container } = render(<LedgerStrip live={live} />);
    const svg = svgOf(container);
    const rows = ledgerRows(live.reports);
    const predicted = rows.reduce((n, r) => n + [r.values.B0, r.values.v0, r.values.implied].filter((v) => v !== null).length, 0);
    expect(svg.querySelectorAll("circle.fill-b0, rect.fill-v0, path.fill-implied")).toHaveLength(predicted);
    expect(svg.querySelectorAll("rect.fill-real, rect.stroke-real")).toHaveLength(live.reports.length);
    // NBIS and ARM are not confirmed by a filing: their bars are outlines.
    expect(svg.querySelectorAll("rect.stroke-real")).toHaveLength(2);
    expect(svg.querySelectorAll("rect.fill-real")).toHaveLength(17);
  });

  it("shows a pending prediction: claims, a dash, no bar, at full contrast", () => {
    const { container } = render(<LedgerStrip live={liveEdge["Nothing scored yet"]} />);
    const svg = svgOf(container);
    expect(svg.querySelectorAll("rect.fill-real, rect.stroke-real")).toHaveLength(0);
    expect(svg.querySelectorAll("circle.fill-b0")).toHaveLength(3);
    const dashes = [...svg.querySelectorAll("text")].filter((t) => t.textContent === "–");
    expect(dashes).toHaveLength(3);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("3 predictions are locked. None has been scored yet.");
  });

  it("leaves the lane empty for a missing prediction", () => {
    const { container } = render(<LedgerStrip live={liveEdge["A missing model prediction"]} />);
    expect(svgOf(container).querySelectorAll("rect.fill-v0")).toHaveLength(2);
  });

  it("replaces the title with an empty state when there is nothing", () => {
    render(<LedgerStrip live={{ ...live, reports: [] }} />);
    expect(screen.getByRole("figure", { name: "0 predictions are locked. None has been scored yet." })).toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("opens on the newest report, so its readout shows a real row with its seal and lock time before anything is touched", () => {
    render(<LedgerStrip live={live} />);
    const readout = screen.getByRole("status");
    expect(readout).toHaveTextContent("AMAT");
    expect(readout).toHaveTextContent(/Locked .*UTC/);
    expect(readout.textContent).not.toMatch(/Select a|Tap a|arrow keys/i);
  });

  it("reads a picked row from the keyboard in the readout under the title", async () => {
    const user = userEvent.setup();
    const { container } = render(<LedgerStrip live={live} />);
    (svgOf(container) as SVGSVGElement).focus();
    // The pick starts on the newest report (AMAT); the arrow keys go on from it.
    const readout = screen.getByRole("status");
    expect(readout).toHaveTextContent("AMAT");
    // The company in title case, without SEC's "/DE".
    expect(readout).toHaveTextContent("Applied Materials Inc");
    expect(readout).not.toHaveTextContent("/DE");
    // The values on one grid: B0, v0, options, realized.
    expect(within(readout).getAllByRole("definition").map((d) => d.textContent)).toEqual(["6.5", "8.0", "7.4", "2.7"]);
    expect(within(readout).getAllByRole("term").map((d) => d.textContent)).toEqual(["B0", "v0", "Options", "Realized"]);
    expect(readout).toHaveTextContent(/Locked .*UTC/);
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("status")).toHaveTextContent("CSCO");
    // Escape keeps the pick: the band is never an empty slot.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("status")).toHaveTextContent("CSCO");
  });

  it("shows the unconfirmed note only for an unconfirmed report", async () => {
    const user = userEvent.setup();
    const { container } = render(<LedgerStrip live={liveEdge["An unconfirmed report"]} />);
    (svgOf(container) as SVGSVGElement).focus();
    // The unconfirmed report is one of the two rows: the default pick is the first, then the second.
    const text = () => screen.getByRole("status").textContent;
    const seen = [text()];
    await user.keyboard("{ArrowDown}");
    seen.push(text());
    expect(seen.some((t) => t.includes("No official filing was found, so the day comes from the earnings calendar."))).toBe(true);
    expect(seen.some((t) => !t.includes("No official filing"))).toBe(true);
    expect(seen.every((t) => !t.includes("8-K"))).toBe(true);
  });

  describe("the table view", () => {
    it("is the same rows: one per report, with the same figures", async () => {
      const user = userEvent.setup();
      render(<LedgerStrip live={live} />);
      await user.click(screen.getByRole("button", { name: "View as table" }));
      const table = screen.getByRole("table", { name: /Predictions and outcomes/ });
      const body = within(table).getAllByRole("row").slice(1);
      expect(body).toHaveLength(live.reports.length);
      const rows = ledgerRows(live.reports);
      body.forEach((tr, i) => {
        const r = rows[i]!;
        const cells = within(tr).getAllByRole("cell");
        expect(within(tr).getByRole("rowheader")).toHaveTextContent(r.report.ticker);
        expect(cells[0]).toHaveTextContent(r.realized === null ? "–" : r.realized.toFixed(1));
        expect(cells[1]).toHaveTextContent(r.values.B0 === null ? "–" : r.values.B0.toFixed(1));
        expect(cells[2]).toHaveTextContent(r.values.v0 === null ? "–" : r.values.v0.toFixed(1));
        expect(cells[3]).toHaveTextContent(r.values.implied === null ? "–" : r.values.implied.toFixed(1));
      });
    });
    it("carries the lock time as a seal and the basis note of an unconfirmed report", async () => {
      const user = userEvent.setup();
      viewport(1024);
      render(<LedgerStrip live={liveEdge["An unconfirmed report"]} />);
      await user.click(screen.getByRole("button", { name: "View as table" }));
      const table = screen.getByRole("table");
      // The lock time is an optional column, there from 768px: "Locked" is its header, once; the cells show the seal and the time.
      expect(within(table).getAllByText(/Locked/)).toHaveLength(1);
      expect(within(table).getByRole("columnheader", { name: "Locked" })).toBeInTheDocument();
      expect(within(table).getAllByText(/^Nov \d+, \d\d:\d\d UTC$/)).toHaveLength(2);
      // The table carries a 12px flag under the ticker; the note is in the readout.
      expect(within(table).getByText("not confirmed")).toBeInTheDocument();
      expect(within(table).queryByText(/official filing/)).not.toBeInTheDocument();
    });
  });

  it("puts the finding sentence in the title for ties without counting a tie as more", () => {
    render(<LedgerStrip live={liveEdge.Ties} />);
    // AAA realized = options (not more), BBB realized < options, CCC realized = options.
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("In 0 of 3 scored reports the stock moved more than options had priced.");
  });
});

describe("Scoreboard", () => {
  /** The scoreboard is a picture with no readout band: three rows that already carry their values. */
  const boardOf = (container: HTMLElement) => {
    const svg = container.querySelector("svg[role=img]");
    if (!svg) throw new Error("no scoreboard svg");
    return svg;
  };
  /** The three score figures, in the order the rows are drawn. */
  const figures = (svg: Element) => [...svg.querySelectorAll("text.font-serif")].map((t) => t.textContent);
  it("shows the common-set means to two decimals in three rows, in the fixed order under twenty reports, with none muted", () => {
    const { container } = render(<Scoreboard live={live} />);
    const svg = boardOf(container);
    expect(figures(svg)).toEqual(["3.44pts", "3.78pts", "3.91pts"]);
    expect([...svg.querySelectorAll("text.font-serif")].every((t) => !t.classList.contains("fill-ink-2"))).toBe(true);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Too early to rank: on the 15 reports all three called, each stock’s own history (B0) is closest.");
  });
  it("names each row with its mark, and has no separate stat row above the axis", () => {
    const { container } = render(<Scoreboard live={live} />);
    const names = [...boardOf(container).querySelectorAll("text.text-15")].map((t) => t.textContent);
    expect(names).toEqual(["B0, each stock’s own history", "v0, the linear model", "Options, the options market"]);
    expect(screen.queryAllByRole("definition")).toHaveLength(0);
  });
  it("matches the API's means exactly (they are what a recomputation gives; see scores.test.ts)", () => {
    const items = scoreItems(live.scoreboard);
    const { container } = render(<Scoreboard live={live} />);
    expect(figures(boardOf(container))).toEqual(items.map((i) => `${(i.mae ?? 0).toFixed(2)}pts`));
  });
  it("always shows n, the left-out reports and the unconfirmed count", () => {
    render(<Scoreboard live={live} />);
    expect(screen.getByText(/Averaged over the 15 reports all three called/)).toBeInTheDocument();
    expect(screen.getByText(/4 reports are left out/)).toBeInTheDocument();
    expect(screen.getByText(/1 of the 15 has no official filing, so the day comes from the earnings calendar/)).toBeInTheDocument();
  });
  it("sorts best first and mutes the others from twenty common reports on", () => {
    const { container } = render(<Scoreboard live={liveEdge["Twenty or more reports (ranked)"]} />);
    const values = [...boardOf(container).querySelectorAll("text.font-serif")];
    expect(values[0]).toHaveTextContent("0.76");
    expect(values[0]).not.toHaveClass("fill-ink-2");
    expect(values[1]).toHaveClass("fill-ink-2");
    expect(values[2]).toHaveClass("fill-ink-2");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("On the 22 reports all three called, the linear model (v0) has the smallest average miss.");
  });
  it("puts each mark on its own row at its true position on one axis from zero", () => {
    const { container } = render(<Scoreboard live={live} />);
    const svg = boardOf(container);
    // 300px: zero at 8, axis 0 to 4 over 8..192 (184px); rows 76 apart, hairline centres at 56, 132, 208.
    const b0 = svg.querySelector("circle.fill-b0");
    expect(Number(b0?.getAttribute("cx"))).toBeCloseTo(8 + (3.4436 / 4) * 184, 1);
    expect(Number(b0?.getAttribute("cy"))).toBe(56);
    const v0 = svg.querySelector("rect.fill-v0");
    expect(Number(v0?.getAttribute("x")) + 3.75).toBeCloseTo(8 + (3.784 / 4) * 184, 1);
    expect(Number(v0?.getAttribute("y")) + 3.75).toBe(132);
  });
  it("names the chart by its finding and describes how to read it", () => {
    const { container } = render(<Scoreboard live={live} />);
    const svg = boardOf(container);
    expect(svg.getAttribute("aria-label")).toMatch(/^Too early to rank/);
    const described = document.getElementById(svg.getAttribute("aria-describedby") ?? "");
    expect(described).toHaveTextContent(/shorter the line/);
  });
  it("replaces the title with an empty state when no report was called by all three", () => {
    render(<Scoreboard live={liveEdge["Nothing scored yet"]} />);
    expect(screen.getByRole("figure", { name: "No report has been called by all three yet." })).toBeInTheDocument();
  });
  it("has no readout band and is not a tab stop: its three rows already carry their values", () => {
    const { container } = render(<Scoreboard live={live} />);
    expect(container.querySelector("[data-readout]")).toBeNull();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(boardOf(container)).not.toHaveAttribute("tabindex");
    expect(container.querySelector("svg[role=group]")).toBeNull();
  });
  it("says under twenty reports that the site ranks only from twenty, as a display threshold and not a rule of the test", () => {
    render(<Scoreboard live={live} />);
    expect(screen.getByText(/The site ranks only from 20 common reports: that is a display threshold, not one of the test’s rules\./)).toBeInTheDocument();
  });
  it("leaves that sentence out once twenty reports are in", () => {
    render(<Scoreboard live={liveEdge["Twenty or more reports (ranked)"]} />);
    expect(screen.queryByText(/display threshold/)).not.toBeInTheDocument();
  });
  it("links to the definitions only where the page says where they are", () => {
    const { unmount } = render(<Scoreboard live={live} />);
    expect(screen.queryByRole("link", { name: "How to read this" })).not.toBeInTheDocument();
    unmount();
    render(<Scoreboard live={live} definitions="#how-to-read" />);
    expect(screen.getByRole("link", { name: "How to read this" })).toHaveAttribute("href", "#how-to-read");
  });
  it("says the data day and 'provisional' nowhere in its note: the page says them once", () => {
    render(<Scoreboard live={live} />);
    expect(screen.getByRole("figure").textContent).not.toMatch(/Data to|Provisional/);
  });
  it("shows the table view with both sets and, by name, the reports left out", async () => {
    const user = userEvent.setup();
    render(<Scoreboard live={live} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    expect(screen.getByRole("button", { name: "View as chart" })).not.toHaveAttribute("aria-pressed");
    const tables = screen.getAllByRole("table");
    expect(tables).toHaveLength(2);
    expect(within(tables[0]!).getAllByRole("row")).toHaveLength(4);
    const left = within(tables[1]!);
    for (const t of ["QCOM", "MELI", "ARM", "APP"]) expect(left.getByRole("rowheader", { name: t })).toBeInTheDocument();
    expect(within(tables[0]!).getAllByRole("cell").map((c) => c.textContent)).toContain("19");
  });
});

describe("RunningError", () => {
  it("names each line at its end with its current score, with a halo, and draws only the end marks below 480px", () => {
    const { container } = render(<RunningError live={live} meta={meta} />);
    const svg = svgOf(container);
    const labels = [...svg.querySelectorAll("text")].map((t) => t.textContent);
    expect(labels).toEqual(expect.arrayContaining(["B0 3.44", "v0 3.78", "Options 3.91"]));
    // The end mark, and the same mark again under the ring of the day picked on open (the latest).
    expect(svg.querySelectorAll("circle.fill-b0")).toHaveLength(2);
    expect(svg.querySelectorAll("path[fill=none]")).toHaveLength(3);
    const label = [...svg.querySelectorAll("text")].find((t) => t.textContent === "B0 3.44");
    expect(label).toHaveClass("stroke-bg");
    expect(label).toHaveAttribute("paint-order", "stroke");
  });
  it("draws a mark for every day that added a report from 480px", () => {
    chartWidth.value = 700;
    viewport(1024);
    const { container } = render(<RunningError live={live} meta={meta} />);
    expect(svgOf(container).querySelectorAll("circle.fill-b0")).toHaveLength(live.running_error.length + 1);
  });
  it("says how far the test has run below 480px, and not above", () => {
    const { unmount } = render(<RunningError live={live} meta={meta} />);
    expect(screen.getByText(new RegExp(`${meta.live_window.sessions_done} of ${meta.live_window.sessions} trading days have passed\\.`))).toBeInTheDocument();
    unmount();
    chartWidth.value = 700;
    viewport(1024);
    render(<RunningError live={live} meta={meta} />);
    expect(screen.queryByText(/trading days have passed\./)).not.toBeInTheDocument();
  });
  it("titles the axis Trading days", () => {
    chartWidth.value = 700;
    viewport(1024);
    const { container } = render(<RunningError live={live} meta={meta} />);
    const svg = svgOf(container);
    expect([...svg.querySelectorAll("text")].map((t) => t.textContent)).toContain("Trading days");
  });
  it("says how far apart the three averages are, without ranking anyone or repeating the scoreboard", () => {
    render(<RunningError live={live} meta={meta} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("After 15 reports the three averages are within 0.47 points of each other.");
  });
  it("shades nothing and writes no label in the plot: the note says there are too few reports to rank", () => {
    chartWidth.value = 700;
    viewport(1024);
    const { container } = render(<RunningError live={live} meta={meta} />);
    expect(svgOf(container).textContent).not.toContain("Too few to rank");
    expect(svgOf(container).querySelector("rect.fill-surface")).toBeNull();
    expect(document.querySelector("figcaption")).toHaveTextContent("Too few reports to rank until there are 20.");
  });
  it("draws one in-plot sentence and no axis before any report is scored", () => {
    const { container } = render(<RunningError live={liveEdge["Nothing scored yet"]} meta={meta} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Scores begin after the first reports are in.");
    const svg = container.querySelector("svg[role=img]")!;
    expect([...svg.querySelectorAll("text")].map((t) => t.textContent)).toEqual(["No scores yet"]);
    expect(svg.querySelectorAll("line")).toHaveLength(0);
    // Nothing to pick: no readout band (so no hint) and the chart is not a tab stop.
    expect(container.querySelector("[data-readout]")).toBeNull();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(svg).not.toHaveAttribute("tabindex");
    expect(container.querySelector("svg[role=group]")).toBeNull();
  });
  it("shows an error state, not a chart, when a scored day is outside the live window", () => {
    const outside = { ...live, running_error: [...live.running_error, { reaction_day: "2027-03-01", n: 16, mae: { B0: 0.03, v0: 0.03, implied: 0.03 } }] };
    render(<RunningError live={outside} meta={meta} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/outside the live window/);
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });
  it("leaves a gap, not a zero, for a predictor with no score on a day", () => {
    chartWidth.value = 700;
    viewport(1024);
    const gap = { ...live, running_error: live.running_error.map((p, i) => (i === 2 ? { ...p, mae: { B0: p.mae["B0"] ?? 0, implied: p.mae["implied"] ?? 0 } } : p)) };
    const { container } = render(<RunningError live={gap} meta={meta} />);
    // One mark fewer, plus the ringed copy of the latest day (picked on open).
    expect(svgOf(container).querySelectorAll("rect.fill-v0")).toHaveLength(live.running_error.length);
  });
  it("opens on the latest day, so the readout is a real day before anything is touched", () => {
    render(<RunningError live={live} meta={meta} />);
    expect(screen.getByRole("status")).toHaveTextContent(/Fri, Nov 13, after 15 reports/);
    expect(screen.getByRole("status").textContent).not.toMatch(/Select a|Tap a|arrow keys/i);
  });
  it("ticks the Mondays and the first day with data, and only those: a tick for each date written under the axis", () => {
    chartWidth.value = 700;
    viewport(1024);
    const { container } = render(<RunningError live={live} meta={meta} />);
    const mondays = meta.live_window.session_dates.filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1);
    expect(mondays.length).toBeGreaterThan(4);
    const dates = [...svgOf(container).querySelectorAll("text")].map((t) => t.textContent).filter((t) => /^[A-Z][a-z]{2} \d+$/.test(t));
    expect(dates.length).toBeGreaterThanOrEqual(mondays.length);
    expect(svgOf(container).querySelectorAll("line.stroke-hair-strong[y2]").length).toBeGreaterThanOrEqual(dates.length);
  });
  it("reads a picked day from the keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<RunningError live={live} meta={meta} />);
    (svgOf(container) as SVGSVGElement).focus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("status")).toHaveTextContent(`Thu, Nov 5, after 1 report`);
    await user.keyboard("{End}");
    expect(screen.getByRole("status")).toHaveTextContent(/Fri, Nov 13, after 15 reports/);
    expect(within(screen.getByRole("status")).getAllByRole("definition").map((d) => d.textContent)).toEqual(["3.44", "3.78", "3.91"]);
  });
  it("has a table view that is the payload's rows", async () => {
    const user = userEvent.setup();
    render(<RunningError live={live} meta={meta} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(live.running_error.length);
    live.running_error.forEach((p, i) => {
      const cells = within(rows[i]!).getAllByRole("cell");
      // The day, with its report count as a 12px sub-line; then B0, v0, options.
      expect(within(rows[i]!).getByRole("rowheader")).toHaveTextContent(`${p.n} ${p.n === 1 ? "report" : "reports"}`);
      expect(cells).toHaveLength(3);
      expect(cells[0]).toHaveTextContent(((p.mae["B0"] ?? 0) * 100).toFixed(2));
      expect(cells[2]).toHaveTextContent(((p.mae["implied"] ?? 0) * 100).toFixed(2));
    });
  });
});

describe("BaselineChart", () => {
  it("states the finding as the title", () => {
    render(<BaselineChart validation={validation} />);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "No model beats the baseline on validation. The closest, the linear model on v0 features, is 0.03\u00A0points better (p\u00A0=\u00A00.43).",
    );
  });
  it("draws a dot for every model, an interval for each that has one, and the p-value at the right", () => {
    const { container } = render(<BaselineChart validation={validation} />);
    const svg = svgOf(container);
    expect(svg.querySelectorAll("circle.fill-ink")).toHaveLength(7);
    expect(svg.querySelectorAll("g.stroke-ink")).toHaveLength(7);
    // The p values are plain numbers under the header "p (unadjusted)", which is there at every width.
    const ps = [...svg.querySelectorAll("text")].filter((t) => /^(0\.\d\d|1\.00|<\s?0\.001)$/.test(t.textContent) && t.getAttribute("text-anchor") === "end");
    expect(ps).toHaveLength(7);
    expect([...svg.querySelectorAll("text")].filter((t) => t.textContent === "p (unadjusted)")).toHaveLength(1);
  });
  it("labels the zero line and the frozen model's row, once each", () => {
    const { container } = render(<BaselineChart validation={validation} />);
    const texts = [...svgOf(container).querySelectorAll("text")].map((t) => t.textContent);
    expect(texts.filter((t) => t === "Same as baseline")).toHaveLength(1);
    expect(texts.filter((t) => t === "frozen for the live test")).toHaveLength(1);
    expect(texts).toEqual(expect.arrayContaining(["Better", "Worse"]));
  });
  it("draws the dot alone when the API supplies no interval, and still prints p", () => {
    const { container } = render(<BaselineChart validation={validationEdge["No interval from the API"]} />);
    expect(svgOf(container).querySelectorAll("g.stroke-ink")).toHaveLength(0);
    expect(svgOf(container).querySelectorAll("circle.fill-ink")).toHaveLength(2);
  });
  it("names the model whose interval lies left of zero", () => {
    render(<BaselineChart validation={validationEdge["One model beats the baseline"]} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("The linear model on v0 features beats the baseline on validation: its 95% interval lies left of zero and the adjusted test agrees.");
  });
  it("replaces the title with an empty state when no model was validated", () => {
    render(<BaselineChart validation={validationEdge["No models yet"]} />);
    expect(screen.getByRole("figure", { name: "No model has been validated against the baseline yet." })).toBeInTheDocument();
  });
  it("reads a picked model from the keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<BaselineChart validation={validation} />);
    // The default pick is the closest model.
    expect(screen.getByRole("status")).toHaveTextContent("Linear, v0 features");
    (svgOf(container) as SVGSVGElement).focus();
    await user.keyboard("{ArrowDown}{ArrowUp}");
    expect(screen.getByRole("status")).toHaveTextContent("frozen for the live test");
    expect(screen.getByRole("status")).toHaveTextContent(/95% interval/);
    // Both p-values go through formatP: 0.43 unadjusted, 1.00 adjusted.
    expect(screen.getByRole("status")).toHaveTextContent("p = 0.43; Holm\u2011adjusted p = 1.00");
  });
  describe("the forest form from 768px", () => {
    const forest = () => {
      chartWidth.value = 720;
      viewport(1024);
    };
    it("puts the names in a column, a p-value column under its own header, and gridlines the full height", () => {
      forest();
      const { container } = render(<BaselineChart validation={validation} />);
      const svg = svgOf(container);
      const texts = [...svg.querySelectorAll("text")].map((t) => t.textContent);
      expect(texts.filter((t) => t === "p (unadjusted)")).toHaveLength(1);
      // The figures alone, 0.43 not "p = 0.43".
      expect(texts).toContain("0.43");
      expect(texts.some((t) => t.startsWith("p\u00A0="))).toBe(false);
      const grid = [...svg.querySelectorAll("line.stroke-hair")].filter((l) => l.getAttribute("x1") === l.getAttribute("x2"));
      expect(grid.length).toBeGreaterThan(0);
      for (const g of grid) {
        expect(Number(g.getAttribute("y1"))).toBe(34);
        expect(Number(g.getAttribute("y2"))).toBe(34 + 7 * 40);
      }
    });
    it("keeps the dot on the same line as the name", () => {
      forest();
      const { container } = render(<BaselineChart validation={validation} />);
      const svg = svgOf(container);
      const dot = svg.querySelectorAll("circle.fill-ink")[1];
      const name = [...svg.querySelectorAll("text")].find((t) => t.textContent === "Linear, all features");
      expect(Number(dot?.getAttribute("cy"))).toBe(34 + 40 + 20);
      expect(name).toBeDefined();
    });
  });
  it("names the chart by its finding and describes how to read it", () => {
    const { container } = render(<BaselineChart validation={validation} />);
    const svg = svgOf(container);
    expect(svg.getAttribute("aria-label")).toMatch(/^No model beats the baseline/);
    expect(document.getElementById(svg.getAttribute("aria-describedby") ?? "")).toHaveTextContent(/Left of the zero line is better/);
  });
  it("without any interval says so, and the subtitle drops its sentence about the line", () => {
    render(<BaselineChart validation={validationEdge["No interval from the API"]} />);
    expect(screen.getByText(/95% interval not available for these models\./)).toBeInTheDocument();
    expect(screen.queryByText(/the line is its 95% interval/)).not.toBeInTheDocument();
  });
  it("with intervals, the subtitle explains the line and gives the relative figure", () => {
    render(<BaselineChart validation={validation} />);
    expect(screen.getByText(/the line is its 95% interval/)).toBeInTheDocument();
    expect(screen.getByText(/closest model has a 1\.0% lower average miss than the baseline/)).toBeInTheDocument();
    expect(screen.queryByText(/95% interval not available/)).not.toBeInTheDocument();
  });
  it("has a table view that is the models' rows with the same figures", async () => {
    const user = userEvent.setup();
    render(<BaselineChart validation={validation} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    const models = baselineRows(validation);
    expect(rows).toHaveLength(models.length);
    models.forEach((m, i) => {
      expect(within(rows[i]!).getByRole("rowheader")).toHaveTextContent(m.family);
      expect(within(rows[i]!).getByRole("rowheader")).toHaveTextContent(m.features);
      expect(within(rows[i]!).getAllByRole("cell")[0]).toHaveTextContent(Number(Math.abs(m.diff).toFixed(2)) === 0 ? "0.00" : (m.diff < 0 ? "−" : "+") + Math.abs(m.diff).toFixed(2));
    });
  });
});

describe("the charts wired to the API", () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const wrap = (node: React.ReactNode) => <QueryClientProvider client={createQueryClient()}>{node}</QueryClientProvider>;

  it("show their own skeleton while loading (a status, no title) and the chart once the data is in", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(json(live))));
    render(wrap(<LiveLedger headingLevel={3} />));
    expect(screen.getByRole("status")).toHaveTextContent("Loading the ledger");
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 3 })).toHaveTextContent("In 11 of 19 scored reports");
  });
  it("show an error that replaces the title, with Try again", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("down"))));
    render(wrap(<LiveScoreboard />));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the scoreboard.");
    expect(screen.getByRole("alert")).toHaveTextContent("The live API did not answer and there is no usable offline copy.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });
  it("show an error, not a throw, when a payload is malformed", async () => {
    const bad = structuredClone(live) as unknown as { reports: unknown };
    bad.reports = [null];
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(json(bad))));
    render(wrap(<LiveLedger />));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the ledger.");
    // The data arrived but cannot be read: it says so, not that the API did not answer.
    expect(screen.getByRole("alert")).toHaveTextContent("The data could not be read.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("did not answer");
  });
  it("load the running error from live and meta together", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(json(url.includes("meta") ? meta : live))));
    render(wrap(<LiveRunningError />));
    expect(await screen.findByRole("heading", { level: 2 })).toHaveTextContent("After 15 reports the three averages are within 0.47 points of each other.");
  });
  it("waits for meta as well as live before it draws the ledger, so its wording and band never change when meta arrives", async () => {
    let releaseMeta: (r: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => (url.includes("meta") ? new Promise<Response>((resolve) => (releaseMeta = resolve)) : Promise.resolve(json(live)))),
    );
    render(wrap(<LiveLedger />));
    // live is in, meta is not: still the skeleton, no readout band yet.
    expect(await screen.findByRole("status")).toHaveTextContent("Loading the ledger");
    expect(document.querySelector("[data-readout]")).toBeNull();
    releaseMeta(json(meta));
    expect(await screen.findByRole("heading", { level: 2 })).toHaveTextContent("In 11 of 19 scored reports");
    expect(document.querySelector("[data-readout]")).not.toBeNull();
  });
  it("draws the ledger without the session list when meta fails", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => (url.includes("meta") ? Promise.reject(new TypeError("down")) : Promise.resolve(json(live)))));
    render(wrap(<LiveLedger />));
    expect(await screen.findByRole("heading", { level: 2 }, { timeout: 5000 })).toHaveTextContent("In 11 of 19 scored reports");
  });
  it("load the baseline comparison from validation", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(json(validation))));
    render(wrap(<ValidationBaseline />));
    expect(await screen.findByRole("heading", { level: 2 })).toHaveTextContent("No model beats the baseline on validation");
  });
});


describe("the readout keeps one height, so picking never moves the chart", () => {
  const nodes = (container: HTMLElement) => [...container.querySelectorAll("[data-readout-sizer]")];
  it("lays out every row's readout in the same cell, hidden, so the band is as tall as the longest", async () => {
    const user = userEvent.setup();
    const { container } = render(<LedgerStrip live={live} />);
    const before = nodes(container);
    expect(before).toHaveLength(live.reports.length + 1);
    for (const n of before) {
      expect(n).toHaveAttribute("aria-hidden", "true");
      expect(n).toHaveClass("invisible", "col-start-1", "row-start-1");
    }
    const band = container.querySelector("[data-readout]");
    const heightClasses = (band?.className ?? "") + [...(band?.children ?? [])].map((c) => c.className).join(" ");
    // No fixed or minimum height class: the cell takes the height of its tallest occupant.
    expect(heightClasses).not.toMatch(/\b(min-)?h-/);
    // Picking every row changes nothing about the band's structure (the same occupants, one visible).
    (svgOf(container) as SVGSVGElement).focus();
    await user.keyboard("{ArrowDown}".repeat(live.reports.length));
    expect(nodes(container)).toHaveLength(before.length);
    expect(screen.getByRole("status")).not.toBeEmptyDOMElement();
  });
  it("does the same for the running error and the baseline, and the scoreboard has no band", () => {
    chartWidth.value = 300;
    expect(render(<Scoreboard live={live} />).container.querySelector("[data-readout]")).toBeNull();
    cleanup();
    for (const [node, n] of [
      [<RunningError key="r" live={live} meta={meta} />, live.running_error.length + 1],
      [<BaselineChart key="b" validation={validation} />, baselineRows(validation).length + 1],
    ] as const) {
      const { container, unmount } = render(node);
      expect(nodes(container)).toHaveLength(n);
      unmount();
    }
  });
});

describe("the ledger's wording for a report filed on a different day", () => {
  it("says in words when the filing and the calendar disagree (Cisco)", async () => {
    const user = userEvent.setup();
    const { container } = render(<LedgerStrip live={live} sessions={meta.live_window.session_dates} />);
    (svgOf(container) as SVGSVGElement).focus();
    await user.keyboard("{ArrowDown}");
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Scheduled to report after close on Wed, Nov 11. The results came a day later, after close on Thu, Nov 12, so the move is measured on Fri, Nov 13.");
    expect(status).toHaveTextContent("Cisco Systems, Inc.");
    // The "when" line shows the day the results came, so no date on screen seems to disagree.
    expect(status.querySelector("div.flex")).toHaveTextContent("Thu, Nov 12, after close");
    // Words a reader outside finance knows.
    expect(status.textContent).not.toMatch(/8-K|filed|calendar said/i);
  });
  it("says it in the table too, as a short marker in the row", async () => {
    const user = userEvent.setup();
    viewport(1024);
    render(<LedgerStrip live={live} sessions={meta.live_window.session_dates} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const csco = within(screen.getByRole("table")).getAllByRole("rowheader").find((h) => h.textContent.startsWith("CSCO"))!.closest("tr")!;
    // The sub-line leads with the reaction day in the chart's format, then the flag.
    expect(csco.querySelector("th")).toHaveTextContent("CSCOFri, Nov 13results a day later");
  });
  it("says it the same way at every width", async () => {
    const user = userEvent.setup();
    render(<LedgerStrip live={live} sessions={meta.live_window.session_dates} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const csco = within(screen.getByRole("table")).getAllByRole("rowheader").find((h) => h.textContent.startsWith("CSCO"))!;
    expect(csco).toHaveTextContent("CSCOFri, Nov 13results a day later");
  });
  it("flags only a scored report as not confirmed: a pending one has no filing yet, and the API sends confirmed false for it", async () => {
    const user = userEvent.setup();
    const pending = liveEdge["Nothing scored yet"];
    expect(pending.reports.every((r) => !r.confirmed && r.status === "pending")).toBe(true);
    const { container } = render(<LedgerStrip live={pending} />);
    (svgOf(container) as SVGSVGElement).focus();
    expect(screen.getByRole("status")).not.toHaveTextContent(/official filing|not confirmed/);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    expect(screen.getByRole("table")).not.toHaveTextContent("not confirmed");
  });
  it("lets a row grow only for its own content: sub-lines sit under the label, none is left empty; dates and markers never wrap", async () => {
    const user = userEvent.setup();
    viewport(1024);
    render(<LedgerStrip live={live} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const cells = [...document.querySelectorAll("td")].filter((td) => td.getAttribute("data-kind") === "text");
    expect(cells.length).toBeGreaterThan(0);
    for (const td of cells) expect(td).toHaveAttribute("data-nowrap");
    // The reaction day always; a second sub-line only for the three rows with a flag (results late, not confirmed twice).
    const heads = within(screen.getByRole("table")).getAllByRole("rowheader");
    expect(heads).toHaveLength(live.reports.length);
    for (const h of heads) expect(h.querySelectorAll(".sub-line").length).toBeGreaterThanOrEqual(1);
    expect(heads.filter((h) => h.querySelectorAll(".sub-line").length === 2)).toHaveLength(3);
    for (const h of heads) for (const line of h.querySelectorAll(".sub-line")) expect(line.textContent.trim()).not.toBe("");
  });
  it("never scrolls sideways: a table of the chart's own kind is not a scrolling table", async () => {
    const user = userEvent.setup();
    const { container } = render(<LedgerStrip live={live} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    expect(container.querySelector(".table-scroll")).toBeNull();
    expect(container.querySelector(".table-fade, .table-edge")).toBeNull();
    expect(container.querySelector("table")).toHaveClass("data-table-fit");
  });
});

describe("the ledger's key", () => {
  it("is the readout's own: four marks with their names in the values grid, and the unconfirmed note sits under the chart", () => {
    const { container } = render(<LedgerStrip live={live} />);
    expect(within(screen.getByRole("status")).getAllByRole("term").map((t) => t.textContent)).toEqual(["B0", "v0", "Options", "Realized"]);
    expect(container.querySelector("[data-legend]")).toBeNull();
    expect(screen.getByText(/An outlined bar is a report day not confirmed by a filing\./)).toBeInTheDocument();
  });
  it("shows the unconfirmed note only when the data has an unconfirmed report", () => {
    render(<LedgerStrip live={liveEdge["One report"]} />);
    expect(screen.queryByText(/An outlined bar is/)).not.toBeInTheDocument();
  });
  it("has no empty slot: Escape keeps the pick, and the band says no instructions", async () => {
    const user = userEvent.setup();
    const { container } = render(<LedgerStrip live={live} />);
    (svgOf(container) as SVGSVGElement).focus();
    await user.keyboard("{ArrowDown}{ArrowDown}{Escape}");
    expect(screen.getByRole("status")).toHaveTextContent("NBIS");
    expect(screen.getByRole("status")).not.toHaveTextContent(/Select a row|Tap a row/);
    // The instructions are in the accessible description.
    const described = document.getElementById(svgOf(container).getAttribute("aria-describedby") ?? "");
    expect(described).toHaveTextContent(/arrow keys/);
  });
  it("writes a pending value as an en dash", () => {
    const { container } = render(<LedgerStrip live={liveEdge["Nothing scored yet"]} />);
    const dashes = [...svgOf(container).querySelectorAll("text")].filter((t) => t.textContent === "\u2013");
    expect(dashes).toHaveLength(3);
    for (const d of dashes) expect(d).toHaveClass("fill-ink");
  });
});

describe("the table views follow the table-view rules", () => {
  it("baseline: model, difference, interval as one column, p (unadjusted); the same-on-every-row values go in a note", async () => {
    const user = userEvent.setup();
    viewport(1024);
    render(<BaselineChart validation={validation} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Model", "Difference, points", "95% interval", "p\u2011value (unadjusted)"]);
    // The interval is one cell: "−0.115 to +0.049".
    expect(within(table).getAllByRole("cell")[1]).toHaveTextContent("−0.12 to +0.05");
    // "frozen for the live test" is a 12px sub-line directly under the model's name; the other rows have no sub-line, so their rows are not padded.
    const heads = within(table).getAllByRole("rowheader");
    expect(heads.filter((h) => h.textContent.includes("frozen for the live test"))).toHaveLength(1);
    expect(heads.filter((h) => h.querySelectorAll(".sub-line").length > 0)).toHaveLength(1);
    expect(heads[0]).toHaveTextContent("Linear, v0 featuresfrozen for the live test");
    // 735 reports and the Holm-adjusted p of 1.00 are identical on every row: said once, under the table.
    expect(screen.getByText(/Every model is scored on the same 735 reports\. The Holm\u2011adjusted p\u2011value is 1\.00 for every model\./)).toBeInTheDocument();
    expect(within(table).queryByText("735")).not.toBeInTheDocument();
  });
  it("baseline, on a phone: the interval is a second line in the difference cell", async () => {
    const user = userEvent.setup();
    render(<BaselineChart validation={validation} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Model", "Difference, points", "p\u2011value (unadjusted)"]);
    expect(within(table).getAllByRole("cell")[0]).toHaveTextContent("−0.03−0.12 to +0.05");
  });
  it("baseline: a count or a Holm-adjusted p that differs between rows becomes a sub-line instead of a note", async () => {
    const user = userEvent.setup();
    const varied = structuredClone(validation);
    const t = varied.tests.find((x) => x.comparison.startsWith("linear_v0 vs b0"))!;
    t.p_holm = 0.049;
    t.n = 700;
    render(<BaselineChart validation={varied} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const table = screen.getByRole("table");
    expect(screen.queryByText(/Every model is scored on the same/)).not.toBeInTheDocument();
    expect(within(table).getAllByRole("rowheader")[0]).toHaveTextContent("700 reports");
    expect(within(table).getAllByRole("cell")[1]).toHaveTextContent("adjusted 0.049");
  });
  it("scoreboard: the left-out table has its own heading and Ticker, Report, No prediction from", async () => {
    const user = userEvent.setup();
    render(<Scoreboard live={live} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    expect(screen.getByRole("heading", { level: 3, name: "Left out of the common set (4)" })).toBeInTheDocument();
    const tables = screen.getAllByRole("table");
    expect(within(tables[1]!).getAllByRole("columnheader").filter((h) => h.getAttribute("aria-hidden") !== "true").map((h) => h.textContent)).toEqual(["Ticker", "Report", "No prediction from"]);
    for (const td of within(tables[1]!).getAllByRole("cell")) if (td.getAttribute("data-kind") === "text") expect(td).toHaveAttribute("data-nowrap");
    expect(within(tables[0]!).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Predictor", "All three called", "Its own reports", "Reports"]);
    // The note under the tables states n, the reports left out and the unconfirmed count, as the chart view does.
    expect(screen.getByText(/Averaged over the 15 reports all three called\. 4 reports are left out/)).toBeInTheDocument();
    expect(screen.getByText(/1 of the 15 has no official filing/)).toBeInTheDocument();
  });
  it("the scoreboard's table sits in a grid column that can shrink, so it scrolls inside itself", async () => {
    const user = userEvent.setup();
    const { container } = render(<Scoreboard live={live} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const grid = container.querySelector("table")!.closest(".grid")!;
    expect(grid).toHaveClass("grid-cols-1");
    for (const t of container.querySelectorAll("table")) expect(t.closest(".min-w-0")).not.toBeNull();
  });
});

describe("a readout is at most four short lines", () => {
  const lines = (container: HTMLElement) => [...container.querySelectorAll("[data-readout-sizer]")].slice(1).map((n) => n.firstElementChild?.children.length ?? 0);
  it("holds to four blocks in the ledger (what, when with the seal, the values on one grid, a note only when needed)", () => {
    const { container } = render(<LedgerStrip live={live} sessions={meta.live_window.session_dates} />);
    const counts = lines(container);
    expect(counts).toHaveLength(live.reports.length);
    for (const n of counts) {
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(4);
    }
    // Only the filed-late report and the two unconfirmed ones carry the fourth block, the note.
    expect(counts.filter((n) => n === 4)).toHaveLength(3);
  });
  it("holds to three blocks or fewer elsewhere", () => {
    for (const [node, max] of [
      [<RunningError key="r" live={live} meta={meta} />, 2],
      [<BaselineChart key="b" validation={validation} />, 3],
    ] as const) {
      const { container, unmount } = render(node);
      for (const n of lines(container)) expect(n).toBeLessThanOrEqual(max);
      unmount();
    }
  });
});
