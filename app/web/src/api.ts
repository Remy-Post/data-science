// Network layer: the snapshot (live, with the static copy as fallback) and the runs API.
// All URLs are relative. In production Caddy sends /api/* to the project Mac (reverse SSH tunnel) and serves
// /data/* (the offline copy); in development Vite proxies /api to the local API and /data does not exist
// (vite.config.ts), which is how the fallback is tested.
import type { JobsResponse, RunInfo, Snapshot } from "./types";

// sessionStorage, not localStorage: the run token is forgotten when the tab closes.
const TOKEN_KEY = "earnings.token";

/** The run token kept for this tab; null if none is stored or the browser blocks sessionStorage. */
export function getStoredToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}
/** Keeps the token for this tab, or forgets it when `token` is null. Never throws. */
export function storeToken(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* sessionStorage unavailable: the token lives only in memory */
  }
}

/**
 * Shallow check that the four sections exist as objects: enough to turn an HTML error page or an unrelated JSON
 * body into an error before it reaches the views. The fields inside are trusted (the API and the offline copy
 * come from the same code).
 */
function isSnapshot(x: unknown): x is Snapshot {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return ["meta", "live", "results", "health"].every((k) => typeof o[k] === "object" && o[k] !== null);
}

/** A half-dead tunnel to a sleeping Mac hangs instead of answering 502, so every request has a deadline. */
const TIMEOUT_MS = 8000;

/**
 * GET `url` without the HTTP cache and parse the JSON body. Throws on a network error, a timeout, a non-2xx
 * status or a body that is not JSON. `init` is spread last, so a caller can override any option.
 */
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

/**
 * /api/snapshot, or /data/snapshot.json when that fails in any way (a timeout, an error status from the proxy,
 * a body that is not a snapshot). The offline copy is stamped `static` with runs disabled, whatever its own
 * fields say. Rejects only when both fail; the caller then shows "no data".
 */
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

/**
 * Where to load a figure from. Live: the API route, by `name` (the server only accepts [a-z0-9_]). Offline: the
 * PNG that app.api.publish copied to /data/figures, by `file`. Both are URL-encoded.
 */
export function figureUrl(source: "live" | "static", name: string, file: string): string {
  return source === "live" ? `/api/figures/${encodeURIComponent(name)}.png` : `/data/figures/${encodeURIComponent(file)}`;
}

// ------------------------------------------------------------------------------------ runs
/** Accepts only a body with a `jobs` array; anything else (an HTML page from a proxy, say) means the endpoint is not really there. */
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

/**
 * /api/jobs when the Mac answers; otherwise the static /data/jobs.json, which throws if the publisher does not
 * write it. The copy lists the jobs but carries no runs and has runs disabled. `tryLive` false skips the API
 * when the page already knows it is offline.
 */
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

/**
 * Outcome of checkToken: `ok` (204), `wrong` (401), `limited` (429: this address was throttled after too many
 * wrong tokens), `disabled` (403: the server has no usable token, so runs are off) and `unreachable` (a network
 * error, a timeout or any other status).
 */
export type AuthResult = "ok" | "wrong" | "limited" | "disabled" | "unreachable";

/**
 * Asks the server whether `token` is accepted (POST /api/auth, which does nothing else). A wrong token counts
 * against the server's throttle (10 in 10 minutes per address), so call it once per submit, never per keystroke.
 */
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

/**
 * Outcome of startRun. `busy`: another job is running (409; the server's message names it). `unauthorized`:
 * the token was refused or throttled, or runs are disabled (401, 429 or 403), so the caller should lock.
 */
export type StartResult =
  | { kind: "started"; run: RunInfo }
  | { kind: "busy"; message: string }
  | { kind: "unauthorized" }
  | { kind: "error"; message: string };

/** The `detail` message of a FastAPI error body, or the bare HTTP status when there is none. */
async function detail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    return typeof body.detail === "string" ? body.detail : `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/** POST /api/jobs/{job}/runs. Never rejects: every outcome, a network failure included, is a StartResult. */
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

/** POST /api/runs/{id}/cancel. True if the server stopped the run; false if it had already ended (404), the token was refused or the server is unreachable. */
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
/**
 * Callbacks for streamRun. `onLine` gets each output line without its newline, and also the notice for lines
 * the server no longer holds; `onEnd` gets the final run record, once; `onError` is called only after the
 * retries are used up.
 */
export interface StreamHandlers {
  onLine: (line: string) => void;
  onEnd: (run: RunInfo) => void;
  onError: (message: string) => void;
}

/**
 * Parses `event:`/`data:` blocks from a text stream; `: comment` lines (keep-alive) are ignored. Chunks can end
 * anywhere, so text is buffered until a blank line completes an event. Only the fields app/api/server.py sends
 * (event, data, id) are handled; `retry:` is ignored.
 */
export class SseParser {
  private buf = "";
  constructor(private readonly emit: (event: string, data: string, id: string | null) => void) {}

  push(chunk: string): void {
    this.buf += chunk;
    for (;;) {
      // A blank line (LF or CRLF) ends an event.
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
    // Several data: lines make one multi-line payload (SSE spec); a block with none is a comment, such as the keep-alive.
    if (data.length > 0) this.emit(event, data.join("\n"), id);
  }
}

/**
 * Follows a run's output with fetch + ReadableStream (EventSource cannot send the Authorization
 * header). Resumes from the last line on a dropped connection. Resolves when the run ends, the
 * signal aborts, or the retries are used up.
 *
 * `from` is the absolute index of the first line wanted (0 = the start); the server skips the earlier ones.
 * There is no request timeout, since the response is meant to stay open (the server sends a keep-alive when
 * idle). Never rejects: failures reach `h.onError`.
 */
export async function streamRun(id: string, token: string, from: number, h: StreamHandlers, signal: AbortSignal): Promise<void> {
  let next = from;
  let ended = false;
  // Consecutive failed attempts: the wait before retrying grows 1 s, 2 s, 3 s, and the fourth failure gives up.
  let failures = 0;
  while (!ended && !signal.aborted) {
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(id)}/stream?start=${next}`, {
        headers: { ...bearer(token), Accept: "text/event-stream" },
        signal,
        cache: "no-store",
      });
      // Runs.tsx recognises a refused token by this exact message.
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
          // The server's buffer already dropped lines before the first one it can send; show the hole in the output.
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
