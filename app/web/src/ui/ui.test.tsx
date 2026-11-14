import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { createQueryClient } from "../api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { Button, ChartSkeleton, EmptyState, ErrorState, Figure, Footer, Mark, Nav, Page, Seal, Skeleton, SourceBadge, Stat, Table, ThemeToggle, type Column } from ".";

type Row = { t: string; v: number };
const rows: Row[] = [
  { t: "NBIS", v: 16.8 },
  { t: "AMAT", v: 2.7 },
];
const columns: Column<Row>[] = [
  { id: "t", header: "Ticker", kind: "id", cell: (r) => r.t },
  { id: "v", header: "Realized", kind: "num", strong: true, cell: (r) => r.v.toFixed(1) },
];

describe("Page", () => {
  it("renders one h1 inside main and sets the tab title", () => {
    render(<Page title="Live test" lead="Every prediction, locked." />);
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByText("Every prediction, locked.")).toBeInTheDocument();
    expect(document.title).toBe("Live test – Earnings");
  });
  it("takes a separate document title when the title is not text", () => {
    render(<Page title={<span>NVDA</span>} documentTitle="NVDA" />);
    expect(document.title).toBe("NVDA – Earnings");
  });
});

describe("Stat", () => {
  it("pairs the label with the figure and unit", () => {
    render(<Stat value="3.77" unit="pts" label="Baseline B0" mark="b0" />);
    expect(screen.getByText("Baseline B0").closest("dt")).not.toBeNull();
    expect(screen.getByText("3.77", { exact: false }).tagName).toBe("DD");
    expect(screen.getByText("pts")).toBeInTheDocument();
  });
});

describe("Stat percent", () => {
  it("sets a percent sign as part of the figure, with no gap", () => {
    render(<Stat value="92.6" unit="%" label="Agree" />);
    expect(screen.getByText("92.6%").tagName).toBe("DD");
  });
});

describe("Mark", () => {
  it("is hidden from assistive technology (the label beside it says the same)", () => {
    const { container } = render(<Mark kind="implied" />);
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});

function setScrollMetrics(el: HTMLElement, m: { scrollWidth: number; clientWidth: number; scrollLeft: number }) {
  for (const [key, value] of Object.entries(m)) Object.defineProperty(el, key, { configurable: true, value });
  act(() => {
    el.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
}

describe("Table", () => {
  it("is named once, by its caption, and its first column is the row header", () => {
    render(<Table caption="Realized moves" columns={columns} rows={rows} rowKey={(r) => r.t} />);
    const table = screen.getByRole("table", { name: "Realized moves" });
    expect(table).toBeInTheDocument();
    const header = screen.getByRole("rowheader", { name: "NBIS" });
    expect(header).toHaveAttribute("scope", "row");
    expect(header).toHaveAttribute("data-kind", "id");
    const cell = screen.getByText("16.8");
    expect(cell).toHaveAttribute("data-kind", "num");
    expect(cell).toHaveAttribute("data-strong");
    expect(screen.getByRole("columnheader", { name: "Realized" })).toHaveAttribute("data-kind", "num");
  });

  it("is not focusable while it fits", () => {
    render(<Table caption="Realized moves" columns={columns} rows={rows} rowKey={(r) => r.t} />);
    expect(document.querySelector(".table-scroll")).not.toHaveAttribute("tabindex");
  });

  it("is focusable only when it really scrolls; it has no role or name of its own (the caption names the table once)", () => {
    render(<Table caption="Realized moves" columns={columns} rows={rows} rowKey={(r) => r.t} />);
    const scroller = document.querySelector<HTMLElement>(".table-scroll");
    if (!scroller) throw new Error("no scroller");
    setScrollMetrics(scroller, { scrollWidth: 600, clientWidth: 300, scrollLeft: 0 });
    expect(scroller).toHaveAttribute("tabindex", "0");
    expect(scroller).not.toHaveAttribute("role");
    expect(scroller).not.toHaveAttribute("aria-label");
    expect(scroller).not.toHaveAttribute("aria-labelledby");
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    expect(screen.getAllByRole("table", { name: "Realized moves" })).toHaveLength(1);
  });

  it("shows which way there is more with a fade overlay (not a mask), and the edge of the frozen block once scrolled", () => {
    render(<Table caption="Realized moves" columns={columns} rows={rows} rowKey={(r) => r.t} />);
    const scroller = document.querySelector<HTMLElement>(".table-scroll");
    const frame = document.querySelector<HTMLElement>(".table-frame");
    if (!scroller || !frame) throw new Error("no scroller");
    expect(frame.querySelector(".table-fade")).toHaveAttribute("aria-hidden", "true");
    setScrollMetrics(scroller, { scrollWidth: 600, clientWidth: 300, scrollLeft: 0 });
    expect(frame).toHaveAttribute("data-more-right");
    expect(scroller).not.toHaveAttribute("data-scrolled");
    setScrollMetrics(scroller, { scrollWidth: 600, clientWidth: 300, scrollLeft: 300 });
    expect(scroller).toHaveAttribute("data-scrolled");
    expect(frame).not.toHaveAttribute("data-more-right");
  });

  it("freezes one or two leading columns", () => {
    const { rerender } = render(<Table caption="Ledger" columns={columns} rows={rows} rowKey={(r) => r.t} />);
    expect(document.querySelector(".table-scroll")).toHaveAttribute("data-frozen", "1");
    rerender(<Table caption="Ledger" columns={columns} rows={rows} rowKey={(r) => r.t} frozen={2} />);
    expect(document.querySelector(".table-scroll")).toHaveAttribute("data-frozen", "2");
  });

  it("a loading placeholder is never a focusable scroll area", () => {
    render(<Table caption="the ledger" columns={columns} rows={[]} rowKey={(r) => r.t} loadingRows={2} />);
    const scroller = document.querySelector<HTMLElement>(".table-scroll");
    if (!scroller) throw new Error("no scroller");
    setScrollMetrics(scroller, { scrollWidth: 600, clientWidth: 300, scrollLeft: 0 });
    expect(scroller).not.toHaveAttribute("tabindex");
  });

  it("shows placeholder rows while loading with no rows, announces it, and marks the table busy", () => {
    render(<Table caption="the ledger" columns={columns} rows={[]} rowKey={(r) => r.t} loadingRows={3} />);
    expect(screen.getByRole("table", { name: "the ledger" })).toHaveAttribute("aria-busy", "true");
    expect(document.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(screen.getByRole("status")).toHaveTextContent("Loading the ledger");
  });

  it("never draws a skeleton over rows it already has", () => {
    render(<Table caption="Ledger" columns={columns} rows={rows} rowKey={(r) => r.t} loadingRows={3} />);
    expect(document.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(document.querySelector(".skeleton-bar")).toBeNull();
    expect(screen.getByRole("table")).not.toHaveAttribute("aria-busy");
  });

  it("says so when there are no rows", () => {
    render(<Table caption="Ledger" columns={columns} rows={[]} rowKey={(r) => r.t} empty={<EmptyState title="No reports in this view." />} />);
    expect(screen.getByText("No reports in this view.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});

describe("Figure", () => {
  it("is named by its title and shows the source note", () => {
    render(
      <Figure title="In 2 of these 4 reports the stock moved more than options had priced." subtitle="Each row is one report." source="Source: design book.">
        <p>chart body</p>
      </Figure>,
    );
    expect(screen.getByRole("figure", { name: /In 2 of these 4 reports/ })).toBeInTheDocument();
    expect(screen.getByText("Source: design book.").tagName).toBe("FIGCAPTION");
    expect(screen.queryByRole("button", { name: "View as table" })).not.toBeInTheDocument();
  });
  it("switches to the table alternative and back", async () => {
    const user = userEvent.setup();
    render(
      <Figure title="Finding" table={<p>table body</p>}>
        <p>chart body</p>
      </Figure>,
    );
    const toggle = screen.getByRole("button", { name: "View as table" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("chart body")).toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("table body")).toBeInTheDocument();
    expect(screen.queryByText("chart body")).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.getByText("chart body")).toBeInTheDocument();
  });
});

describe("Figure states", () => {
  it("an empty or error state replaces the title instead of repeating it", () => {
    render(<Figure state={<EmptyState title="No reports have been scored yet." />} />);
    const figure = screen.getByRole("figure", { name: "No reports have been scored yet." });
    expect(within(figure).queryByRole("heading")).not.toBeInTheDocument();
    expect(within(figure).getAllByText("No reports have been scored yet.")).toHaveLength(1);
  });
  it("loading shows flat bars for the title and the skeleton body, and no table toggle", () => {
    render(
      <Figure loading table={<p>t</p>}>
        <ChartSkeleton rows={2} label="Loading the chart" />
      </Figure>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Loading the chart");
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("states", () => {
  it("Skeleton announces what is loading and hides its bars", () => {
    render(<Skeleton lines={2} label="Loading the ledger" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading the ledger");
    expect(document.querySelectorAll(".skeleton-bar")).toHaveLength(2);
  });
  it("EmptyState says what is missing", () => {
    render(<EmptyState title="This page is not built yet.">It will show the ledger.</EmptyState>);
    expect(screen.getByText("This page is not built yet.")).toBeInTheDocument();
    expect(screen.getByText("It will show the ledger.")).toBeInTheDocument();
  });
  it("ErrorState is an alert with words, and retries", async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();
    render(<ErrorState title="Could not load the ledger." onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load the ledger.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("Button", () => {
  it("is a real button, 44px high by class, and respects disabled", async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();
    render(<Button disabled onClick={onClick}>Save</Button>);
    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveClass("min-h-touch", "border-control", "disabled:border-transparent", "disabled:bg-surface");
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("SourceBadge", () => {
  const now = Date.parse("2026-11-14T15:00:00Z");
  it("says live and how old the data is, from its as-of time", () => {
    render(<SourceBadge source="live" dataAsOf="2026-11-14T14:56:00Z" now={now} />);
    expect(screen.getByText("Live data")).toBeInTheDocument();
    // Testing Library folds a non-breaking space into a plain one when matching, so the exact text is read directly.
    const time = document.querySelector("time");
    expect(time?.textContent).toBe("4\u00A0minutes old");
    expect(time).toHaveAttribute("datetime", "2026-11-14T14:56:00.000Z");
  });
  it("says offline copy, the moment the data is as of and its age", () => {
    render(<SourceBadge source="offline" dataAsOf="2026-11-12T01:42:43Z" now={now} />);
    expect(screen.getByText("Offline copy")).toBeInTheDocument();
    expect(document.querySelector("time")?.textContent).toBe("Nov 12, 01:42\u00A0UTC");
    const age = screen.getByText(/days old/);
    expect(age.textContent).toBe("(2\u00A0days old)");
    expect(age).toHaveClass("whitespace-nowrap");
  });
  it("never says live once the API has stopped answering", () => {
    const { container } = render(<SourceBadge source="last-live" dataAsOf="2026-11-14T14:56:00Z" now={now} />);
    expect(screen.getByText("Last live data")).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/^Live data/);
  });
  it("shows a calendar-date as-of as a day, with no invented age", () => {
    render(<SourceBadge source="live" dataAsOf="2026-11-12" now={now} />);
    expect(screen.getByText(/data as of Thu, Nov 12/)).toBeInTheDocument();
    expect(screen.queryByText(/ago|old/)).not.toBeInTheDocument();
  });
  it("says only where the data came from when the as-of is missing or not an ISO time: nothing is guessed", () => {
    const { container, rerender } = render(<SourceBadge source="offline" dataAsOf={null} now={now} />);
    expect(container).toHaveTextContent(/^Offline copy$/);
    for (const bad of ["not a time", "1", "Nov 12", "2026-11-12T01:42:43"]) {
      rerender(<SourceBadge source="live" dataAsOf={bad} now={now} />);
      expect(container).toHaveTextContent(/^Live data$/);
    }
  });
  it("shows no ISO date", () => {
    const { container } = render(<SourceBadge source="offline" dataAsOf="2026-11-12T01:42:43Z" now={now} />);
    expect(container.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe("Seal", () => {
  it("names the lock moment with its UTC day and time, and the zone", () => {
    render(<Seal lockedAt="2026-11-12T01:42:43Z" />);
    expect(screen.getByText(/^Locked/).textContent).toBe("Locked Nov 12, 01:42\u00A0UTC");
  });
  it("shows a dash rather than a made-up time when the value is not a timestamp", () => {
    render(<Seal lockedAt="soon" />);
    expect(screen.getByText(/^Locked/)).toHaveTextContent("Locked \u2013");
  });
});

function withClient(node: ReactNode) {
  return <QueryClientProvider client={createQueryClient()}>{node}</QueryClientProvider>;
}

describe("Footer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("says what the project is and the build commit", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    render(withClient(<Footer commit="967fc73" />));
    expect(screen.getByRole("contentinfo")).toHaveTextContent(/COMP-4112 term project/);
    expect(screen.getByText("967fc73")).toHaveClass("font-mono");
    expect(screen.getByText("Checking the data source.")).toBeInTheDocument();
  });
  it("shows where the data came from, read from meta", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ data_as_of: "2026-11-12" }), { headers: { "content-type": "application/json" } }))));
    render(withClient(<Footer commit={null} />));
    expect(await screen.findByText("Live data")).toBeInTheDocument();
    expect(screen.getByText(/data as of Thu, Nov 12/)).toBeInTheDocument();
  });
  it("says so when no data source can be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("down"))));
    render(withClient(<Footer commit={null} />));
    expect(await screen.findByText("No data source can be reached.")).toBeInTheDocument();
    expect(screen.queryByText(/Build/)).not.toBeInTheDocument();
  });
});

describe("Nav and ThemeToggle", () => {
  it("links Story, Live and Data (at /health) and marks the current page", () => {
    render(
      <MemoryRouter initialEntries={["/live"]}>
        <Nav />
      </MemoryRouter>,
    );
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Earnings" })).toHaveAttribute("href", "/");
    expect(within(nav).getByRole("link", { name: "Story" })).toHaveAttribute("href", "/");
    expect(within(nav).getByRole("link", { name: "Live" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Data" })).toHaveAttribute("href", "/health");
    expect(within(nav).getByRole("link", { name: "Data" })).not.toHaveAttribute("aria-current");
    expect(within(nav).queryByRole("link", { name: "Runs" })).not.toBeInTheDocument();
  });
  it("gives every nav link a 44 by 44 px minimum", () => {
    render(
      <MemoryRouter>
        <Nav />
      </MemoryRouter>,
    );
    for (const name of ["Story", "Live", "Data"]) {
      expect(screen.getByRole("link", { name })).toHaveClass("min-h-touch", "min-w-touch");
    }
    expect(screen.getByRole("button", { name: /Theme/ })).toHaveClass("min-h-touch", "min-w-touch");
  });
  it("steps system, light, dark and announces the change (controlled)", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<ThemeToggle value="system" onChange={onChange} />);
    const button = screen.getByRole("button", { name: /Theme: System/ });
    await user.click(button);
    expect(onChange).toHaveBeenCalledWith("light");
    expect(screen.getByRole("status")).toHaveTextContent("Theme set to Light");
  });
  it("shows its word next to the icon when labelled", () => {
    const { container } = render(<ThemeToggle labelled value="dark" />);
    expect(container.querySelector("button span[aria-hidden]")).toHaveTextContent("Dark");
    expect(container.querySelector("button span[aria-hidden]")).toHaveClass("inline");
  });
  it("shows a different icon for each state", () => {
    const shapes = (["system", "light", "dark"] as const).map((value) => {
      const { container, unmount } = render(<ThemeToggle value={value} />);
      const html = container.querySelector("svg")?.innerHTML ?? "";
      unmount();
      return html;
    });
    expect(new Set(shapes).size).toBe(3);
  });
});
