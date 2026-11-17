// The operator's side of the API: the job list, the token check, start, cancel and the output stream. These are the first
// version's endpoints, unchanged (app/api/server.py): they are not part of API v1 and are not in the OpenAPI schema, so
// their shapes are written here. The token is only ever sent in an Authorization header, never in a URL, and nothing here
// stores or logs it.

import { parseInstant } from "../lib/format";
import { limited } from "./client";

export type JobInfo = { id: string; title: string; about: string; command: string };
export type RunStatus = "running" | "ok" | "failed" | "cancelled" | "timed out";
export type RunInfo = {
  id: string;
  job: string;
  title: string;
  started_utc: string;
  ended_utc: string | null;
  status: RunStatus;
  exit_code: number | null;
  /** Lines of output so far. */
  lines: number;
};
export type JobsResponse = { jobs: JobInfo[]; runs: RunInfo[]; runs_enabled: boolean };

/** A job list and where it came from: the Mac (runs possible) or the offline copy (the list only). */
export type LoadedJobs = { data: JobsResponse; fromCopy: boolean };

/** A sleeping Mac behind a tunnel hangs instead of answering, so every request has a deadline. */
export const TIMEOUT_MS = 8000;

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function asJobs(body: unknown): JobsResponse {
  const jobs = isRec(body) ? body["jobs"] : null;
  const ok = Array.isArray(jobs) && jobs.every((j) => isRec(j) && typeof j["id"] === "string" && typeof j["title"] === "string" && typeof j["about"] === "string" && typeof j["command"] === "string");
  if (!isRec(body) || !ok) throw new Error("not a job list");
  const runs = Array.isArray(body["runs"]) ? (body["runs"] as RunInfo[]) : [];
  return { jobs: jobs as JobInfo[], runs, runs_enabled: body["runs_enabled"] === true };
}

/** `fetch` with a deadline of TIMEOUT_MS that also follows `parent` (built by hand: AbortSignal.timeout and .any are missing in older Safari). */
async function timedFetch(url: string, init: RequestInit, parent?: AbortSignal): Promise<Response> {
  const { signal, release } = limited(parent, TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal });
  } finally {
    release();
  }
}

async function getJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const res = await timedFetch(url, { cache: "no-store", headers: { Accept: "application/json" } }, signal);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as unknown;
}

/** `/api/jobs` when the Mac answers, otherwise the offline copy `/data/jobs.json` (the list, never runnable). It throws when neither has one. */
export async function loadJobs(signal?: AbortSignal): Promise<LoadedJobs> {
  try {
    return { data: asJobs(await getJson("/api/jobs", signal)), fromCopy: false };
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  const copy = asJobs(await getJson("/data/jobs.json", signal));
  return { data: { ...copy, runs: [], runs_enabled: false }, fromCopy: true };
}

const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

export type AuthResult = "ok" | "wrong" | "limited" | "disabled" | "unreachable";

/** Asks the API whether the token is right (204). The token goes in the header only. */
export async function checkToken(token: string): Promise<AuthResult> {
  try {
    const res = await timedFetch("/api/auth", { method: "POST", headers: bearer(token) });
    if (res.status === 204) return "ok";
    if (res.status === 401) return "wrong";
    if (res.status === 429) return "limited";
    if (res.status === 403) return "disabled";
    return "unreachable";
  } catch {
    return "unreachable";
  }
}

export type StartResult = { kind: "started"; run: RunInfo } | { kind: "busy"; message: string } | { kind: "unauthorized" } | { kind: "error"; message: string };

async function detail(res: Response): Promise<string> {
  try {
    const body: unknown = await res.json();
    return isRec(body) && typeof body["detail"] === "string" ? body["detail"] : `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

export async function startRun(job: string, token: string): Promise<StartResult> {
  try {
    const res = await timedFetch(`/api/jobs/${encodeURIComponent(job)}/runs`, { method: "POST", headers: bearer(token) });
    if (res.status === 201) return { kind: "started", run: (await res.json()) as RunInfo };
    if (res.status === 409) return { kind: "busy", message: await detail(res) };
    if (res.status === 401 || res.status === 429 || res.status === 403) return { kind: "unauthorized" };
    return { kind: "error", message: await detail(res) };
  } catch {
    return { kind: "error", message: "The project Mac did not answer." };
  }
}

export async function cancelRun(id: string, token: string): Promise<boolean> {
  try {
    const res = await timedFetch(`/api/runs/${encodeURIComponent(id)}/cancel`, { method: "POST", headers: bearer(token) });
    return res.ok;
  } catch {
    return false;
  }
}

/** The recent runs' start times are used for display only; a run whose time cannot be read is shown without one. */
export const startedAt = (run: Pick<RunInfo, "started_utc">): Date | null => parseInstant(run.started_utc);

export type StreamHandlers = {
  onLine: (line: string) => void;
  /** The server dropped `lost` lines before the first one sent (it keeps 20,000 per run). */
  onGap: (lost: number) => void;
  onEnd: (run: RunInfo) => void;
  onError: (message: string) => void;
};

/** Parses `event:`/`data:`/`id:` blocks from a text stream; `: comment` lines (keep-alive) are ignored. */
export class SseParser {
  private buf = "";
  constructor(private readonly emit: (event: string, data: string, id: string | null) => void) {}

  push(chunk: string): void {
    this.buf += chunk;
    for (;;) {
      const m = /\r?\n\r?\n/.exec(this.buf);
      if (!m) return;
      const block = this.buf.slice(0, m.index);
      this.buf = this.buf.slice(m.index + m[0].length);
      this.block(block);
    }
  }

  private block(block: string): void {
    let event = "message";
    let id: string | null = null;
    const data: string[] = [];
    for (const raw of block.split(/\r?\n/)) {
      if (raw === "" || raw.startsWith(":")) continue;
      const i = raw.indexOf(":");
      const field = i < 0 ? raw : raw.slice(0, i);
      const value = i < 0 ? "" : raw.slice(i + 1).replace(/^ /, "");
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
      else if (field === "id") id = value;
    }
    if (data.length > 0) this.emit(event, data.join("\n"), id);
  }
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Follows a run's output with fetch and a stream reader (an EventSource cannot send the Authorization header). It resumes
 * from the last line after a dropped connection, up to three times. Resolves when the run ends, the signal aborts or the
 * retries are used up. Line ids are absolute line numbers (1-based), so a resume stays aligned.
 */
export async function streamRun(id: string, token: string, from: number, handlers: StreamHandlers, signal: AbortSignal): Promise<void> {
  let next = from;
  // Set from inside the stream's callbacks, so kept in an object the compiler cannot narrow away.
  const state = { ended: false, failures: 0 };
  const isEnded = () => state.ended;
  const isAborted = () => signal.aborted;
  while (!isEnded() && !isAborted()) {
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(id)}/stream?start=${next}`, {
        headers: { ...bearer(token), Accept: "text/event-stream" },
        signal,
        cache: "no-store",
      });
      const body = res.body as ReadableStream<Uint8Array> | null;
      if (!res.ok || body === null) throw new Error(res.status === 401 ? "wrong token" : `HTTP ${res.status}`);
      state.failures = 0;
      const parser = new SseParser((event, data, lineId) => {
        if (event === "line") {
          try {
            handlers.onLine(JSON.parse(data) as string);
            const n = lineId === null ? Number.NaN : Number(lineId);
            next = Number.isFinite(n) ? n : next + 1;
          } catch {
            /* a malformed frame is skipped */
          }
        } else if (event === "gap") {
          try {
            handlers.onGap((JSON.parse(data) as { lost: number }).lost);
          } catch {
            /* ignored */
          }
        } else if (event === "end") {
          state.ended = true;
          handlers.onEnd(JSON.parse(data) as RunInfo);
        }
      });
      const reader = body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
      if (!isEnded()) await pause(500);
    } catch (error) {
      if (isAborted()) return;
      state.failures += 1;
      if (state.failures > 3 || (error instanceof Error && error.message === "wrong token")) {
        handlers.onError(error instanceof Error ? error.message : "The stream failed.");
        return;
      }
      await pause(1000 * state.failures);
    }
  }
}
