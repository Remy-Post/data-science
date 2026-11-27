import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { BaselineChart } from "./BaselineChart";
import { EventField } from "./EventField";
import { GapPath, GapPaths } from "./GapPath";
import { ImpliedHeatmap } from "./ImpliedHeatmap";
import { ImpliedHistory } from "./ImpliedHistory";
import { LedgerStrip } from "./LedgerStrip";
import { RunningError } from "./RunningError";
import { Scoreboard } from "./Scoreboard";
import { TechSplit } from "./TechSplit";
import { TheBreak } from "./TheBreak";
import { FIXTURES } from "./fixtures";

// The real width hook (not the mock the other chart tests use): a ResizeObserver that reports 600px as soon as an element is
// observed, as a browser does. "View as table" unmounts the chart, "View as chart" mounts a new element: it must be measured
// again, or the chart comes back with a width of 0 and nothing drawn.
const observed: Mock<(el: Element) => void> = vi.fn();

beforeEach(() => {
  observed.mockClear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(el: Element) {
        observed(el);
        this.callback([{ contentRect: { width: 600 } } as ResizeObserverEntry], this);
      }
      unobserve() {
        /* nothing */
      }
      disconnect() {
        /* nothing */
      }
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: /min-width:\s*([\d.]+)(px|rem)/.test(query) && Number(/min-width:\s*([\d.]+)(px|rem)/.exec(query)?.[1]) * (query.includes("rem") ? 16 : 1) <= 1440, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const { live, meta, validation, events, surface, companies } = FIXTURES;
const sessions = meta.live_window.session_dates;
const cisco = companies.CSCO;
const path = cisco.price_paths.paths[0];
if (!path) throw new Error("no path");

const CHARTS: [string, () => React.ReactNode][] = [
  ["ledger strip", () => <LedgerStrip live={live} sessions={sessions} />],
  ["scoreboard", () => <Scoreboard live={live} />],
  ["running error", () => <RunningError live={live} meta={meta} />],
  ["error against the baseline", () => <BaselineChart validation={validation} />],
  ["the break", () => <TheBreak live={live} sessions={sessions} />],
  ["gap path", () => <GapPath company={cisco.company} days={cisco.price_paths.days} path={path} />],
  ["gap paths", () => <GapPaths company={cisco.company} days={cisco.price_paths.days} paths={cisco.price_paths.paths} />],
  ["event field", () => <EventField events={events} />],
  ["technology split", () => <TechSplit events={events} />],
  ["heatmap", () => <ImpliedHeatmap surface={surface} />],
  ["implied history", () => <ImpliedHistory company={cisco} />],
];

/** How much of a chart is drawn: its marks, lines, rectangles and text. A chart at width 0 draws none of it. */
const drawn = (): number => {
  // The scoreboard is a picture (role img: no readout band, not a tab stop); the others are focusable groups.
  const svg = document.querySelector("svg[role=group], svg[role=img]");
  return svg ? svg.querySelectorAll("line, rect, path, circle, text").length : 0;
};

describe("every chart is drawn again after the table view and back", () => {
  it.each(CHARTS)("%s", async (_name, chart) => {
    const user = userEvent.setup();
    render(chart());
    const first = drawn();
    expect(first).toBeGreaterThan(10);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    expect(document.querySelector("svg[role=group], svg[role=img]")).toBeNull();
    await user.click(screen.getByRole("button", { name: "View as chart" }));
    expect(drawn()).toBe(first);
  });

  it("draws the event field's dots again on the canvas that comes back", async () => {
    const user = userEvent.setup();
    let arcs = 0;
    const context = { globalAlpha: 1, fillStyle: "", font: "", measureText: () => ({ width: 0 }), setTransform: () => undefined, clearRect: () => undefined, beginPath: () => undefined, fill: () => undefined, arc: () => { arcs += 1; } };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    render(<EventField events={events} />);
    expect(arcs).toBe(7018);
    await user.click(screen.getByRole("button", { name: "View as table" }));
    await user.click(screen.getByRole("button", { name: "View as chart" }));
    expect(arcs).toBe(2 * 7018);
  });

  it("measures the element that comes back, not only the first one", async () => {
    const user = userEvent.setup();
    render(<Scoreboard live={live} />);
    const before = observed.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "View as table" }));
    await user.click(screen.getByRole("button", { name: "View as chart" }));
    expect(observed.mock.calls.length).toBeGreaterThan(before);
  });
});
