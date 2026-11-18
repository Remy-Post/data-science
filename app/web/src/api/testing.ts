import { COMPANY_KEYS, isCompanyName, REQUIRED_KEYS, type ResourceName } from "./resources";

/** 27 weekdays from Nov 4, 2026: a window whose `sessions` matches its list (holidays do not matter to the checks). */
const SESSION_DATES = Array.from({ length: 27 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 10, 4));
  let left = i;
  while (left > 0 || d.getUTCDay() % 6 === 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() % 6 !== 0) left -= 1;
  }
  return d.toISOString().slice(0, 10);
});

/** Smallest values that pass the nested checks of the payloads the charts read. */
const EMPTY: Partial<Record<ResourceName, Record<string, unknown>>> = {
  live: { provisional: false, warnings: [], reports: [], scoreboard: { keys: [], common: { n: 0, n_unconfirmed: 0, n_scored: 0, excluded: [], mae: { B0: null, v0: null, implied: null } }, own: { B0: { n: 0, n_unconfirmed: 0, mae: null }, v0: { n: 0, n_unconfirmed: 0, mae: null }, implied: { n: 0, n_unconfirmed: 0, mae: null } } }, running_error: [], upcoming: [] },
  meta: { live_window: { start: "2026-11-04", end: "2026-12-11", today: "2026-11-14", sessions: 27, sessions_done: 8, session_dates: SESSION_DATES }, models: [] },
  validation: { regression: [], tests: [], live_model_rows: null },
  // Every job is always present (the API's rule); with no history to read, and the sections empty.
  health: {
    events: { filings: null, events: null, companies: null, timing_agree_rate: null, session_counts: null },
    prices: { files: 0, market_last: null, by_last_date: {}, old: [] },
    alpha_vantage: { have: 0, universe: 0, missing: [], newest_calendar: null },
    snapshots: [],
    jobs: Object.fromEntries(["options-snapshot", "daily-data", "sec-collect"].map((k) => [k, { sha: null, committed: null, subject: null, recent: [], scheduled: k !== "sec-collect", cron: [], history_available: false }])),
    processed: { rebuild_needed: false, stale_tickers: [], table_present: true },
    provenance: [],
  },
  events: { tickers: [], n: 0, date: [], ticker_index: [], abs_move: [], tech: [], split: [], session: [], unmeasured: 0 },
  surface: { meta: { sessions: [] }, tickers: [] },
};

/** The nested fields every company payload must have for the charts that read it. */
const COMPANY_EMPTY: Record<string, unknown> = { ticker: "TEST", company: "Test Inc.", price_paths: { days: [], paths: [] }, events: [], live: [], upcoming: [], implied_history: null };

/** A JSON body that passes the client's payload check for `name`: the envelope, every required field, `over` on top. */
export function payload(name: ResourceName, over: Record<string, unknown> = {}): Record<string, unknown> {
  const keys: readonly string[] = isCompanyName(name) ? COMPANY_KEYS : REQUIRED_KEYS[name];
  return { ...Object.fromEntries(keys.map((key) => [key, null])), ...(isCompanyName(name) ? COMPANY_EMPTY : (EMPTY[name] ?? {})), generated_at_utc: "2026-11-14T15:00:00Z", source: "live", data_as_of: null, ...over };
}
