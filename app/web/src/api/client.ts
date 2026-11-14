// Data client: the live API first, the static copy second.
//
//   live     GET /api/v1/<name>          (FastAPI on the project Mac, through the tunnel)
//   offline  GET /data/v1/<name>.json    (the copy pushed to the server every five minutes)
//
// The live attempt is accepted only when it answers 2xx with JSON. A sleeping Mac (502 from the relay), a
// network error, a timeout or an HTML fallback page all count as "not live" and trigger the offline copy.

export type ApiSource = "live" | "offline";

export type ApiResult<T> = {
  data: T;
  source: ApiSource;
  /** When the payload was generated (ISO 8601): the payload's own `generated_at` when it has one, else the
   *  response's `Last-Modified` (offline) or `Date` (live) header, else null. */
  generatedAt: string | null;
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
  /** Give up on the live API after this long and use the offline copy (ms). */
  liveTimeoutMs?: number;
  fetchImpl?: typeof fetch;
};

const DEFAULT_LIVE_TIMEOUT_MS = 8000;

export const livePath = (name: string) => `/api/v1/${name}`;
export const offlinePath = (name: string) => `/data/v1/${name}.json`;

function validName(name: string): boolean {
  return /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(name) && !name.split("/").some((part) => part === "." || part === "..");
}

function toIso(header: string | null): string | null {
  if (!header) return null;
  const t = Date.parse(header);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function payloadTime(data: unknown): string | null {
  if (typeof data === "object" && data !== null && "generated_at" in data) {
    const value = data.generated_at;
    if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  }
  return null;
}

async function attempt<T>(
  url: string,
  source: ApiSource,
  fetchImpl: typeof fetch,
  signal: AbortSignal | undefined,
): Promise<ApiResult<T>> {
  const response = await fetchImpl(url, { signal: signal ?? null, headers: { Accept: "application/json" } });
  if (!response.ok) throw new ApiError(`${url} answered ${response.status}`, response.status, [url]);
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("json")) throw new ApiError(`${url} did not answer JSON (${type || "no content type"})`, response.status, [url]);
  const body: unknown = await response.json();
  const data = body as T;
  const header = source === "offline" ? response.headers.get("last-modified") : response.headers.get("date");
  return { data, source, generatedAt: payloadTime(data) ?? toIso(header) };
}

/** Fetch `name` (such as `meta`, `live` or `companies/NVDA`) from the live API, falling back to the offline copy. */
export async function fetchResource<T>(name: string, options: FetchOptions = {}): Promise<ApiResult<T>> {
  if (!validName(name)) throw new ApiError(`Not a resource name: ${name}`, null, []);
  const fetchImpl = options.fetchImpl ?? fetch;
  const { signal } = options;

  const liveSignal = AbortSignal.any([
    ...(signal ? [signal] : []),
    AbortSignal.timeout(options.liveTimeoutMs ?? DEFAULT_LIVE_TIMEOUT_MS),
  ]);

  let liveFailure: unknown;
  try {
    return await attempt<T>(livePath(name), "live", fetchImpl, liveSignal);
  } catch (error) {
    // The caller leaving (route change, unmount) is not a reason to fall back.
    if (signal?.aborted) throw error;
    liveFailure = error;
  }

  try {
    return await attempt<T>(offlinePath(name), "offline", fetchImpl, signal);
  } catch (offlineFailure) {
    if (signal?.aborted) throw offlineFailure;
    const status = offlineFailure instanceof ApiError ? offlineFailure.status : null;
    const reasons = [liveFailure, offlineFailure].map((e) => (e instanceof Error ? e.message : String(e)));
    throw new ApiError(`Could not load ${name}: ${reasons.join("; ")}`, status, [livePath(name), offlinePath(name)]);
  }
}
