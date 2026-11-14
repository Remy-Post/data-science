// Data client: the live API first, the static copy second.
//
//   live     GET /api/v1/<name>          (FastAPI on the project Mac, through the tunnel)
//   offline  GET /data/v1/<name>.json    (the copy pushed to the server every five minutes)
//
// The live attempt is accepted only when it answers 2xx with JSON. A sleeping Mac (502 from the relay), a
// network error, a timeout or an HTML fallback page all count as "not live" and trigger the offline copy.
// The worst case before an error shows is LIVE_TIMEOUT_MS + OFFLINE_TIMEOUT_MS (10 s).

import { isUsableTime, parseCalendarDate, parseInstant } from "../lib/format";

/**
 * Where the figures came from. `last-live` is data the live API served earlier, kept on screen because the API
 * has stopped answering and the offline copy is not newer: it is not "live" any more and is never labelled so.
 */
export type ApiSource = "live" | "offline" | "last-live";

export type ApiResult<T> = {
  data: T;
  source: ApiSource;
  /** When the API built the payload: its own `generated_at_utc`. Null when the payload has none. */
  generatedAt: string | null;
  /** The moment the figures describe: its own `data_as_of` (a timestamp or a calendar date). Null when absent. */
  dataAsOf: string | null;
};

export class ApiError extends Error {
  readonly status: number | null;
  readonly attempts: readonly string[];
  constructor(message: string, status: number | null, attempts: readonly string[]) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.attempts = attempts;
  }
}

type FetchOptions = {
  signal?: AbortSignal;
  liveTimeoutMs?: number;
  offlineTimeoutMs?: number;
  fetchImpl?: typeof fetch;
};

export const LIVE_TIMEOUT_MS = 4000;
export const OFFLINE_TIMEOUT_MS = 6000;

export const livePath = (name: string) => `/api/v1/${name}`;
export const offlinePath = (name: string) => `/data/v1/${name}.json`;

function validName(name: string): boolean {
  return /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(name) && !name.split("/").some((part) => part === "." || part === "..");
}

/** A field of the payload that is a usable time (an ISO timestamp with a zone, or a calendar date), or null. Never guessed from HTTP headers. */
function payloadTime(data: unknown, field: string): string | null {
  if (typeof data !== "object" || data === null || !(field in data)) return null;
  const value = (data as Record<string, unknown>)[field];
  return typeof value === "string" && isUsableTime(value) ? value : null;
}

/**
 * A signal that aborts when `parent` does or after `ms`. Built by hand: `AbortSignal.any` and
 * `AbortSignal.timeout` are missing in older Safari, and a throw there would skip the offline fallback.
 */
function limited(parent: AbortSignal | undefined, ms: number): { signal: AbortSignal; release: () => void } {
  const controller = new AbortController();
  const onParent = () => {
    controller.abort(parent?.reason);
  };
  if (parent?.aborted) onParent();
  else parent?.addEventListener("abort", onParent, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new DOMException("The request timed out", "TimeoutError"));
  }, ms);
  return {
    signal: controller.signal,
    release: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParent);
    },
  };
}

async function attempt<T>(url: string, source: ApiSource, fetchImpl: typeof fetch, parent: AbortSignal | undefined, ms: number): Promise<ApiResult<T>> {
  const { signal, release } = limited(parent, ms);
  try {
    const response = await fetchImpl(url, { signal, headers: { Accept: "application/json" } });
    if (!response.ok) throw new ApiError(`${url} answered ${response.status}`, response.status, [url]);
    const type = response.headers.get("content-type") ?? "";
    if (!type.includes("json")) throw new ApiError(`${url} did not answer JSON (${type || "no content type"})`, response.status, [url]);
    const body: unknown = await response.json();
    return { data: body as T, source, generatedAt: payloadTime(body, "generated_at_utc"), dataAsOf: payloadTime(body, "data_as_of") };
  } finally {
    release();
  }
}

/** Fetch `name` (such as `meta`, `live` or `companies/NVDA`) from the live API, falling back to the offline copy. */
export async function fetchResource<T>(name: string, options: FetchOptions = {}): Promise<ApiResult<T>> {
  if (!validName(name)) throw new ApiError(`Not a resource name: ${name}`, null, []);
  const fetchImpl = options.fetchImpl ?? fetch;
  const { signal } = options;

  let liveFailure: unknown;
  try {
    return await attempt<T>(livePath(name), "live", fetchImpl, signal, options.liveTimeoutMs ?? LIVE_TIMEOUT_MS);
  } catch (error) {
    // The caller leaving (route change, unmount) is not a reason to fall back.
    if (signal?.aborted) throw error;
    liveFailure = error;
  }

  try {
    return await attempt<T>(offlinePath(name), "offline", fetchImpl, signal, options.offlineTimeoutMs ?? OFFLINE_TIMEOUT_MS);
  } catch (offlineFailure) {
    if (signal?.aborted) throw offlineFailure;
    const status = offlineFailure instanceof ApiError ? offlineFailure.status : null;
    const reasons = [liveFailure, offlineFailure].map((e) => (e instanceof Error ? e.message : String(e)));
    throw new ApiError(`Could not load ${name}: ${reasons.join("; ")}`, status, [livePath(name), offlinePath(name)]);
  }
}

function momentOf(value: string | null): number {
  const d = value === null ? null : (parseInstant(value) ?? parseCalendarDate(value));
  return d ? d.getTime() : Number.NaN;
}

/**
 * Is `next` strictly newer than `previous`? Compared by `data_as_of` (usually a date, so ties are common) and,
 * on a tie, by `generated_at_utc`. Unknown times are never "newer".
 */
function isNewer<T>(next: ApiResult<T>, previous: ApiResult<T>): boolean {
  const [a, b] = [momentOf(next.dataAsOf), momentOf(previous.dataAsOf)];
  if (!Number.isNaN(a) && !Number.isNaN(b) && a !== b) return a > b;
  const [c, d] = [momentOf(next.generatedAt), momentOf(previous.generatedAt)];
  return !Number.isNaN(c) && !Number.isNaN(d) && c > d;
}

/**
 * What a refetch should keep. Live data always wins. An offline copy replaces what is on screen only when it
 * is strictly newer; otherwise the data already shown stays, relabelled `last-live` if it came from the live API
 * (the API has just stopped answering, so it is no longer "live").
 */
export function preferNewer<T>(previous: ApiResult<T> | undefined, next: ApiResult<T>): ApiResult<T> {
  if (!previous || next.source === "live" || previous.source === "offline") return next;
  if (isNewer(next, previous)) return next;
  return previous.source === "live" ? { ...previous, source: "last-live" } : previous;
}

/** The previous data, relabelled for a refetch that failed outright: shown, not "live". */
export function keepAfterFailure<T>(previous: ApiResult<T>): ApiResult<T> {
  return previous.source === "live" ? { ...previous, source: "last-live" } : previous;
}
