import { afterEach, describe, expect, it, vi } from "vitest";
import { cancelRun, checkToken, loadJobs, SseParser, startRun, streamRun, TIMEOUT_MS, type RunInfo } from "./runs";

afterEach(() => {
  vi.unstubAllGlobals();
});

const JOBS = { jobs: [{ id: "tests", title: "Test suite", about: "x", command: "pytest" }], runs: [], runs_enabled: true };
const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const enc = new TextEncoder();
const streamOf = (...chunks: string[]) =>
  new Response(
    new ReadableStream({
      start(c) {
        for (const chunk of chunks) c.enqueue(enc.encode(chunk));
        c.close();
      },
    }),
  );
const RUN: RunInfo = { id: "r1", job: "tests", title: "Test suite", started_utc: "2026-11-17T17:00:00Z", ended_utc: null, status: "running", exit_code: null, lines: 0 };

describe("SseParser", () => {
  const collect = () => {
    const events: [string, string, string | null][] = [];
    return { events, parser: new SseParser((e, d, i) => events.push([e, d, i])) };
  };

  it("reads event, data and id, however the chunks are cut", () => {
    const { events, parser } = collect();
    parser.push('id: 4\nevent: li');
    parser.push('ne\ndata: "a"\n');
    parser.push("\nid: 5\nevent: line\ndata: \"b\"\n\n");
    expect(events).toEqual([
      ["line", '"a"', "4"],
      ["line", '"b"', "5"],
    ]);
  });

  it("ignores keep-alive comments and blocks with no data, joins multi-line data, and reads CRLF", () => {
    const { events, parser } = collect();
    parser.push(": keep-alive\n\n");
    parser.push("event: ping\n\n");
    parser.push("event: line\r\ndata: one\r\ndata: two\r\n\r\n");
    expect(events).toEqual([["line", "one\ntwo", null]]);
  });
});

describe("loadJobs", () => {
  it("reads /api/jobs from the Mac", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonRes(JOBS))));
    expect(await loadJobs()).toEqual({ data: JOBS, fromCopy: false });
  });

  it("falls back to the offline copy, which can be listed but never run", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => (url === "/api/jobs" ? Promise.reject(new TypeError("down")) : Promise.resolve(jsonRes({ ...JOBS, runs: [{ id: "x" }], runs_enabled: true })))));
    const loaded = await loadJobs();
    expect(loaded.fromCopy).toBe(true);
    expect(loaded.data.runs).toEqual([]);
    expect(loaded.data.runs_enabled).toBe(false);
    expect(loaded.data.jobs).toHaveLength(1);
  });

  it("takes an answer that is not a job list as no answer", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(url === "/api/jobs" ? jsonRes({ jobs: "nope" }) : jsonRes(JOBS))));
    expect((await loadJobs()).fromCopy).toBe(true);
  });

  it("throws when neither source has a list", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("down"))));
    await expect(loadJobs()).rejects.toThrow();
  });
});

describe("checkToken, startRun and cancelRun", () => {
  const answer = (status: number, body?: unknown) => vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(body === undefined ? new Response(null, { status }) : jsonRes(body, status))));

  it.each([
    [204, "ok"],
    [401, "wrong"],
    [429, "limited"],
    [403, "disabled"],
    [502, "unreachable"],
  ])("reads a %i from /api/auth as %s", async (status, result) => {
    answer(status);
    expect(await checkToken("t")).toBe(result);
  });

  it("sends the token in the Authorization header, and nowhere in the address", async () => {
    const fn = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal("fetch", fn);
    await checkToken("secret-value");
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer secret-value");
  });

  it("reports an unreachable server as unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("down"))));
    expect(await checkToken("t")).toBe("unreachable");
    expect(await startRun("tests", "t")).toEqual({ kind: "error", message: "The project Mac did not answer." });
    expect(await cancelRun("r1", "t")).toBe(false);
  });

  it("starts a job: 201 is a run, 409 is busy with the server's words, 401 is the only wrong token, 403 and 429 have their own kinds, anything else an error", async () => {
    answer(201, RUN);
    expect(await startRun("tests", "t")).toEqual({ kind: "started", run: RUN });
    answer(409, { detail: "a job is already running" });
    expect(await startRun("tests", "t")).toEqual({ kind: "busy", message: "a job is already running" });
    answer(401, { detail: "x" });
    expect(await startRun("tests", "t")).toEqual({ kind: "unauthorized" });
    answer(403, { detail: "x" });
    expect(await startRun("tests", "t")).toEqual({ kind: "disabled" });
    answer(429, { detail: "x" });
    expect(await startRun("tests", "t")).toEqual({ kind: "limited" });
    answer(500, { detail: "broken" });
    expect(await startRun("tests", "t")).toEqual({ kind: "error", message: "broken" });
    answer(500);
    expect(await startRun("tests", "t")).toEqual({ kind: "error", message: "HTTP 500" });
  });

  it("encodes the job and run ids in the path", async () => {
    const fn = vi.fn(() => Promise.resolve(jsonRes(RUN, 201)));
    vi.stubGlobal("fetch", fn);
    await startRun("a b/c", "t");
    expect((fn.mock.calls[0] as unknown as [string])[0]).toBe("/api/jobs/a%20b%2Fc/runs");
  });

  it("cancels a run", async () => {
    answer(200, { cancelled: "r1" });
    expect(await cancelRun("r1", "t")).toBe(true);
    answer(404, { detail: "no running job with that id" });
    expect(await cancelRun("r1", "t")).toBe(false);
  });
});

describe("streamRun", () => {
  const handlers = () => {
    const seen = { lines: [] as string[], ids: [] as (number | null)[], gaps: [] as number[], ended: null as RunInfo | null, error: null as string | null };
    return {
      seen,
      h: {
        onLine: (l: string, id: number | null) => {
          seen.lines.push(l);
          seen.ids.push(id);
        },
        onGap: (n: number) => seen.gaps.push(n),
        onEnd: (r: RunInfo) => (seen.ended = r),
        onError: (m: string) => (seen.error = m),
      },
    };
  };
  const line = (n: number, text: string) => `id: ${n}\nevent: line\ndata: ${JSON.stringify(text)}\n\n`;

  it("delivers lines, the gap notice and the end, and stops after the end", async () => {
    const fn = vi.fn(() => Promise.resolve(streamOf(`event: gap\ndata: {"lost": 12}\n\n`, line(13, "a"), line(14, "b"), `event: end\ndata: ${JSON.stringify({ ...RUN, status: "ok" })}\n\n`)));
    vi.stubGlobal("fetch", fn);
    const { seen, h } = handlers();
    await streamRun("r1", "t", 0, h, new AbortController().signal);
    expect(seen.lines).toEqual(["a", "b"]);
    // The server's own line numbers come with the lines (13 and 14: it had dropped 12 before them).
    expect(seen.ids).toEqual([13, 14]);
    expect(seen.gaps).toEqual([12]);
    expect(seen.ended?.status).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/runs/r1/stream?start=0");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer t");
  });

  it("resumes after the last line when the connection closes before the end", async () => {
    vi.useFakeTimers();
    let n = 0;
    const fn = vi.fn(() => Promise.resolve(n++ === 0 ? streamOf(line(1, "a"), line(2, "b")) : streamOf(line(3, "c"), `event: end\ndata: ${JSON.stringify(RUN)}\n\n`)));
    vi.stubGlobal("fetch", fn);
    const { seen, h } = handlers();
    const done = streamRun("r1", "t", 0, h, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    vi.useRealTimers();
    expect(seen.lines).toEqual(["a", "b", "c"]);
    expect(fn.mock.calls.map((c) => (c as unknown as [string])[0])).toEqual(["/api/runs/r1/stream?start=0", "/api/runs/r1/stream?start=2"]);
  });

  it("reports a refused token at once, without retrying", async () => {
    const fn = vi.fn(() => Promise.resolve(new Response(null, { status: 401 })));
    vi.stubGlobal("fetch", fn);
    const { seen, h } = handlers();
    await streamRun("r1", "t", 0, h, new AbortController().signal);
    expect(seen.error).toBe("wrong token");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("gives up after repeated failures and says so", async () => {
    vi.useFakeTimers();
    const fn = vi.fn(() => Promise.reject(new TypeError("down")));
    vi.stubGlobal("fetch", fn);
    const { seen, h } = handlers();
    const done = streamRun("r1", "t", 0, h, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    vi.useRealTimers();
    expect(seen.error).toBe("down");
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it("stops quietly when the caller aborts", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new DOMException("aborted", "AbortError"))));
    controller.abort();
    const { seen, h } = handlers();
    await streamRun("r1", "t", 0, h, controller.signal);
    expect(seen.error).toBeNull();
  });

  it("skips a frame it cannot read", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(streamOf("id: 1\nevent: line\ndata: {not json\n\n", line(2, "ok"), `event: end\ndata: ${JSON.stringify(RUN)}\n\n`))));
    const { seen, h } = handlers();
    await streamRun("r1", "t", 0, h, new AbortController().signal);
    expect(seen.lines).toEqual(["ok"]);
  });
});

/** A fetch stub that answers with headers at once and a body that never finishes, and ends that body with an AbortError when the request's signal aborts (as a real fetch does). */
function stalledBody(status = 200) {
  return vi.fn((_url: string, init?: RequestInit) => {
    const body = new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener("abort", () => {
          controller.error(new DOMException("The request was aborted", "AbortError"));
        });
      },
    });
    return Promise.resolve(new Response(body, { status, headers: { "content-type": "application/json" } }));
  });
}

describe("the deadline covers the body", () => {
  it("falls back to the offline copy when the job list's body stalls after the headers", async () => {
    vi.useFakeTimers();
    const stalled = stalledBody();
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => (url === "/api/jobs" ? stalled(url, init) : Promise.resolve(jsonRes(JOBS)))));
    const loaded = loadJobs();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS + 100);
    const result = await loaded;
    vi.useRealTimers();
    expect(result.fromCopy).toBe(true);
    expect(result.data.jobs).toHaveLength(1);
  });

  it("gives up on a start whose body stalls, with an error and not a hang", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", stalledBody(201));
    const started = startRun("tests", "t");
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS + 100);
    expect(await started).toEqual({ kind: "error", message: "The project Mac did not answer." });
    vi.useRealTimers();
  });

  it("does not time out an answer that arrives in time, and clears its timer", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonRes(JOBS))));
    const loaded = await loadJobs();
    expect(loaded.fromCopy).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});
