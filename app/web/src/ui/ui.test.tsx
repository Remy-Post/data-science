import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { Button, EmptyState, ErrorState, Figure, Mark, Nav, Page, Skeleton, SourceBadge, Stat, Table, ThemeToggle, type Column } from ".";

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

describe("Table", () => {
  it("names the table and aligns numbers right with the outcome in bold", () => {
    render(<Table caption="Realized moves" columns={columns} rows={rows} rowKey={(r) => r.t} />);
    expect(screen.getByRole("region", { name: "Realized moves" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("table", { name: "Realized moves" })).toBeInTheDocument();
    const cell = screen.getByText("16.8");
    expect(cell).toHaveAttribute("data-kind", "num");
    expect(cell).toHaveAttribute("data-strong");
    expect(screen.getByText("NBIS")).toHaveAttribute("data-kind", "id");
    expect(screen.getByRole("columnheader", { name: "Realized" })).toHaveAttribute("data-kind", "num");
  });
  it("shows placeholder rows while loading and marks the table busy", () => {
    render(<Table caption="Ledger" columns={columns} rows={[]} rowKey={(r) => r.t} loadingRows={3} />);
    expect(screen.getByRole("table", { name: "Ledger" })).toHaveAttribute("aria-busy", "true");
    expect(document.querySelectorAll("tbody tr")).toHaveLength(3);
  });
  it("says so when there are no rows", () => {
    render(<Table caption="Ledger" columns={columns} rows={[]} rowKey={(r) => r.t} empty={<EmptyState title="No reports in this view." />} />);
    expect(screen.getByText("No reports in this view.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
  it("marks the scroller once it has scrolled sideways", () => {
    render(<Table caption="Realized moves" columns={columns} rows={rows} rowKey={(r) => r.t} />);
    const region = screen.getByRole("region", { name: "Realized moves" });
    expect(region).not.toHaveAttribute("data-scrolled");
    region.scrollLeft = 20;
    region.dispatchEvent(new Event("scroll", { bubbles: true }));
    return screen.findByRole("region", { name: "Realized moves" }).then((el) => {
      expect(el).toHaveAttribute("data-scrolled");
    });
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
    expect(button).toHaveClass("min-h-touch");
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("SourceBadge", () => {
  const now = Date.parse("2026-11-14T15:00:00Z");
  it("says live and how long ago", () => {
    render(<SourceBadge source="live" generatedAt="2026-11-14T14:56:00Z" now={now} />);
    expect(screen.getByText("Live data")).toBeInTheDocument();
    expect(screen.getByText("4 minutes ago")).toHaveAttribute("datetime", "2026-11-14T14:56:00.000Z");
  });
  it("says offline copy, when it was saved and how old it is", () => {
    render(<SourceBadge source="offline" generatedAt="2026-11-12T01:42:43Z" now={now} />);
    expect(screen.getByText("Offline copy")).toBeInTheDocument();
    expect(screen.getByText("2026-11-12 01:42 UTC")).toBeInTheDocument();
    expect(screen.getByText(/2 days old/)).toBeInTheDocument();
  });
  it("admits when the time is not known", () => {
    render(<SourceBadge source="offline" generatedAt={null} now={now} />);
    expect(screen.getByText(/time not known/)).toBeInTheDocument();
  });
});

describe("Nav and ThemeToggle", () => {
  it("links Story, Live and Data and marks the current page", () => {
    render(
      <MemoryRouter initialEntries={["/live"]}>
        <Nav />
      </MemoryRouter>,
    );
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Earnings" })).toHaveAttribute("href", "/");
    expect(within(nav).getByRole("link", { name: "Story" })).toHaveAttribute("href", "/");
    expect(within(nav).getByRole("link", { name: "Live" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Data" })).not.toHaveAttribute("aria-current");
    expect(within(nav).queryByRole("link", { name: "Runs" })).not.toBeInTheDocument();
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
});
