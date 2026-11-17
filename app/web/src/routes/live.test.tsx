import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURES } from "../charts/fixtures";
import { liveLede, splitUpcoming, upcomingByDay } from "../lib/liveStatus";
import { renderApp, stubFetch } from "./testing";

// The charts draw at their container's width, which jsdom cannot measure: fix it (the charts' own tests do the pixel work).
vi.mock("../charts/useChartWidth", () => ({ useChartWidth: () => [{ current: null }, 300] }));

const { live, meta } = FIXTURES;
const NB = "\u00A0";
/** The text Testing Library compares with: it collapses every kind of space, a no-break space included, to one space. */
const plain = (text: string) => text.replaceAll(NB, " ");
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The "Coming up" section once its list has loaded (the heading is there from the start, in the skeleton too). */
async function comingUp() {
  await screen.findByText(/still to come\. A seal marks/);
  return screen.getByRole("heading", { level: 2, name: "Coming up" }).closest("section")!;
}

const both = { "/api/v1/live": live, "/api/v1/meta": meta };

describe("/live on the real payloads", () => {
  it("leads with the computed sentence, then the figures and sections in the order of docs/v1/PAGES.md", async () => {
    stubFetch(both);
    renderApp("/live");
    expect(await screen.findByRole("heading", { level: 1, name: "The live test" })).toBeInTheDocument();
    const lede = liveLede(live, meta);
    expect(await screen.findByText(plain(lede))).toBeInTheDocument();
    expect(lede).toBe(`19${NB}predictions locked, 19 scored, 8${NB}of${NB}27 trading${NB}days${NB}done.`);

    const titles = (await screen.findAllByRole("heading", { level: 2 })).map((h) => h.textContent);
    const at = (pattern: RegExp) => titles.findIndex((t) => pattern.test(t));
    // Scoreboard, running error, ledger, coming up, how to read this.
    expect([at(/closest|smallest|best/i), at(/average miss|smallest average/i), at(/moved more than options/), at(/^Coming up$/), at(/^How to read this$/)].every((i) => i >= 0)).toBe(true);
    expect(at(/moved more than options/)).toBeLessThan(at(/^Coming up$/));
    expect(at(/^Coming up$/)).toBeLessThan(at(/^How to read this$/));
    expect(at(/closest|smallest|best/i)).toBeLessThan(at(/moved more than options/));
  });

  it("lists the reports to come by day, three days open and the rest behind one disclosure", async () => {
    stubFetch(both);
    renderApp("/live");
    const section = await comingUp();
    const days = upcomingByDay(live.upcoming, live.reports);
    const { open, later, laterReports } = splitUpcoming(days);
    expect(within(section).getByText(`${live.upcoming.length} reports are still to come. A seal marks a report whose prediction is already locked.`)).toBeInTheDocument();
    const details = section.querySelector("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(within(section).getByText(`Later (${laterReports} reports)`)).toBeInTheDocument();
    // The open days are outside the disclosure, in date order, with a label row each.
    for (const d of open) expect(within(section).getByText(day(d.day))).toBeInTheDocument();
    for (const d of open) expect(details).not.toContainElement(within(section).getByText(day(d.day)));
    for (const d of later) expect(details).toContainElement(within(section).getByText(day(d.day)));
    const firstDay = open[0]!;
    const list = within(section).getByRole("list", { name: day(firstDay.day) });
    expect(within(list).getAllByRole("listitem")).toHaveLength(firstDay.rows.length);
  });

  it("names each upcoming company in title case, with its session in words and its ticker linking to its page", async () => {
    stubFetch(both);
    renderApp("/live");
    const section = await comingUp();
    // "NVIDIA CORP" in the payload is shown as "NVIDIA Corp" (NVDA reports on the first day, after close).
    const nvda = live.upcoming.find((u) => u.ticker === "NVDA")!;
    expect(nvda.company).toBe("NVIDIA CORP");
    expect(nvda.session).toBe("after_close");
    const link = within(section).getByRole("link", { name: "NVDA" });
    expect(link).toHaveAttribute("href", "/company/NVDA");
    expect(within(link.closest("li")!).getByText("NVIDIA Corp")).toBeInTheDocument();
    expect(within(link.closest("li")!).getByText("after close")).toBeInTheDocument();
    expect(section.textContent).not.toContain("NVIDIA CORP");
  });

  it("opens the disclosure on a click and shows the later days", async () => {
    stubFetch(both);
    const user = userEvent.setup();
    renderApp("/live");
    const section = await comingUp();
    const summary = within(section).getByText(/^Later \(/);
    await user.click(summary);
    expect(section.querySelector("details")).toHaveAttribute("open");
  });

  it("puts the seal, with its lock time, on an upcoming report that is already locked", async () => {
    const first = live.reports[0]!;
    const next = [...live.upcoming].sort((a, b) => a.report_date.localeCompare(b.report_date))[0]!;
    const locked = {
      ...live,
      reports: [...live.reports, { ...first, ticker: next.ticker, report_date: next.report_date, locked_at_utc: "2026-11-14T21:30:00Z", status: "pending" as const, realized: null }],
      upcoming: live.upcoming.map((u) => (u.ticker === next.ticker ? { ...u, registered: true } : u)),
    };
    stubFetch({ ...both, "/api/v1/live": locked });
    renderApp("/live");
    const section = await comingUp();
    const row = within(section).getByRole("link", { name: next.ticker }).closest("li")!;
    expect(within(row).getByText(plain(`Locked Nov 14, 21:30${NB}UTC`))).toBeInTheDocument();
    // No other upcoming report is shown as locked.
    expect(within(section).getAllByText(/^Locked /)).toHaveLength(1);
  });

  it("defines five terms in a description list, in order, and ends with the source note and a link to the data page", async () => {
    stubFetch(both);
    renderApp("/live");
    const heading = await screen.findByRole("heading", { level: 2, name: "How to read this" });
    const terms = [...heading.closest("section")!.querySelectorAll("dt")].map((t) => t.textContent);
    expect(terms).toEqual(["Locked", "Baseline (B0)", "Model (v0)", "Options-implied move", "Realized move"]);
    expect(heading.closest("section")).toHaveAttribute("id", "how-to-read");
    expect(heading.closest("section")!.querySelectorAll("dd")).toHaveLength(5);
    const note = screen.getByText(/Scoring is provisional/);
    expect(within(note).getByRole("link", { name: "data page" })).toHaveAttribute("href", "/health");
  });

  it("links every ticker in the ledger's table view to its company page", async () => {
    stubFetch(both);
    const user = userEvent.setup();
    renderApp("/live");
    const figure = (await screen.findByRole("heading", { level: 2, name: /moved more than options/ })).closest("figure")!;
    await user.click(within(figure).getByRole("button", { name: "View as table" }));
    for (const r of live.reports) {
      const link = within(figure).getAllByRole("link", { name: r.ticker })[0]!;
      expect(link).toHaveAttribute("href", `/company/${r.ticker}`);
    }
    expect(within(figure).getAllByRole("link")).toHaveLength(live.reports.length);
  });
});

describe("/live in its other states", () => {
  it("shows two lines of skeleton and the first figure as a skeleton while everything loads", async () => {
    stubFetch({ "/api/v1/live": () => new Promise<Response>(() => undefined), "/api/v1/meta": () => new Promise<Response>(() => undefined) });
    renderApp("/live");
    expect(await screen.findByRole("heading", { level: 1, name: "The live test" })).toBeInTheDocument();
    expect(screen.getByText("Loading the state of the test")).toBeInTheDocument();
    expect(screen.getByText("Loading the scoreboard")).toBeInTheDocument();
    // Only the first figure is drawn until the data is in, so the page does not move when it arrives.
    expect(screen.queryByText("Loading the ledger")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2, name: "How to read this" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2, name: "Coming up" })).not.toBeInTheDocument();
  });

  it("reads the offline copy when the API does not answer, and says the list is from a copy", async () => {
    stubFetch({ "/data/v1/live.json": live, "/data/v1/meta.json": meta });
    renderApp("/live");
    expect(await screen.findByText(plain(liveLede(live, meta)))).toBeInTheDocument();
    expect(await screen.findByText(/This copy was made Nov 15, 12:32/)).toBeInTheDocument();
    expect(await screen.findByText(/Offline copy/)).toBeInTheDocument();
  });

  it("gives the counts alone when the live window cannot be loaded", async () => {
    stubFetch({ "/api/v1/live": live });
    renderApp("/live");
    expect(await screen.findByText("19 predictions locked, 19 scored.")).toBeInTheDocument();
  });

  it("says nothing is locked yet, and that nothing is to come, when the lists are empty", async () => {
    stubFetch({ ...both, "/api/v1/live": { ...live, reports: [], upcoming: [], running_error: [], scoreboard: { ...live.scoreboard, common: { ...live.scoreboard.common, n: 0, n_unconfirmed: 0, n_scored: 0, excluded: [], mae: { B0: null, v0: null, implied: null } }, own: { B0: { n: 0, n_unconfirmed: 0, mae: null }, v0: { n: 0, n_unconfirmed: 0, mae: null }, implied: { n: 0, n_unconfirmed: 0, mae: null } } } } });
    renderApp("/live");
    expect(await screen.findByText("No predictions locked yet, 8 of 27 trading days done.")).toBeInTheDocument();
    expect(await screen.findByText("No reports are still to come in the test window.")).toBeInTheDocument();
  });

  it("names the first day before the window opens, and says it has finished after it closes", async () => {
    const window = (today: string) => ({ ...meta, live_window: { ...meta.live_window, today } });
    stubFetch({ ...both, "/api/v1/meta": window("2026-11-02") });
    const first = renderApp("/live");
    expect(await screen.findByText("Starts Wed, Nov 4.")).toBeInTheDocument();
    first.unmount();
    stubFetch({ ...both, "/api/v1/meta": window("2026-12-14") });
    renderApp("/live");
    expect(await screen.findByText("Finished: 19 reports scored.")).toBeInTheDocument();
  });

  it("tells each region it could not load, once, with a way to try again, when the API is down and there is no copy", async () => {
    stubFetch({});
    renderApp("/live");
    expect(await screen.findByText("Could not load the reports to come.")).toBeInTheDocument();
    expect(screen.getByText("Could not load the scoreboard.")).toBeInTheDocument();
    expect(screen.getByText("Could not load the ledger.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Try again" }).length).toBeGreaterThanOrEqual(4);
    // No sentence of the lede is made up; the page title and the definitions stay.
    expect(screen.queryByText(/predictions? locked/)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "The live test" })).toBeInTheDocument();
  });

  it("reads a payload with an upcoming list that is null as nothing to come, not a crash", async () => {
    stubFetch({ ...both, "/api/v1/live": { ...live, upcoming: null } });
    renderApp("/live");
    expect(await screen.findByText("No reports are still to come in the test window.")).toBeInTheDocument();
  });
});
