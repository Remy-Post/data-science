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
import { plainCompanyName } from "../lib/companyName";
import { formatDay, formatFixed } from "../lib/format";
import { FONT, textWidth } from "../lib/textWidth";

// The charts draw at the container's width, which jsdom cannot measure: fix it (the unit tests of layout do the pixel work).
const chartWidth = vi.hoisted(() => ({ value: 800 }));
vi.mock("./useChartWidth", () => ({ useChartWidth: () => [{ current: null }, chartWidth.value, (h: number) => (chartWidth.value > 0 ? { width: chartWidth.value, height: h, viewBox: `0 0 ${chartWidth.value} ${h}`, "data-chart": "" } : { width: "100%", height: h, "data-chart": "" })] }));

const viewport = (px: number) =>
  vi.stubGlobal("matchMedia", (query: string) => {
    // A breakpoint in px or rem (useMinWidth writes rem: px / 16).
    const m = /min-width:\s*([\d.]+)(px|rem)/.exec(query);
    const min = m?.[1] === undefined ? undefined : Number(m[1]) * (m[2] === "rem" ? 16 : 1);
    return { matches: min !== undefined && min <= px, media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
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

const { events, eventsEdge, surface, surfaceEdge, companies, companyEdge, breakEdge, meta, live: breakLive } = FIXTURES;
/** The text of the figure's note a reader sees: the break lays every report's note in one cell (so stepping never moves the page), and the others are hidden. */
const visibleNote = (text: RegExp): HTMLElement[] => screen.queryAllByText(text).filter((el) => el.closest("[aria-hidden]") === null);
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
  it("marks the picked year by a band one year wide and a short tick on the axis, never a line through the plot", () => {
    const { container } = render(<EventField events={events} />);
    const plotSvgs = container.querySelectorAll("svg");
    const band = plotSvgs[0]?.querySelector("rect.fill-hair");
    expect(band).not.toBeNull();
    const overlay = container.querySelector("svg[role=group]");
    const verticals = [...(overlay?.querySelectorAll("line") ?? [])].filter((l) => l.getAttribute("x1") === l.getAttribute("x2"));
    // The splits' end ticks are short, the axis tick is 12px; nothing is as tall as the plot.
    expect(verticals.every((l) => Math.abs(Number(l.getAttribute("y2")) - Number(l.getAttribute("y1"))) <= 12)).toBe(true);
    expect(verticals.some((l) => l.classList.contains("stroke-ink") && Math.abs(Number(l.getAttribute("y2")) - Number(l.getAttribute("y1"))) === 12)).toBe(true);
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
  it("opens on the newest year, and the arrow keys move from year to year: its count, median and 90th percentile", async () => {
    const user = userEvent.setup();
    const { container } = render(<EventField events={events} />);
    const stats = yearStats(rows);
    // The newest year is the data's own, partial, year: it opens on the one before it, the newest full calendar year.
    const last = stats[stats.length - 2];
    expect(stats[stats.length - 1]?.year).toBe(Number(events.data_as_of?.slice(0, 4)));
    const band = () => screen.getByRole("status");
    expect(band()).toHaveTextContent(String(last?.year));
    expect(band()).toHaveTextContent(`${last?.n} reports`);
    expect(band()).toHaveTextContent(`Median ${last?.median.toFixed(1)}%, 90th percentile ${last?.p90.toFixed(1)}%`);
    expect(band()).not.toHaveTextContent(/Select a dot/);
    svgOf(container).focus();
    await user.keyboard("{ArrowLeft}");
    const before = stats[stats.length - 3];
    expect(band()).toHaveTextContent(String(before?.year));
    expect(band()).toHaveTextContent(`Median ${before?.median.toFixed(1)}%`);
    await user.keyboard("{Home}");
    expect(band()).toHaveTextContent("2004");
    expect(band()).toHaveTextContent("67 reports");
    await user.keyboard("{End}");
    expect(band()).toHaveTextContent(String(stats[stats.length - 1]?.year));
    // 23 years take 22 presses, not 7,017.
    await user.keyboard("{Home}{ArrowRight}");
    expect(band()).toHaveTextContent("2005");
  });
  it("Enter steps into the year's largest moves, Down goes to the next smaller, Up to the next larger and then back to the year", async () => {
    const user = userEvent.setup();
    const { container } = render(<EventField events={events} />);
    svgOf(container).focus();
    await user.keyboard("{Home}{Enter}");
    const in2004 = rows.filter((r) => r.year === 2004).sort((a, b) => b.move - a.move);
    const band = () => screen.getByRole("status");
    expect(band()).toHaveTextContent(`${in2004[0]?.ticker} moved ${in2004[0]?.move.toFixed(1)}%`);
    expect(band()).toHaveTextContent("the largest of 2004");
    await user.keyboard("{ArrowDown}");
    expect(band()).toHaveTextContent(`${in2004[1]?.ticker} moved ${in2004[1]?.move.toFixed(1)}%`);
    expect(band()).toHaveTextContent("2nd largest of 2004");
    await user.keyboard("{ArrowUp}");
    expect(band()).toHaveTextContent("the largest of 2004");
    await user.keyboard("{ArrowUp}");
    expect(band()).toHaveTextContent("67 reports");
    await user.keyboard("{Enter}{Escape}");
    expect(band()).toHaveTextContent("67 reports");
  });
  it("a left or right arrow from a report goes to the neighbouring year", async () => {
    const user = userEvent.setup();
    const { container } = render(<EventField events={events} />);
    svgOf(container).focus();
    await user.keyboard("{Home}{Enter}{ArrowRight}");
    expect(screen.getByRole("status")).toHaveTextContent("2005");
    expect(screen.getByRole("status")).toHaveTextContent("246 reports");
  });
  it("keeps the year when a press lands on empty room, and a group does not change it", async () => {
    const user = userEvent.setup();
    const { container } = render(<EventField events={events} />);
    await user.pointer({ target: svgOf(container), keys: "[MouseLeft]" });
    expect(screen.getByRole("status")).toHaveTextContent(/reports/);
    await user.click(screen.getByRole("button", { name: "Tech" }));
    expect(screen.getByRole("status")).toHaveTextContent("2025");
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
    const bars = svgOf(container).querySelectorAll("rect.fill-bar");
    // No bar is picked at rest, so every bar is the quiet ink.
    expect(bars).toHaveLength(2 * techUpper(rows));
  });
  it("opens with no bar picked: the band states the two medians, and a bar is read from the keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<TechSplit events={events} />);
    const [tech, non] = techGroups(rows, techUpper(rows));
    expect(screen.getByRole("status")).toHaveTextContent(`median ${formatFixed(tech?.median ?? 0, 1)}%`);
    expect(screen.getByRole("status")).toHaveTextContent(`median ${formatFixed(non?.median ?? 0, 1)}%`);
    expect(screen.getByRole("status")).not.toHaveTextContent("Moves of");
    expect(container.querySelectorAll("rect.fill-ink")).toHaveLength(0);
    svgOf(container).focus();
    await user.keyboard("{Home}");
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
  it("with collapseRest (the story) shows the reported and the reporting-soon companies on a wide screen and puts the rest behind a button that says how many", async () => {
    const user = userEvent.setup();
    const { container } = render(<ImpliedHeatmap surface={surface} collapseRest />);
    const rest = rows.filter((r) => r.group === "rest").length;
    expect(rest).toBe(74);
    const drawn = () => container.querySelectorAll("svg[role=group] text.font-mono").length;
    expect(drawn()).toBe(rows.length - rest);
    const button = screen.getByRole("button", { name: `Show the other ${rest} companies` });
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    expect(drawn()).toBe(rows.length);
    expect(screen.getByRole("button", { name: "Show fewer companies" })).toHaveAttribute("aria-expanded", "true");
    // The table view lists the same companies either way: the ones that have reported.
    await user.click(screen.getByRole("button", { name: "View as table" }));
    expect(screen.getAllByRole("row").length - 1).toBe(rows.filter((r) => r.group === "reported").length);
  });
  it("without collapseRest shows every company at once on a wide screen, as before", () => {
    const { container } = render(<ImpliedHeatmap surface={surface} />);
    expect(container.querySelectorAll("svg[role=group] text.font-mono")).toHaveLength(rows.length);
    expect(screen.queryByRole("button", { name: /Show the other|Show all/ })).not.toBeInTheDocument();
  });
  it("states what it compared in plain words, with the typical ratio", () => {
    render(<ImpliedHeatmap surface={surface} />);
    const stat = heatStat(surface);
    expect(stat.higher).toBe(19);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(`For all 19 companies that have reported, options priced a bigger daily move at the last close before the report than on the first trading day after it, typically ${(stat.ratio ?? 0).toFixed(1)} times as big.`);
    expect(screen.queryByText(/Typically 1\.8 times the level/)).not.toBeInTheDocument();
  });
  it("opens on the newest company to have reported, at its last session before the report", () => {
    render(<ImpliedHeatmap surface={surface} />);
    expect(screen.getByRole("status")).toHaveTextContent("CSCO");
    expect(screen.getByRole("status")).toHaveTextContent("Thu, Nov 12");
    expect(screen.getByRole("status")).toHaveTextContent("8.6% a day");
  });
  it("keeps its legend outside the readout band, so it is always on show", () => {
    render(<ImpliedHeatmap surface={surface} />);
    const legend = document.querySelector("[data-legend]");
    expect(legend).not.toBeNull();
    expect(legend?.closest("[data-readout]")).toBeNull();
    expect(legend).toHaveTextContent("9 or more");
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
    await user.keyboard("{Home}");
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
    await user.keyboard("{Home}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(screen.getByRole("status")).toHaveTextContent("No usable option quote in either snapshot that day.");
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
    const { container } = render(<ImpliedHistory company={companies.PANW} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Options priced 5\.0% a day at the last snapshot, Fri, Nov.13, up from 3\.3% on Wed, Nov.4\./);
    expect(svgOf(container).textContent).not.toContain("Report,");
    expect(screen.getByText(/The company reports on Wed, Nov 18/)).toBeInTheDocument();
  });
  it("gives the range with no report in the window", () => {
    render(<ImpliedHistory company={companies.AAPL} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Options priced between 1\.0% and 1\.8% a day over 8 trading days\./);
  });
  it("dates its note by the last day the chart reaches, not by the price files, which can be a day behind the option snapshots", () => {
    const company = { ...companies.AAPL, data_as_of: "2026-11-02" };
    render(<ImpliedHistory company={company} />);
    const last = company.implied_history?.sessions.at(-1) ?? "";
    expect(last).not.toBe("");
    const note = screen.getByRole("figure").querySelector("figcaption");
    const plain = (t: string | null | undefined) => (t ?? "").replaceAll("\u00A0", " ");
    expect(plain(note?.textContent)).toContain(`Data to ${plain(formatDay(last))}.`);
    expect(plain(note?.textContent)).not.toContain("Nov 2.");
  });
  it("replaces the title with an empty state when there is no history", () => {
    render(<ImpliedHistory company={{ ...companies.AAPL, implied_history: null }} />);
    expect(screen.getByRole("figure", { name: /Apple has no options prices in the data yet\./ })).toBeInTheDocument();
  });
  it("reads a session from the keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<ImpliedHistory company={companies.CSCO} />);
    // It opens on the latest session.
    expect(screen.getByRole("status")).toHaveTextContent("Fri, Nov 13");
    expect(screen.getByRole("status")).toHaveTextContent("1.8% a day");
    svgOf(container).focus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("status")).toHaveTextContent("Wed, Nov 4");
    expect(screen.getByRole("status")).toHaveTextContent("2.0% a day");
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
    // The bracket (a stem and two ends) and the pick's tick on the axis.
    expect(svg.querySelectorAll("line.stroke-ink")).toHaveLength(4);
  });
  it("marks the pick with a ring and a short tick on the axis, never a line through the plot", () => {
    const { container } = render(<GapPath company={cisco.company} days={cisco.price_paths.days} path={path} />);
    const svg = svgOf(container);
    const height = Number(svg.getAttribute("height"));
    const tall = [...svg.querySelectorAll("line")].filter((l) => l.getAttribute("x1") === l.getAttribute("x2") && Math.abs(Number(l.getAttribute("y2")) - Number(l.getAttribute("y1"))) > 40 && !l.classList.contains("stroke-ink"));
    expect(tall).toHaveLength(0);
    expect(height).toBeGreaterThan(0);
    const ticks = [...svg.querySelectorAll("line.stroke-ink")].filter((l) => Math.abs(Number(l.getAttribute("y2")) - Number(l.getAttribute("y1"))) === 12);
    expect(ticks).toHaveLength(1);
    expect(svg.querySelectorAll("circle[fill=none].stroke-ink")).toHaveLength(1);
  });
  it("reads a day from the keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<GapPath company={cisco.company} days={cisco.price_paths.days} path={path} />);
    // It opens on the reaction day.
    expect(screen.getByRole("status")).toHaveTextContent("Day 0, the reaction day");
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
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Apple’s last eight reports on file moved it by 2.2% at the median, from 0.4% to 7.4%.");
  });
  it("draws a panel per report on one shared scale, symmetric around 100, and reads as one figure: y labels once per row, day labels under the bottom row only, one title and one caption", () => {
    const { container } = render(<GapPaths company={aapl.company} days={aapl.price_paths.days} paths={aapl.price_paths.paths} />);
    const svg = svgOf(container);
    expect(svg.querySelectorAll("text.font-semibold.text-12.fill-ink-2")).toHaveLength(8);
    const texts = [...svg.querySelectorAll("text.fill-ink-3.text-12")].map((t) => t.textContent);
    // Four columns, two rows: the vertical scale is named for each row of panels once, not in every panel.
    const ticks = texts.filter((t) => /^\d{2,}$/.test(t));
    expect(ticks.filter((t) => t === "100")).toHaveLength(2);
    const distinct = [...new Set(ticks)].sort();
    for (const t of distinct) expect(ticks.filter((x) => x === t)).toHaveLength(2);
    const above = distinct.map(Number).filter((t) => t > 100);
    const below = distinct.map(Number).filter((t) => t < 100);
    expect(above.map((t) => t - 100)).toEqual(below.map((t) => 100 - t).reverse());
    // The day labels sit under the bottom row only: one of each per column.
    for (const label of ["−20", "0", "+5"]) expect(texts.filter((t) => t === label)).toHaveLength(4);
    // One title for the vertical scale and one caption for the horizontal one.
    expect(texts.filter((t) => t === "Close, last close before the report = 100")).toHaveLength(1);
    expect(texts.filter((t) => t === "Trading days from the report")).toHaveLength(1);
  });
  it.each([
    [1440, 800],
    [390, 350],
    [320, 280],
  ])("keeps the selection frame clear of the date label, the lines, the move label and the day labels, and the date label fits inside it, at %ipx", (px, width) => {
    viewport(px);
    chartWidth.value = width;
    const { container } = render(<GapPaths company={aapl.company} days={aapl.price_paths.days} paths={aapl.price_paths.paths} />);
    // The picked panel (the newest, opened by default) is drawn inside a frame: a 1px rect in ink.
    const frame = svgOf(container).querySelector("rect.stroke-ink")!;
    expect(frame.getAttribute("stroke-width")).toBe("1");
    const [fx, fy, fw, fh] = ["x", "y", "width", "height"].map((a) => Number(frame.getAttribute(a)));
    const [left, top, right, bottom] = [fx! - 0.5, fy! - 0.5, fx! + fw! + 0.5, fy! + fh! + 0.5];
    const panel = frame.parentElement!;
    const CLEAR = 4;
    const labels = [...panel.querySelectorAll("text")];
    expect(labels.length).toBeGreaterThanOrEqual(1);
    for (const t of labels) {
      const [x, y] = [Number(t.getAttribute("x")), Number(t.getAttribute("y"))];
      const anchor = t.getAttribute("text-anchor") ?? "start";
      // A 12px label: about 9px above its baseline and 3px below.
      expect(y - 9, `${t.textContent} top`).toBeGreaterThanOrEqual(top + CLEAR);
      expect(y + 3, `${t.textContent} bottom`).toBeLessThanOrEqual(bottom - CLEAR);
      const w = textWidth(t.textContent, FONT.sans(600, 12));
      const [x1, x2] = anchor === "end" ? [x - w, x] : anchor === "middle" ? [x - w / 2, x + w / 2] : [x, x + w];
      expect(x1, `${t.textContent} left`).toBeGreaterThanOrEqual(left + CLEAR);
      expect(x2, `${t.textContent} right`).toBeLessThanOrEqual(right - CLEAR);
    }
    // Lines (gridlines, the axis, the break and its bracket) stay inside the frame with room to spare.
    for (const l of panel.querySelectorAll("line")) {
      for (const a of ["x1", "x2"]) {
        const v = Number(l.getAttribute(a));
        expect(v).toBeGreaterThanOrEqual(left + CLEAR);
        expect(v).toBeLessThanOrEqual(right - CLEAR);
      }
      for (const a of ["y1", "y2"]) {
        const v = Number(l.getAttribute(a));
        expect(v).toBeGreaterThanOrEqual(top + CLEAR);
        expect(v).toBeLessThanOrEqual(bottom - 2);
      }
    }
    // The day labels under the bottom row are outside every frame: they begin below the frame's lower edge.
    const bottomRow = [...svgOf(container).querySelectorAll("g")].filter((g) => g.querySelector("rect.stroke-ink") === null && g.querySelector("clipPath") !== null).slice(4);
    for (const g of bottomRow) {
      const clip = g.querySelector("clipPath rect")!;
      const plotBottom = Number(clip.getAttribute("y")) + Number(clip.getAttribute("height"));
      for (const t of g.querySelectorAll("text.fill-ink-3")) expect(Number(t.getAttribute("y")) - 9).toBeGreaterThan(plotBottom + 8);
    }
  });
  it("puts the year on the label of a panel whose report is not this year's", () => {
    render(<GapPaths company={aapl.company} days={aapl.price_paths.days} paths={aapl.price_paths.paths} />);
    const labels = [...document.querySelectorAll("svg text")].map((t) => t.textContent).filter((t) => /^\w{3},\s\w{3}\s\d+/.test(t));
    expect(labels).toHaveLength(8);
    const thisYear = new Date().getFullYear();
    for (const [i, path] of aapl.price_paths.paths.entries()) {
      const hasYear = /\s\d{4}$/.test(labels[i] ?? "");
      expect(hasYear, labels[i]).toBe(Number(path.reaction_day.slice(0, 4)) !== thisYear);
    }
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
    // It opens on the newest report.
    expect(screen.getByRole("status")).toHaveTextContent("Tue, Nov 3");
    svgOf(container).focus();
    await user.keyboard("{ArrowRight}");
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
  const title = (r: typeof newest) => breakFinding(breakStat(r), shown.indexOf(r), shown.length).replaceAll("\u00a0", " ");
  it("opens on the newest scored report and states its finding", () => {
    render(<TheBreak live={breakLive} sessions={sessions} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(title(newest));
    expect(screen.getByText(/report 19 of 19/)).toBeInTheDocument();
  });
  it("draws the three brackets in fixed slots, the ink stroke, the line and the signed move", () => {
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    const svg = svgOf(container);
    expect(svg.querySelectorAll("line.stroke-b0, line.stroke-v0, line.stroke-implied")).toHaveLength(3);
    expect(svg.querySelectorAll("circle.fill-b0, rect.fill-v0, path.fill-implied")).toHaveLength(6);
    expect(svg.querySelectorAll("rect.fill-ink")).toHaveLength(1);
    expect(svg.querySelectorAll("path.break-pre")).toHaveLength(1);
    expect(svg.querySelectorAll("text.font-serif")).toHaveLength(1);
    expect(svg.querySelector("text.font-serif")?.textContent).toBe("−2.7%");
    const labels = [...svg.querySelectorAll("text.font-semibold")].map((t) => t.textContent);
    expect(labels).toEqual(expect.arrayContaining(["History ±6.5%", "Model ±8.0%", "Options ±7.4%"]));
  });
  it("has no leader lines, no label margin, no 'either way' in a label and no caption inside the plot", () => {
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    const text = svgOf(container).textContent;
    expect(text).not.toMatch(/either way|Report$|typical day/);
    expect(text).not.toContain("One typical day");
  });
  it("draws only the outcome in ink: the line, the dots, the stroke and the one hairline at the landing level, never a bracket", () => {
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    const svg = svgOf(container);
    expect(svg.querySelectorAll("path.stroke-ink")).toHaveLength(2);
    expect(svg.querySelectorAll("line.stroke-ink")).toHaveLength(1);
  });
  it("has no legend: the brackets are labelled where they stand, in words with the sign and unit", () => {
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    expect(container.querySelector("[data-legend]")).toBeNull();
    expect(svgOf(container).textContent).not.toMatch(/\bOpt\b|B0|v0/);
  });
  it("states under the stepper when the results came and the lock seal, not the three numbers", () => {
    render(<TheBreak live={breakLive} sessions={sessions} />);
    const band = screen.getByRole("status");
    expect(band).toHaveTextContent("Results came Thu, Nov 12, after close.");
    expect(band).toHaveTextContent("Locked Nov 12, 01:42 UTC");
    expect(band).not.toHaveTextContent("7.4");
    expect(band).not.toHaveTextContent("6.5");
  });
  it("says in words when the results came on another day, and when no filing was found", async () => {
    const user = userEvent.setup();
    render(<TheBreak live={breakLive} sessions={sessions} />);
    await user.click(screen.getByRole("button", { name: "Previous report" }));
    expect(screen.getByText(/report 18 of 19/).closest("p")).toHaveTextContent(/Cisco/);
    // The note goes in the figure's note under the picture, for the report shown.
    expect(document.querySelector("figcaption")).toHaveTextContent("the results came a day later, so the move is measured on Fri, Nov 13");
  });
  it("steps back to the previous report with the button, and the title, readout and chart change together", async () => {
    const user = userEvent.setup();
    render(<TheBreak live={breakLive} sessions={sessions} />);
    await user.click(screen.getByRole("button", { name: "Previous report" }));
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(title(previous));
    expect(screen.getByText(/report 18 of 19/).closest("p")).toHaveTextContent(plainCompanyName(previous.company));
    expect(screen.getByText(/report 18 of 19/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next report" }));
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(title(newest));
  });
  it("has no next report at the newest and no previous at the oldest (the buttons are disabled), and the keys step", async () => {
    const user = userEvent.setup();
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    expect(screen.getByRole("button", { name: "Next report" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Previous report" })).toBeEnabled();
    svgOf(container).focus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("button", { name: "Previous report" })).toBeDisabled();
    expect(screen.getByText(/report 1 of 19/)).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByText(/report 2 of 19/)).toBeInTheDocument();
    await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(screen.getByText(/report 1 of 19/)).toBeInTheDocument();
  });
  it("keeps the title's room the same for every report: all titles are laid out and only one is visible", () => {
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    expect(container.querySelectorAll("h2 [aria-hidden]")).toHaveLength(18);
  });
  it("never steps to a pending report or one with no path, and counts only the ones it can draw", () => {
    render(<TheBreak live={breakEdge["A pending report and one with no path are never stepped to"]} sessions={sessions} />);
    expect(screen.getByText(/report 2 of 2/)).toBeInTheDocument();
    expect(visibleNote(/1 scored report is not shown: GONE \(no price path in the data\)\./)).toHaveLength(1);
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
  it("says a report with no price path anywhere is not drawable", () => {
    const payload = structuredClone(breakLive);
    for (const r of payload.reports) Reflect.deleteProperty(r, "price_path");
    render(<TheBreak live={payload} sessions={sessions} />);
    expect(screen.getByRole("figure", { name: "No scored report has a price path to show yet." })).toHaveTextContent("19 scored reports have no usable price path in the data.");
  });
  it("says a missing prediction is missing: a dashed slot, labelled, and a line under the chart that says what it is", async () => {
    const user = userEvent.setup();
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    expect(visibleNote(/A dashed bracket is a source that made no prediction/)).toHaveLength(0);
    svgOf(container).focus();
    await user.keyboard("{Home}{ArrowRight}");
    expect(svgOf(container).querySelectorAll("line[stroke-dasharray]")).toHaveLength(1);
    expect(svgOf(container).textContent).toContain("no prediction");
    expect(visibleNote(/A dashed bracket is a source that made no prediction/)).toHaveLength(1);
  });
  it("says a report not confirmed by a filing is measured on the calendar's day, in the title", () => {
    const unconfirmed = shown.find((r) => !r.confirmed);
    expect(unconfirmed).toBeDefined();
    expect(title(unconfirmed!)).toMatch(/what the calendar says was its earnings day/);
  });
  it("has a table view of the report and of every close, minus signs true", async () => {
    const user = userEvent.setup();
    render(<TheBreak live={breakLive} sessions={sessions} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const tables = screen.getAllByRole("table");
    expect(tables).toHaveLength(2);
    expect(within(tables[0]!).getAllByRole("row")).toHaveLength(2);
    expect(within(tables[1]!).getAllByRole("row")).toHaveLength(1 + newest.price_path.length);
    expect(tables[1]).toHaveTextContent("last close before the report");
    expect(tables[1]?.textContent).toContain("−20");
    expect(tables[1]?.textContent).not.toMatch(/(^|[^\d])-\d/);
  });
  it("uses the phone's drawing below 640px: five days before the report, the realized value in a smaller serif", () => {
    viewport(390);
    chartWidth.value = 350;
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    expect(svgOf(container).textContent).toContain("−5");
    expect(svgOf(container).textContent).not.toContain("−20");
    expect(svgOf(container).textContent).toContain("Options");
    expect(svgOf(container).textContent).toContain("±7.4%");
    expect(svgOf(container).querySelector("text.font-serif")).toHaveClass("text-24");
  });
  it("draws a report with no typical day, no band", () => {
    const { container } = render(<TheBreak live={breakEdge["The typical day is not known"]} sessions={sessions} />);
    expect(svgOf(container).querySelectorAll("rect.fill-hair")).toHaveLength(0);
  });
  it("outlines the stroke of a report not confirmed by a filing, and says so under the chart", async () => {
    const user = userEvent.setup();
    const { container } = render(<TheBreak live={breakLive} sessions={sessions} />);
    svgOf(container).focus();
    // NBIS is the oldest unconfirmed one that is drawn: step to it.
    const nbis = shown.findIndex((r) => r.ticker === "NBIS");
    await user.keyboard("{Home}");
    for (let i = 0; i < nbis; i += 1) await user.keyboard("{ArrowRight}");
    expect(svgOf(container).querySelectorAll("rect.stroke-real")).toHaveLength(1);
    expect(visibleNote(/An outlined stroke is a report day not confirmed by a filing/)).toHaveLength(1);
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
    expect(await screen.findByText(/For all 19 companies that have reported/)).toBeInTheDocument();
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
    expect(await screen.findByText(/Cisco Systems’ last eight reports on file/)).toBeInTheDocument();
    expect(await screen.findByText(/Options priced a peak of 8\.6% a day before the report/)).toBeInTheDocument();
    expect(calls.every((u) => u === "/api/v1/companies/CSCO")).toBe(true);
  });
  it("the break shows an empty state, not a throw, while the live payload has no price paths", async () => {
    const noPaths = structuredClone(FIXTURES.live);
    for (const r of noPaths.reports) Reflect.deleteProperty(r, "price_path");
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(json(url.includes("meta") ? meta : noPaths))));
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

describe("the review's findings", () => {
  it("the heatmap's readout band is sized from the real worst case: a missing cell never changes its height, and says why in plain words", async () => {
    const user = userEvent.setup();
    const { container } = render(<ImpliedHeatmap surface={surface} />);
    const sizers = document.querySelectorAll("[data-readout-sizer]");
    const reasons = new Set(heatRows(surface).flatMap((r) => r.cells.flatMap((c) => (c.reason === null ? [] : [c.reason]))));
    // The hint, a cell with a value, and one readout for each plain reason there is.
    expect(sizers).toHaveLength(2 + reasons.size);
    svgOf(container).focus();
    // VRSK, Nov 6: a cell with no value in the real payload.
    const rows = heatRows(surface);
    const vrsk = rows.findIndex((r) => r.ticker === "VRSK");
    await user.keyboard("{Home}");
    for (let i = 0; i < vrsk; i += 1) await user.keyboard("{ArrowDown}");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    const band = screen.getByRole("status");
    expect(band).toHaveTextContent("VRSK");
    expect(band).toHaveTextContent("No usable option quote in either snapshot that day.");
    expect(band.textContent).not.toMatch(/\dZ|quotes:|_/);
  });
  it("the heatmap's table says exactly what it lists, and that it is a summary", async () => {
    const user = userEvent.setup();
    render(<ImpliedHeatmap surface={surface} />);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    expect(screen.getByText(/This lists 19 of the 110 companies: the ones that have reported/)).toBeInTheDocument();
    expect(screen.getByText(/It is a summary, not the whole grid/)).toBeInTheDocument();
  });
  it("the technology chart has one wording for the two groups, in the title, the rows, the readout and the table", async () => {
    const user = userEvent.setup();
    const { container } = render(<TechSplit events={events} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Technology names move 4.4% at the median, non‑technology 3.3%.");
    expect(svgOf(container).textContent).toContain("Non‑technology, 4,369 reports");
    expect(svgOf(container).textContent).not.toMatch(/Not technology/);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    expect(screen.getAllByRole("table")[1]).toHaveTextContent("Non‑technology");
    expect(document.body.textContent).not.toMatch(/Not technology/);
  });
  it("the event field and the technology chart say the technology flag is a May 2026 sector applied to every year", () => {
    const first = render(<EventField events={events} />);
    expect(screen.getByRole("figure")).toHaveTextContent(/as of May 2026, applied to every year/);
    first.unmount();
    render(<TechSplit events={events} />);
    expect(screen.getByRole("figure")).toHaveTextContent(/sector as of May 2026, applied to every year/);
  });
  it("the small multiples' title counts the panels drawn", () => {
    const m = companyEdge["Missing days and an unknown typical day"];
    render(<GapPaths company={m.company} days={m.price_paths.days} paths={m.price_paths.paths} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/last four reports on file: the three that have a close for their reaction day moved it by/);
  });
});

describe("a ticker in a chart's readout or table view is a link to its company page", () => {
  it("links the company in the break's readout, and its name between the steps", () => {
    render(<TheBreak live={breakLive} sessions={sessions} />);
    const stepper = screen.getByText(/report 19 of 19/).closest("p")!;
    expect(within(stepper).getByRole("link", { name: "Applied Materials" })).toHaveAttribute("href", "/company/AMAT");
  });
  it("links the ticker in the heatmap's readout and in its table view", async () => {
    const user = userEvent.setup();
    render(<ImpliedHeatmap surface={surface} />);
    expect(within(screen.getByRole("status")).getByRole("link", { name: /^CSCO(,|$)/ })).toHaveAttribute("href", "/company/CSCO");
    await user.click(screen.getByRole("button", { name: "View as table" }));
    const table = screen.getByRole("table");
    const links = within(table).getAllByRole("link");
    expect(links).toHaveLength(19);
    expect(within(table).getByRole("link", { name: /^CSCO(,|$)/ })).toHaveAttribute("href", "/company/CSCO");
  });
  it("links the other reports at the same spot in the event field's readout, too", async () => {
    const user = userEvent.setup();
    const { container } = render(<EventField events={events} />);
    svgOf(container).focus();
    await user.keyboard("{Home}{Enter}");
    // Some report in 2004 sits where another does: the readout lists it under "Also here".
    const rows2004 = eventRows(events).filter((r) => r.year === 2004).sort((a, b) => b.move - a.move);
    for (let tries = rows2004.length; tries > 0; tries -= 1) {
      const line = [...screen.getByRole("status").querySelectorAll("p")].find((p) => p.textContent.startsWith("Also here"));
      if (line) {
        const links = within(line).getAllByRole("link");
        expect(links.length).toBeGreaterThan(0);
        for (const l of links) expect(l).toHaveAttribute("href", `/company/${l.textContent}`);
        return;
      }
      await user.keyboard("{ArrowDown}");
    }
    throw new Error("no report in 2004 shares a spot with another: pick another year");
  });
  it("links the ticker in the event field's readout of a report", async () => {
    const user = userEvent.setup();
    const { container } = render(<EventField events={events} />);
    svgOf(container).focus();
    await user.keyboard("{Home}{Enter}");
    const first = eventRows(events).filter((r) => r.year === 2004).sort((a, b) => b.move - a.move)[0]!;
    expect(within(screen.getByRole("status")).getByRole("link", { name: new RegExp(`^${first.ticker}(,|$)`) })).toHaveAttribute("href", `/company/${first.ticker}`);
  });
});
