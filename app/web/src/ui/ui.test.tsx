import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { createQueryClient, queryKeys } from "../api";
import healthJson from "../routes/__fixtures__/health.json";
import { stubFetch } from "../routes/testing";
import { payload } from "../api/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { BreakMark, Button, ChartSkeleton, companyPath, EmptyState, ErrorState, Figure, Footer, Mark, Nav, Page, Seal, SealMark, Section, Skeleton, SourceBadge, Stat, Table, TextSkeleton, ThemeToggle, TickerLink, type Column } from ".";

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
  it("sets every title at 2rem on a phone and 2.75rem from 768px, and the lede with the one lede class", () => {
    for (const size of ["page", "name", "story"] as const) {
      const { unmount } = render(<Page title="A title" lead="A lede." size={size} />);
      expect(screen.getByRole("heading", { level: 1 })).toHaveClass("text-32", "md:text-44");
      expect(screen.getByText("A lede.")).toHaveClass("lede");
      unmount();
    }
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

describe("Table groups (fit)", () => {
  const rows = [
    { t: "A", y: "2026" },
    { t: "B", y: "2026" },
    { t: "C", y: "2025" },
  ];
  const cols: Column<(typeof rows)[number]>[] = [{ id: "t", header: "Ticker", kind: "id", cell: (r) => r.t }];
  it("puts a label row above the first row of each group, and none between rows of the same group", () => {
    const { container } = render(<Table caption="Grouped" columns={cols} rows={rows} rowKey={(r) => r.t} groupBy={(r) => r.y} fit />);
    const body = [...container.querySelectorAll("tbody tr")].map((tr) => (tr.hasAttribute("data-group") ? `[${tr.textContent}]` : tr.textContent));
    expect(body).toEqual(["[2026]", "A", "B", "[2025]", "C"]);
    expect(container.querySelector("tr[data-group] th")).toHaveAttribute("scope", "colgroup");
  });
  it("has no label rows without groupBy", () => {
    const { container } = render(<Table caption="Plain" columns={cols} rows={rows} rowKey={(r) => r.t} fit />);
    expect(container.querySelectorAll("tr[data-group]")).toHaveLength(0);
  });
});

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

  it("is a focusable group, labelled by what it does (the caption names the table once), only when it really scrolls", () => {
    render(<Table caption="Realized moves" columns={columns} rows={rows} rowKey={(r) => r.t} />);
    const scroller = document.querySelector<HTMLElement>(".table-scroll");
    if (!scroller) throw new Error("no scroller");
    expect(scroller).not.toHaveAttribute("role");
    setScrollMetrics(scroller, { scrollWidth: 600, clientWidth: 300, scrollLeft: 0 });
    expect(scroller).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("group", { name: "Scrolls sideways" })).toBe(scroller);
    expect(scroller).not.toHaveAttribute("aria-labelledby");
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

  it("ends each row with an aria-hidden filler cell that carries the hairlines across the end room", () => {
    render(<Table caption="Ledger" columns={columns} rows={rows} rowKey={(r) => r.t} />);
    expect(document.querySelectorAll("[data-filler]")).toHaveLength(3);
    for (const cell of document.querySelectorAll("[data-filler]")) expect(cell).toHaveAttribute("aria-hidden", "true");
    expect(screen.getAllByRole("columnheader")).toHaveLength(2);
  });

  it("wraps a text column in a capped block", () => {
    const textColumns: Column<Row>[] = [...columns, { id: "r", header: "Report", kind: "text", cell: () => "Thu, Nov 12, before open" }];
    render(<Table caption="Ledger" columns={textColumns} rows={rows} rowKey={(r) => r.t} />);
    expect(screen.getAllByText("Thu, Nov 12, before open")[0]).toHaveClass("cell-text");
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
    expect(screen.getByRole("figure", { name: /In 2 of these 4\sreports/ })).toBeInTheDocument();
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
    // A plain button whose label changes: it carries no pressed state.
    expect(toggle).not.toHaveAttribute("aria-pressed");
    expect(screen.getByText("chart body")).toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).not.toHaveAttribute("aria-pressed");
    expect(screen.getByText("table body")).toBeInTheDocument();
    expect(screen.queryByText("chart body")).not.toBeInTheDocument();
    // While the table is open the toggle reads "View as chart".
    expect(toggle).toHaveTextContent("View as chart");
    await user.click(toggle);
    expect(screen.getByText("chart body")).toBeInTheDocument();
    expect(toggle).toHaveTextContent("View as table");
  });
  it("holds every figure to one 45rem measure unless it is marked wide", () => {
    const { rerender } = render(<Figure title="Finding">chart</Figure>);
    expect(screen.getByRole("figure")).toHaveClass("max-w-chart");
    rerender(<Figure title="Finding" wide>chart</Figure>);
    expect(screen.getByRole("figure")).not.toHaveClass("max-w-chart");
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
  it("says, live, the day the data covers and when it was checked, with nothing in bold", () => {
    const { container } = render(<SourceBadge source="live" dataAsOf="2026-11-14" generatedAt="2026-11-14T14:56:00Z" now={now} />);
    expect(container.textContent).toBe("Data to Sat,\u00A0Nov\u00A014, checked 4\u00A0minutes ago");
    expect(container.querySelector(".font-semibold, .font-bold, strong, b")).toBeNull();
    const time = document.querySelector("time");
    expect(time?.textContent).toBe("4\u00A0minutes ago");
    expect(time).toHaveAttribute("datetime", "2026-11-14T14:56:00.000Z");
  });
  it("says 'Offline copy: data to {day}, saved {age} ago' for the offline copy", () => {
    const { container } = render(<SourceBadge source="offline" dataAsOf="2026-11-12" generatedAt="2026-11-14T14:55:00Z" now={now} />);
    expect(container.textContent).toBe("Offline copy: data to Thu,\u00A0Nov\u00A012, saved 5\u00A0minutes ago");
  });
  it("tells a five-minute-old copy from a three-day-old one even when they cover the same day", () => {
    const fresh = render(<SourceBadge source="offline" dataAsOf="2026-11-12" generatedAt="2026-11-14T14:55:00Z" now={now} />).container.textContent;
    const stale = render(<SourceBadge source="offline" dataAsOf="2026-11-12" generatedAt="2026-11-11T15:00:00Z" now={now} />).container.textContent;
    expect(fresh).not.toBe(stale);
    expect(stale).toContain("saved 3\u00A0days ago");
  });
  it("never puts a bold 'Live data' over old data: a live copy that is days old says so in words, in the same plain form", () => {
    const { container } = render(<SourceBadge source="live" dataAsOf="2026-11-11" generatedAt="2026-11-11T15:00:00Z" now={now} />);
    expect(container.textContent).toBe("Data to Wed,\u00A0Nov\u00A011, checked 3\u00A0days ago");
    expect(container.textContent).not.toMatch(/Live data/);
  });
  it("without a build time, a timestamp as-of stands in for it; a bare date says nothing of age", () => {
    const stamp = render(<SourceBadge source="offline" dataAsOf="2026-11-12T01:42:43Z" now={now} />).container.textContent;
    expect(stamp).toBe("Offline copy: data to Nov\u00A012,\u00A001:42\u00A0UTC, saved 2\u00A0days ago");
  });
  it("never says live once the API has stopped answering", () => {
    const { container } = render(<SourceBadge source="last-live" dataAsOf="2026-11-14" generatedAt="2026-11-14T14:56:00Z" now={now} />);
    expect(container.textContent).toBe("Last live data: data to Sat,\u00A0Nov\u00A014, checked 4\u00A0minutes ago");
    expect(screen.getByText("Last live data")).toBeInTheDocument();
  });
  it("shows a calendar-date as-of as a day, with no invented age", () => {
    const { container } = render(<SourceBadge source="live" dataAsOf="2026-11-12" now={now} />);
    expect(container).toHaveTextContent("Data to Thu, Nov 12");
    expect(screen.queryByText(/ago/)).not.toBeInTheDocument();
  });
  it("starts with a capital when only the age is known", () => {
    const { container } = render(<SourceBadge source="live" dataAsOf={null} generatedAt="2026-11-14T14:56:00Z" now={now} />);
    expect(container.textContent).toBe("Checked 4\u00A0minutes ago");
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
    const { container } = render(<SourceBadge source="offline" dataAsOf="2026-11-12" generatedAt="2026-11-12T01:42:43Z" now={now} />);
    expect(container.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe("Seal", () => {
  it("names the lock moment with its UTC day and time, and the zone", () => {
    render(<Seal lockedAt="2026-11-12T01:42:43Z" />);
    expect(screen.getByText(/^Locked/).textContent).toBe("Locked Nov\u00A012,\u00A001:42\u00A0UTC");
  });
  it("draws nothing without a valid lock time", () => {
    for (const bad of [null, "soon", "2026-11-12", "2026-11-12T01:42:43"]) {
      const { container, unmount } = render(<Seal lockedAt={bad} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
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
    // No window until the API has said what it is: the footer never invents dates.
    const visible = screen.getByRole("contentinfo").cloneNode(true) as HTMLElement;
    visible.querySelectorAll("[aria-hidden]").forEach((n) => {
      n.remove();
    });
    expect(visible.textContent).not.toMatch(/2026/);
  });
  it("holds the room of the live window's dates while they wait (a bar) and when there is no answer (invisible), and never reads it", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    const { unmount } = render(withClient(<Footer commit={null} />));
    expect(screen.getByRole("contentinfo").querySelector("p [aria-hidden]")).not.toBeNull();
    unmount();
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("down"))));
    render(withClient(<Footer commit={null} />));
    await screen.findByText("No data source can be reached.");
    // The room stays, invisible: the sentence is no shorter for the failure, so the footer does not move.
    const room = screen.getByRole("contentinfo").querySelector("p [aria-hidden]");
    expect(room).toHaveClass("invisible");
    expect(room).not.toHaveClass("bg-hair");
  });
  it("shows where the data came from, read from meta", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify(payload("meta", { data_as_of: "2026-11-12", generated_at_utc: new Date(Date.now() - 5 * 60_000).toISOString() })), { headers: { "content-type": "application/json" } }))));
    render(withClient(<Footer commit={null} />));
    expect(await screen.findByText(/^Data to Thu, Nov 12, checked/)).toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toHaveTextContent(/Data to Thu, Nov 12, checked \d+ minutes? ago/);
    // The live window comes from meta (it starts on Nov 4 in the API), not from the page.
    expect(screen.getByRole("contentinfo")).toHaveTextContent("earnings-day moves, Nov 4 to Dec 11, 2026.");
  });
  it("says so when no data source can be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("down"))));
    render(withClient(<Footer commit={null} />));
    expect(await screen.findByText("No data source can be reached.")).toBeInTheDocument();
    expect(screen.queryByText(/Build/)).not.toBeInTheDocument();
  });
});

describe("the wordmark", () => {
  it("keeps its name for assistive technology when the word is hidden at 360px and below, and is a 44px target on its own", () => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <Nav />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const link = screen.getByRole("link", { name: "Earnings" });
    expect(link).toHaveClass("min-w-touch", "min-h-touch");
    const word = within(link).getByText("Earnings");
    expect(word).toHaveClass("max-[360px]:sr-only");
  });
});

describe("Nav and ThemeToggle", () => {
  it("links Story, Live and Data (at /health) and marks the current page", () => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={["/live"]}>
          <Nav />
        </MemoryRouter>
      </QueryClientProvider>,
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
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <Nav />
        </MemoryRouter>
      </QueryClientProvider>,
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

describe("Nav: the mark on the Data link when a job is late", () => {
  // The real health payload (both scheduled jobs on time when it was built), and the same payload judged a day later (both late).
  const onTime = healthJson as Record<string, unknown>;
  const dayLater = { ...onTime, generated_at_utc: "2026-11-19T13:51:15Z" };
  function renderNav(answers: Record<string, unknown>) {
    const fetch = stubFetch(answers);
    const client = createQueryClient();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/live"]}>
          <Nav />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const settled = () =>
      waitFor(() => {
        expect(["success", "error"]).toContain(client.getQueryState(queryKeys.resource("health"))?.status);
      });
    return { fetch, settled };
  }
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("marks Data with a triangle and says which jobs are late in the link's name", async () => {
    renderNav({ "/api/v1/health": dayLater });
    const link = await screen.findByRole("link", { name: "Data, option snapshots and daily data late" });
    expect(link).toHaveAttribute("href", "/health");
    const mark = link.querySelector("svg[data-late-mark]")!;
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark).toHaveClass("absolute", "text-alert");
    expect(mark.querySelector("path")).toHaveAttribute("fill", "currentColor");
    // The link keeps its size and its target.
    expect(link).toHaveClass("min-h-touch", "min-w-touch", "px-2");
  });
  it("shows nothing when every job is on time", async () => {
    const { settled } = renderNav({ "/api/v1/health": onTime });
    await settled();
    const link = screen.getByRole("link", { name: "Data" });
    expect(link.querySelector("svg")).toBeNull();
  });
  it("shows nothing when the health payload cannot be loaded", async () => {
    const { fetch, settled } = renderNav({});
    await settled();
    expect(fetch.calls.some((c) => c.url.includes("health"))).toBe(true);
    expect(screen.getByRole("link", { name: "Data" }).querySelector("svg")).toBeNull();
  });
  it("asks for the payload only after the page's load event", async () => {
    // jsdom is always "complete"; a page still loading must not be asked to fetch anything for the nav.
    Object.defineProperty(document, "readyState", { configurable: true, get: () => "loading" });
    try {
      const { fetch } = renderNav({ "/api/v1/health": dayLater });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(fetch.calls.some((c) => c.url.includes("health"))).toBe(false);
      Reflect.deleteProperty(document, "readyState");
      window.dispatchEvent(new Event("load"));
      await waitFor(() => {
        expect(fetch.calls.some((c) => c.url.includes("health"))).toBe(true);
      });
      expect(await screen.findByRole("link", { name: "Data, option snapshots and daily data late" })).toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(document, "readyState");
    }
  });
  it("shows nothing while the payload loads, and asks for it only after the page has loaded", async () => {
    const { fetch } = renderNav({ "/api/v1/health": () => new Promise<Response>(() => undefined) });
    expect(fetch.calls).toHaveLength(0);
    await waitFor(() => {
      expect(fetch.calls.some((c) => c.url.includes("health"))).toBe(true);
    });
    expect(screen.getByRole("link", { name: "Data" }).querySelector("svg")).toBeNull();
  });
});

describe("Page without a rule", () => {
  it("has no rule under the title: the header carries no border, and space separates it from the content", () => {
    render(<Page title="Data" lead="Collection is on schedule." />);
    const header = screen.getByRole("heading", { level: 1 }).closest("header")!;
    expect(header.className).not.toMatch(/\bborder/);
    expect(header).toHaveClass("pb-4");
  });
});

describe("BreakMark", () => {
  it("is two short strokes, the second higher and to the right of the first, drawn in the ink colour and hidden from assistive technology", () => {
    const { container } = render(<BreakMark />);
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    const d = svg.querySelector("path")!.getAttribute("d")!;
    const [first, second] = d.split("M").filter(Boolean).map((part) => part.split(/[H ]/).map(Number)) as [[number, number, number], [number, number, number]];
    // "x y H x2": each stroke is horizontal, the second starts to the right of where the first ends and sits higher.
    expect(second[0]).toBeGreaterThan(first[2]);
    expect(second[1]).toBeLessThan(first[1]);
    expect(svg.querySelector("path")).toHaveAttribute("stroke", "currentColor");
  });

  it("sits in the wordmark, which still reads as the site's name and links home", () => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <Nav />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const mark = screen.getByRole("link", { name: "Earnings" });
    expect(mark).toHaveAttribute("href", "/");
    expect(mark.querySelector("svg")).not.toBeNull();
  });
});

describe("TickerLink", () => {
  it("links a ticker to its company page in the mono face, inside a router", () => {
    render(
      <MemoryRouter>
        <TickerLink ticker="NVDA" />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "NVDA" });
    expect(link).toHaveAttribute("href", "/company/NVDA");
    expect(link).toHaveClass("font-mono");
  });

  it("has a target of 44 by 44 px, centred on the text, that does not move it", () => {
    render(<TickerLink ticker="AMAT" />);
    const link = screen.getByRole("link", { name: "AMAT" });
    for (const c of ["after:size-touch", "after:absolute", "after:left-1/2", "after:top-1/2", "after:-translate-x-1/2", "after:-translate-y-1/2"]) expect(link).toHaveClass(c);
  });

  it("is still a link outside a router, and keeps a ticker with a dot as one path segment", () => {
    render(<TickerLink ticker="BRK.B" />);
    expect(screen.getByRole("link", { name: "BRK.B" })).toHaveAttribute("href", "/company/BRK.B");
    expect(companyPath("A/B")).toBe("/company/A%2FB");
  });
});

describe("Section", () => {
  it("names the section by its heading and puts the lead under it", () => {
    render(<Section title="Coming up" lead="17 reports are still to come.">Body</Section>);
    const region = screen.getByRole("region", { name: "Coming up" });
    expect(within(region).getByRole("heading", { level: 2, name: "Coming up" })).toBeInTheDocument();
    expect(within(region).getByText("17 reports are still to come.")).toBeInTheDocument();
    expect(within(region).getByText("Body")).toBeInTheDocument();
  });

  it("takes an anchor id", () => {
    render(<Section title="How to read this" id="how-to-read" />);
    expect(screen.getByRole("region", { name: "How to read this" })).toHaveAttribute("id", "how-to-read");
  });
});

describe("SealMark", () => {
  it("is the seal's gilt mark alone, hidden from assistive technology", () => {
    const { container } = render(<SealMark />);
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector("svg")).toHaveClass("text-gilt");
  });
});

describe("TextSkeleton", () => {
  it("is the shape of a sentence on a flat bar, in the bar's own colour, hidden from assistive technology, with the label said once", () => {
    render(
      <p>
        <TextSkeleton like={"19\u00A0predictions locked, 19 scored."} label="Loading the state of the test" />
      </p>,
    );
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Loading the state of the test");
    const bar = status.querySelector("[aria-hidden]")!;
    expect(bar.textContent).toBe("19\u00A0predictions locked, 19 scored.");
    expect(bar).toHaveClass("bg-hair", "text-hair");
  });
});
