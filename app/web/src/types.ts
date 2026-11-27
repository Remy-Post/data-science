// Shapes of the JSON served by app/api (see app/api/data.py). Nullable wherever the Python can emit None.
// Moves, errors and shares are fractions (0.075 = 7.5%); pct_mae_vs_b0 is the exception, already in percent.

export type Source = "live" | "static";
/** The literals are the known values; the trailing `string` keeps an unexpected one from breaking the type (and makes the union plain `string`). */
export type Session = "pre_market" | "after_close" | "intraday" | string;
/**
 * `scored`: the realized move is known. `bar missing`: the market has already closed on the reaction day but the
 * company's price file has no bar for it yet (data is late). `pending`: the reaction day has not happened.
 */
export type EventStatus = "scored" | "pending" | "bar missing";

export interface CommitInfo {
  sha: string;
  committed: string;
  subject: string;
}

export interface Meta {
  generated_at_utc: string;
  commit: CommitInfo | null;
}

export interface LiveWindow {
  start: string;
  end: string;
  /** Today's date in New York, the zone of report dates; not the browser's date. */
  today: string;
  /** Trading sessions in the window. */
  sessions: number;
  /** Sessions strictly before `today`, so a session that is under way is not counted. */
  sessions_done: number;
}

export interface LiveScore {
  n_scored: number;
  n_registered: number;
  /** Mean absolute error per model (B0, v0) plus "implied"; null until a report is scored. */
  mae: Record<string, number | null>;
}

export interface LiveEvent {
  ticker: string;
  report_date: string;
  expected_session: Session;
  expected_reaction_day: string;
  /** The move implied by the options at prediction time; null when none was available. */
  implied: number | null;
  /** Last close in the price files when the prediction was made. */
  asof_close_date: string | null;
  /** When the report's first prediction row was created (the earliest `created_at_utc` counts). */
  registered_at_utc: string | null;
  /** Predicted |move| per model name (B0, v0). */
  predictions: Record<string, number | null>;
  /** Predicted big-move flag (0 or 1) per model name. */
  big_move: Record<string, number | null>;
  /** The registration notes joined with "; " (for example that the price file was behind); "" if none. */
  notes: string;
  /** Realized |move|; null until the reaction-day bar is in the price file. */
  realized: number | null;
  status: EventStatus;
}

export interface UpcomingReport {
  ticker: string;
  report_date: string;
  expected_session: Session;
  session_source: string;
  expected_reaction_day: string;
  registered: boolean;
}

export interface LiveSection {
  window: LiveWindow;
  models: string[];
  score: LiveScore;
  events: LiveEvent[];
  upcoming: UpcomingReport[];
}

export interface RegressionRow {
  model: string;
  family: string;
  feature_set: string;
  n: number;
  mae: number | null;
  rmse: number | null;
  r2: number | null;
  /** Percent (already x100): -0.99 means 1.0% lower MAE than B0. */
  pct_mae_vs_b0: number | null;
  /** Share of events where this model's absolute error is below B0's (a tie is not a win); null for B0. */
  share_beats_b0: number | null;
  /** p-value of the paired t-test against B0. */
  t_p: number | null;
}

export interface ClassificationRow {
  model: string;
  family: string;
  feature_set: string;
  n: number;
  accuracy: number | null;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  roc_auc: number | null;
}

export interface TestRow {
  family: string;
  test: string;
  comparison: string;
  n: number | null;
  mean_diff: number | null;
  p_value: number | null;
  p_holm: number | null;
  effect_size_name: string | null;
  effect_size: number | null;
  note: string | null;
}

export interface ClassBalanceRow {
  split: string;
  tech: string;
  n: number;
  big_move_rate: number | null;
}

export interface FigureInfo {
  name: string;
  title: string;
  file: string;
}

export interface ResultsSection {
  split: string;
  regression: RegressionRow[];
  classification: ClassificationRow[];
  tests: TestRow[];
  class_balance: ClassBalanceRow[];
  selected: unknown;
  figures: FigureInfo[];
}

export interface EventsSummary {
  filings?: number | null;
  events?: number | null;
  companies?: number | null;
  timing_agree_rate?: number | null;
  session_counts?: Record<string, number> | null;
}

export interface PriceFreshness {
  files: number;
  /** The newest date in the QQQ price file: the newest bar any company file can have. */
  market_last: string | null;
  /** Number of price files per last date. */
  by_last_date: Record<string, number>;
  /** Files whose last date is more than 5 business days before `market_last`. */
  old: { ticker: string; last: string }[];
}

export interface AlphaVantageCoverage {
  have: number;
  universe: number;
  missing: string[];
  /** File name, `calendar_YYYY-MM-DD.csv`. */
  newest_calendar: string | null;
}

export interface SnapshotRun {
  run_id: string;
  /** What started the run: "schedule", "push" or "workflow_dispatch" (GitHub's name for a manual run). */
  trigger: string;
  started_utc: string;
  /** Tickers whose option chain was fetched ok, out of `total` tried. */
  ok: number;
  total: number;
  folder: string;
}

export interface JobCommit {
  sha: string;
  committed: string;
  subject: string;
}

export interface ProvenanceRow {
  dataset: string;
  retrieved_at_utc: string | null;
  source: string | null;
  rows: number | null;
}

export interface HealthSection {
  events: EventsSummary;
  prices: PriceFreshness;
  alpha_vantage: AlphaVantageCoverage;
  snapshots: SnapshotRun[];
  /** Newest commit per scheduled job, keyed by job name; a job with no commit in the last 10 days is absent. */
  jobs: Record<string, JobCommit>;
  /** Stale tickers have an Alpha Vantage history that arrived after data/processed was built. */
  processed: { rebuild_needed: boolean; stale_tickers: string[] };
  provenance: ProvenanceRow[];
}

export interface Snapshot {
  meta: Meta;
  live: LiveSection;
  results: ResultsSection;
  health: HealthSection;
  /** Set by the server and the publisher, and again by api.ts from the URL that answered. */
  source: Source;
  /** False on the offline copy, and on a server that has no usable run token. */
  runs_enabled: boolean;
}

// ---- runs API (app/api/server.py, app/api/jobs.py)
export interface JobInfo {
  id: string;
  title: string;
  about: string;
  command: string;
}

/** "cancelled" and "timed out" are set when the stop is requested; the process may still be exiting (see `ended_utc`). */
export type RunStatus = "running" | "ok" | "failed" | "cancelled" | "timed out";

export interface RunInfo {
  id: string;
  job: string;
  title: string;
  started_utc: string;
  /** Null until the process has exited, which can be after the status already says cancelled or timed out. */
  ended_utc: string | null;
  status: RunStatus;
  exit_code: number | null;
  /** Lines the job has written so far, the ones the server dropped included. */
  lines: number;
}

export interface JobsResponse {
  jobs: JobInfo[];
  runs: RunInfo[];
  runs_enabled: boolean;
}

export type View = "live" | "results" | "data" | "runs";
