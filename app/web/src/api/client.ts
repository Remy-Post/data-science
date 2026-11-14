// Data client: the live API first, the static copy second.
//
//   live     GET /api/v1/<name>          (FastAPI on the project Mac, through the tunnel)
//   offline  GET /data/v1/<name>.json    (the copy pushed to the server every five minutes)
//
// The live attempt is accepted only when it answers 2xx with JSON. A sleeping Mac (502 from the relay), a
// network error, a timeout or an HTML fallback page all count as "not live" and trigger the offline copy.
// The worst case before an error shows is LIVE_TIMEOUT_MS + OFFLINE_TIMEOUT_MS (10 s).

export type ApiSource = "live" | "offline";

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

/** A string field of the payload that is a usable time, or null. Times are never guessed from HTTP headers. */
function payloadTime(data: unknown, field: string): string | null {
  if (typeof data !== "object" || data === null || !(field in data)) return null;
  const value = (data as Record<string, unknown>)[field];
  return typeof value === "string" && value !== "" && !Number.isNaN(Date.parse(value)) ? value : null;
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

/**
 * What a refetch should keep: live data on screen is never replaced by an offline copy that is not newer
 * (a copy pushed every five minutes is usually older than what the API just served). Unknown times count
 * as "not newer".
 */
export function preferNewer<T>(previous: ApiResult<T> | undefined, next: ApiResult<T>): ApiResult<T> {
  if (!previous || next.source === "live" || previous.source !== "live") return next;
  const time = (r: ApiResult<T>) => Date.parse(r.dataAsOf ?? r.generatedAt ?? "");
  const [before, after] = [time(previous), time(next)];
  return !Number.isNaN(before) && !Number.isNaN(after) && after > before ? next : previous;
}
