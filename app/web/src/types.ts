// Shapes of the JSON served by app/api (see app/api/data.py). Nullable wherever the Python can emit None.

export type Source = "live" | "static";
export type Session = "pre_market" | "after_close" | "intraday" | string;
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
  today: string;
  sessions: number;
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
  implied: number | null;
  asof_close_date: string | null;
  registered_at_utc: string | null;
  predictions: Record<string, number | null>;
  big_move: Record<string, number | null>;
  notes: string;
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
  share_beats_b0: number | null;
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
  market_last: string | null;
  by_last_date: Record<string, number>;
  old: { ticker: string; last: string }[];
}

export interface AlphaVantageCoverage {
  have: number;
  universe: number;
  missing: string[];
  newest_calendar: string | null;
}

export interface SnapshotRun {
  run_id: string;
  trigger: string;
  started_utc: string;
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
  jobs: Record<string, JobCommit>;
  processed: { rebuild_needed: boolean; stale_tickers: string[] };
  provenance: ProvenanceRow[];
}

export interface Snapshot {
  meta: Meta;
  live: LiveSection;
  results: ResultsSection;
  health: HealthSection;
  source: Source;
  runs_enabled: boolean;
}

// ---- runs API (app/api/server.py, app/api/jobs.py)
export interface JobInfo {
  id: string;
  title: string;
  about: string;
  command: string;
}

export type RunStatus = "running" | "ok" | "failed" | "cancelled" | "timed out";

export interface RunInfo {
  id: string;
  job: string;
  title: string;
  started_utc: string;
  ended_utc: string | null;
  status: RunStatus;
  exit_code: number | null;
  lines: number;
}

export interface JobsResponse {
  jobs: JobInfo[];
  runs: RunInfo[];
  runs_enabled: boolean;
}

export type View = "live" | "results" | "data" | "runs";
