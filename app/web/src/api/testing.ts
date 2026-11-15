import { COMPANY_KEYS, isCompanyName, REQUIRED_KEYS, type ResourceName } from "./resources";

/** Smallest values that pass the nested checks of the payloads the charts read. */
const EMPTY: Partial<Record<ResourceName, Record<string, unknown>>> = {
  live: { provisional: false, warnings: [], reports: [], scoreboard: { keys: [], common: { n: 0, n_unconfirmed: 0, n_scored: 0, excluded: [], mae: { B0: null, v0: null, implied: null } }, own: { B0: { n: 0, n_unconfirmed: 0, mae: null }, v0: { n: 0, n_unconfirmed: 0, mae: null }, implied: { n: 0, n_unconfirmed: 0, mae: null } } }, running_error: [], upcoming: [] },
  meta: { live_window: { start: "2026-11-04", end: "2026-12-11", today: "2026-11-14", sessions: 27, sessions_done: 8 }, models: [] },
  validation: { regression: [], tests: [] },
};

/** A JSON body that passes the client's payload check for `name`: the envelope, every required field, `over` on top. */
export function payload(name: ResourceName, over: Record<string, unknown> = {}): Record<string, unknown> {
  const keys: readonly string[] = isCompanyName(name) ? COMPANY_KEYS : REQUIRED_KEYS[name];
  return { ...Object.fromEntries(keys.map((key) => [key, null])), ...(EMPTY[name] ?? {}), generated_at_utc: "2026-11-14T15:00:00Z", source: "live", data_as_of: null, ...over };
}
