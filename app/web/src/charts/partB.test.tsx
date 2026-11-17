import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../api";
import { EventField } from "./EventField";
import { GapPath, GapPaths } from "./GapPath";
import { ImpliedHeatmap } from "./ImpliedHeatmap";
import { ImpliedHistory } from "./ImpliedHistory";
import { TechSplit } from "./TechSplit";
import { TheBreak, breakStat } from "./TheBreak";
import { breakReports } from "./breakData";
import { eventRows, yearStats } from "./events";
import { breakFinding, eventFinding } from "./findings";
import { FIXTURES } from "./fixtures";
import { heatRows, heatStat } from "./heatmap";
import { CompanyGapPaths, CompanyImpliedHistory, StoryBreak, StoryEventField, StoryImpliedHeatmap, StoryTechSplit } from "./loaders";
import { techGroups, techUpper } from "./tech";

// The charts draw at the container's width, which jsdom cannot measure: fix it (the unit tests of layout do the pixel work).
const chartWidth = vi.hoisted(() => ({ value: 800 }));
vi.mock("./useChartWidth", () => ({ useChartWidth: () => [{ current: null }, chartWidth.value] }));

const viewport = (px: number) =>
  vi.stubGlobal("matchMedia", (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)?.[1];
    return { matches: min !== undefined && Number(min) <= px, media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
  });

const canvas = vi.hoisted(() => ({ arcs: 0, fills: [] as { alpha: number }[], sized: [] as [number, number][] }));

beforeEach(() => {
  chartWidth.value = 800;
  canvas.arcs = 0;
  canvas.fills = [];
  canvas.sized = [];
  viewport(1440);
  const context = {
    globalAlpha: 1,
    fillStyle: "",
    font: "",
    measureText: () => ({ width: 0 }),
    setTransform: () => undefined,
    clearRect: () => undefined,
    beginPath: () => undefined,
    arc: () => {
      canvas.arcs += 1;
    },
    fill() {
      canvas.fills.push({ alpha: this.globalAlpha });
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    canvas.sized.push([this.width, this.height]);
    return context as unknown as CanvasRenderingContext2D;
  } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const { events, eventsEdge, surface, surfaceEdge, companies, companyEdge, breakLive, breakEdge, meta } = FIXTURES;
const svgOf = (container: HTMLElement) => {
  const svg = container.querySelector("svg[role=group]");
  if (!svg) throw new Error("no chart svg");
  return svg as SVGSVGElement;
};
const sessions = meta.live_window.session_dates;

describe("no chart writes a style string (the production CSP forbids it)", () => {
  const all = () => [
    <EventField key="a" events={events} />,
    ...Object.values(eventsEdge).map((e, i) => <EventField key={`e${i}`} events={e} />),
    <TechSplit key="b" events={events} />,
    ...Object.values(eventsEdge).map((e, i) => <TechSplit key={`t${i}`} events={e} />),
    <ImpliedHeatmap key="c" surface={surface} />,
    ...Object.values(surfaceEdge).map((s, i) => <ImpliedHeatmap key={`h${i}`} surface={s} />),
    ...[...Object.values(companies), ...Object.values(companyEdge)].flatMap((c, i) => [
      <ImpliedHistory key={`i${i}`} company={c} />,
      <GapPaths key={`g${i}`} company={c.company} days={c.price_paths.days} paths={c.price_paths.paths} />,
      ...c.price_paths.paths.slice(0, 1).map((p) => <GapPath key={`s${i}`} company={c.company} days={c.price_paths.days} path={p} />),
    ]),
    <TheBreak key="d" live={breakLive} sessions={sessions} />,
    ...Object.values(breakEdge).map((b, i) => <TheBreak key={`b${i}`} live={b} sessions={sessions} />),
  ];
  it.each([1440, 360])("has no style attribute anywhere, at %ipx", (px) => {
    viewport(px);
    chartWidth.value = px - 40;
    for (const node of all()) {
      const { container, unmount } = render(node);
      expect(container.querySelectorAll("[style]")).toHaveLength(0);
      unmount();
    }
  });
});

describe("EventField", () => {
  const rows = eventRows(events);
  it("states the finding as the title and names the chart by it", () => {
    render(<EventField events={events} />);
    expect(screen.getByRole("figure", { name: /A typical earnings‑day move is 3\.7%\. One report in ten moves more than 11\.4%\./ })).toBeInTheDocument();
    expect(eventFinding({ n: rows.length, median: 3.7, p90: 11.4 })).toMatch(/3\.7%/);
  });
  it("draws one dot per report on the canvas, at the device's resolution up to 2", () => {
    render(<EventField events={events} />);
    expect(canvas.arcs).toBe(7018);
    expect(canvas.fills).toHaveLength(7018);
    expect(canvas.fills.every((f) => f.alpha === 0.3)).toBe(true);
  });
  it("fades the other group to 15% of the dots' own opacity and keeps every dot in place", async () => {
    const user = userEvent.setup();
    render(<EventField events={events} />);
    canvas.arcs = 0;
    canvas.fills = [];
    await user.click(screen.getByRole("button", { name: "Tech" }));
    expect(canvas.arcs).toBe(7018);
    const tech = rows.filter((r) => r.tech).length;
    expect(canvas.fills.filter((f) => f.alpha === 0.3)).toHaveLength(tech);
    expect(canvas.fills.filter((f) => Math.abs(f.alpha - 0.045) < 1e-9)).toHaveLength(7018 - tech);
    expect(screen.getByRole("button", { name: "Tech" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "false");
  });
  it("reads a report from the keyboard in the readout, in date order, and moves nothing", async () => {
    const user = userEvent.setup();
    const { container } = render(<EventField events={events} />);
    expect(screen.getByRole("status")).toHaveTextContent(/Select a dot/);
    svgOf(container).focus();
    await user.keyboard("{ArrowRight}");
    const first = rows[0];
    expect(screen.getByRole("status")).toHaveTextContent(`${first?.ticker} moved ${first?.move.toFixed(1)}%`);
    expect(screen.getByRole("status")).toHaveTextContent("2004");
    await user.keyboard("{End}");
    const last = rows[rows.length - 1];
    expect(screen.getByRole("status")).toHaveTextContent(`${last?.ticker} moved`);
  });
  it("keeps the same readout height for every pick: the band is sized by a worst case, not by the pick", () => {
    render(<EventField events={events} />);
    expect(document.querySelectorAll("[data-readout-sizer]").length).toBeLessThanOrEqual(3);
  });
  it("has a table view with one row per year, the same medians as the chart", async () => {
    const user = userEvent.setup();
    render(<EventField events={events} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const table = screen.getByRole("table");
    const body = within(table).getAllByRole("row").slice(1);
    const stats = yearStats(rows);
    expect(body).toHaveLength(stats.length);
    expect(body[0]).toHaveTextContent(String(stats[0]?.year));
    expect(body[0]).toHaveTextContent(stats[0]?.median.toFixed(1) ?? "");
  });
  it("counts the moves above the axis as the top rail in the note", () => {
    render(<EventField events={eventsEdge["Moves far above the rest"]} />);
    expect(screen.getByRole("figure")).toHaveTextContent(/1 move above 100 points sits on the top rail; the largest is 120\.0\./);
  });
  it("says there is nothing to show with no reports, and draws too few reports as too few", () => {
    const { unmount } = render(<EventField events={eventsEdge["No reports"]} />);
    expect(screen.getByRole("figure", { name: "There are no earnings reports to show." })).toBeInTheDocument();
    unmount();
    render(<EventField events={eventsEdge["Too few reports"]} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Only 12 reports: too few to say what a typical move is.");
  });
});

describe("TechSplit", () => {
  const rows = eventRows(events);
  it("states each group's median in the title", () => {
    render(<TechSplit events={events} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Technology names move 4.4% at the median, non‑technology 3.3%.");
  });
  it("draws a bar per bin and per group", () => {
    const { container } = render(<TechSplit events={events} />);
    const bars = svgOf(container).querySelectorAll("rect.fill-ink-2");
    expect(bars).toHaveLength(2 * techUpper(rows));
  });
  it("reads a bin from the keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<TechSplit events={events} />);
    svgOf(container).focus();
    await user.keyboard("{ArrowRight}");
    const [tech] = techGroups(rows, techUpper(rows));
    expect(screen.getByRole("status")).toHaveTextContent("Technology");
    expect(screen.getByRole("status")).toHaveTextContent(`${tech?.counts[0]} of ${tech?.n.toLocaleString("en-US")} reports`);
  });
  it("has a table view of both groups' medians and the reports in every bin", async () => {
    const user = userEvent.setup();
    render(<TechSplit events={events} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const tables = screen.getAllByRole("table");
    expect(tables).toHaveLength(2);
    expect(within(tables[1]!).getAllByRole("row")).toHaveLength(1 + techUpper(rows) + 1);
    expect(within(tables[0]!).getAllByRole("row")).toHaveLength(3);
  });
  it("says too few when a group has under thirty reports, and which group is missing when one has none", () => {
    const { unmount } = render(<TechSplit events={eventsEdge["Too few reports"]} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Too few reports in one group to compare: 6 technology, 6 non‑technology.");
    unmount();
    render(<TechSplit events={eventsEdge["One kind of company only"]} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("There are no technology reports to compare.");
  });
});

describe("ImpliedHeatmap", () => {
  const rows = heatRows(surface);
  const cells = rows.flatMap((r) => r.cells);
  it("states what it counted: all but four of the companies that reported stood highest before the report", () => {
    render(<ImpliedHeatmap surface={surface} />);
    const stat = heatStat(surface);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(`${stat.highest} of the ${stat.n} companies that reported stood highest`);
  });
  it("draws a cell per company and session, a hatch where there is no value, a notch where the value is theoretical and a tick on each report day", () => {
    const { container } = render(<ImpliedHeatmap surface={surface} />);
    const svg = svgOf(container);
    expect(svg.querySelectorAll("rect[class*='fill-seq']")).toHaveLength(cells.filter((c) => c.value !== null).length);
    expect(svg.querySelectorAll("rect[fill^='url(']")).toHaveLength(cells.filter((c) => c.value === null).length);
    expect(svg.querySelectorAll("path.fill-ink")).toHaveLength(cells.filter((c) => c.theo).length);
    expect(svg.querySelectorAll("rect.fill-ink")).toHaveLength(rows.filter((r) => r.reportIndex !== null).length);
  });
  it("colours a cell by its step", () => {
    const { container } = render(<ImpliedHeatmap surface={surfaceEdge["A small grid"]} />);
    // AAA's second cell is 8.2% a day: the 6 to 9 step.
    expect(svgOf(container).querySelectorAll("rect.fill-seq-3").length).toBeGreaterThan(0);
  });
  it("names the groups with their counts", () => {
    const { container } = render(<ImpliedHeatmap surface={surface} />);
    const text = svgOf(container).textContent;
    expect(text).toContain("Reported, 19");
    expect(text).toContain("Reporting soon, 17");
    expect(text).toContain("The rest, 74");
  });
  it("on a phone shows the first two groups and a button for the rest, which a click reveals", async () => {
    viewport(390);
    chartWidth.value = 350;
    const user = userEvent.setup();
    const { container } = render(<ImpliedHeatmap surface={surface} />);
    expect(svgOf(container).querySelectorAll("text.font-mono")).toHaveLength(36);
    await user.click(screen.getByRole("button", { name: "Show all 110 companies" }));
    expect(svgOf(container).querySelectorAll("text.font-mono")).toHaveLength(110);
    expect(screen.getByRole("button", { name: "Show fewer companies" })).toBeInTheDocument();
  });
  it("reads a cell from the keyboard: down a row, right a session", async () => {
    const user = userEvent.setup();
    const { container } = render(<ImpliedHeatmap surface={surface} />);
    svgOf(container).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("status")).toHaveTextContent(rows[0]?.ticker ?? "");
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("status")).toHaveTextContent(rows[1]?.ticker ?? "");
    expect(screen.getByRole("status")).toHaveTextContent(/a day/);
  });
  it("gives a reason for a missing value in the readout", async () => {
    const user = userEvent.setup();
    const { container } = render(<ImpliedHeatmap surface={surfaceEdge["A small grid"]} />);
    svgOf(container).focus();
    // DDD (row 3), the fourth session has no value.
    await user.keyboard("{ArrowRight}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(screen.getByRole("status")).toHaveTextContent("No value: no quotes.");
  });
  it("has a table of the companies that reported, with the value before and after", async () => {
    const user = userEvent.setup();
    render(<ImpliedHeatmap surface={surface} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(1 + 19);
  });
  it("says nobody has reported, and shows an empty grid as empty", () => {
    const { unmount } = render(<ImpliedHeatmap surface={surfaceEdge["Nobody has reported"]} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("No company in the grid has reported yet.");
    unmount();
    render(<ImpliedHeatmap surface={surfaceEdge["An empty grid"]} />);
    expect(screen.getByRole("figure", { name: "No company in the grid has reported yet." })).toBeInTheDocument();
  });
});

describe("ImpliedHistory", () => {
  it("draws a diamond per session and the report line, Cisco", () => {
    const { container } = render(<ImpliedHistory company={companies.CSCO} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Options priced a peak of 8\.6% a day before the report and 1\.8% a day after it\./);
    expect(svgOf(container).querySelectorAll("path.fill-implied")).toHaveLength(8);
    expect(svgOf(container).textContent).toContain("Report, after close");
  });
  it("leaves a gap for a missing value and draws a theoretical one hollow", () => {
    const { container } = render(<ImpliedHistory company={companyEdge["A gap and theoretical cells in the implied history"]} />);
    const svg = svgOf(container);
    expect(svg.querySelectorAll("path.fill-implied")).toHaveLength(6);
    expect(svg.querySelectorAll("path.fill-bg.stroke-implied")).toHaveLength(1);
    expect(svg.querySelectorAll("path.stroke-implied[fill=none]")).toHaveLength(1);
    expect(svg.querySelector("path.stroke-implied[fill=none]")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
  });
  it("says where it is now when the report is still to come, and draws no report line", () => {
    const { container } = render(<ImpliedHistory company={companies.NVDA} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Options are pricing 3\.6% a day, up from 2\.4% on/);
    expect(svgOf(container).textContent).not.toContain("Report,");
    expect(screen.getByText(/The company reports on Tue, Nov 17/)).toBeInTheDocument();
  });
  it("gives the range with no report in the window", () => {
    render(<ImpliedHistory company={companies.AAPL} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Options priced between 1\.0% and 1\.8% a day over 8 sessions\./);
  });
  it("replaces the title with an empty state when there is no history", () => {
    render(<ImpliedHistory company={{ ...companies.AAPL, implied_history: null }} />);
    expect(screen.getByRole("figure", { name: /Apple has no options prices in the data yet\./ })).toBeInTheDocument();
  });
  it("reads a session from the keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<ImpliedHistory company={companies.CSCO} />);
    svgOf(container).focus();
    await user.keyboard("{End}");
    expect(screen.getByRole("status")).toHaveTextContent("Fri, Nov 13");
    expect(screen.getByRole("status")).toHaveTextContent("1.8% a day");
  });
  it("has a table view with one row per session", async () => {
    const user = userEvent.setup();
    render(<ImpliedHistory company={companies.CSCO} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(9);
    expect(screen.getByRole("table")).toHaveTextContent("Report, after close");
  });
});

describe("GapPath", () => {
  const cisco = companies.CSCO;
  const path = cisco.price_paths.paths[0];
  if (!path) throw new Error("no path");
  it("states how far the stock moved in typical days and labels the bracket with the signed move", () => {
    const { container } = render(<GapPath company={cisco.company} days={cisco.price_paths.days} path={path} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Cisco Systems fell 8\.4% on Thu, Aug.13, 4\.8 times its typical day\./);
    expect(svgOf(container).textContent).toContain("−8.4%");
  });
  it("draws two lines (before and after the break) and one bracket", () => {
    const { container } = render(<GapPath company={cisco.company} days={cisco.price_paths.days} path={path} />);
    const svg = svgOf(container);
    expect(svg.querySelectorAll("path.stroke-ink-2")).toHaveLength(2);
    expect(svg.querySelectorAll("line.stroke-ink")).toHaveLength(3);
  });
  it("reads a day from the keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<GapPath company={cisco.company} days={cisco.price_paths.days} path={path} />);
    svgOf(container).focus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("status")).toHaveTextContent("Day −20");
    await user.keyboard("{End}");
    expect(screen.getByRole("status")).toHaveTextContent("Day +5");
  });
  it("has a table view with one row per day", async () => {
    const user = userEvent.setup();
    render(<GapPath company={cisco.company} days={cisco.price_paths.days} path={path} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(1 + 26);
  });
  it("says the close is not in yet for a report whose reaction day is missing, and has no path for one with no base", () => {
    const missing = { ...path, closes: path.closes.map((c, i) => (i >= 20 ? null : c)) };
    const { unmount } = render(<GapPath company={cisco.company} days={cisco.price_paths.days} path={missing} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Cisco Systems has not closed on its reaction day yet.");
    unmount();
    render(<GapPath company={cisco.company} days={cisco.price_paths.days} path={{ ...path, closes: path.closes.map(() => null) }} />);
    expect(screen.getByRole("figure", { name: "Cisco Systems has no price path for this report." })).toBeInTheDocument();
  });
});

describe("GapPaths", () => {
  const aapl = companies.AAPL;
  it("states the median and the range of the sizes of the last reports' moves", () => {
    render(<GapPaths company={aapl.company} days={aapl.price_paths.days} paths={aapl.price_paths.paths} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Apple’s last eight reports moved it by 2.2% at the median, from 0.4% to 7.4%.");
  });
  it("draws a panel per report on one shared scale: the same tick labels in every panel", () => {
    const { container } = render(<GapPaths company={aapl.company} days={aapl.price_paths.days} paths={aapl.price_paths.paths} />);
    const svg = svgOf(container);
    expect(svg.querySelectorAll("text.font-semibold.text-12.fill-ink-2")).toHaveLength(8);
    const ticks = [...svg.querySelectorAll("text.fill-ink-3.text-12")].map((t) => t.textContent);
    // 60, 80, 100, 120 in each of eight panels.
    expect(ticks.filter((t) => t === "100")).toHaveLength(8);
    expect(ticks.filter((t) => t === "60")).toHaveLength(8);
  });
  it("uses two columns on a phone and four on a wide screen", () => {
    const wide = render(<GapPaths company={aapl.company} days={aapl.price_paths.days} paths={aapl.price_paths.paths} />);
    const heightWide = Number(svgOf(wide.container).getAttribute("height"));
    wide.unmount();
    viewport(390);
    chartWidth.value = 350;
    const phone = render(<GapPaths company={aapl.company} days={aapl.price_paths.days} paths={aapl.price_paths.paths} />);
    expect(Number(svgOf(phone.container).getAttribute("height"))).toBeGreaterThan(1.8 * heightWide);
  });
  it("reads a report from the keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<GapPaths company={aapl.company} days={aapl.price_paths.days} paths={aapl.price_paths.paths} />);
    svgOf(container).focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(screen.getByRole("status")).toHaveTextContent("Fri, Jul 31");
    expect(screen.getByRole("status")).toHaveTextContent("Moved −7.4%");
  });
  it("has a table with one row per report: the move, the typical day and how many times", async () => {
    const user = userEvent.setup();
    render(<GapPaths company={aapl.company} days={aapl.price_paths.days} paths={aapl.price_paths.paths} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const rows = within(screen.getByRole("table")).getAllByRole("row");
    expect(rows).toHaveLength(9);
    expect(rows[1]).toHaveTextContent("−1.9%");
  });
  it("shows a report with missing closes and an unknown typical day, and says so", () => {
    const m = companyEdge["Missing days and an unknown typical day"];
    const { container } = render(<GapPaths company={m.company} days={m.price_paths.days} paths={m.price_paths.paths} />);
    expect(svgOf(container).textContent).toMatch(/Not in yet|Reaction day not in yet/);
  });
  it("says there are no earlier reports for a company with none", () => {
    render(<GapPaths company={companies.ARM.company} days={companies.ARM.price_paths.days} paths={[]} />);
    expect(screen.getByRole("figure", { name: /has no earlier reports with prices/ })).toBeInTheDocument();
  });
});

describe("TheBreak", () => {
  const { shown } = breakReports(breakLive);
  const newest = shown[shown.length - 1];
  const previous = shown[shown.length - 2];
  if (!newest || !previous) throw new Error("fixture too small");
  const title = (r: typeof newest) => breakFinding(breakStat(r));
  it("opens on the newest scored report and states its finding", () => {
    render(<TheBreak live={breakLive} sessions={sessions} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(title(newest));
    expect(screen.getByText(/Report 19 of 19/)).toBeInTheDocument();
  });
  it("draws the three brackets, the bar and the line, each in its colour", () => {
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    const svg = svgOf(container);
    expect(svg.querySelectorAll("line.stroke-b0, line.stroke-v0, line.stroke-implied")).toHaveLength(9);
    expect(svg.querySelectorAll("circle.fill-b0, rect.fill-v0, path.fill-implied")).toHaveLength(6);
    expect(svg.querySelectorAll("rect.fill-real")).toHaveLength(1);
    expect(svg.querySelectorAll("path.break-pre, path.break-post")).toHaveLength(2);
  });
  it("steps back to the previous report with the button, and the title, readout and chart change together", async () => {
    const user = userEvent.setup();
    render(<TheBreak live={breakLive} sessions={sessions} />);
    await user.click(screen.getByRole("button", { name: "Previous report" }));
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(title(previous));
    expect(screen.getByRole("status")).toHaveTextContent(previous.ticker);
    expect(screen.getByText(/Report 18 of 19/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next report" }));
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(title(newest));
  });
  it("has no next report at the newest and no previous at the oldest (the buttons are disabled)", async () => {
    const user = userEvent.setup();
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    expect(screen.getByRole("button", { name: "Next report" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Previous report" })).toBeEnabled();
    svgOf(container).focus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("button", { name: "Previous report" })).toBeDisabled();
    expect(screen.getByText(/Report 1 of 19/)).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByText(/Report 2 of 19/)).toBeInTheDocument();
    await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(screen.getByText(/Report 1 of 19/)).toBeInTheDocument();
  });
  it("keeps the title's room the same for every report: all titles are laid out and only one is visible", () => {
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    const sizers = container.querySelectorAll("h2 [aria-hidden]");
    expect(sizers).toHaveLength(18);
  });
  it("never steps to a pending report and counts only the ones it can draw", () => {
    render(<TheBreak live={breakEdge["A pending report is never stepped to"]} sessions={sessions} />);
    expect(screen.getByText(/Report 2 of 2/)).toBeInTheDocument();
  });
  it("has no previous or next to step to with one report", () => {
    render(<TheBreak live={breakEdge["One scored report"]} sessions={sessions} />);
    expect(screen.getByRole("button", { name: "Next report" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Previous report" })).toBeDisabled();
  });
  it("says there is nothing to show with nothing scored", () => {
    render(<TheBreak live={breakEdge["Nothing scored"]} sessions={sessions} />);
    expect(screen.getByRole("figure", { name: "No scored report has a price path to show yet." })).toBeInTheDocument();
  });
  it("says how many scored reports it left out, and why", () => {
    const payload = structuredClone(breakLive);
    const first = payload.reports[0];
    if (first) delete first.price_path;
    render(<TheBreak live={payload} sessions={sessions} />);
    expect(screen.getByText(/1 scored report is not shown: .* \(no price path in the data\)\./)).toBeInTheDocument();
  });
  it("says a report with no price path anywhere is not drawable", () => {
    const payload = structuredClone(breakLive);
    for (const r of payload.reports) delete r.price_path;
    render(<TheBreak live={payload} sessions={sessions} />);
    expect(screen.getByRole("figure", { name: "No scored report has a price path to show yet." })).toHaveTextContent("19 scored reports have no usable price path in the data.");
  });
  it("says a report not confirmed by a filing was measured on the calendar's day", () => {
    const unconfirmed = shown.find((r) => !r.confirmed);
    expect(unconfirmed).toBeDefined();
    expect(title(unconfirmed!)).toMatch(/what the calendar says was its earnings day/);
  });
  it("has a table view of the report and of every close", async () => {
    const user = userEvent.setup();
    render(<TheBreak live={breakLive} sessions={sessions} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const tables = screen.getAllByRole("table");
    expect(tables).toHaveLength(2);
    expect(within(tables[0]!).getAllByRole("row")).toHaveLength(2);
    expect(within(tables[1]!).getAllByRole("row")).toHaveLength(1 + newest.price_path.length);
    expect(tables[1]).toHaveTextContent("last close before the report");
  });
  it("uses the phone's drawing below 640px: ten days before the report", () => {
    viewport(390);
    chartWidth.value = 350;
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    expect(svgOf(container).textContent).toContain("−10");
    expect(svgOf(container).textContent).not.toContain("−20");
    expect(svgOf(container).textContent).toContain("Realized");
  });
});

describe("the part B charts wired to the API", () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const wrap = (node: React.ReactNode) => <QueryClientProvider client={createQueryClient()}>{node}</QueryClientProvider>;

  it("the event field shows its skeleton while loading and the chart once the events are in", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(json(events))));
    render(wrap(<StoryEventField headingLevel={3} />));
    expect(screen.getByRole("status")).toHaveTextContent("Loading the event field");
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 3 })).toHaveTextContent("A typical earnings‑day move is 3.7%");
  });
  it("the technology split and the heatmap draw from their own resources", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(json(url.includes("surface") ? surface : events))));
    render(wrap(<><StoryTechSplit headingLevel={3} /><StoryImpliedHeatmap headingLevel={3} /></>));
    expect(await screen.findByText(/Technology names move 4\.4% at the median/)).toBeInTheDocument();
    expect(await screen.findByText(/15 of the 19 companies that reported/)).toBeInTheDocument();
  });
  it("the company charts read the company's own payload", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        calls.push(url);
        return Promise.resolve(json(companies.CSCO));
      }),
    );
    render(wrap(<><CompanyGapPaths ticker="CSCO" headingLevel={3} /><CompanyImpliedHistory ticker="CSCO" headingLevel={3} /></>));
    expect(await screen.findByText(/Cisco Systems’ last eight reports/)).toBeInTheDocument();
    expect(await screen.findByText(/Options priced a peak of 8\.6% a day before the report/)).toBeInTheDocument();
    expect(calls.every((u) => u === "/api/v1/companies/CSCO")).toBe(true);
  });
  it("the break shows an empty state, not a throw, while the live payload has no price paths", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(json(url.includes("meta") ? meta : FIXTURES.live))));
    render(wrap(<StoryBreak headingLevel={3} />));
    expect(await screen.findByText("No scored report has a price path to show yet.")).toBeInTheDocument();
    expect(screen.getByText(/19 scored reports have no usable price path in the data/)).toBeInTheDocument();
  });
  it("an error replaces the title, with Try again", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("down"))));
    render(wrap(<StoryEventField />));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the event field.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
