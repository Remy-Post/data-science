import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURES } from "../charts/fixtures";
import { companyLede, neighbours, OPEN_ROWS } from "../lib/companyView";
import { renderApp, stubFetch, stubViewport } from "./testing";

// The charts draw at their container's width, which jsdom cannot measure: fix it (the charts' own tests do the pixel work).
vi.mock("../charts/useChartWidth", () => ({ useChartWidth: () => [{ current: null }, 300, (h: number) => ({ width: 300, height: h, viewBox: `0 0 300 ${h}`, "data-chart": "" })] }));

const { meta, companyList, companies } = FIXTURES;
const { CSCO, AAPL, PANW, ARM } = companies;
const NB = " ";
/** The text Testing Library compares with: it collapses every kind of space, a no-break space included, to one space. */
const plain = (text: string | null) => (text ?? "").replaceAll(NB, " ");

/** The wall clock for a test (only `Date` is faked). The fixtures were built on Wed, Nov 18 at 13:53 UTC. */
const clockAt = (iso: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso) });

beforeEach(() => {
  clockAt("2026-11-18T14:00:00Z");
  stubViewport(390);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** What the API answers for a company page: the list, the company and the live window (the footer reads it too). */
const api = (...cs: (typeof CSCO)[]) => ({
  "/api/v1/companies": companyList,
  "/api/v1/meta": meta,
  ...Object.fromEntries(cs.map((c) => [`/api/v1/companies/${c.ticker}`, c])),
});

const h = (level: 1 | 2 | 3) => screen.queryAllByRole("heading", { level }).map((x) => plain(x.textContent));
const section = async (name: string) => (await screen.findByRole("heading", { level: 2, name })).closest("section")!;
/** The page title once the company has loaded (a first render shows only the ticker). */
const title = async (text: string) => {
  await waitFor(() => {
    expect(plain(screen.getByRole("heading", { level: 1 }).textContent)).toBe(text);
  });
  return screen.getByRole("heading", { level: 1 });
};

describe("/company/CSCO: a reporter that is already scored", () => {
  it("has the company's name as the title with its ticker in mono beside it, and the computed lede", async () => {
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    const heading = await title("Cisco Systems, Inc. CSCO");
    expect(within(heading).getByText("CSCO")).toHaveClass("font-mono", "text-17");
    expect(document.title).toBe("Cisco Systems, Inc. (CSCO) – Earnings");
    expect(await screen.findByText(plain(companyLede("Cisco Systems", CSCO.events)))).toBeInTheDocument();
    expect(plain(companyLede("Cisco Systems", CSCO.events))).toBe("Cisco Systems has 88 earnings reports on file since 2004. The largest moved the stock −16.2% on Thu, Nov 11, 2010.");
    // The lede does not say what the gap paths' title says.
    expect(screen.getAllByText(/at the median/)).toHaveLength(1);
  });

  it("orders the page as PAGES.md says: the live test, the gap paths, the implied history, the past reports, then where to go", async () => {
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    await screen.findByRole("heading", { level: 2, name: "Past reports" });
    expect(h(2)).toEqual([
      "In the live test",
      "Cisco Systems’ last eight reports on file moved it by 4.7% at the median, from 1.6% to 13.4%.",
      "Options priced a peak of 8.6% a day before the report and 1.8% a day after it.",
      "Past reports",
    ]);
    // The ledger strip under the live-test heading is compact: it has no title of its own, and the sentence above it says what it holds.
    expect(h(3)).toEqual([]);
    expect(screen.getByRole("figure", { name: "This company’s locked reports in the live test" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Other companies" })).toBeInTheDocument();
  });

  it("says how its report compared, with its sign, then one seal line, one plain sentence on the day, and the row as the picture", async () => {
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    const live = (await screen.findByRole("heading", { level: 2, name: "In the live test" })).closest("section")!;
    // One sentence with the signed move; the numbers are said once.
    expect(live).toHaveTextContent("Cisco Systems fell 6.2% on Fri, Nov 13. Its own history (B0) said 6.2%, the model (v0) 7.2% and options 8.9%; its own history was closest.");
    // One line with the seal: when it was locked and what it was locked before, with the weekday of the report.
    expect(live).toHaveTextContent("Locked Nov 10, 05:06 UTC, before its report on Wed, Nov 11, after close.");
    // One plain sentence on why the day moved.
    expect(live).toHaveTextContent("It was due Wed, Nov 11; the results came a day later, after the close on Thu, Nov 12.");
    // No numeric readout block, no selection capsule (one row has nothing to select), the key under the chart.
    expect(live.querySelector("[data-readout]")).toBeNull();
    expect(live.querySelector("rect.stroke-ink")).toBeNull();
    expect(live.querySelector("[data-legend]")).toHaveTextContent("B0v0OptionsRealized");
    expect(live.textContent.match(/8\.9/g)).toHaveLength(1);
    // Scoring is provisional, in the small note, with a link to the definitions.
    const note = within(live).getByText(/Scoring is provisional/);
    expect(within(note).getByRole("link", { name: "How to read this" })).toHaveAttribute("href", "/live#how-to-read");
    // The table view is kept.
    expect(within(live).getByRole("button", { name: "View as table" })).toBeInTheDocument();
  });

  it("says no prediction or score it does not have: no seal without a lock time, no 'not locked yet' for a locked report", async () => {
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    const live = (await screen.findByRole("heading", { level: 2, name: "In the live test" })).closest("section")!;
    expect(live.textContent).not.toMatch(/Not locked yet|Not scored yet|No prediction was locked/);
  });

  it("lists every past report in a table, newest first, grouped by year, 12 open and the rest behind 'All 88 reports'", async () => {
    const user = userEvent.setup();
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    const past = await section("Past reports");
    const dayRows = () => [...past.querySelectorAll("tbody tr:not([data-group])")];
    const groups = () => [...past.querySelectorAll("tbody tr[data-group]")].map((r) => r.textContent);
    expect(within(past).getByText(/^88 reports on file, /)).toBeInTheDocument();
    expect(dayRows()).toHaveLength(OPEN_ROWS);
    // Years, newest first, each once: the twelve newest reports span these years (the move's day decides).
    const years = [...new Set(CSCO.events.slice(0, OPEN_ROWS).map((e) => e.reaction_day.slice(0, 4)))];
    expect(groups()).toEqual(years);
    expect(groups()[0]).toBe("2026");
    // The newest report: reported Wed, Aug 12, 2026, after close; the move came on Thu, Aug 13, down 8.4%, 4.8 typical days.
    const first = dayRows()[0]!;
    expect(first).toHaveTextContent("Thu, Aug 13");
    // The usual part of the day is said once above the table, so no row repeats it.
    expect(within(past).getByText("88 reports on file, Wed, Nov 10, 2004 to Thu, Aug 13, 2026; after the close unless marked.")).toBeInTheDocument();
    expect(past.textContent).not.toMatch(/reported after close/);
    expect(first).toHaveTextContent("−8.4%");
    expect(first).toHaveTextContent("4.8×");
    const button = within(past).getByRole("button", { name: "All 88 reports" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    expect(dayRows()).toHaveLength(88);
    expect(groups()).toHaveLength(new Set(CSCO.events.map((e) => e.reaction_day.slice(0, 4))).size);
    await user.click(within(past).getByRole("button", { name: "Only the latest 12" }));
    expect(dayRows()).toHaveLength(OPEN_ROWS);
  });

  it("drops the typical-day column on a phone (nothing scrolls sideways) and shows it where there is room", async () => {
    stubFetch(api(CSCO));
    const phone = renderApp("/company/CSCO");
    const headers = async () => [...(await screen.findByRole("table", { name: /Each past earnings report/ })).querySelectorAll("thead th")].map((c) => c.textContent);
    expect(await headers()).toEqual(["Day", "Move", "Times typical"]);
    phone.unmount();
    stubViewport(1440);
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    expect(await headers()).toEqual(["Day", "Move", "Typical day", "Times typical"]);
  });

  it("points back to the live test and to the companies either side by ticker, with their names in title case", async () => {
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    const nav = await screen.findByRole("navigation", { name: "Other companies" });
    const around = neighbours(companyList.companies, "CSCO")!;
    expect(around.previous?.ticker).toBe("CRWV");
    expect(around.next?.ticker).toBe("CSGP");
    expect(within(nav).getByRole("link", { name: "Back to the live test" })).toHaveAttribute("href", "/live");
    expect(within(nav).getByRole("link", { name: /^CRWV(,|$)/ })).toHaveAttribute("href", "/company/CRWV");
    expect(within(nav).getByRole("link", { name: /^CSGP(,|$)/ })).toHaveAttribute("href", "/company/CSGP");
    expect(nav).toHaveTextContent("CoreWeave");
    expect(nav.textContent).not.toMatch(/COREWEAVE|COSTAR/);
  });

  it("says the data day in each figure's own note and nothing else claims provisional scoring but the live-test section", async () => {
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    await screen.findByRole("heading", { level: 2, name: "Past reports" });
    expect(screen.getAllByText(/Data to Fri, Nov 13\./).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/rovisional/)).toHaveLength(1);
  });
});

describe("/company/PANW: a company that reports later in the window", () => {
  it("says when it reports and that nothing is locked yet, with no ledger for a row that does not exist", async () => {
    stubFetch(api(PANW));
    renderApp("/company/PANW");
    const live = (await screen.findByRole("heading", { level: 2, name: "In the live test" })).closest("section")!;
    expect(live).toHaveTextContent(`Reports Wed,${NB}Nov${NB}18, after close. Not locked yet.`.replace(`Wed,${NB}Nov${NB}18`, "Wed, Nov 18"));
    expect(live.querySelector("figure")).toBeNull();
    expect(live.querySelector("[role=status]")).toBeNull();
    expect(h(2)[0]).toBe("In the live test");
    expect(await screen.findByText(plain(companyLede("Palo Alto Networks", PANW.events)))).toBeInTheDocument();
  });

  it("says its release time has passed with nothing locked, by the API's own flag when live", async () => {
    const flagged = { ...PANW, upcoming: PANW.upcoming.map((u) => ({ ...u, expected_release_passed: true })) };
    stubFetch(api(flagged));
    renderApp("/company/PANW");
    expect(await screen.findByText("Was due Wed, Nov 18, after close. No prediction was locked first, so it is not in the test.")).toBeInTheDocument();
  });

  it("shows a locked report that is out but not scored, in words, with its seal line and no outcome", async () => {
    const row = { ...CSCO.live[0]!, ticker: "PANW", company: PANW.company, report_date: "2026-11-18", session: "after_close" as const, reaction_day_expected: "2026-11-19", reaction_day_filed: null, filing_accepted_utc: null, reaction_day: "2026-11-19", realized: null, status: "pending" as const, realized_basis: "calendar" as const, confirmed: false, basis_note: null, locked_at_utc: "2026-11-17T21:30:00Z", price_path: null };
    const locked = { ...PANW, live: [row], upcoming: PANW.upcoming.map((u) => ({ ...u, registered: true, expected_release_passed: true })) };
    stubFetch(api(locked));
    renderApp("/company/PANW");
    const live = (await screen.findByRole("heading", { level: 2, name: "In the live test" })).closest("section")!;
    expect(live).toHaveTextContent("A prediction is locked for Palo Alto Networks’ report. It was due and is not scored yet: the move is measured on Thu, Nov 19.");
    expect(within(live).queryByRole("heading", { level: 3 })).not.toBeInTheDocument();
    expect(live).toHaveTextContent("Locked Nov 17, 21:30 UTC, before its report on Wed, Nov 18, after close.");
    expect(live).not.toHaveTextContent("Not locked yet");
    expect(live).not.toHaveTextContent("Scoring is provisional");
  });
});

describe("/company/AAPL: a company with no report in the window", () => {
  it("has no live-test section, and everything else", async () => {
    stubFetch(api(AAPL));
    renderApp("/company/AAPL");
    await screen.findByRole("heading", { level: 2, name: "Past reports" });
    expect(h(2)).toEqual(["Apple’s last eight reports on file moved it by 2.2% at the median, from 0.4% to 7.4%.", expect.stringMatching(/^Options /), "Past reports"]);
    expect(screen.queryByText("In the live test")).not.toBeInTheDocument();
    expect(screen.getByText(plain(companyLede("Apple", AAPL.events)))).toBeInTheDocument();
    expect(plain(document.querySelector("h1")?.textContent ?? null)).toBe("Apple Inc. AAPL");
    // The first company in ticker order has no one before it.
    const nav = screen.getByRole("navigation", { name: "Other companies" });
    expect(within(nav).queryByText("Previous:")).not.toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: /^ABNB(,|$)/ })).toBeInTheDocument();
  });

  it("leaves out the implied history for a company with no surface row", async () => {
    stubFetch(api({ ...AAPL, implied_history: null }));
    renderApp("/company/AAPL");
    await screen.findByRole("heading", { level: 2, name: "Past reports" });
    expect(h(2)).toHaveLength(2);
    expect(h(2).some((t) => t.startsWith("Options "))).toBe(false);
  });
});

describe("/company/ARM: a foreign filer with no official filing and no past reports", () => {
  it("says once that it has no past reports, shows the strip with the plain-word note, and has neither the gap paths nor the table", async () => {
    stubFetch(api(ARM));
    renderApp("/company/ARM");
    expect(await screen.findByText("Arm Holdings has no past reports in the event data: it files as a foreign company, without the US earnings filing the history is built from.")).toBeInTheDocument();
    expect(plain(document.querySelector("h1")?.textContent ?? null)).toBe("Arm Holdings PLC ARM");
    const live = screen.getByRole("heading", { level: 2, name: "In the live test" }).closest("section")!;
    expect(live).toHaveTextContent("Arm Holdings fell 13.1% on Thu, Nov 5. Its own history (B0) said 6.4% and options 9.9%; options were closest. The model made no prediction.");
    expect(live).toHaveTextContent("Locked Nov 4, 18:04 UTC, before its report on Wed, Nov 4, after close.");
    // Every day in the block has its weekday, and the unconfirmed day is explained once, outside the bar.
    expect(live).toHaveTextContent("No official filing was found, so the day is the earnings calendar’s.");
    expect(screen.queryByRole("heading", { level: 2, name: "Past reports" })).not.toBeInTheDocument();
    expect(h(2)).toEqual(["In the live test", expect.stringMatching(/^Options /)]);
    expect(screen.queryByText(/no earlier reports with prices/)).not.toBeInTheDocument();
  });
});

describe("addresses", () => {
  it("canonicalises a lower-case ticker to upper case, keeping the rest of the address", async () => {
    stubFetch(api(CSCO));
    const { router } = renderApp("/company/csco?x=1#top");
    await title("Cisco Systems, Inc. CSCO");
    expect(router.state.location.pathname).toBe("/company/CSCO");
    expect(router.state.location.search).toBe("?x=1");
    expect(router.state.location.hash).toBe("#top");
  });

  it("shows the not-found page, with a link to the live test, for a ticker that is not a company, and never asks for its file", async () => {
    const { calls } = stubFetch(api(CSCO));
    renderApp("/company/NOPE");
    const heading = await screen.findByRole("heading", { level: 1, name: "No company with the ticker NOPE." });
    // The ticker is in mono, upper-cased as the address was typed; the page says what a company page is, and the way back is the live test.
    expect(within(heading).getByText("NOPE")).toHaveClass("font-mono");
    expect(screen.getByText(/A company page shows one Nasdaq.100 company’s earnings-day moves and its place in the live test\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "live test" })).toHaveAttribute("href", "/live");
    expect(document.title).toBe("Page not found – Earnings");
    expect(calls.some((c) => c.url.includes("companies/NOPE"))).toBe(false);
    // It stands in the same one-screen block the loading state uses, so the footer does not move when the list answers.
    expect(document.querySelector(".min-h-dvh")).not.toBeNull();
  });

  it("is also the not-found page when the list cannot be loaded and the company's own lookup ends in a 404, API and copy both asked", async () => {
    const { calls } = stubFetch({ "/api/v1/meta": meta, "/api/v1/companies/NOPE": { status: 404 }, "/data/v1/companies/NOPE.json": { status: 404 } });
    renderApp("/company/NOPE");
    expect(await screen.findByRole("heading", { level: 1, name: "No company with the ticker NOPE." })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "live test" })).toHaveAttribute("href", "/live");
    expect(calls.some((c) => c.url === "/data/v1/companies/NOPE.json")).toBe(true);
    expect(document.querySelector(".min-h-dvh")).not.toBeNull();
    expect(screen.queryByText(/Could not load/)).not.toBeInTheDocument();
  });

  it("is a failed load, not a missing page, when the list cannot be loaded and the lookup fails some other way (a 500, or no network)", async () => {
    stubFetch({ "/api/v1/meta": meta, "/api/v1/companies/CSCO": { status: 500 }, "/data/v1/companies/CSCO.json": { status: 500 } });
    const server = renderApp("/company/CSCO");
    expect(await screen.findByText("Could not load this company’s earnings days.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /No company with the ticker/ })).not.toBeInTheDocument();
    server.unmount();
    // The API answers 404 but the copy cannot be reached at all: not a terminal 404, so still a failed load.
    stubFetch({ "/api/v1/meta": meta, "/api/v1/companies/CSCO": { status: 404 } });
    renderApp("/company/CSCO");
    expect(await screen.findByText("Could not load this company’s earnings days.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /No company with the ticker/ })).not.toBeInTheDocument();
  });

  it("shows the not-found page, without asking for anything, for something that cannot be a ticker", async () => {
    const { calls } = stubFetch(api(CSCO));
    renderApp("/company/123456");
    expect(await screen.findByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
    expect(calls.filter((c) => c.url.includes("companies/"))).toHaveLength(0);
  });
});

describe("/company in its other states", () => {
  it("shows the name from the list, a skeleton lede and a skeleton figure while the company loads, then the page", async () => {
    stubFetch({ ...api(CSCO), "/api/v1/companies/CSCO": () => new Promise<Response>(() => undefined) });
    renderApp("/company/CSCO");
    // The name is known from the list before the company's own payload arrives.
    await waitFor(() => {
      expect(plain(screen.getByRole("heading", { level: 1 }).textContent)).toBe("Cisco Systems, Inc. CSCO");
    });
    expect(screen.getByText("Loading the company")).toBeInTheDocument();
    expect(screen.getByText(/Loading the price paths/)).toBeInTheDocument();
    // Only the first figure is drawn until the data is in: nothing moves when it arrives.
    expect(screen.queryByRole("heading", { level: 2, name: "Past reports" })).not.toBeInTheDocument();
  });

  it("shows the ticker alone as the title while even the list is loading", async () => {
    stubFetch({ "/api/v1/companies": () => new Promise<Response>(() => undefined), "/api/v1/meta": meta });
    renderApp("/company/CSCO");
    expect(await screen.findByRole("heading", { level: 1, name: "CSCO" })).toHaveClass("font-serif");
    expect(screen.getByText("Loading the company")).toBeInTheDocument();
  });

  it("says it could not load the company, once, with a way to try again, when nothing answers; no lede is made up", async () => {
    stubFetch({});
    renderApp("/company/CSCO");
    expect(await screen.findByText("Could not load this company’s earnings days.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "CSCO" })).toBeInTheDocument();
    expect(screen.queryByText(/last eight reports on file/)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2, name: "Past reports" })).not.toBeInTheDocument();
  });

  it("names the company in the error when the list is there and only the company's payload failed", async () => {
    stubFetch({ "/api/v1/companies": companyList, "/api/v1/meta": meta });
    renderApp("/company/CSCO");
    expect(await screen.findByText("Could not load Cisco Systems’ earnings days.")).toBeInTheDocument();
    await title("Cisco Systems, Inc. CSCO");
  });

  it("still shows the company when the list cannot be loaded, without the neighbours", async () => {
    stubFetch({ "/api/v1/companies/CSCO": CSCO, "/api/v1/meta": meta });
    renderApp("/company/CSCO");
    const nav = await screen.findByRole("navigation", { name: "Other companies" });
    expect(plain(screen.getByRole("heading", { level: 1 }).textContent)).toBe("Cisco Systems, Inc. CSCO");
    expect(within(nav).getAllByRole("link")).toHaveLength(1);
    expect(within(nav).getByRole("link", { name: "Back to the live test" })).toBeInTheDocument();
  });

  it("draws the live block with plainer words when the live window cannot be loaded", async () => {
    stubFetch({ "/api/v1/companies": companyList, "/api/v1/companies/CSCO": CSCO });
    renderApp("/company/CSCO");
    const live = (await screen.findByRole("heading", { level: 2, name: "In the live test" })).closest("section")!;
    await waitFor(() => {
      expect(live).toHaveTextContent("It was due Wed, Nov 11; the results came later than scheduled, after the close on Thu, Nov 12.");
    });
    expect(live.querySelector("[data-legend]")).not.toBeNull();
  });

  it("reads the offline copy when the API does not answer, and says the lede is as of the day of the copy", async () => {
    stubFetch({ "/data/v1/companies.json": companyList, "/data/v1/companies/CSCO.json": CSCO, "/data/v1/meta.json": meta });
    renderApp("/company/CSCO");
    expect(await screen.findByText(plain(`As of Wed, Nov 18: ${companyLede("Cisco Systems", CSCO.events)}`))).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("contentinfo")).toHaveTextContent(/Offline copy: data to Fri, Nov 13, saved/);
    });
  });

  it("judges an old copy by the clock: a report that was to come when it was made is now past", async () => {
    clockAt("2026-11-25T15:00:00Z");
    stubFetch({ "/data/v1/companies.json": companyList, "/data/v1/companies/PANW.json": PANW, "/data/v1/meta.json": meta });
    renderApp("/company/PANW");
    expect(await screen.findByText(/^Was due Wed, Nov 18, after close\. No prediction was locked first, so it is not in the test\.$/)).toBeInTheDocument();
    expect(screen.queryByText(/Not locked yet/)).not.toBeInTheDocument();
  });
});

describe("a day outside the current year carries its year (DESIGN.md section 9)", () => {
  const DAY = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})(?!\d)(?!, \d{4})/g;
  const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  /** The days written without a year in `text`, as [weekday, month, date]. */
  const yearless = (text: string) => [...plain(text).matchAll(DAY)].map((m) => [m[1]!, m[2]!, Number(m[3])] as const);
  /** The text of an element, one text node at a time (a chart's labels sit side by side: "Thu, Aug 13" next to the tick "120" must not read as one number). */
  const texts = (root: Element): string => {
    const nodes: string[] = [];
    for (const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); walker.nextNode(); ) nodes.push(walker.currentNode.textContent ?? "");
    return nodes.join("\n");
  };
  /** Whether Thu, Aug 13 can be a day of `year`: the weekday has to be the one that date has that year. */
  const fits = ([weekday, month, date]: readonly [string, string, number], year: number) => WEEKDAYS[new Date(Date.UTC(year, MONTHS.indexOf(month), date)).getUTCDay()] === weekday;

  it("is never left off a day of another year on the page: the live block, the gap paths and the implied history, their readouts and their tables", async () => {
    const user = userEvent.setup();
    for (const company of [CSCO, AAPL, PANW, ARM]) {
      stubFetch(api(company));
      const { unmount } = renderApp(`/company/${company.ticker}`);
      await screen.findAllByRole("heading", { level: 2 });
      // The charts with their readouts, then the same figures as tables.
      for (const view of ["charts", "tables"]) {
        if (view === "tables") for (const button of screen.queryAllByRole("button", { name: "View as table" })) await user.click(button);
        const main = document.querySelector("main")!.cloneNode(true) as HTMLElement;
        // The past-reports table is grouped by year instead; it is checked below.
        for (const section of main.querySelectorAll("section")) if (section.querySelector("h2")?.textContent === "Past reports") section.remove();
        const days = yearless(texts(main));
        // The page has days to check: a company with no report in the window still has the gap paths' and the implied history's.
        expect(days.length, `${company.ticker} ${view}: days found`).toBeGreaterThan(0);
        expect(
          days.filter((d) => !fits(d, 2026)),
          `${company.ticker} ${view}: a day of another year without its year`,
        ).toEqual([]);
      }
      unmount();
    }
  });

  it("has the gap-path panels, their readouts and their tables say 2025 and 2024 for the reports of those years", async () => {
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    const figure = (await screen.findByRole("heading", { level: 2, name: /last eight reports on file moved it/ })).closest("figure")!;
    const text = plain(figure.textContent);
    // The newest panel is this year and says no year; the ones of 2025 and 2024 carry theirs.
    expect(text).toContain("Thu, Aug 13");
    expect(text).not.toContain("Thu, Aug 13, 2026");
    expect(text).toContain("Thu, Aug 14, 2025");
    expect(text).toContain("Thu, Nov 14, 2024");
  });

  it("groups the past-reports table by year, and each day under a year is a day of that year", async () => {
    const user = userEvent.setup();
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    const past = await section("Past reports");
    await user.click(within(past).getByRole("button", { name: "All 88 reports" }));
    let year = 0;
    let rows = 0;
    for (const tr of past.querySelectorAll("tbody tr")) {
      if (tr.hasAttribute("data-group")) {
        year = Number(tr.textContent);
        continue;
      }
      rows += 1;
      const days = yearless(tr.querySelector("th > span > span")?.textContent ?? "");
      expect(days).toHaveLength(1);
      expect(fits(days[0]!, year), `${tr.textContent} under ${year}`).toBe(true);
    }
    expect(rows).toBe(88);
  });
});

describe("/company: missing values and long text", () => {
  it("never prints the pipeline's raw reason for a missing value, in the readout, the table or anywhere on the page, and keeps its long text from widening the figure", async () => {
    const LONG = "014000Z quotes: only an off-the-money strike had usable quotes (67.5); 003223Z quotes: only an off-the-money strike had usable quotes (67.5); 233000Z: cboe_timestamp_before_session_open,stale_chain_older_than_30min,underlying_last_trade_predates_trading";
    const history = CSCO.implied_history!;
    const gappy = {
      ...CSCO,
      implied_history: { ...history, h_norm: history.h_norm.map((v, i) => (i === 3 ? null : v)), h_raw: history.h_raw.map((v, i) => (i === 3 ? null : v)), null_reason: history.null_reason.map((r, i) => (i === 3 ? LONG : r)) },
    };
    stubFetch(api(gappy));
    const user = userEvent.setup();
    renderApp("/company/CSCO");
    const figure = (await screen.findByRole("heading", { level: 2, name: /^Options priced/ })).closest("figure")!;
    // The readout sizer holds every session's readout, the long one too: it is laid out in a cell that may shrink.
    for (const sizer of figure.querySelectorAll("[data-readout-sizer]")) expect(sizer).toHaveClass("min-w-0");
    expect(figure.querySelector("[data-readout]")).toHaveClass("grid-cols-[minmax(0,1fr)]");
    expect(figure).toHaveTextContent("The option quotes that day were stale or came before the market opened.");
    await user.click(within(figure).getByRole("button", { name: "View as table" }));
    expect(figure).toHaveTextContent("The option quotes that day were stale or came before the market opened.");
    expect(document.body.textContent).not.toMatch(/014000Z|cboe_timestamp|stale_chain|off-the-money/);
  });

  it("says 'reports on file' where the table stops at the last rebuild, and that a later live-test report joins it when the history is rebuilt", async () => {
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    const past = await section("Past reports");
    expect(past).toHaveTextContent(/^Past reports88 reports on file, Wed, Nov 10, 2004 to Thu, Aug 13, 2026; after the close unless marked\./);
    expect(past).toHaveTextContent("Its Fri, Nov 13 report is in the live test above and joins this table when the history is next rebuilt.");
    expect(screen.getByRole("heading", { level: 2, name: /last eight reports on file moved it/ })).toBeInTheDocument();
  });

  it("says nothing about a report joining the table when the newest report in it is the newest there is (AAPL)", async () => {
    stubFetch(api(AAPL));
    renderApp("/company/AAPL");
    const past = await section("Past reports");
    expect(past.textContent).not.toMatch(/joins this table/);
  });

  it("does not call a report 'reported' from the calendar alone: with no filing it was due", async () => {
    const row = { ...CSCO.live[0]!, report_date: "2026-11-12", session: "after_close" as const, reaction_day: "2026-11-13", reaction_day_filed: null, filing_accepted_utc: null, realized: null, status: "bar missing" as const, realized_basis: "calendar" as const, confirmed: false, price_path: null };
    const older = { ...row, report_date: "2026-11-05", reaction_day: "2026-11-06" };
    stubFetch(api({ ...CSCO, live: [row, older] }));
    renderApp("/company/CSCO");
    const live = (await screen.findByRole("heading", { level: 2, name: "In the live test" })).closest("section")!;
    expect(live).toHaveTextContent("A prediction is locked for Cisco Systems’ report. It was due and is not scored yet: Fri, Nov 13 has closed but its price is not in the data yet.");
    expect(live).toHaveTextContent("Was due Thu, Nov 5, after close. Not scored yet: Fri, Nov 6 has closed but its price is not in the data yet.");
    expect(live.textContent).not.toMatch(/Reported|It is out/);
  });

  it("renders a live row that came without its predictions, with no crash and no prediction in it", async () => {
    const bare: Record<string, unknown> = { ...CSCO.live[0]! };
    delete bare["predictions"];
    stubFetch(api({ ...CSCO, live: [bare as never] }));
    renderApp("/company/CSCO");
    const live = (await screen.findByRole("heading", { level: 2, name: "In the live test" })).closest("section")!;
    expect(live).toHaveTextContent("Cisco Systems fell 6.2% on Fri, Nov 13. Options said 8.9%. Its own history made no prediction. The model made no prediction.");
    expect(live).toHaveTextContent("Locked Nov 10, 05:06 UTC, before its report on Wed, Nov 11, after close.");
  });

  it("says a locked report with no matching upcoming row is not scored once the clock says it is out", async () => {
    const row = { ...CSCO.live[0]!, report_date: "2026-11-17", session: "after_close" as const, reaction_day: "2026-11-18", reaction_day_filed: "2026-11-18", realized: null, status: "pending" as const, confirmed: true, price_path: null };
    clockAt("2026-11-18T21:30:00Z");
    stubFetch({ "/data/v1/companies.json": companyList, "/data/v1/companies/CSCO.json": { ...CSCO, live: [row], upcoming: [] }, "/data/v1/meta.json": meta });
    renderApp("/company/CSCO");
    const live = (await screen.findByRole("heading", { level: 2, name: "In the live test" })).closest("section")!;
    expect(live).toHaveTextContent("A prediction is locked for Cisco Systems’ report. It is out but not scored yet: the move is measured on Wed, Nov 18.");
  });

  it("does not link the strip's own ticker to the page you are on, in the readout or in the table view", async () => {
    const user = userEvent.setup();
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    const live = (await screen.findByRole("heading", { level: 2, name: "In the live test" })).closest("section")!;
    expect(within(live).queryAllByRole("link", { name: /CSCO/ })).toHaveLength(0);
    await user.click(within(live).getByRole("button", { name: "View as table" }));
    expect(within(live).getByRole("table")).toHaveTextContent("CSCO");
    expect(within(live).queryAllByRole("link", { name: /CSCO/ })).toHaveLength(0);
  });

  it("names the company in the accessible name of a ticker link, and leaves its visible text as the ticker", async () => {
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    const nav = await screen.findByRole("navigation", { name: "Other companies" });
    const link = within(nav).getByRole("link", { name: "CRWV, CoreWeave, Inc." });
    expect(link).toHaveTextContent(/^CRWV$/);
    expect(link).toHaveAttribute("href", "/company/CRWV");
  });

  it("announces the table's change politely when all the reports are shown", async () => {
    const user = userEvent.setup();
    stubFetch(api(CSCO));
    renderApp("/company/CSCO");
    const past = await section("Past reports");
    const status = within(past).getByText("Showing the latest 12 reports.");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveClass("sr-only");
    await user.click(within(past).getByRole("button", { name: "All 88 reports" }));
    expect(within(past).getByText("Showing all 88 reports.")).toHaveAttribute("role", "status");
  });
});

describe("/company: where to go next", () => {
  it("has one shape whether or not there is a neighbour: Back on its own line, then two columns, each with the word, the ticker link and the name under it", async () => {
    stubFetch(api(AAPL));
    renderApp("/company/AAPL");
    const nav = await screen.findByRole("navigation", { name: "Other companies" });
    const items = nav.querySelectorAll("ul > li");
    // AAPL is the first company: the previous column is there and empty, so Next stays on the right.
    expect(items).toHaveLength(2);
    expect(items[0]).toBeEmptyDOMElement();
    expect(items[1]).toHaveTextContent("Next");
    expect(within(items[1] as HTMLElement).getByRole("link", { name: /^ABNB/ })).toBeInTheDocument();
    expect(items[1]!.querySelectorAll("p")).toHaveLength(2);
    expect(items[1]!.querySelectorAll("p")[1]).toHaveTextContent("Airbnb, Inc.");
    expect(nav.querySelector("ul")).toHaveClass("grid-cols-2");
    expect(nav.querySelector("p > a")).toHaveAttribute("href", "/live");
  });
});
