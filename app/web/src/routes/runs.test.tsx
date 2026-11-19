import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobsResponse, RunInfo } from "../api/runs";
import { describeJob } from "./Runs";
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
  // jsdom has no scrollIntoView and lays nothing out; the focus tests give it both.
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  Reflect.deleteProperty(HTMLPreElement.prototype, "getBoundingClientRect");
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

  it("moves focus to the output log when a run starts, since the pressed Run button turns off, and brings the log into view", async () => {
    const user = userEvent.setup();
    const scrolled: ScrollIntoViewOptions[] = [];
    Element.prototype.scrollIntoView = function (options?: boolean | ScrollIntoViewOptions) {
      if (typeof options === "object") scrolled.push(options);
    };
    // jsdom lays nothing out: the log is on screen (a box inside the window) when its first lines arrive.
    HTMLPreElement.prototype.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 500, width: 600, height: 60 });
    api({ "/api/jobs/tests/runs": { status: 201, body: RUN }, "/api/runs/r1/stream": () => sse(line(1, "collected 3 items"), line(2, "two"), line(3, "three")) });
    renderApp("/runs");
    await unlock(user);
    const run = screen.getByRole("button", { name: "Run Test suite" });
    await user.click(run);
    const log = await screen.findByRole("log", { name: "Job output" });
    await waitFor(() => {
      expect(document.activeElement).toBe(log);
    });
    expect(run).toBeDisabled();
    // The log is not read out line by line; focus alone moves.
    expect(log).toHaveAttribute("aria-live", "off");
    expect(scrolled.at(-1)).toEqual({ block: "nearest", behavior: "smooth" });
    // Brought into view when it is drawn, then once more when the first lines make it grow; never again after that.
    await waitFor(() => {
      expect(log).toHaveTextContent("collected 3 items");
    });
    await waitFor(() => {
      expect(scrolled).toHaveLength(2);
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(scrolled).toHaveLength(2);
  });

  it("does not pull the page back to the log when its first lines arrive after the reader has scrolled away from it", async () => {
    const user = userEvent.setup();
    const scrolled: ScrollIntoViewOptions[] = [];
    Element.prototype.scrollIntoView = function (options?: boolean | ScrollIntoViewOptions) {
      if (typeof options === "object") scrolled.push(options);
    };
    // The reader has scrolled the page to the top: the log is far below the window.
    HTMLPreElement.prototype.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 2000, width: 600, height: 60 });
    let release: (() => void) | undefined;
    api({
      "/api/jobs/tests/runs": { status: 201, body: RUN },
      "/api/runs/r1/stream": () =>
        new Response(
          new ReadableStream({
            start(controller) {
              release = () => {
                controller.enqueue(enc.encode(line(1, "collected 3 items")));
              };
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    const log = await screen.findByRole("log", { name: "Job output" });
    await waitFor(() => {
      expect(scrolled).toHaveLength(1);
    });
    await waitFor(() => {
      expect(release).toBeDefined();
    });
    release?.();
    await waitFor(() => {
      expect(log).toHaveTextContent("collected 3 items");
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(scrolled).toHaveLength(1);
    expect(document.activeElement).toBe(log);
  });

  it("brings the log into view without smooth scrolling under reduced motion", async () => {
    const user = userEvent.setup();
    const scrolled: ScrollIntoViewOptions[] = [];
    Element.prototype.scrollIntoView = function (options?: boolean | ScrollIntoViewOptions) {
      if (typeof options === "object") scrolled.push(options);
    };
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)", media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
    api({ "/api/jobs/tests/runs": { status: 201, body: RUN }, "/api/runs/r1/stream": () => sse(line(1, "collected 3 items")) });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    const log = await screen.findByRole("log", { name: "Job output" });
    await waitFor(() => {
      expect(document.activeElement).toBe(log);
    });
    expect(scrolled.at(-1)).toEqual({ block: "nearest", behavior: "auto" });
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

  it("moves focus to the notice on a 409, since the job list then turns the pressed Run button off", async () => {
    const user = userEvent.setup();
    let refused = false;
    api({
      "/api/jobs/tests/runs": () => {
        refused = true;
        return new Response(JSON.stringify({ detail: "a job is already running" }), { status: 409, headers: { "content-type": "application/json" } });
      },
      // Once the start is refused, the job list says what is running (another tab's run).
      "/api/jobs": () => new Response(JSON.stringify(refused ? { ...JOBS, runs: [{ ...RUN, id: "other" }] } : JOBS), { headers: { "content-type": "application/json" } }),
    });
    renderApp("/runs");
    await unlock(user);
    const run = screen.getByRole("button", { name: "Run Test suite" });
    await user.click(run);
    const notice = await screen.findByText("Another job is running: a job is already running");
    await waitFor(() => {
      expect(run).toBeDisabled();
    });
    expect(document.activeElement).toBe(notice);
    // A status that can take focus, not a tab stop.
    expect(notice).toHaveAttribute("role", "status");
    expect(notice).toHaveAttribute("tabindex", "-1");
  });

  it("moves focus to the token field when a start is refused and the page locks", async () => {
    const user = userEvent.setup();
    api({ "/api/jobs/tests/runs": { status: 401 } });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    const field = await screen.findByLabelText("Run token");
    await waitFor(() => {
      expect(document.activeElement).toBe(field);
    });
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
    // Opening a run's output moves focus to it, as starting one does.
    expect(document.activeElement).toBe(screen.getByRole("log", { name: "Job output" }));
  });

  it("says no job has run yet when the list is empty", async () => {
    api();
    renderApp("/runs");
    expect(await screen.findByText("No job has run since the server started.")).toBeInTheDocument();
  });
});

describe("/runs: the token", () => {
  it("is never mirrored into the page: an uncontrolled field, empty after it is read, with the attributes that keep password managers off it", async () => {
    const user = userEvent.setup();
    api({ "/api/auth": { status: 401 } });
    renderApp("/runs");
    await screen.findByRole("table", { name: /Jobs the page can run/ });
    const input = screen.getByLabelText("Run token");
    await user.type(input, TOKEN);
    // While it is typed: not in the value attribute, nowhere in the markup.
    expect(input).not.toHaveAttribute("value");
    expect(document.body.innerHTML).not.toContain(TOKEN);
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(input).toHaveAttribute("data-lpignore", "true");
    expect(input).toHaveAttribute("data-1p-ignore");
    expect(input).toHaveAttribute("data-bwignore", "true");
    expect(input.closest("form")).toHaveAttribute("autocomplete", "off");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await screen.findByText("That token is wrong.");
    // Read once on submit, then emptied.
    expect(screen.getByLabelText("Run token")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Unlock" })).toBeDisabled();
  });

  it("keeps Unlock off until something is typed", async () => {
    const user = userEvent.setup();
    api();
    renderApp("/runs");
    await screen.findByRole("table", { name: /Jobs the page can run/ });
    expect(screen.getByRole("button", { name: "Unlock" })).toBeDisabled();
    await user.type(screen.getByLabelText("Run token"), "x");
    expect(screen.getByRole("button", { name: "Unlock" })).toBeEnabled();
  });
});

describe("/runs: starting, and what the server says", () => {
  it.each([
    [403, "Runs are turned off on this server: it has no run token set."],
    [429, "Too many attempts. Try again later."],
  ])("says what a %i on start means, and does not lock a token that was accepted", async (status, words) => {
    const user = userEvent.setup();
    api({ "/api/jobs/tests/runs": { status } });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lock" })).toBeInTheDocument();
    expect(runToken.get()).toBe(TOKEN);
  });

  it("announces when a run ends, in a polite status that changes only when the state does", async () => {
    const user = userEvent.setup();
    api({ "/api/jobs/tests/runs": { status: 201, body: RUN }, "/api/runs/r1/stream": () => sse(line(1, "ok"), end(ENDED)) });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    const output = screen.getByRole("heading", { level: 2, name: "Output" }).closest("section")!;
    await waitFor(() => {
      expect(within(output).getByText("Test suite: finished.")).toBeInTheDocument();
    });
    const status = within(output).getByText("Test suite: finished.");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveClass("sr-only");
    // The log itself stays quiet: a stream of lines is not announced line by line.
    expect(screen.getByRole("log")).toHaveAttribute("aria-live", "off");
  });

  it("shows a dash, not 'exit −15', for a run that was stopped", async () => {
    stubViewport(1440);
    const stopped: RunInfo = { ...RUN, id: "r9", status: "cancelled", exit_code: -15, ended_utc: "2026-11-17T17:00:02Z" };
    api({ "/api/jobs": { ...JOBS, runs: [stopped, { ...ENDED, id: "r8" }] } });
    renderApp("/runs");
    const table = await screen.findByRole("table", { name: "Recent runs, newest first" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("Cancelled");
    expect(rows[0]).not.toHaveTextContent(/15/);
    expect(within(rows[0]!).getAllByRole("cell").at(-1)).toHaveTextContent("–");
    expect(rows[1]).toHaveTextContent("Finished");
    expect(within(rows[1]!).getAllByRole("cell").at(-1)).toHaveTextContent("0");
  });

  it("links back to the data page", async () => {
    api();
    renderApp("/runs");
    expect(await screen.findByRole("link", { name: "data page" })).toHaveAttribute("href", "/health");
  });
});

describe("/runs: locking and a stream that drops", () => {
  it("aborts the open stream when the page is locked, drops the output that follows, and says why", async () => {
    const user = userEvent.setup();
    let signal: AbortSignal | null | undefined;
    let push: (text: string) => void = () => undefined;
    api({
      "/api/jobs/tests/runs": { status: 201, body: RUN },
      "/api/runs/r1/stream": (init: RequestInit | undefined) => {
        signal = init?.signal;
        return new Response(
          new ReadableStream({
            start(controller) {
              push = (text) => {
                try {
                  controller.enqueue(enc.encode(text));
                } catch {
                  /* the reader has gone: nothing to deliver to */
                }
              };
              push(line(1, "first line"));
              init?.signal?.addEventListener("abort", () => {
                try {
                  controller.error(new DOMException("aborted", "AbortError"));
                } catch {
                  /* already closed */
                }
              });
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    renderApp("/runs");
    await unlock(user);
    await user.click(screen.getByRole("button", { name: "Run Test suite" }));
    await waitFor(() => {
      expect(screen.getByRole("log")).toHaveTextContent("first line");
    });
    expect(signal?.aborted).toBe(false);
    await user.click(screen.getByRole("button", { name: "Lock" }));
    expect(signal?.aborted).toBe(true);
    expect(await screen.findByText("Locked: the output stopped.")).toBeInTheDocument();
    // Whatever the server sends now is not shown, and no new stream is opened with the dropped token.
    act(() => {
      push(line(2, "second line"));
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(screen.getByRole("log")).not.toHaveTextContent("second line");
    expect(runToken.get()).toBeNull();
  });

  it("reconciles a run that finished while its stream was down: the list's word wins, the clock stops and Run is back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: new Date("2026-11-17T17:00:05Z") });
    let finished = false;
    api({
      "/api/jobs": () => new Response(JSON.stringify({ ...JOBS, runs: finished ? [ENDED] : [RUN] }), { headers: { "content-type": "application/json" } }),
      "/api/jobs/tests/runs": { status: 201, body: RUN },
      // The stream never gets through.
    });
    renderApp("/runs");
    const settle = async (ms: number) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };
    await settle(50);
    runToken.set(TOKEN);
    await settle(50);
    // A run is already going on the server: the page picks it up and follows it.
    expect(screen.getByRole("button", { name: "Run Test suite" })).toBeDisabled();
    finished = true;
    // The stream fails (no handler), is retried once, and gives up; the page asks the server what became of the run.
    await settle(30_000);
    const output = screen.getByRole("heading", { level: 2, name: "Output" }).closest("section")!;
    expect(output).toHaveTextContent(/Test suite: finished, 0:03/);
    expect(within(output).queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run Test suite" })).toBeEnabled();
    vi.useRealTimers();
  });
});

describe("describeJob", () => {
  it("drops a command the API's text starts with, so the command is shown once, and capitalises what is left", () => {
    expect(describeJob("python -m pytest -q. Reads the repository, writes nothing.")).toBe("Reads the repository, writes nothing.");
    expect(describeJob("python -m src.evaluate: rewrites reports/tables and reports/figures (validation only, never the test set).")).toBe(
      "Rewrites reports/tables and reports/figures (validation only, never the test set).",
    );
  });
  it("leaves any other text as it is, including a flag named in the middle", () => {
    expect(describeJob("What the next snapshot run would pre-register. --dry-run: nothing is written to predictions.csv.")).toBe(
      "What the next snapshot run would pre-register. --dry-run: nothing is written to predictions.csv.",
    );
    expect(describeJob("Fetches every Cboe chain (~2 min, 1 s apart) and writes nothing.")).toBe("Fetches every Cboe chain (~2 min, 1 s apart) and writes nothing.");
  });
});

describe("/runs when the API is unreachable", () => {
  it("says runs are unavailable, lists the jobs from the offline copy with every control off, and never offers to unlock", async () => {
    stubFetch({ "/data/jobs.json": { ...JOBS, runs_enabled: false } });
    renderApp("/runs");
    // "Unavailable" is said once, above the job list (the lede does not change when the answer arrives).
    expect(await screen.findByText("Runs are unavailable: the project Mac is not reachable. These are the jobs as last saved, from the offline copy; none can run.")).toBeInTheDocument();
    expect(screen.getAllByText(/unavailable/i)).toHaveLength(1);
    const table = await screen.findByRole("table", { name: /Jobs the page can run/ });
    expect(within(table).getByText("Test suite")).toBeInTheDocument();
    for (const b of within(table).getAllByRole("button")) expect(b).toBeDisabled();
    expect(screen.getByLabelText("Run token")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Unlock" })).toBeDisabled();
    expect(screen.getByText("Nothing to unlock until the project Mac answers.")).toBeInTheDocument();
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
    expect(await screen.findByText("Runs are unavailable: this server has no run token set. The Run buttons are off.")).toBeInTheDocument();
    expect(screen.getAllByText(/unavailable/i)).toHaveLength(1);
    expect(screen.getByLabelText("Run token")).toBeDisabled();
  });

  it("keeps the same lede while the job list loads and whatever it answers, so the title block never changes length", async () => {
    const lede = "Jobs run on the project Mac. None spends an API quota, commits or locks a prediction.";
    stubFetch({ "/api/jobs": () => new Promise<Response>(() => undefined) });
    const { unmount } = renderApp("/runs");
    expect(await screen.findByText(lede)).toBeInTheDocument();
    unmount();
    stubFetch({ "/api/jobs": { ...JOBS, runs_enabled: false } });
    renderApp("/runs");
    expect(await screen.findByText(lede)).toBeInTheDocument();
    expect(await screen.findByText(/^Runs are unavailable: this server has no run token set\./)).toBeInTheDocument();
  });

  it("shows a skeleton of the job list while it loads", async () => {
    stubFetch({ "/api/jobs": () => new Promise<Response>(() => undefined) });
    renderApp("/runs");
    expect(await screen.findByText("Loading the jobs")).toBeInTheDocument();
    // Only what is above the fold is drawn until the data is in, so the page does not move when it arrives.
    expect(screen.queryByRole("heading", { level: 2, name: "Recent runs" })).not.toBeInTheDocument();
  });
});
