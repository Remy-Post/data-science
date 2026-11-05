// Network layer: the snapshot (live, with the static copy as fallback) and the runs API.
import type { JobsResponse, RunInfo, Snapshot } from "./types";

const TOKEN_KEY = "earnings.token";

export function getStoredToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}
export function storeToken(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* sessionStorage unavailable: the token lives only in memory */
  }
}

function isSnapshot(x: unknown): x is Snapshot {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return ["meta", "live", "results", "health"].every((k) => typeof o[k] === "object" && o[k] !== null);
}

/** A half-dead tunnel to a sleeping Mac hangs instead of answering 502, so every request has a deadline. */
const TIMEOUT_MS = 8000;

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as unknown; // a non-JSON body (e.g. a 502 page) throws here
}

export interface Loaded {
  snapshot: Snapshot;
  /** Where it came from, decided by the URL that answered, not by the payload. */
  source: "live" | "static";
}

/** /api/snapshot, or /data/snapshot.json when that fails in any way. */
export async function loadSnapshot(): Promise<Loaded> {
  try {
    const live = await fetchJson("/api/snapshot");
    if (!isSnapshot(live)) throw new Error("unexpected /api/snapshot payload");
    return { snapshot: { ...live, source: "live" }, source: "live" };
  } catch {
    const offline = await fetchJson("/data/snapshot.json");
    if (!isSnapshot(offline)) throw new Error("unexpected /data/snapshot.json payload");
    return { snapshot: { ...offline, source: "static", runs_enabled: false }, source: "static" };
  }
}

export function figureUrl(source: "live" | "static", name: string, file: string): string {
  return source === "live" ? `/api/figures/${encodeURIComponent(name)}.png` : `/data/figures/${encodeURIComponent(file)}`;
}

// ------------------------------------------------------------------------------------ runs
function asJobs(body: unknown, url: string): JobsResponse {
  if (typeof body !== "object" || body === null || !Array.isArray((body as JobsResponse).jobs)) {
    throw new Error(`unexpected ${url} payload`);
  }
  return body as JobsResponse;
}

export interface LoadedJobs {
  data: JobsResponse;
  /** True when the list comes from the static copy (/data/jobs.json): it can be read but nothing can be run. */
  fromCopy: boolean;
}

/** /api/jobs when the Mac answers; otherwise the static /data/jobs.json, which throws if the publisher does not write it. */
export async function loadJobs(tryLive = true): Promise<LoadedJobs> {
  if (tryLive) {
    try {
      return { data: asJobs(await fetchJson("/api/jobs"), "/api/jobs"), fromCopy: false };
    } catch {
      /* fall through to the static copy */
    }
  }
  const copy = asJobs(await fetchJson("/data/jobs.json"), "/data/jobs.json");
  return { data: { ...copy, runs: [], runs_enabled: false }, fromCopy: true };
}

function bearer(token: string): HeadersInit {
  return { Authorization: `Bearer ${token}` };
}

export type AuthResult = "ok" | "wrong" | "limited" | "disabled" | "unreachable";

export async function checkToken(token: string): Promise<AuthResult> {
  try {
    const res = await fetch("/api/auth", { method: "POST", headers: bearer(token), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 204) return "ok";
    if (res.status === 401) return "wrong";
    if (res.status === 429) return "limited";
    if (res.status === 403) return "disabled";
    return "unreachable";
  } catch {
    return "unreachable";
  }
}

export type StartResult =
  | { kind: "started"; run: RunInfo }
  | { kind: "busy"; message: string }
  | { kind: "unauthorized" }
  | { kind: "error"; message: string };

async function detail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    return typeof body.detail === "string" ? body.detail : `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

export async function startRun(job: string, token: string): Promise<StartResult> {
  try {
    const res = await fetch(`/api/jobs/${encodeURIComponent(job)}/runs`, {
      method: "POST",
      headers: bearer(token),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 201) return { kind: "started", run: (await res.json()) as RunInfo };
    if (res.status === 409) return { kind: "busy", message: await detail(res) };
    if (res.status === 401 || res.status === 429 || res.status === 403) return { kind: "unauthorized" };
    return { kind: "error", message: await detail(res) };
  } catch {
    return { kind: "error", message: "the server is not reachable" };
  }
}

export async function cancelRun(id: string, token: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: bearer(token),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------------------------ SSE
export interface StreamHandlers {
  onLine: (line: string) => void;
  onEnd: (run: RunInfo) => void;
  onError: (message: string) => void;
}

/** Parses `event:`/`data:` blocks from a text stream; `: comment` lines (keep-alive) are ignored. */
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

/**
 * Follows a run's output with fetch + ReadableStream (EventSource cannot send the Authorization
 * header). Resumes from the last line on a dropped connection. Resolves when the run ends, the
 * signal aborts, or the retries are used up.
 */
export async function streamRun(id: string, token: string, from: number, h: StreamHandlers, signal: AbortSignal): Promise<void> {
  let next = from;
  let ended = false;
  let failures = 0;
  while (!ended && !signal.aborted) {
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(id)}/stream?start=${next}`, {
        headers: { ...bearer(token), Accept: "text/event-stream" },
        signal,
        cache: "no-store",
      });
      if (!res.ok || !res.body) throw new Error(res.status === 401 ? "wrong token" : `HTTP ${res.status}`);
      failures = 0;
      const parser = new SseParser((event, data, id) => {
        if (event === "line") {
          try {
            h.onLine(JSON.parse(data) as string);
            // ids are absolute line numbers (1-based), so a resume after dropped lines stays aligned
            const n = id === null ? NaN : Number(id);
            next = Number.isFinite(n) ? n : next + 1;
          } catch {
            /* skip a malformed frame */
          }
        } else if (event === "gap") {
          try {
            const { lost } = JSON.parse(data) as { lost: number };
            h.onLine(`[${lost} earlier lines no longer kept by the server]`);
          } catch {
            /* ignore */
          }
        } else if (event === "end") {
          ended = true;
          h.onEnd(JSON.parse(data) as RunInfo);
        }
      });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
      if (!ended) await new Promise((r) => setTimeout(r, 500)); // closed without an end event: resume
    } catch (e) {
      if (signal.aborted) return;
      failures += 1;
      if (failures > 3) {
        h.onError(e instanceof Error ? e.message : "stream failed");
        return;
      }
      await new Promise((r) => setTimeout(r, 1000 * failures));
    }
  }
}
