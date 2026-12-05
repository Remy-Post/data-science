"""Response models of API v1. They are the contract: `python -m app.api.v1.schema` turns them into
`openapi.json`, and the web app generates its TypeScript types from that file.

Conventions
  * Every move, error and implied move is a fraction of the price: 0.062 = 6.2 %.
  * Dates are `YYYY-MM-DD`; timestamps are UTC ISO strings ending in `Z`.
  * Every payload has `generated_at_utc` (when this response was assembled or last checked against its
    inputs) and `data_as_of` (the last trading session, as a New York date, that its data covers: the same
    meaning in every payload), so a stale copy can be told from a fresh one.
  * Nothing has a default value, so every field is present in every payload; a value that can be
    missing is typed `X | None` and is `null` then.
  * The outcome-derived fields (realized moves, errors) of the live test are display values and
    are marked `provisional`; the official scorer is separate.
"""
from __future__ import annotations

from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

Source = Literal["live", "static"]
Session = Literal["pre_market", "intraday", "after_close"]
Status = Literal["scored", "bar missing", "pending"]
Basis = Literal["filing", "calendar"]
Split = Literal["train", "val", "test"]
Date = date      # alias: EventsPayload has a field called `date`


class ErrorBody(BaseModel):
    """Body of every error response (FastAPI's default shape)."""
    model_config = ConfigDict(json_schema_serialization_defaults_required=True, extra="forbid")
    detail: str = Field(description="Plain-language reason; never a path or a stack trace.")


class Base(BaseModel):
    model_config = ConfigDict(json_schema_serialization_defaults_required=True, extra="forbid")


# ------------------------------------------------------------------------------------ meta
class Commit(Base):
    sha: str = Field(description="Short git hash of the checkout the API runs from.")
    committed: str = Field(description="Commit time, ISO 8601 with offset.")
    subject: str = Field(description="First line of the commit message.")


class ModelInfo(Base):
    key: str = Field(description="Key used in every `predictions`, `mae` and `scoreboard` object: 'B0', 'v0', 'implied'.")
    label: str = Field(description="Short plain name for the interface.")
    description: str = Field(description="One plain-language line saying what the number is.")
    kind: Literal["baseline", "model", "market"] = Field(description="baseline = a stock's own history, model = a fitted model, market = the options market.")
    version: str | None = Field(description="Version tag written with each locked prediction; null for the options market.")
    frozen_on: date | None = Field(description="Day the model was frozen, before the live test started; null for the options market.")


class LiveWindow(Base):
    start: date = Field(description="First report date of the live test.")
    end: date = Field(description="Last report date of the live test.")
    today: date = Field(description="Today in New York.")
    sessions: int = Field(description="Trading sessions in the window: the length of `session_dates`.")
    session_dates: list[date] = Field(description="The window's trading sessions in date order, from the project's trading calendar (weekdays minus the NYSE holidays; a closed day such as Thanksgiving is not listed). Use this list instead of deriving a calendar.")
    sessions_done: int = Field(description="Trading sessions before today.")


class LiveProgress(Base):
    reports_locked: int = Field(description="Reports with a locked prediction.")
    reports_scored: int = Field(description="Reports whose reaction-day move is known.")
    reports_pending: int = Field(description="Locked reports still waiting for their outcome.")
    reports_upcoming: int = Field(description="Calendar reports from today to the end of the window.")


class Meta(Base):
    generated_at_utc: str = Field(description="When this payload was built (UTC).")
    source: Source = Field(description="'live' from the API, 'static' from the offline copy.")
    data_as_of: date | None = Field(description="Last trading session (New York date) the data in this payload covers: the newest price bar.")
    commit: Commit | None = Field(description="Commit the data was built from; null when git is unavailable.")
    data_through: date | None = Field(description="Date of the newest price bar (QQQ).")
    live_window: LiveWindow
    progress: LiveProgress
    models: list[ModelInfo] = Field(description="The predictors compared in the live test, in display order.")


# ------------------------------------------------------------------------------------ live
class LivePricePoint(Base):
    day: int = Field(description="Trading-day offset from `reaction_day`: 0 is the reaction day, -1 the last close before the report.")
    date: Date = Field(description="The session's date (New York).")
    close: float | None = Field(description="Adjusted close indexed so the last close before the report (day -1) is 100; null when that day has no bar or no price.")


class LiveReport(Base):
    ticker: str
    company: str | None = Field(description="Company name from config/universe.csv.")
    report_date: date = Field(description="Report date as expected when the prediction was locked.")
    session: Session = Field(description="Expected session of the release: pre_market, intraday or after_close.")
    session_source: str | None = Field(description="Where the session came from: 'av_calendar' or 'history'.")
    locked_at_utc: str = Field(description="Earliest `created_at_utc` of the report's predictions: the moment it was locked.")
    asof_close_date: date | None = Field(description="Last close the predictions could see.")
    predictions: dict[str, float | None] = Field(description="Predicted absolute move per model key ('B0', 'v0'); fraction of price. A model that did not predict this report is null.")
    big_move: dict[str, int | None] = Field(description="Each model's big-move flag (1 = predicts a big move).")
    implied: float | None = Field(description="Move priced into options at prediction time; fraction of price.")
    notes: str
    reaction_day_expected: date = Field(description="Reaction day implied by the expected date and session.")
    reaction_day_filed: date | None = Field(description="Reaction day implied by the Item 2.02 8-K acceptance time, when such a filing is on file after the lock and within 4 days of the expected date; else null.")
    filing_accepted_utc: str | None = Field(description="Acceptance time of that 8-K (UTC); null when reaction_day_filed is null.")
    reaction_day: date = Field(description="The reaction day the realized move is measured on: reaction_day_filed when known, else reaction_day_expected.")
    realized: float | None = Field(description="Absolute adjusted close-to-close move on `reaction_day`; fraction of price. Null until the bar exists. Provisional.")
    realized_basis: Basis = Field(description="'filing' when `reaction_day` comes from the SEC filing, 'calendar' when it is the expected day.")
    confirmed: bool = Field(description="True when `reaction_day` is confirmed by the company's SEC filing (`realized_basis` = 'filing'); false when it is the calendar's day.")
    basis_note: str | None = Field(description="Why the day is not confirmed (null when confirmed): a documented 6-K filer with no Item 2.02 data, no 8-K for the company in the project's data, an 8-K that predates the lock and so cannot count, an unreadable filing row that may be the company's, or an 8-K not on file yet.")
    status: Status = Field(description="scored = realized move known; bar missing = the market closed that day but the price file lags; pending = the reaction day has not happened.")
    price_path: list[LivePricePoint] | None = Field(description="Adjusted closes for trading days -20 to +3 around `reaction_day`, in day order, from the Tiingo price files, indexed so day -1 (the last close before the report) is 100. A day without a bar has `close` null. The list stops at the newest price bar on file (the ticker's or the market's), so a report not yet scored ends early and one whose day +3 has not happened ends at the last day that has. Null (the whole field) when the day -1 bar is missing, which includes a reaction day whose day -1 has not closed yet.")
    sigma20: float | None = Field(description="What the models saw: the standard deviation (ddof 1) of the 20 daily returns up to `asof_close_date`, a fraction of price, as recorded with the locked prediction (`sigma20_asof` in predictions.csv, from the project's `src.live.sigma20_asof`). That close can be 1 to 3 sessions before the last close before the report, so for the typical day around that close use `sigma20_preclose`. Null when fewer than 20 returns existed.")
    sigma20_preclose: float | None = Field(description="The same 20-session standard deviation of daily returns, a fraction of price, but ending at the last close before the report (day -1 of `price_path`), computed from the price files with the project's own `src.labels.trailing_sd`. This is the typical day to draw around that close; `sigma20` is what the models saw. Null when any of the 21 closes it needs is missing, including when that close has not happened yet.")
    results_day: Date | None = Field(description="New York calendar day the results came out: the acceptance time of the Item 2.02 8-K behind `reaction_day_filed`. Null when `reaction_day_filed` is null. Can be a weekend or holiday.")
    results_session: Session | None = Field(description="Part of that day the results came out (pre_market, intraday, after_close), by the project's calendar rules (`src.tradingcal.session_of`; a weekend or holiday release is pre_market). Null when `reaction_day_filed` is null.")


class ExcludedReport(Base):
    ticker: str
    report_date: date
    missing: list[str] = Field(description="Model keys without a prediction for this report.")


class CommonScore(Base):
    n: int = Field(description="Scored reports that every model and the implied move predicted.")
    n_unconfirmed: int = Field(description="How many of those rest on the calendar's reaction day (no SEC filing confirms it). They are included in the scores.")
    n_scored: int = Field(description="All scored reports.")
    excluded: list[ExcludedReport] = Field(description="Scored reports left out because at least one predictor is missing.")
    mae: dict[str, float | None] = Field(description="Mean absolute error per key on the common set; fraction of price. Null when n = 0.")


class OwnScore(Base):
    n: int = Field(description="Scored reports this predictor predicted.")
    n_unconfirmed: int = Field(description="How many of those rest on the calendar's reaction day. They are included in the score.")
    mae: float | None = Field(description="Mean absolute error on those reports; fraction of price.")


class Scoreboard(Base):
    keys: list[str] = Field(description="Predictor keys in display order: the models, then 'implied'.")
    common: CommonScore
    own: dict[str, OwnScore] = Field(description="Per key, on every scored report that predictor has.")


class RunningPoint(Base):
    reaction_day: date
    n: int = Field(description="Common-set reports scored up to and including this day.")
    mae: dict[str, float] = Field(description="Cumulative mean absolute error per key on the common set so far; fraction of price.")


class UpcomingReport(Base):
    ticker: str
    company: str | None
    report_date: date
    session: Session
    session_source: str
    reaction_day_expected: date
    registered: bool = Field(description="True when a prediction is already locked.")
    expected_release_passed: bool = Field(description="True when, at `generated_at_utc`, the report's expected release time had passed, so its results may already be out (the report may then simply be waiting for its filing or its price bar). The project's own rule (`src.live.release_deadline`, the one that stops a late prediction): an after-close report from 16:00 New York on the report date (13:00 on an early-close day), a pre-market report from 06:00 New York on the report date, an intraday report from 09:30; a report date that is not a trading day uses the same clock times. A fact of the build time: a client showing an older payload must not read it as current.")


class LivePayload(Base):
    generated_at_utc: str
    source: Source
    data_as_of: date | None = Field(description="Last trading session (New York date) the data in this payload covers: the newest price bar or the newest close a locked prediction saw.")
    provisional: Literal[True] = Field(description="Always true: the site shows display values; the official scorer is separate.")
    warnings: list[str] = Field(description="Input problems that did not stop the payload, e.g. malformed SEC filing rows that were skipped, with the companies they name. Empty when there are none.")
    reports: list[LiveReport] = Field(description="One record per locked report, newest report date first.")
    scoreboard: Scoreboard
    running_error: list[RunningPoint] = Field(description="One point per reaction day that scored a common-set report, in date order.")
    upcoming: list[UpcomingReport] = Field(description="Every remaining calendar report from today (New York) to the end of the live window, nothing cut off, in date then ticker order; the length is the count to show.")


# ------------------------------------------------------------------------------------ companies
class ClusterProfile(Base):
    cluster: int
    n_companies: int
    tech_share: float = Field(description="Share of tech companies, 0 to 1.")
    mean_abs_move: float = Field(description="Cluster mean of the companies' mean absolute earnings-day move; fraction of price.")
    mean_sigma20: float = Field(description="Cluster mean of the 20-day daily volatility before the report; fraction of price.")


class Company(Base):
    ticker: str
    company: str
    tech: bool = Field(description="Member of the Nasdaq-100 Technology index (config/universe.csv).")
    cluster: int | None = Field(description="k-means profile id (see `clusters`); null for companies without enough history.")
    n_events: int = Field(description="Past earnings events with a measured move (all splits; moves are descriptive).")
    mean_abs_move: float | None = Field(description="Mean absolute earnings-day move over those events; fraction of price.")
    in_live_window: bool = Field(description="Has a locked prediction or a calendar report inside the live window.")


class CompaniesPayload(Base):
    generated_at_utc: str
    source: Source
    data_as_of: date | None = Field(description="Last trading session (New York date) the data in this payload covers: the newest of the events' reaction days and the live payload's.")
    clusters: list[ClusterProfile]
    companies: list[Company]


class PastEvent(Base):
    report_date: date = Field(description="Release date in New York.")
    reaction_day: date
    session: Session
    move: float = Field(description="Signed adjusted close-to-close move; fraction of price (-0.04 = down 4 %).")
    abs_move: float = Field(description="Absolute move; fraction of price.")
    sigma20: float | None = Field(description="Standard deviation of daily returns over the 20 sessions before the report; fraction of price.")
    split: Split


class PricePath(Base):
    report_date: date
    reaction_day: date
    session: Session
    sigma20: float | None = Field(description="Standard deviation of daily returns over the 20 sessions before this report (labels.csv); fraction of price.")
    closes: list[float | None] = Field(description="Adjusted close for each entry of `PricePaths.days`, indexed to the pre-report close = 100; null where a bar is missing.")


class PricePaths(Base):
    days: list[int] = Field(description="Trading-day offsets from the reaction day: -20 .. +5. Day -1 is the pre-report close (= 100); day 0 is the reaction day.")
    paths: list[PricePath] = Field(description="The most recent events, newest first.")


class ImpliedHistory(Base):
    sessions: list[date] = Field(description="Snapshot sessions covered.")
    h_norm: list[float | None] = Field(description="Implied move per trading day on each session; fraction of price per day.")
    h_raw: list[float | None] = Field(description="Implied move to the front expiry; fraction of price.")
    dte: list[int | None] = Field(description="Trading sessions to that expiry.")
    quality: list[Literal["quotes", "theo"] | None]
    null_reason: list[str | None]


class CompanyPayload(Base):
    generated_at_utc: str
    source: Source
    data_as_of: date | None = Field(description="Last trading session (New York date) the data in this payload covers: the newest of this company's last event reaction day, its last price bar and the live payload's.")
    ticker: str
    company: str
    tech: bool
    cluster: int | None
    n_events: int
    mean_abs_move: float | None = Field(description="Fraction of price.")
    events: list[PastEvent] = Field(description="Past earnings events with a measured move, newest first.")
    price_paths: PricePaths
    live: list[LiveReport] = Field(description="This company's locked live reports, newest first.")
    upcoming: list[UpcomingReport]
    implied_history: ImpliedHistory | None = Field(description="This company's row of the surface grid; null when the grid has none.")


# ------------------------------------------------------------------------------------ events
class EventsPayload(Base):
    generated_at_utc: str
    source: Source
    data_as_of: Date | None = Field(description="Last trading session (New York date) the data in this payload covers: the newest event's reaction day.")
    tickers: list[str] = Field(description="Ticker lookup for `ticker_index`.")
    n: int = Field(description="Number of events (length of every array below).")
    date: list[Date] = Field(description="Release date in New York.")
    ticker_index: list[int] = Field(description="Index into `tickers`.")
    abs_move: list[float] = Field(description="Absolute adjusted close-to-close earnings-day move; fraction of price.")
    tech: list[int] = Field(description="1 for a Nasdaq-100 Technology company, else 0.")
    split: list[Split] = Field(description="Chronological split by release date: train <= 2021-12-31, val <= 2023-12-31, test after.")
    session: list[Session]
    unmeasured: int = Field(description="Events left out because no clean move could be measured.")


# ------------------------------------------------------------------------------------ validation
class RegressionRow(Base):
    model: str
    family: str
    feature_set: str
    n: int
    mae: float | None = Field(description="Mean absolute error on the validation split (2022-2023); fraction of price.")
    r2: float | None
    pct_mae_vs_b0: float | None = Field(description="Percentage change of MAE against the baseline B0 (negative = better).")
    share_beats_b0: float | None = Field(description="Share of events where this model's error is below B0's, 0 to 1.")
    t_p: float | None = Field(description="p-value of the paired t-test against B0.")
    frozen_for_live_test: bool = Field(description="True for the row of the model that was frozen for the live test (derived from `models/<version>.json` and `selected_specs.json`; see `ValidationPayload.live_model_rows`). False for every other row, and for all rows when the frozen model's row cannot be derived.")


class ClassificationRow(Base):
    model: str
    family: str
    feature_set: str
    n: int
    accuracy: float | None
    precision: float | None
    recall: float | None
    roc_auc: float | None


class HypothesisTest(Base):
    family: str
    test: str
    comparison: str
    n: int | None
    mean_diff: float | None
    p_value: float | None
    note: str | None
    ci95_low: float | None = Field(description="Lower end of the 95 % confidence interval of `mean_diff` (paired t-tests only; fraction of price). Derived from mean_diff, p_value and n with Student t on n-1 degrees of freedom; null where it cannot be derived.")
    ci95_high: float | None = Field(description="Upper end of that interval; null with ci95_low.")


class ClassBalanceRow(Base):
    split: str
    tech: str
    n: int
    big_move_rate: float | None


class SelectedSpec(Base):
    family: str
    feature_set: str
    params: dict[str, Any]
    target: str
    winsorize: bool
    pca: float | None


class SelectedSpecs(Base):
    regression: dict[str, SelectedSpec]
    classification: dict[str, SelectedSpec]
    best_regression: str | None
    best_classification: str | None
    n_train: int | None
    n_val: int | None


class Figure(Base):
    name: str
    title: str
    file: str = Field(description="File name; served at /api/figures/{name}.png.")


class ValidationPayload(Base):
    generated_at_utc: str
    source: Source
    data_as_of: date | None = Field(description="Last trading session (New York date) the data in this payload covers: the newest reaction day among the validation-split events the tables score.")
    split: str = Field(description="Which split the tables score: validation (2022-2023). The test set is never read.")
    regression: list[RegressionRow]
    classification: list[ClassificationRow]
    tests: list[HypothesisTest]
    class_balance: list[ClassBalanceRow]
    selected: SelectedSpecs | None
    figures: list[Figure]
    live_model_rows: dict[str, str] | None = Field(description="Which `regression` row each live-test model corresponds to: live model id (a `key` of `Meta.models`, such as 'v0') to the row's `model` (such as 'linear_v0'). Derived from the project's own files (the frozen artifact's label and spec, checked against the selected specs; the baseline by its name); a live model with no derivable row is absent; null when no live model has one. The options market has no row.")
    per_report_predictions_available: bool = Field(description="False: src.evaluate writes summary tables only, so no per-report validation predictions exist to show.")


# ------------------------------------------------------------------------------------ report
class TestRun(Base):
    run_at_utc: str = Field(description="When the one final test run was made (UTC ISO).")
    n_fit_rows: int = Field(description="Train + validation rows the models were refit on before scoring the test set.")
    n_test_rows: int
    best_regression: str = Field(description="The regression model with the best VALIDATION score; the test score never selects.")
    scikit_learn: str


class ReportRegressionRow(RegressionRow):
    n_fit: int = Field(description="Rows the model was fitted on (0 for the baseline, which is computed from each stock's own history).")
    t_stat: float | None = Field(description="Paired t statistic of |error| against B0.")
    delta_mae_vs_b0: float | None = Field(description="MAE minus B0's MAE; fraction of price (negative = better).")


class ReportClassificationRow(ClassificationRow):
    n_fit: int
    threshold: float = Field(description="Decision threshold (probability, or the B0 rule's multiple).")
    n_positive: int
    tn: int
    fp: int
    fn: int
    tp: int


class ReportHypothesisTest(HypothesisTest):
    n2: int | None = Field(description="Second group's size (two-sample tests only).")
    statistic: float | None
    df: int | None


class RobustnessRow(Base):
    variant: str
    model: str
    n_fit: int
    n: int
    mae: float | None
    mae_b0: float | None
    pct_mae_vs_b0: float | None
    r2: float | None
    share_beats_b0: float | None
    t_p: float | None


class SplitResults(Base):
    years: str = Field(description="'2022-2023' (validation) or '2024-2026' (test).")
    n: int = Field(description="Events every model is scored on (the baseline's row).")
    regression: list[ReportRegressionRow]
    classification: list[ReportClassificationRow]
    tests: list[ReportHypothesisTest]
    robustness: list[RobustnessRow]


class ReportSplits(Base):
    validation: SplitResults
    test: SplitResults | None = Field(description="Null until the one final test run (`python -m src.evaluate --final`) has written its tables.")


class GridRow(Base):
    task: Literal["regression", "classification"]
    model: str
    feature_set: str
    params: dict[str, Any]
    metric: str
    val_score: float
    n_fit: int
    n_val: int
    selected: bool


class KMeansCluster(Base):
    cluster: int
    n_companies: int
    tech_share: float
    mean_abs_move: float
    sd_abs_move: float
    mean_sigma20: float
    tickers: list[str]


class KMeansElbow(Base):
    k: int
    inertia: float
    chosen: bool


class KMeansCompany(Base):
    ticker: str
    cluster: int
    tech: int
    n_events: int
    mean_abs_move: float
    sd_abs_move: float
    mean_sigma20: float


class KMeans(Base):
    clusters: list[KMeansCluster]
    elbow: list[KMeansElbow]
    companies: list[KMeansCompany]


class FeatureRow(Base):
    feature: str
    group: str
    in_v0: bool
    in_full: bool
    categorical: bool
    reason: str


class ReportPayload(Base):
    """Everything the report site shows: validation AND the one final test run, the tuning grid, k-means
    and the feature sets, read from `reports/tables`. Unlike /validation, this payload includes the test
    set once `src.evaluate --final` has been run; the test scores never select a model."""
    generated_at_utc: str
    source: Source
    data_as_of: date | None = Field(description="Last trading session (New York date) the scored events cover: the newest reaction day of the test split when the test tables exist, else of the validation split.")
    run: TestRun | None = Field(description="The latest row of test_run_log.csv; null before the final test run.")
    splits: ReportSplits
    grid: list[GridRow]
    kmeans: KMeans
    feature_sets: list[FeatureRow]
    selected: SelectedSpecs | None


# ------------------------------------------------------------------------------------ surface
class SurfaceMeta(Base):
    height: str
    unit: str
    sessions: list[date]
    newest_snapshot_utc: str | None = Field(description="Start time (UTC) of the newest snapshot any cell uses; null when there is none.")
    live_window: list[date]
    order: str
    snapshots_used: list[dict[str, Any]] = Field(description="Per session, how many cells came from each snapshot file.")
    cells: dict[str, int]


class SurfaceTicker(Base):
    ticker: str
    company: str | None
    tech: int
    group: Literal["reported", "soon", "rest"] = Field(description="reported = the report's reaction session is not after the grid's last session, so it has happened as far as the grid knows. Usually that session is a column (cells before and after the release exist); when no snapshot ran on it, the report is still 'reported' and `reaction_session_index` is null (read the cells before the release, there is no after-release cell). soon = it reports in the live window but its reaction session is after the last column. rest = no report in the window.")
    report_session_index: int | None = Field(description="Index into `meta.sessions` of the session the release falls in (its report date, also for an after-close release); null when the report date is not a column of the grid or there is no report.")
    reaction_session_index: int | None = Field(description="Index into `meta.sessions` of the reaction session, the first close after the release: the first after-release cell. Null for 'soon' and 'rest', and for a 'reported' report whose reaction session has no column (no snapshot ran that day).")
    last_pre_session_index: int | None = Field(description="Index into `meta.sessions` of the last close before the release; null when that session is not a column of the grid.")
    report_date: date | None
    session: Session | None
    reaction_day: date | None
    last_pre_session: date | None = Field(description="Last session whose close comes before the release.")
    source: str | None
    implied_at_prediction: float | None = Field(description="Implied move locked with the prediction; fraction of price.")
    release_utc: str | None
    calendar_report_date: date | None = Field(description="Calendar's date when the SEC filing moved it.")
    calendar_session: Session | None
    h_norm: list[float | None] = Field(description="Implied move per trading day, one value per session; fraction of price per day.")
    h_raw: list[float | None] = Field(description="Implied move to the front expiry; fraction of price.")
    dte: list[int | None]
    expiry: list[date | None]
    iv30: list[float | None] = Field(description="Cboe 30-day implied volatility, annualised fraction.")
    quality: list[Literal["quotes", "theo"] | None]
    snapshot: list[str | None]
    null_reason: list[str | None]


class SurfacePayload(Base):
    generated_at_utc: str
    source: Source
    data_as_of: date | None = Field(description="Last trading session (New York date) the data in this payload covers: the newest session column that the newest usable option snapshot reaches (later columns carry no option data); null when there is no snapshot.")
    meta: SurfaceMeta
    tickers: list[SurfaceTicker]


# ------------------------------------------------------------------------------------ health
class EventsSummary(Base):
    filings: int | None
    events: int | None
    companies: int | None
    timing_agree_rate: float | None = Field(description="Share of the events with a report time from both the SEC and Alpha Vantage whose two sources name the same reaction day.")
    timing_checked: int | None = Field(default=None, description="How many events that share is out of: the events with a report time from both sources.")
    session_counts: dict[str, int] | None


class PriceLast(Base):
    ticker: str
    last: date


class PriceFreshness(Base):
    files: int
    market_last: date | None
    by_last_date: dict[str, int] = Field(description="Number of price files per last-bar date.")
    old: list[PriceLast] = Field(description="Files more than 5 sessions behind.")


class AlphaVantage(Base):
    have: int
    universe: int
    missing: list[str]
    newest_calendar: str | None


class SnapshotRun(Base):
    run_id: str
    trigger: str
    started_utc: str
    ok: int
    total: int
    folder: str


Trigger = Literal["schedule", "push", "workflow_dispatch"]


class JobCommit(Base):
    sha: str = Field(description="Short git hash of the job's commit.")
    committed: str = Field(description="Commit time, ISO 8601 with offset. A job commits when it finishes, so this is when the run ended, not when it started.")
    trigger: Trigger | None = Field(description="What started the run, read from the commit subject: 'schedule', 'push' or 'workflow_dispatch'; null when the subject does not say (the daily-data and sec-collect jobs do not write it).")


class Job(Base):
    sha: str | None = Field(description="Short git hash of the job's newest commit in the last 10 days; null when there is none (or history is not available).")
    committed: str | None = Field(description="That commit's time, ISO 8601 with offset; null when there is none.")
    subject: str | None = Field(description="That commit's first line; null when there is none.")
    recent: list[JobCommit] = Field(description="The job's commits of the last 10 days, newest first (the first is the commit above). Empty when there are none or `history_available` is false.")
    scheduled: bool | None = Field(description="True when the job's workflow file in .github/workflows has at least one cron schedule; false when it has none (it runs only on demand or on a push); null when the workflow file could not be read.")
    cron: list[str] = Field(description="The job's cron lines exactly as written in its workflow file, in UTC (GitHub's schedule clock); empty when not scheduled or unknown.")
    history_available: bool = Field(description="False when git history could not be read here (no git, no repository, or a shallow clone that cuts the history short): `recent` is then empty without meaning that the job did not run. The same value on every job.")


class Processed(Base):
    rebuild_needed: bool = Field(description="True when at least one ticker's Alpha Vantage history arrived after the processed tables were built. False also when there is nothing to check: read `table_present`.")
    stale_tickers: list[str]
    table_present: bool = Field(description="False when data/processed/model_table.csv is missing, empty (no rows) or unreadable. Then `rebuild_needed` is false because there is nothing to check, not because the tables are current.")


class Provenance(Base):
    dataset: str
    retrieved_at_utc: str = Field(description="When the newest pull of the dataset was made.")
    source: str | None
    files: int = Field(description="Distinct files the dataset is pulled into (one for a dataset in a single file).")
    rows: int | None = Field(description="Rows in the dataset: the sum, over its files, of the newest pull of each file; null when the ledger gives no count.")


class HealthPayload(Base):
    generated_at_utc: str
    source: Source
    data_as_of: date | None = Field(description="Last trading session (New York date) the data in this payload covers: the newest price bar.")
    events: EventsSummary
    prices: PriceFreshness
    alpha_vantage: AlphaVantage
    snapshots: list[SnapshotRun]
    jobs: dict[str, Job] = Field(description="The three jobs behind the data, keyed by job name ('options-snapshot', 'daily-data', 'sec-collect'); every job is always present. Each has its newest commit, its commits of the last 10 days and its schedule from .github/workflows.")
    processed: Processed
    provenance: list[Provenance]
