import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

/** The wall clock for a test (only `Date` is faked, so timers and the queries keep running). The fixtures were built on Sun, Nov 15. */
const clockAt = (iso: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso) });

beforeEach(() => {
  clockAt("2026-11-15T15:00:00Z");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The "Coming up" section once its list has loaded (the heading is there from the start, in the skeleton too). */
async function comingUp() {
  await screen.findByText(/still to come\./);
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
    expect(lede).toBe(
      `Predictions of how far Nasdaq\u2011100 stocks move on earnings day, each locked before its report. 19${NB}of${NB}19 are scored after 8${NB}of${NB}27 trading${NB}days; it is too early to rank the three sources.`,
    );

    const titles = (await screen.findAllByRole("heading", { level: 2 })).map((h) => h.textContent);
    // Scoreboard, running error, ledger, coming up, how to read this: five headings, no title repeated.
    expect(titles).toHaveLength(5);
    expect(new Set(titles).size).toBe(5);
    expect(titles[0]).toBe("Too early to rank: on the 15 reports all three called, each stock’s own history (B0) is closest.");
    expect(titles[1]).toBe("After 15 reports the three averages are within 0.47 points of each other.");
    expect(titles[2]).toMatch(/moved more than options/);
    expect(titles.slice(3)).toEqual(["Coming up", "How to read this"]);
  });

  it("lists the reports to come by day, three days open and the rest behind one disclosure", async () => {
    stubFetch(both);
    renderApp("/live");
    const section = await comingUp();
    const days = upcomingByDay(live.upcoming, live.reports);
    const { open, later, laterReports } = splitUpcoming(days);
    // Nothing is locked among them yet, and the sentence says so instead of describing a seal that is not there.
    expect(within(section).getByText(`${live.upcoming.length} reports are still to come. None is locked yet; each locks before it reports.`)).toBeInTheDocument();
    expect(within(section).queryByText(/A seal marks/)).not.toBeInTheDocument();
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
    expect(within(link.closest("li")!).getByText("NVIDIA Corp.")).toBeInTheDocument();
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

describe("/live: what has come out, and what is said once", () => {
  it("does not list a report whose release has passed as still to come: it gets a line of its own, and the count stays true", async () => {
    // Tue, Nov 17, 12:00 New York: PDD (before open, today) is out; NVDA (after close, today) is still to come.
    clockAt("2026-11-17T17:00:00Z");
    stubFetch(both);
    renderApp("/live");
    const section = await comingUp();
    expect(within(section).getByText(/^16 reports are still to come\./)).toBeInTheDocument();
    const line = within(section).getByText(/^Reported today, not yet scored:/);
    expect(within(line).getByRole("link", { name: "PDD" })).toHaveAttribute("href", "/company/PDD");
    // PDD is no longer in the list of days, and NVDA still is.
    expect(within(section).getAllByRole("link", { name: "PDD" })).toHaveLength(1);
    expect(within(section).getByRole("link", { name: "NVDA" })).toBeInTheDocument();
  });

  it("puts reports dated before today, which an old copy still lists, in the line for earlier days", async () => {
    clockAt("2026-11-19T15:00:00Z");
    stubFetch(both);
    renderApp("/live");
    const section = await comingUp();
    const line = within(section).getByText(/^Reported earlier, not yet scored/);
    expect(line).toHaveTextContent(/PDD.*NVDA|NVDA.*PDD/);
    expect(line).toHaveTextContent("PANW");
  });

  it("says the data day and 'provisional' once, in the closing note, and not in any figure's note", async () => {
    stubFetch(both);
    renderApp("/live");
    await screen.findByText(/Scoring is provisional/);
    expect(screen.getAllByText(/Data to Fri, Nov 13\./)).toHaveLength(1);
    expect(screen.getAllByText(/rovisional/)).toHaveLength(1);
    for (const figure of screen.getAllByRole("figure")) expect(figure.textContent).not.toMatch(/Data to|rovisional/);
  });

  it("links to How to read this from the first figure's note, and the target is on the page", async () => {
    stubFetch(both);
    renderApp("/live");
    const link = await screen.findByRole("link", { name: "How to read this" });
    expect(link).toHaveAttribute("href", "#how-to-read");
    expect(link.closest("figure")).toBe(screen.getAllByRole("figure")[0]);
    expect(document.getElementById("how-to-read")).not.toBeNull();
  });

  it("opens the ledger on its newest report, with the seal and lock time in the readout", async () => {
    stubFetch(both);
    renderApp("/live");
    const heading = await screen.findByRole("heading", { level: 2, name: /moved more than options/ });
    const band = heading.closest("figure")!.querySelector("[role=status]")!;
    expect(band).toHaveTextContent("AMAT");
    expect(band).toHaveTextContent(/Locked Nov 12, 01:42/);
    expect(within(band as HTMLElement).getByRole("link", { name: "AMAT" })).toHaveAttribute("href", "/company/AMAT");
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
    // A verdict from a copy carries the copy's day: "As of Sun, Nov 15: ..." on the lede, and the footer says the copy is a copy.
    expect(await screen.findByText(plain(`As of Sun, Nov 15: ${liveLede(live, meta)}`))).toBeInTheDocument();
    expect(await screen.findByText(/This copy was made Nov 15, 12:32/)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("contentinfo")).toHaveTextContent(/Offline copy: data to Fri, Nov 13, saved/);
    });
  });

  it("gives the counts alone when the live window cannot be loaded", async () => {
    stubFetch({ "/api/v1/live": live });
    renderApp("/live");
    expect(await screen.findByText(/^Predictions of how far Nasdaq.100 stocks move on earnings day, each locked before its report\. 19 of 19 are scored; it is too early to rank the three sources\.$/)).toBeInTheDocument();
  });

  it("says nothing is locked yet, and that nothing is to come, when the lists are empty", async () => {
    stubFetch({ ...both, "/api/v1/live": { ...live, reports: [], upcoming: [], running_error: [], scoreboard: { ...live.scoreboard, common: { ...live.scoreboard.common, n: 0, n_unconfirmed: 0, n_scored: 0, excluded: [], mae: { B0: null, v0: null, implied: null } }, own: { B0: { n: 0, n_unconfirmed: 0, mae: null }, v0: { n: 0, n_unconfirmed: 0, mae: null }, implied: { n: 0, n_unconfirmed: 0, mae: null } } } } });
    renderApp("/live");
    expect(await screen.findByText(/each locked before its report\. None is locked yet; 8 of 27 trading days have passed\.$/)).toBeInTheDocument();
    expect(await screen.findByText("No report is still to come in the test window.")).toBeInTheDocument();
  });

  it("names the first day before the window opens, and says it has finished after it closes", async () => {
    const window = (today: string) => ({ ...meta, live_window: { ...meta.live_window, today } });
    stubFetch({ ...both, "/api/v1/meta": window("2026-11-02") });
    const first = renderApp("/live");
    expect(await screen.findByText(/The test starts Wed, Nov 4\.$/)).toBeInTheDocument();
    first.unmount();
    stubFetch({ ...both, "/api/v1/meta": window("2026-12-14") });
    renderApp("/live");
    expect(await screen.findByText(/The test is finished: 19 reports scored\.$/)).toBeInTheDocument();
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
    expect(await screen.findByText("No report is still to come in the test window.")).toBeInTheDocument();
  });
});
