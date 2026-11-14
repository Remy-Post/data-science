import { COMPANY_KEYS, isCompanyName, REQUIRED_KEYS, type ResourceName } from "./resources";

/** A JSON body that passes the client's payload check for `name`: the envelope plus every required field (null), with `over` on top. */
export function payload(name: ResourceName, over: Record<string, unknown> = {}): Record<string, unknown> {
  const keys: readonly string[] = isCompanyName(name) ? COMPANY_KEYS : REQUIRED_KEYS[name];
  return { ...Object.fromEntries(keys.map((key) => [key, null])), generated_at_utc: "2026-11-14T15:00:00Z", source: "live", data_as_of: null, ...over };
}
