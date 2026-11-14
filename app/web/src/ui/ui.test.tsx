import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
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
    expect(screen.getByText("Baseline B0").tagName).toBe("DT");
    expect(screen.getByText("3.77", { exact: false }).tagName).toBe("DD");
    expect(screen.getByText("pts")).toBeInTheDocument();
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
    expect(table.querySelectorAll("[aria-label]")).toHaveLength(0);
    expect(document.querySelector(".table-scroll")).not.toHaveAttribute("aria-label");
    const header = screen.getByRole("rowheader", { name: "NBIS" });
    expect(header).toHaveAttribute("scope", "row");
    expect(header).toHaveAttribute("data-kind", "id");
    const cell = screen.getByText("16.8");
    expect(cell).toHaveAttribute("data-kind", "num");
    expect(cell).toHaveAttribute("data-strong");
    expect(screen.getByRole("columnheader", { name: "Realized" })).toHaveAttribute("data-kind", "num");
  });

  it("is not a focusable region while it fits", () => {
    render(<Table caption="Realized moves" columns={columns} rows={rows} rowKey={(r) => r.t} />);
    const scroller = document.querySelector<HTMLElement>(".table-scroll");
    expect(scroller).not.toHaveAttribute("tabindex");
    expect(scroller).not.toHaveAttribute("role");
  });

  it("becomes a focusable, named region only when it really scrolls, and shows which way there is more", () => {
    render(<Table caption="Realized moves" columns={columns} rows={rows} rowKey={(r) => r.t} />);
    const scroller = document.querySelector<HTMLElement>(".table-scroll");
    if (!scroller) throw new Error("no scroller");
    setScrollMetrics(scroller, { scrollWidth: 600, clientWidth: 300, scrollLeft: 0 });
    expect(screen.getByRole("region", { name: "Realized moves" })).toHaveAttribute("tabindex", "0");
    expect(scroller).toHaveAttribute("data-more-right");
    expect(scroller).not.toHaveAttribute("data-scrolled");
    setScrollMetrics(scroller, { scrollWidth: 600, clientWidth: 300, scrollLeft: 300 });
    expect(scroller).toHaveAttribute("data-scrolled");
    expect(scroller).not.toHaveAttribute("data-more-right");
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
    expect(screen.getByText("4 minutes ago")).toHaveAttribute("datetime", "2026-11-14T14:56:00.000Z");
  });
  it("says offline copy, the as-of time and how old it is", () => {
    render(<SourceBadge source="offline" dataAsOf="2026-11-12T01:42:43Z" now={now} />);
    expect(screen.getByText("Offline copy")).toBeInTheDocument();
    expect(screen.getByText("2026-11-12 01:42 UTC")).toBeInTheDocument();
    expect(screen.getByText("(2 days old)")).toHaveClass("whitespace-nowrap");
  });
  it("shows a calendar-date as-of as a day, with no invented age", () => {
    render(<SourceBadge source="live" dataAsOf="2026-11-12" now={now} />);
    expect(screen.getByText(/data as of Thu, Nov 12/)).toBeInTheDocument();
    expect(screen.queryByText(/ago|old/)).not.toBeInTheDocument();
  });
  it("says only live or offline when the data has no as-of time: nothing is guessed", () => {
    const { container, rerender } = render(<SourceBadge source="offline" dataAsOf={null} now={now} />);
    expect(container).toHaveTextContent(/^Offline copy$/);
    rerender(<SourceBadge source="live" dataAsOf="not a time" now={now} />);
    expect(container).toHaveTextContent(/^Live data$/);
  });
});

describe("Seal", () => {
  it("names the lock moment in UTC", () => {
    render(<Seal lockedAt="2026-11-12T01:42:43Z" />);
    expect(screen.getByText(/Locked Thu, Nov 12,/)).toHaveTextContent("Locked Thu, Nov 12, 01:42 UTC");
  });
  it("shows a dash rather than a made-up time", () => {
    render(<Seal lockedAt="soon" />);
    expect(screen.getByText(/Locked/)).toHaveTextContent("Locked \u2013, \u2013");
  });
});

describe("Footer", () => {
  it("says what the project is and the build commit; no source line until a page reports one", () => {
    render(<Footer commit="967fc73" />);
    expect(screen.getByRole("contentinfo")).toHaveTextContent(/COMP-4112 term project/);
    expect(screen.getByText("967fc73")).toHaveClass("font-mono");
    expect(screen.queryByText(/Live data|Offline copy/)).not.toBeInTheDocument();
  });
  it("leaves the commit out when it is unknown", () => {
    render(<Footer commit={null} />);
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
