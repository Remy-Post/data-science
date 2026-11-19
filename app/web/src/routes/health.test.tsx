import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import healthJson from "./__fixtures__/health.json";
import { isPayload } from "../api";
import { FIXTURES } from "../charts/fixtures";
import { renderApp, stubFetch, stubViewport } from "./testing";

if (!isPayload("health", healthJson)) throw new Error("the health fixture does not match the API's health payload");
const health = healthJson;

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A section of the page by its heading, once the page has loaded (its skeleton shares the heading). */
async function section(title: string) {
  // The page is its own chunk, so its title is not there at once; then wait for the data.
  await screen.findByRole("heading", { level: 1, name: "Data" });
  await waitFor(() => {
    expect(screen.queryByText("Loading the state of the pipeline")).not.toBeInTheDocument();
  });
  return screen.getByRole("heading", { level: 2, name: title }).closest("section")!;
}
const rowsOf = (table: HTMLElement) => within(table).getAllByRole("row").slice(1);

const INTRO = "Where the numbers come from and how fresh they are.";
/** The lede, once it has loaded (its skeleton shares the words, hidden). */
const lede = () => screen.getByRole("heading", { level: 1, name: "Data" }).closest("header")!.querySelector("p")!;

describe("/health on the real payload", () => {
  it("opens with what the page is and a verdict that agrees with the tables, lists the seven sections in order, then links to the runs page", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    expect(await screen.findByRole("heading", { level: 1, name: "Data" })).toBeInTheDocument();
    await section("Scheduled jobs");
    expect(lede()).toHaveTextContent(`${INTRO} Both scheduled jobs ran each time they were due; the processed tables need a rebuild.`);
    const titles = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(titles).toEqual(["Scheduled jobs", "Option snapshots", "Prices", "Earnings histories and calendar", "Processed data", "Sources", "Events on file"]);
    expect(screen.getByRole("link", { name: "runs page" })).toHaveAttribute("href", "/runs");
    // Tables only: no chart anywhere on the page.
    expect(document.querySelector("svg[role=group], svg[role=img]")).toBeNull();
  });

  it("puts one sentence above every table", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    await section("Scheduled jobs");
    for (const title of ["Scheduled jobs", "Option snapshots", "Prices", "Earnings histories and calendar", "Processed data", "Sources", "Events on file"]) {
      const region = screen.getByRole("heading", { level: 2, name: title }).closest("section")!;
      const lead = region.querySelector("h2 + p");
      expect(lead, title).not.toBeNull();
      expect(lead?.textContent.trim().length, title).toBeGreaterThan(20);
    }
  });

  it("shows each scheduled job with what it does, when it should run, when it was due, when it ran and a state word", async () => {
    stubFetch({ "/api/v1/health": health });
    stubViewport(1440);
    renderApp("/health");
    const jobs = await section("Scheduled jobs");
    const table = within(jobs).getByRole("table", { name: /Scheduled jobs/ });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Job", "Should run", "Due", "Ran", "State"]);
    const [options, daily, sec] = rowsOf(table);
    expect(options).toHaveTextContent("Option snapshots");
    expect(options).toHaveTextContent("Weekdays at 19:37 and 21:23 UTC");
    // Due: the latest start already past its allowance; Ran: when the newest run ended.
    expect(options).toHaveTextContent("Nov 17, 21:23 UTC");
    expect(options).toHaveTextContent("Nov 18, 03:00 UTC");
    expect(options).toHaveTextContent("On time");
    expect(daily).toHaveTextContent("Nov 17, 23:45 UTC");
    expect(daily).toHaveTextContent("Nov 18, 04:59 UTC");
    expect(sec).toHaveTextContent("SEC collection");
    expect(sec).toHaveTextContent("No run in the last 10 days");
    expect(sec).toHaveTextContent("By hand");
  });

  it("says in the jobs sentence which jobs run on a schedule and when it judged, and states the rule in two short sentences", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const jobs = await section("Scheduled jobs");
    expect(jobs.querySelector("h2 + p")).toHaveTextContent("2 of the 3 jobs run on a schedule; SEC collection is run by hand. Judged Nov 18, 13:51 UTC, when the data on this page was built.");
    const note = within(jobs).getByText(/Each scheduled start needs its own run/);
    expect(note).toHaveTextContent("9 hours have passed");
    expect(note).toHaveTextContent("The time shown for a run is when it ended, not when it started.");
    expect(note.textContent.split(". ")).toHaveLength(2);
  });

  it("sums up the snapshot runs in one sentence, shows the latest three as rows and the other nine behind a disclosure", async () => {
    stubFetch({ "/api/v1/health": health });
    stubViewport(1440);
    renderApp("/health");
    const s = await section("Option snapshots");
    expect(s.querySelector("h2 + p")).toHaveTextContent(/^110 of 112 tickers in each of the last 12 runs\./);
    const tables = within(s).getAllByRole("table", { hidden: true });
    expect(rowsOf(tables[0]!)).toHaveLength(3);
    expect(within(tables[0]!).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Started", "Collected", "Trigger"]);
    expect(rowsOf(tables[0]!)[0]).toHaveTextContent("Nov 14, 01:30 UTC");
    expect(rowsOf(tables[0]!)[0]).toHaveTextContent(`${health.snapshots[0]!.ok} of ${health.snapshots[0]!.total}`);
    const details = s.querySelector("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(within(s).getByText("Earlier runs (9)")).toBeInTheDocument();
    expect(rowsOf(within(details as HTMLElement).getByRole("table", { hidden: true }))).toHaveLength(9);
  });

  it("says in words when the data on the page was built before the job's last run: the two tables cannot disagree unexplained", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const s = await section("Option snapshots");
    expect(s.querySelector("h2 + p")).toHaveTextContent("The newest run listed started Nov 14, 01:30 UTC, before the job’s last run (Nov 18, 03:00 UTC): the data on this page was built before that run.");
  });

  it("says nothing about being behind when the snapshots are as new as the job's last run", async () => {
    const fresh = { ...health, snapshots: [{ ...health.snapshots[0]!, started_utc: "2026-11-18T02:55:00Z" }, ...health.snapshots.slice(1)] };
    stubFetch({ "/api/v1/health": fresh });
    renderApp("/health");
    const s = await section("Option snapshots");
    expect(s.querySelector("h2 + p")?.textContent).not.toMatch(/built before/);
  });

  it("explains, where the number is, why most price files end earlier, and marks the files that stopped updating", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const prices = await section("Prices");
    expect(prices.querySelector("h2 + p")).toHaveTextContent(
      "7 of 112 price files end on the last market day, Fri, Nov 13. 91 end more than five trading days earlier, by design: prices are kept current only for companies about to report. 2 have had no new price for weeks and are marked below.",
    );
    const table = within(prices).getByRole("table");
    const nov3 = rowsOf(table).find((r) => r.textContent.includes("Tue,\u00A0Nov\u00A03"))!;
    expect(nov3).toHaveTextContent("69");
    for (const o of health.prices.old.filter((o) => o.last === "2026-11-03")) expect(nov3).toHaveTextContent(o.ticker);
    expect(nov3).not.toHaveTextContent("No new price for weeks");
    // EA and WBD end months ago: labelled, not excused as waiting for a report.
    for (const [day, ticker] of [["Wed,\u00A0Oct\u00A07", "WBD"], ["Tue,\u00A0Aug\u00A04", "EA"]] as const) {
      const row = rowsOf(table).find((r) => r.textContent.includes(day))!;
      expect(row).toHaveTextContent("No new price for weeks:");
      expect(row).toHaveTextContent(ticker);
    }
    const nov6 = rowsOf(table).find((r) => r.textContent.includes("Fri,\u00A0Nov\u00A06"))!;
    expect(nov6).not.toHaveTextContent(/AAPL/);
    expect(rowsOf(table)[0]).toHaveTextContent("Newest market day");
  });

  it("shows the Alpha Vantage coverage with the missing ticker and the newest calendar as a day", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const s = await section("Earnings histories and calendar");
    expect(s.querySelector("h2 + p")).toHaveTextContent("109 of 110 earnings histories are in. 1 is missing.");
    const table = within(s).getByRole("table");
    expect(within(table).getByText("GOOG")).toBeInTheDocument();
    expect(within(table).getByText("Wed, Nov 4")).toBeInTheDocument();
    expect(within(table).getByText("calendar_2026-11-04.csv")).toBeInTheDocument();
  });

  it("links the tickers of its lists to their company pages when the company list has them, and leaves the others as plain text", async () => {
    // GOOG (missing history) and the waiting tickers are companies; "ZZZ" is not.
    const withStranger = { ...health, alpha_vantage: { ...health.alpha_vantage, missing: ["GOOG", "ZZZ"] } };
    stubFetch({ "/api/v1/health": withStranger, "/api/v1/companies": FIXTURES.companyList });
    renderApp("/health");
    const s = await section("Earnings histories and calendar");
    const table = within(s).getByRole("table");
    await waitFor(() => {
      expect(within(table).getByRole("link", { name: /^GOOG(,|$)/ })).toHaveAttribute("href", "/company/GOOG");
    });
    expect(within(table).queryByRole("link", { name: /^ZZZ(,|$)/ })).not.toBeInTheDocument();
    expect(within(table).getByText("ZZZ")).toBeInTheDocument();
    const waiting = within(await section("Processed data")).getByRole("table");
    expect(within(waiting).getByRole("link", { name: /^AAPL(,|$)/ })).toHaveAttribute("href", "/company/AAPL");
  });

  it("leaves the tickers as plain text when the company list cannot be loaded", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const s = await section("Earnings histories and calendar");
    expect(within(within(s).getByRole("table")).queryAllByRole("link")).toHaveLength(0);
    expect(within(s).getByText("GOOG")).toBeInTheDocument();
  });

  it("says plainly that the validation tables predate the waiting histories, and counts the tickers", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const s = await section("Processed data");
    expect(s.querySelector("h2 + p")).toHaveTextContent(/so the validation tables predate them\.$/);
    const table = within(s).getByRole("table");
    expect(within(table).getByText("Yes")).toBeInTheDocument();
    expect(within(table).getByText(String(health.processed.stale_tickers.length))).toBeInTheDocument();
  });

  it("lists every source with the plain-language source first and its identifier second, then rows and when it was retrieved", async () => {
    stubFetch({ "/api/v1/health": health });
    stubViewport(1440);
    renderApp("/health");
    const table = within(await section("Sources")).getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Source", "Rows on file", "Files", "Last retrieved"]);
    expect(rowsOf(table)).toHaveLength(health.provenance.length);
    const first = within(rowsOf(table)[0]!).getByRole("rowheader");
    expect(first.firstElementChild?.firstElementChild).toHaveTextContent("Tiingo EOD API");
    expect(first.querySelector(".sub-line")).toHaveTextContent("prices_tiingo");
    // The dataset's total over its files, not the last file written: 534,602 rows in 112 files; every row has all three cells (one file is "1").
    const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((c) => c.textContent);
    expect(cells(rowsOf(table)[0]!).slice(0, 2)).toEqual(["534,602", "112"]);
    expect(rowsOf(table)[0]).not.toHaveTextContent("6,006");
    expect(cells(rowsOf(table)[1]!).slice(0, 2)).toEqual(["9,316", "1"]);
    expect(rowsOf(table)[0]).toHaveTextContent("Nov 14, 03:43 UTC");
  });

  it("gives the timing agreement its own sentence and lists filings, events and companies in the table", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const s = await section("Events on file");
    expect(s.querySelector("h2 + p")).toHaveTextContent("The SEC filing and Alpha Vantage name the same reaction day for 92.6% of the events they both cover.");
    const table = within(s).getByRole("table");
    for (const v of ["7,625", "7,064", "101"]) expect(within(table).getByText(v)).toBeInTheDocument();
    expect(table).not.toHaveTextContent("92.6%");
  });

  it("gives every value cell the same weight", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    await section("Scheduled jobs");
    for (const td of document.querySelectorAll("main td[data-kind=num]")) {
      expect(td.hasAttribute("data-strong")).toBe(false);
    }
  });

  it("drops the optional columns on a phone and moves their content under the first column", async () => {
    stubFetch({ "/api/v1/health": health });
    stubViewport(390);
    renderApp("/health");
    const jobs = within(await section("Scheduled jobs")).getByRole("table");
    expect(within(jobs).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Job", "State"]);
    expect(jobs).toHaveTextContent("Due Nov 17, 21:23 UTC");
    expect(jobs).toHaveTextContent("Ran Nov 18, 03:00 UTC");
    expect(jobs).toHaveTextContent("Weekdays at 19:37 and 21:23 UTC");
    const snapshots = within(screen.getByRole("heading", { level: 2, name: "Option snapshots" }).closest("section")!).getAllByRole("table", { hidden: true })[0]!;
    expect(within(snapshots).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Started", "Collected"]);
    const sources = within(screen.getByRole("heading", { level: 2, name: "Sources" }).closest("section")!).getByRole("table");
    expect(within(sources).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Source", "Rows on file", "Files"]);
    expect(sources).toHaveTextContent("Retrieved Nov 14, 03:43 UTC");
  });
});

/** The fixture's jobs with one job's commits replaced (newest first), as a job that has stopped running would be. */
const withCommits = (key: "options-snapshot" | "daily-data", times: string[]) => {
  const job = health.jobs[key];
  return { ...health.jobs, [key]: { ...job, sha: "old1234", committed: times[0] ?? null, recent: times.map((committed, i) => ({ sha: `o${i}`, committed, trigger: key === "options-snapshot" ? "schedule" : null })) } };
};

describe("/health when a job is late", () => {
  it("names the late job in the verdict and marks it late with the word, in the alert colour", async () => {
    stubFetch({ "/api/v1/health": { ...health, jobs: withCommits("daily-data", ["2026-11-14T03:49:45Z"]) } });
    stubViewport(1440);
    renderApp("/health");
    const jobs = await section("Scheduled jobs");
    expect(lede()).toHaveTextContent(`${INTRO} 1 of 2 scheduled jobs is late: daily data; the processed tables need a rebuild.`);
    const table = within(jobs).getByRole("table");
    expect(within(rowsOf(table)[1]!).getByText("Late")).toHaveClass("text-alert");
    expect(within(rowsOf(table)[0]!).getByText("On time")).not.toHaveClass("text-alert");
    // The starts that have no run are listed under the job.
    expect(rowsOf(table)[1]).toHaveTextContent(/Missed: .*Nov 17, 23:45 UTC/);
  });

  it("names both when both are late", async () => {
    const jobs = { ...withCommits("daily-data", ["2026-11-14T03:49:45Z"]), ...{ "options-snapshot": withCommits("options-snapshot", ["2026-11-14T01:32:35Z"])["options-snapshot"] } };
    stubFetch({ "/api/v1/health": { ...health, jobs } });
    renderApp("/health");
    await section("Scheduled jobs");
    expect(lede()).toHaveTextContent("2 of 2 scheduled jobs are late: option snapshots and daily data;");
  });

  it("sees a run that was skipped behind a later one: a missing run is shown, though the newest run is recent", async () => {
    // Drop Fri Nov 13's two night runs, as if both had been skipped; Saturday's and later runs are there.
    const recent = health.jobs["options-snapshot"].recent.filter((c) => !c.committed.startsWith("2026-11-13"));
    stubFetch({ "/api/v1/health": { ...health, jobs: { ...health.jobs, "options-snapshot": { ...health.jobs["options-snapshot"], recent } } } });
    stubViewport(1440);
    renderApp("/health");
    const jobs = await section("Scheduled jobs");
    expect(lede()).toHaveTextContent(`${INTRO} 1 of 2 scheduled jobs skipped a run: option snapshots;`);
    const row = rowsOf(within(jobs).getByRole("table"))[0]!;
    expect(within(row).getByText("Skipped a run")).toHaveClass("text-alert");
    expect(row).toHaveTextContent(/Missed: /);
  });

  it("says job history is not available when the API could not read it, never that the jobs are late", async () => {
    const unread = Object.fromEntries(Object.entries(health.jobs).map(([k, j]) => [k, { ...j, recent: [], sha: null, committed: null, subject: null, history_available: false }]));
    stubFetch({ "/api/v1/health": { ...health, jobs: unread } });
    stubViewport(1440);
    renderApp("/health");
    const jobs = await section("Scheduled jobs");
    expect(lede()).toHaveTextContent(`${INTRO} Job history is not available; the processed tables need a rebuild.`);
    expect(lede()).not.toHaveTextContent(/late/);
    expect(within(jobs).getAllByText("Not known")).toHaveLength(2);
    expect(within(jobs).getByText("By hand")).toBeInTheDocument();
    expect(within(jobs).queryByText("Late")).not.toBeInTheDocument();
  });

  it("says the same for a payload with no job entries at all (an older copy)", async () => {
    stubFetch({ "/api/v1/health": { ...health, jobs: {} } });
    renderApp("/health");
    await section("Scheduled jobs");
    expect(lede()).toHaveTextContent(`${INTRO} Job history is not available;`);
  });

  it("carries the copy's day on the lede of an offline copy, and judges it as it was built, not by the clock now", async () => {
    stubFetch({ "/data/v1/health.json": health, "/data/v1/meta.json": FIXTURES.meta });
    renderApp("/health");
    await section("Scheduled jobs");
    expect(lede()).toHaveTextContent(`As of Wed, Nov 18: ${INTRO} Both scheduled jobs ran each time they were due;`);
    await waitFor(() => {
      expect(screen.getByRole("contentinfo")).toHaveTextContent(/Offline copy: data to Fri, Nov 13, saved/);
    });
    expect(screen.getByText(/Judged Nov 18, 13:51/)).toBeInTheDocument();
  });

  it("has no 'as of' on live data", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    await section("Scheduled jobs");
    expect(lede().textContent).not.toMatch(/^As of/);
  });
});

describe("/health in its other states", () => {
  it("shows a skeleton of the first section while it loads, and no verdict yet", async () => {
    stubFetch({ "/api/v1/health": () => new Promise<Response>(() => undefined) });
    renderApp("/health");
    expect(await screen.findByText("Loading the state of the pipeline")).toBeInTheDocument();
    // Only the first section is drawn until the data is in, so the page does not move when it arrives.
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Scheduled jobs"]);
    expect(screen.getByText("Loading scheduled jobs")).toBeInTheDocument();
  });

  it("says it could not load, once, with a way to try again, when the API is down and there is no copy", async () => {
    stubFetch({});
    renderApp("/health");
    expect(await screen.findByText("Could not load the state of the pipeline.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(lede()).toHaveTextContent(INTRO);
    // What is read is the intro alone; the longer sentence beside it is the invisible room that keeps the page from moving.
    expect(lede().querySelector(":scope > span > span:not([aria-hidden])")?.textContent).toBe(INTRO);
    expect(lede().querySelector("[aria-hidden]")?.textContent).toMatch(/scheduled job/);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    // The link to the operator is there in every state.
    expect(screen.getByRole("link", { name: "runs page" })).toBeInTheDocument();
  });

  it("says a payload it cannot read could not be read", async () => {
    stubFetch({ "/api/v1/health": { hello: "world" }, "/data/v1/health.json": { hello: "world" } });
    renderApp("/health");
    expect(await screen.findByText("The data could not be read.")).toBeInTheDocument();
  });

  it("shows an empty state for each section the payload leaves out, never a zero or a crash", async () => {
    stubFetch({
      "/api/v1/health": { ...health, jobs: null, snapshots: [], prices: { files: 0, market_last: null, by_last_date: {}, old: [] }, alpha_vantage: null, processed: null, provenance: [], events: null },
    });
    renderApp("/health");
    expect(await screen.findByText("No job record is on file.")).toBeInTheDocument();
    expect(screen.getByText("No option snapshot runs are on record.")).toBeInTheDocument();
    expect(screen.getByText("No price files are on record.")).toBeInTheDocument();
    expect(screen.getByText("No earnings history coverage is on record.")).toBeInTheDocument();
    expect(screen.getByText("No record of the processed data is on file.")).toBeInTheDocument();
    expect(screen.getByText("No source record is on file.")).toBeInTheDocument();
    expect(screen.getByText("No event counts are on file.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    // The verdict says what it cannot say, and leaves out the processed clause it has no section for.
    expect(lede()).toHaveTextContent(`${INTRO} Job history is not available.`);
  });

  it("shows a dash, not a zero, for a count the payload did not measure, and no agreement sentence", async () => {
    stubFetch({ "/api/v1/health": { ...health, events: { filings: null, events: null, companies: null, timing_agree_rate: null, session_counts: null } } });
    renderApp("/health");
    const s = await section("Events on file");
    const table = within(s).getByRole("table");
    expect(within(table).getAllByText("–")).toHaveLength(3);
    expect(table).not.toHaveTextContent(/\b0\b/);
    expect(s.querySelector("h2 + p")).toBeNull();
  });

  it("says none ends more than five trading days earlier when every price file is within five trading days", async () => {
    stubFetch({ "/api/v1/health": { ...health, prices: { ...health.prices, old: [] } } });
    renderApp("/health");
    expect(await screen.findByText(/None ends more than five trading days earlier\./)).toBeInTheDocument();
  });

  it("says the processed table is missing when the API says it is, in the lede, the sentence and the table", async () => {
    stubFetch({ "/api/v1/health": { ...health, processed: { rebuild_needed: false, stale_tickers: [], table_present: false } } });
    renderApp("/health");
    const s = await section("Processed data");
    expect(lede()).toHaveTextContent("the processed table is missing.");
    expect(s.querySelector("h2 + p")).toHaveTextContent(/^The processed table is missing/);
    expect(within(s).getByText("Missing")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/No rebuild is needed|are current/);
  });

  it("says the processed tables are current only when a table is there and no rebuild is needed", async () => {
    stubFetch({ "/api/v1/health": { ...health, processed: { rebuild_needed: false, stale_tickers: [], table_present: true } } });
    renderApp("/health");
    await section("Processed data");
    expect(lede()).toHaveTextContent("the processed tables are current.");
  });

  it("never says the processed data is up to date when the payload cannot tell: with no rebuild flagged it says exactly that", async () => {
    stubFetch({ "/api/v1/health": { ...health, processed: { rebuild_needed: false, stale_tickers: [] } } });
    renderApp("/health");
    const s = await section("Processed data");
    expect(s.querySelector("h2 + p")).toHaveTextContent("No rebuild is flagged.");
    expect(document.body.textContent).not.toMatch(/up to date/i);
    expect(lede()).toHaveTextContent("no rebuild of the processed tables is flagged.");
  });
});
