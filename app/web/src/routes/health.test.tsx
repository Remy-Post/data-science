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
  await waitFor(() => {
    expect(screen.queryByText("Loading the state of the pipeline")).not.toBeInTheDocument();
  });
  return screen.getByRole("heading", { level: 2, name: title }).closest("section")!;
}
const rowsOf = (table: HTMLElement) => within(table).getAllByRole("row").slice(1);

describe("/health on the real payload", () => {
  it("states the verdict under the title and lists the seven sections in the order of docs/v1/PAGES.md, then links to the runs page", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    expect(await screen.findByRole("heading", { level: 1, name: "Data" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText("Loading the state of the pipeline")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Collection is on schedule.", { ignore: "[aria-hidden]" })).toBeInTheDocument();
    const titles = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(titles).toEqual(["Scheduled jobs", "Option snapshots", "Prices", "Earnings histories and calendar", "Processed data", "Sources", "Events on file"]);
    expect(screen.getByRole("link", { name: "runs page" })).toHaveAttribute("href", "/runs");
    // Tables only: no chart anywhere on the page.
    expect(document.querySelector("svg[role=group], svg[role=img]")).toBeNull();
  });

  it("shows each scheduled job with what it does, when it last ran, its schedule and a state word", async () => {
    stubFetch({ "/api/v1/health": health });
    stubViewport(1440);
    renderApp("/health");
    const jobs = await section("Scheduled jobs");
    const table = within(jobs).getByRole("table", { name: /Scheduled jobs/ });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Job", "Last ran", "Should run", "State"]);
    const [options, daily, sec] = rowsOf(table);
    expect(options).toHaveTextContent("Option snapshots");
    expect(options).toHaveTextContent("Nov 17, 04:02 UTC");
    expect(options).toHaveTextContent("Weekdays at 19:37 and 21:23 UTC");
    expect(options).toHaveTextContent("On time");
    expect(daily).toHaveTextContent("Nov 17, 05:31 UTC");
    expect(daily).toHaveTextContent("Weekdays at 23:45 UTC");
    expect(sec).toHaveTextContent("SEC collection");
    expect(sec).toHaveTextContent("No run in the last 10 days");
    expect(sec).toHaveTextContent("By hand");
  });

  it("states the lateness rule, with the allowance, under the table, and when it was judged", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const jobs = await section("Scheduled jobs");
    const note = within(jobs).getByText(/A scheduled job is late when it has not committed since its latest start/);
    expect(note).toHaveTextContent("more than 9 hours old");
    expect(note).toHaveTextContent("a job run only by hand is never late");
    expect(note).toHaveTextContent("Judged Nov 17, 17:07 UTC, when this was built.");
  });

  it("lists the last twelve snapshot runs: when, tickers collected of the total, trigger", async () => {
    stubFetch({ "/api/v1/health": health });
    stubViewport(1440);
    renderApp("/health");
    const table = within(await section("Option snapshots")).getByRole("table");
    expect(rowsOf(table)).toHaveLength(12);
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Started", "Collected", "Trigger"]);
    const first = health.snapshots[0]!;
    expect(rowsOf(table)[0]).toHaveTextContent(`Nov 14, 01:30 UTC`);
    expect(rowsOf(table)[0]).toHaveTextContent(`${first.ok} of ${first.total}`);
    expect(rowsOf(table)[0]).toHaveTextContent("scheduled");
  });

  it("says how many price files end on the last market day and lists the ones more than five sessions behind by their last day", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const prices = await section("Prices");
    expect(within(prices).getByText(/^7 of 112.price files end on the last market day, Fri, Nov 13\. 93 are more than five sessions behind\.$/)).toBeInTheDocument();
    const table = within(prices).getByRole("table");
    const nov3 = rowsOf(table).find((r) => r.textContent.includes("Tue, Nov 3"))!;
    expect(nov3).toHaveTextContent("69");
    for (const o of health.prices.old.filter((o) => o.last === "2026-11-03")) expect(nov3).toHaveTextContent(o.ticker);
    // A day inside five sessions lists no tickers.
    const nov6 = rowsOf(table).find((r) => r.textContent.includes("Fri, Nov 6"))!;
    expect(nov6).not.toHaveTextContent(/AAPL/);
    expect(rowsOf(table)[0]).toHaveTextContent("Newest market day");
  });

  it("shows the Alpha Vantage coverage with the missing ticker and the newest calendar as a day", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const s = await section("Earnings histories and calendar");
    expect(within(s).getByText("109 of 110 earnings histories are in. 1 is missing.")).toBeInTheDocument();
    const table = within(s).getByRole("table");
    expect(within(table).getByText("GOOG")).toBeInTheDocument();
    expect(within(table).getByText("Wed, Nov 4")).toBeInTheDocument();
    expect(within(table).getByText("calendar_2026-11-04.csv")).toBeInTheDocument();
  });

  it("says plainly that the validation tables predate the waiting histories, and counts the tickers", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const s = await section("Processed data");
    expect(within(s).getByText(/so the validation tables predate them\.$/)).toBeInTheDocument();
    const table = within(s).getByRole("table");
    expect(within(table).getByText("Yes")).toBeInTheDocument();
    expect(within(table).getByText(String(health.processed.stale_tickers.length))).toBeInTheDocument();
  });

  it("lists every source: dataset, source, rows, last retrieved", async () => {
    stubFetch({ "/api/v1/health": health });
    stubViewport(1440);
    renderApp("/health");
    const table = within(await section("Sources")).getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Dataset", "Source", "Rows", "Last retrieved"]);
    expect(rowsOf(table)).toHaveLength(health.provenance.length);
    expect(rowsOf(table)[0]).toHaveTextContent("prices_tiingo");
    expect(rowsOf(table)[0]).toHaveTextContent("Tiingo EOD API");
    expect(rowsOf(table)[0]).toHaveTextContent("6,006");
    expect(rowsOf(table)[0]).toHaveTextContent("Nov 14, 03:43 UTC");
  });

  it("shows filings, events, companies and the agreement between the SEC and Alpha Vantage", async () => {
    stubFetch({ "/api/v1/health": health });
    renderApp("/health");
    const table = within(await section("Events on file")).getByRole("table");
    expect(within(table).getByText("7,625")).toBeInTheDocument();
    expect(within(table).getByText("7,064")).toBeInTheDocument();
    expect(within(table).getByText("101")).toBeInTheDocument();
    expect(within(table).getByText("92.6%")).toBeInTheDocument();
  });

  it("drops the optional columns on a phone and moves their content under the first column", async () => {
    stubFetch({ "/api/v1/health": health });
    stubViewport(390);
    renderApp("/health");
    const jobs = within(await section("Scheduled jobs")).getByRole("table");
    expect(within(jobs).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Job", "State"]);
    expect(jobs).toHaveTextContent("Last ran Nov 17, 04:02 UTC");
    expect(jobs).toHaveTextContent("Weekdays at 19:37 and 21:23 UTC");
    const snapshots = within(screen.getByRole("heading", { level: 2, name: "Option snapshots" }).closest("section")!).getByRole("table");
    expect(within(snapshots).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Started", "Collected"]);
    const sources = within(screen.getByRole("heading", { level: 2, name: "Sources" }).closest("section")!).getByRole("table");
    expect(within(sources).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Dataset", "Rows"]);
    expect(sources).toHaveTextContent("Retrieved Nov 14, 03:43 UTC");
  });
});

describe("/health when a job is late", () => {
  it("names the late job in the verdict and marks it late with the word, in the alert colour", async () => {
    stubFetch({ "/api/v1/health": { ...health, jobs: { ...health.jobs, "daily-data": { ...health.jobs["daily-data"], committed: "2026-11-14T03:49:45Z" } } } });
    stubViewport(1440);
    renderApp("/health");
    expect(await screen.findByText("1 of 2 scheduled jobs is late: daily data.", { ignore: "[aria-hidden]" })).toBeInTheDocument();
    const jobs = within(screen.getByRole("heading", { level: 2, name: "Scheduled jobs" }).closest("section")!).getByRole("table");
    const late = within(rowsOf(jobs)[1]!).getByText("Late");
    expect(late).toHaveClass("text-alert");
    expect(within(rowsOf(jobs)[0]!).getByText("On time")).not.toHaveClass("text-alert");
  });

  it("names both when both are late", async () => {
    stubFetch({ "/api/v1/health": { ...health, jobs: {} } });
    renderApp("/health");
    expect(await screen.findByText("2 of 2 scheduled jobs are late: option snapshots and daily data.")).toBeInTheDocument();
  });

  it("judges an offline copy at the moment it was built, not by the clock now", async () => {
    // Built Nov 17 17:07 UTC; today in the test run is later, but the copy still reads as on schedule.
    stubFetch({ "/data/v1/health.json": health, "/data/v1/meta.json": FIXTURES.meta });
    renderApp("/health");
    expect(await screen.findByText("Collection is on schedule.")).toBeInTheDocument();
    expect(await screen.findByText(/Offline copy/)).toBeInTheDocument();
    expect(screen.getByText(/Judged Nov 17, 17:07/)).toBeInTheDocument();
  });
});

describe("/health in its other states", () => {
  it("shows a skeleton for every section while it loads, and no verdict yet", async () => {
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
    expect(screen.queryByText(/Collection is/)).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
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
  });

  it("shows a dash, not a zero, for a count the payload did not measure", async () => {
    stubFetch({ "/api/v1/health": { ...health, events: { filings: null, events: null, companies: null, timing_agree_rate: null, session_counts: null } } });
    renderApp("/health");
    const table = within(await section("Events on file")).getByRole("table");
    expect(within(table).getAllByText("–")).toHaveLength(4);
    expect(table).not.toHaveTextContent(/\b0\b/);
  });

  it("says when every price file is within five sessions", async () => {
    stubFetch({ "/api/v1/health": { ...health, prices: { ...health.prices, old: [] } } });
    renderApp("/health");
    expect(await screen.findByText(/None is more than five sessions behind\./)).toBeInTheDocument();
  });

  it("says the processed data is up to date when no rebuild is needed", async () => {
    stubFetch({ "/api/v1/health": { ...health, processed: { rebuild_needed: false, stale_tickers: [] } } });
    renderApp("/health");
    expect(await screen.findByText("The processed data is up to date.")).toBeInTheDocument();
  });
});
