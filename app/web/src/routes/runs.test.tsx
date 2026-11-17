import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobsResponse, RunInfo } from "../api/runs";
import { runToken } from "../lib/runToken";
import { renderApp, stubFetch, stubViewport } from "./testing";

const TOKEN = "test-token-0123456789-0123456789-abcdef";
const JOBS: JobsResponse = {
  jobs: [
    { id: "tests", title: "Test suite", about: "Reads the repository, writes nothing.", command: "python -m pytest -q" },
    { id: "predict-dry-run", title: "Live predictions, dry run", about: "Nothing is written.", command: "python -m src.live predict --dry-run" },
  ],
  runs: [],
  runs_enabled: true,
};
const RUN: RunInfo = { id: "r1", job: "tests", title: "Test suite", started_utc: "2026-11-17T17:00:00Z", ended_utc: null, status: "running", exit_code: null, lines: 0 };
const ENDED: RunInfo = { ...RUN, status: "ok", ended_utc: "2026-11-17T17:00:03Z", exit_code: 0, lines: 2 };

const enc = new TextEncoder();
const sse = (...frames: string[]) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const f of frames) controller.enqueue(enc.encode(f));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
const line = (n: number, text: string) => `id: ${n}\nevent: line\ndata: ${JSON.stringify(text)}\n\n`;
const end = (run: RunInfo) => `event: end\ndata: ${JSON.stringify(run)}\n\n`;

/** The API as it answers a correct token. */
function api(over: Record<string, unknown> = {}) {
  return stubFetch({
    "/api/jobs": JOBS,
    "/api/auth": (init: RequestInit | undefined) => new Response(null, { status: new Headers(init?.headers).get("authorization") === `Bearer ${TOKEN}` ? 204 : 401 }),
    ...over,
  });
}

afterEach(() => {
  runToken.clear();
  vi.unstubAllGlobals();
});

async function unlock(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("table", { name: /Jobs the page can run/ });
  await user.type(screen.getByLabelText("Run token"), TOKEN);
  await user.click(screen.getByRole("button", { name: "Unlock" }));
  await screen.findByText(/^Unlocked\./);
}

describe("/runs", () => {
  it("lists every job with what it does and its command, and keeps the Run buttons off until the token is entered", async () => {
    api();
    renderApp("/runs");
    expect(await screen.findByRole("heading", { level: 1, name: "Runs" })).toBeInTheDocument();
    const table = await screen.findByRole("table", { name: /Jobs the page can run/ });
    expect(within(table).getByText((_, el) => el?.tagName === "CODE" && el.textContent === "python -m pytest -q")).toBeInTheDocument();
    expect(within(table).getByText("Reads the repository, writes nothing.")).toBeInTheDocument();
    for (const b of within(table).getAllByRole("button")) expect(b).toBeDisabled();
    expect(screen.getByText("The Run buttons stay off until you enter the token.")).toBeInTheDocument();
  });

  it("takes the token in a password field of 17px (so a phone does not zoom), switched off for autofill", async () => {
    api();
    renderApp("/runs");
    const input = await screen.findByLabelText("Run token");
    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(input).toHaveClass("text-17");
  });

  it("checks the token with the API in a header, then unlocks, empties the field and enables Run", async () => {
    const user = userEvent.setup();
    const { calls } = api();
    renderApp("/runs");
    await unlock(user);
    const auth = calls.find((c) => c.url === "/api/auth")!;
    expect(auth.init?.method).toBe("POST");
    expect(new Headers(auth.init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    // The field is gone, with the token in it; the buttons work.
    expect(screen.queryByLabelText("Run token")).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(TOKEN);
    expect(screen.getByRole("button", { name: "Run Test suite" })).toBeEnabled();
  });

  it("never stores the token or puts it in a URL", async () => {
    const user = userEvent.setup();
    const { calls } = api({ "/api/jobs/tests/runs": { status: 201, body: RUN }, "/api/runs/r1/stream": () => sse(line(1, "ok"), end(ENDED)) });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    await screen.findByText("ok");
        expect(localStorage).toHaveLength(0);
    expect(sessionStorage).toHaveLength(0);
    expect(document.cookie).toBe("");
    for (const c of calls) expect(c.url).not.toContain(TOKEN);
    // Every call that needed it sent it in the header and nowhere else.
    const authed = calls.filter((c) => new Headers(c.init?.headers).has("authorization"));
    expect(authed.map((c) => c.url.replace(/\?.*/, ""))).toEqual(["/api/auth", "/api/jobs/tests/runs", "/api/runs/r1/stream"]);
  });

  it.each([
    [401, "That token is wrong."],
    [429, "Too many wrong tokens. Try again in ten minutes."],
    [403, "Runs are disabled on this server: it has no run token set."],
    [500, "The project Mac did not answer, so the token could not be checked."],
  ])("says what a %i from the token check means, and stays locked", async (status, words) => {
    const user = userEvent.setup();
    api({ "/api/auth": { status } });
    renderApp("/runs");
    await screen.findByText("Test suite");
    await user.type(screen.getByLabelText("Run token"), "x".repeat(40));
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.getByLabelText("Run token")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run Test suite" })).toBeDisabled();
  });

  it("says the project Mac did not answer when the check cannot reach it", async () => {
    const user = userEvent.setup();
    stubFetch({ "/api/jobs": JOBS });
    renderApp("/runs");
    await screen.findByText("Test suite");
    await user.type(screen.getByLabelText("Run token"), "x".repeat(40));
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByText("The project Mac did not answer, so the token could not be checked.")).toBeInTheDocument();
  });

  it("starts a job, shows its output as it arrives, then its end state with the exit code", async () => {
    const user = userEvent.setup();
    api({
      "/api/jobs/tests/runs": { status: 201, body: RUN },
      "/api/runs/r1/stream": () => sse(line(1, "collected 3 items"), line(2, `\u001b[32m...\u001b[0m passed`), end(ENDED)),
    });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    const log = await screen.findByRole("log", { name: "Job output" });
    await waitFor(() => {
      expect(log).toHaveTextContent("collected 3 items");
    });
    // Terminal colour codes are removed.
    expect(log).toHaveTextContent("... passed");
    expect(log.textContent).not.toContain("\u001b");
    const output = screen.getByRole("heading", { level: 2, name: "Output" }).closest("section")!;
    await waitFor(() => {
      expect(output).toHaveTextContent("Test suite: finished, 0:03, exit 0");
    });
  });

  it("stops a running job with the Stop button", async () => {
    const user = userEvent.setup();
    const { calls } = api({
      "/api/jobs/tests/runs": { status: 201, body: RUN },
      "/api/runs/r1/stream": () => new Response(new ReadableStream({ start: () => undefined }), { headers: { "content-type": "text/event-stream" } }),
      "/api/runs/r1/cancel": { status: 200, body: { cancelled: "r1" } },
    });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    await user.click(await screen.findByRole("button", { name: "Stop" }));
    expect(calls.some((c) => c.url === "/api/runs/r1/cancel" && c.init?.method === "POST")).toBe(true);
    // While a job runs, no other can start.
    expect(screen.getByRole("button", { name: "Run Test suite" })).toBeDisabled();
  });

  it("says another job is running when the server answers 409", async () => {
    const user = userEvent.setup();
    api({ "/api/jobs/tests/runs": { status: 409, body: { detail: "a job is already running" } } });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    expect(await screen.findByText("Another job is running: a job is already running")).toBeInTheDocument();
  });

  it("locks again, with a sentence, when a start is refused", async () => {
    const user = userEvent.setup();
    api({ "/api/jobs/tests/runs": { status: 401 } });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    expect(await screen.findByText("The server refused the token. Enter it again.")).toBeInTheDocument();
    expect(await screen.findByLabelText("Run token")).toBeInTheDocument();
  });

  it("locks again, with a sentence, when the stream refuses the token", async () => {
    const user = userEvent.setup();
    api({ "/api/jobs/tests/runs": { status: 201, body: RUN }, "/api/runs/r1/stream": { status: 401 } });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    expect(await screen.findByText("The server refused the token, so it is locked again.")).toBeInTheDocument();
    expect(await screen.findByLabelText("Run token")).toBeInTheDocument();
  });

  it("locks on request and forgets the token", async () => {
    const user = userEvent.setup();
    api();
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Lock" }));
    expect(await screen.findByLabelText("Run token")).toBeInTheDocument();
    expect(runToken.get()).toBeNull();
    expect(screen.getByRole("button", { name: "Run Test suite" })).toBeDisabled();
  });

  it("lists recent runs, newest first, with a status word, and lets an unlocked page view one's output", async () => {
    const user = userEvent.setup();
    stubViewport(1440);
    const failed: RunInfo = { ...RUN, id: "r2", title: "Live calendar", status: "failed", exit_code: 1, ended_utc: "2026-11-17T17:05:00Z", started_utc: "2026-11-17T17:04:00Z" };
    api({ "/api/jobs": { ...JOBS, runs: [failed, { ...ENDED, id: "r0" }] }, "/api/runs/r2/stream": () => sse(line(1, "boom"), end(failed)) });
    renderApp("/runs");
    const table = await screen.findByRole("table", { name: "Recent runs, newest first" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("Live calendar");
    expect(rows[0]).toHaveTextContent("Failed");
    expect(within(rows[0]!).getByText("Failed")).toHaveClass("text-alert");
    expect(rows[1]).toHaveTextContent("Finished");
    expect(within(table).queryByRole("button", { name: /View output/ })).not.toBeInTheDocument();
    await unlock(user);
    await user.click(within(table).getByRole("button", { name: "View output of Live calendar" }));
    await waitFor(() => {
      expect(screen.getByRole("log")).toHaveTextContent("boom");
    });
  });

  it("says no job has run yet when the list is empty", async () => {
    api();
    renderApp("/runs");
    expect(await screen.findByText("No job has run since the server started.")).toBeInTheDocument();
  });
});

describe("/runs when the API is unreachable", () => {
  it("says runs are unavailable, lists the jobs from the offline copy with every control off, and never offers to unlock", async () => {
    stubFetch({ "/data/jobs.json": { ...JOBS, runs_enabled: false } });
    renderApp("/runs");
    expect(await screen.findByText("Runs are unavailable: the project Mac is not reachable.")).toBeInTheDocument();
    expect(screen.getByText("Runs are unavailable: the project Mac did not answer, so this is the job list from the offline copy.")).toBeInTheDocument();
    const table = await screen.findByRole("table", { name: /Jobs the page can run/ });
    expect(within(table).getByText("Test suite")).toBeInTheDocument();
    for (const b of within(table).getAllByRole("button")) expect(b).toBeDisabled();
    expect(screen.getByLabelText("Run token")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Unlock" })).toBeDisabled();
    expect(screen.getByText("Runs are unavailable, so there is nothing to unlock.")).toBeInTheDocument();
    expect(screen.getByText("Recent runs are not available now.")).toBeInTheDocument();
  });

  it("says it could not list the jobs when there is no offline copy either, with a way to try again", async () => {
    stubFetch({});
    renderApp("/runs");
    expect(await screen.findByText("Could not list the jobs.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("says runs are disabled when the server has no token set", async () => {
    stubFetch({ "/api/jobs": { ...JOBS, runs_enabled: false } });
    renderApp("/runs");
    expect(await screen.findByText("Runs are unavailable: this server has no run token set.")).toBeInTheDocument();
    expect(screen.getByLabelText("Run token")).toBeDisabled();
  });

  it("shows a skeleton of the job list while it loads", async () => {
    stubFetch({ "/api/jobs": () => new Promise<Response>(() => undefined) });
    renderApp("/runs");
    expect(await screen.findByText("Loading the jobs")).toBeInTheDocument();
    // Only what is above the fold is drawn until the data is in, so the page does not move when it arrives.
    expect(screen.queryByRole("heading", { level: 2, name: "Recent runs" })).not.toBeInTheDocument();
  });
});
