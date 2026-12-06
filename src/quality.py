"""Data cross-checks for the report's robustness section (EDGE_CASES A.6, C.19, H.48).

The report has to show that the data can be trusted, not just that it exists. This
module turns the project's raw files into small tidy tables, one per check, which
the data-quality notebook and the report print as they are:

  tiingo_vs_cboe_history   two vendors' daily closes agree on every shared date
  cboe_adjustment_check    shows how Cboe's bars are adjusted (split yes, dividend no)
  bad_price_bars           the suspicious Tiingo bars (flat placeholder, disagreement
                           with Cboe, non-positive price) that labels should exclude
  tiingo_vs_snapshot_close Tiingo's raw close vs the `close` in our own Cboe option
                           snapshots taken after the bell (EDGE_CASES C.19)
  timing_agreement         SEC acceptance time vs Alpha Vantage report time: how often
                           both give the same reaction day (EDGE_CASES A.6)
  timing_conflicts         the events where they differ (to inspect by hand)
  missingness              share of missing values per column, overall and per split
  snapshot_health          per snapshot run: tickers ok/failed, stale chains, Cboe lag

Conventions
  * Percent differences are in PERCENT (0.05 means 0.05 %), computed as |a / b - 1| * 100.
  * "Agree" means within 0.1 % (WITHIN_PCT); tiny rounding to the cent is not a conflict.
  * Every function returns a DataFrame, empty (with its columns) when there is nothing
    to compare yet, so a notebook can run top to bottom while data is still arriving.
  * Summary statistics use the median and the 99th percentile because price errors
    are rare and large; a mean would be dominated by one bad day.

How Cboe's history is adjusted matters for the price comparison: Cboe's bars are
split-adjusted but NOT dividend-adjusted (measured, see collectors/prices_cboe.py), and
its files are published a day late (the bar of a session appears the next morning).
Tiingo's `close` is the raw price as traded and its `adjClose` includes dividends, so
neither matches Cboe directly. `split_adjusted_close` rebuilds the comparable series:
Tiingo's raw close divided by the product of the split factors after each date.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

from .config import ET, LIVE, PRICES_DIR, RAW

CBOE_PRICES_DIR = RAW / "prices" / "cboe"
SNAPSHOT_DIR = LIVE / "options"

WITHIN_PCT = 0.1          # two closes "agree" if they differ by at most 0.1 %
STALE_LAG_MIN = 30        # a chain older than this while the market is open is stale
MARKET_OPEN_MIN = 9 * 60 + 30   # minutes after midnight, US Eastern
MARKET_CLOSE_MIN = 16 * 60

GROSS_PCT = 5.0           # a close that differs by more than this is a gross error, not rounding
BAD_BAR_PCT = 2.0         # bad_price_bars: a close this far (in %) off the usual Tiingo/Cboe ratio
BAD_BAR_MIN_USD = 0.02    # ... but never judged tighter than 2 cents (Cboe rounds to the cent)
BAD_BAR_WINDOW = 11       # sessions (centred) whose median ratio is the "usual" Tiingo/Cboe ratio
BAD_BAR_FROM = "2010-01-01"   # Cboe's older bars are unreliable (collectors/prices_cboe.py)
BAD_BAR_MAX_SHARE = 0.01  # more flagged days than this share (and than 5 days) means a differently
                          # adjusted Cboe series for that ticker, not bad bars
# The column names below bake in the thresholds above ("share_within_0.1pct" = WITHIN_PCT,
# "n_gt_5pct" = GROSS_PCT, "n_lag_gt_30min" = STALE_LAG_MIN): changing a constant means renaming
# its column too, because the notebook and the report print these tables as they are.
HISTORY_COLUMNS = ["ticker", "n_days", "first_date", "last_date", "median_abs_pct_diff",
                   "p99_abs_pct_diff", "max_abs_pct_diff", "share_within_0.1pct",
                   "n_gt_5pct"]
HISTORY_DETAIL = ["ticker", "date", "tiingo_close", "cboe_close", "abs_pct_diff",
                  "tiingo_volume", "tiingo_flat_bar"]
BAD_BAR_COLUMNS = ["ticker", "date", "kind", "tiingo_close", "cboe_close"]
ADJUSTMENT_COLUMNS = ["ticker", "convention", "n_days", "n_splits", "n_dividends",
                      "median_abs_pct_diff", "share_within_0.1pct"]
SNAPSHOT_CLOSE_COLUMNS = ["run_id", "date_et", "n", "median_abs_diff_usd",
                          "median_abs_pct_diff", "max_abs_pct_diff", "share_within_0.1pct"]
SNAPSHOT_CLOSE_DETAIL = ["run_id", "date_et", "ticker", "snapshot_close", "tiingo_close",
                         "abs_diff_usd", "abs_pct_diff"]
HEALTH_COLUMNS = ["run_id", "trigger", "collected_at_utc", "date_et", "market_open",
                  "n_tickers", "n_ok", "n_failed", "failed_tickers", "median_lag_min",
                  "max_lag_min", "n_lag_gt_30min", "share_stale"]
TIMING_COLUMNS = ["level", "key", "n_events", "n_compared", "n_agree", "n_disagree",
                  "agree_rate", "n_session_mismatch"]
CONFLICT_COLUMNS = ["event_id", "ticker", "release_ts_et", "sec_session", "av_session",
                    "sec_reaction_day", "av_reaction_day", "av_reported_date",
                    "av_report_time", "days_apart"]
MISSING_COLUMNS = ["column", "split", "n_rows", "n_missing", "share_missing"]
SESSION_ORDER = ["pre_market", "intraday", "after_close"]


# ---------------------------------------------------------------------------- loading
def read_prices(path: Path) -> pd.DataFrame | None:
    """Read one daily price file (Tiingo or Cboe layout) indexed by date, or None if absent.

    Dates are sorted and de-duplicated (last row wins) so joins between sources are safe.
    """
    if not path.exists():
        return None
    # a stable sort keeps duplicates in file order, so keep="last" really is the last row
    prices = pd.read_csv(path, parse_dates=["date"]).set_index("date").sort_index(kind="stable")
    return prices[~prices.index.duplicated(keep="last")]


def split_adjusted_close(prices: pd.DataFrame) -> pd.Series:
    """Tiingo's raw close restated in today's share terms (split-adjusted, NOT dividend-adjusted).

    Why: Cboe's history is split-adjusted only, so this is the Tiingo series that should
    equal it. Tiingo's `splitFactor` is 1 on normal days and the split ratio on the
    ex-date (QCOM 2004-08-16: 2.0), and `close` on that day is already post-split. A
    close before the split must therefore be divided by the product of all split
    factors strictly AFTER its date:  adj_close(t) = close(t) / prod_{s > t} splitFactor(s).
    `prices` must be sorted oldest first (`read_prices` does that). Tiingo also books some
    spin-offs and ADR ratio changes as a splitFactor (EXC 2022-02-02: 1.402, AZN 2026-02-02:
    0.5); they are restated like splits here, which Cboe does not always do.
    """
    factor = prices["splitFactor"].fillna(1.0)
    # reversed cumulative product gives prod over s >= t; shifting by one drops s = t itself
    later = factor[::-1].cumprod()[::-1].shift(-1, fill_value=1.0)
    return prices["close"] / later


def _aligned_ratio(a: pd.Series, b: pd.Series) -> pd.Series:
    """a / b on the dates where both series have a positive value (inner join, no sorting)."""
    both = pd.concat([a, b], axis=1, join="inner").dropna()
    both = both[(both > 0).all(axis=1)]
    return both.iloc[:, 0] / both.iloc[:, 1]


def abs_pct_diff(a: pd.Series, b: pd.Series) -> pd.Series:
    """|a / b - 1| in percent, on the dates where both series have a positive value."""
    return (_aligned_ratio(a, b) - 1).abs() * 100


def _diff_summary(pct: pd.Series) -> dict:
    """n, median, 99th percentile, max, share within WITHIN_PCT and count above GROSS_PCT."""
    if pct.empty:
        return {"n_days": 0, "median_abs_pct_diff": np.nan, "p99_abs_pct_diff": np.nan,
                "max_abs_pct_diff": np.nan, "share_within_0.1pct": np.nan, "n_gt_5pct": 0}
    return {
        "n_days": len(pct),
        "median_abs_pct_diff": float(pct.median()),
        "p99_abs_pct_diff": float(pct.quantile(0.99)),
        "max_abs_pct_diff": float(pct.max()),
        # + 1e-9 absorbs floating-point noise, so a difference of exactly WITHIN_PCT still counts.
        "share_within_0.1pct": float((pct <= WITHIN_PCT + 1e-9).mean()),
        "n_gt_5pct": int((pct > GROSS_PCT).sum()),
    }


def _stems(directory: Path) -> set[str]:
    """Tickers that have a {TICKER}.csv.gz file in a folder."""
    # Strip the whole double extension by hand: Path.stem would leave "AAPL.csv".
    return {p.name[: -len(".csv.gz")] for p in Path(directory).glob("*.csv.gz")}


# ------------------------------------------------------------------ price cross-checks
def _daily_comparison(tiingo: pd.DataFrame, cboe: pd.DataFrame) -> pd.DataFrame:
    """Per shared date: Tiingo split-adjusted close, Cboe close, |% diff|, volume, flat-bar flag.

    `tiingo_flat_bar` marks a Tiingo bar with open = high = low = close and positive volume.
    A liquid stock does not trade at a single price all day, so such a bar is a placeholder
    (the previous close carried forward) rather than a real session.
    """
    adjusted = split_adjusted_close(tiingo)
    pct = abs_pct_diff(adjusted, cboe["close"])
    flat = ((tiingo["open"] == tiingo["close"]) & (tiingo["high"] == tiingo["close"])
            & (tiingo["low"] == tiingo["close"]) & (tiingo["volume"] > 0))
    return pd.DataFrame({
        "tiingo_close": adjusted.reindex(pct.index), "cboe_close": cboe["close"].reindex(pct.index),
        "abs_pct_diff": pct, "tiingo_volume": tiingo["volume"].reindex(pct.index),
        "tiingo_flat_bar": flat.reindex(pct.index).fillna(False).astype(bool)})


def tiingo_vs_cboe_history(tickers: list[str] | None = None, start: str | None = None,
                           detail: bool = False, tiingo_dir: Path = PRICES_DIR,
                           cboe_dir: Path = CBOE_PRICES_DIR) -> pd.DataFrame:
    """Compare Tiingo and Cboe daily closes on every date both have (EDGE_CASES C.19).

    For each ticker, Tiingo's split-adjusted raw close (see `split_adjusted_close`) is
    compared with Cboe's close on the overlapping dates (on or after `start`, an ISO
    date, if given). Columns: ticker, n_days, first_date, last_date, median_abs_pct_diff,
    p99_abs_pct_diff, max_abs_pct_diff, share_within_0.1pct, n_gt_5pct (gross errors).
    A last row, ticker 'ALL', pools every ticker-day.

    `tickers=None` uses the tickers that have both files (Tiingo's pull is slow, so the
    set grows over time); an explicit list yields one row per requested ticker, with
    n_days 0 and NaN statistics if a file or overlap is missing.

    `detail=True` returns one row per compared ticker-day instead (ticker, date,
    tiingo_close, cboe_close, abs_pct_diff, tiingo_volume, tiingo_flat_bar) so the worst
    days can be listed and inspected, e.g. `d[d.abs_pct_diff > 5]`.

    How to read it (measured on 2026-11-04, details in collectors/prices_cboe.py): since
    2017, 99.9 % of days agree within 0.1 % for tickers with plain split/dividend history;
    the large differences are Cboe's artefacts in 2004-2009 (split seams, stale dividend
    adjustment, coarse rounding), tickers where Tiingo books a spin-off or ADR change as a
    splitFactor (HON, EXC, AZN) or otherwise differ across the whole history (WDC, PCAR) and a
    few isolated bad bars in either source. A median of 0 with a share_within near 1 means
    agreement to the cent; cent rounding alone shows up as a percentage for split-adjusted
    prices below $1.
    """
    names = sorted(_stems(tiingo_dir) & _stems(cboe_dir)) if tickers is None else list(tickers)
    rows, days = [], []
    for ticker in names:
        tiingo = read_prices(Path(tiingo_dir) / f"{ticker}.csv.gz")
        cboe = read_prices(Path(cboe_dir) / f"{ticker}.csv.gz")
        # A missing file gives an empty frame with the right columns, so the ticker still gets a
        # row (n_days 0, NaN statistics) as the docstring promises.
        daily = (_daily_comparison(tiingo, cboe) if tiingo is not None and cboe is not None
                 else pd.DataFrame(columns=HISTORY_DETAIL[2:], index=pd.DatetimeIndex([])))
        if start is not None:
            daily = daily[daily.index >= pd.Timestamp(start)]
        days.append(daily.assign(ticker=ticker))
        pct = daily["abs_pct_diff"].astype(float)
        rows.append({"ticker": ticker, **_diff_summary(pct),
                     "first_date": pct.index.min() if len(pct) else pd.NaT,
                     "last_date": pct.index.max() if len(pct) else pd.NaT})
    if detail:
        out = pd.concat(days) if days else pd.DataFrame(columns=HISTORY_DETAIL[2:] + ["ticker"],
                                                        index=pd.DatetimeIndex([]))
        out = out.rename_axis("date").reset_index()
        return out[HISTORY_DETAIL].reset_index(drop=True)
    # Pool the ticker-days themselves, not the per-ticker statistics, so the 'ALL' median and p99
    # weight every day equally. .astype(float) because empty frames carry object columns.
    pooled = pd.concat([d["abs_pct_diff"].astype(float) for d in days], ignore_index=True) \
        if days else pd.Series(dtype=float)
    rows.append({"ticker": "ALL", **_diff_summary(pooled), "first_date": pd.NaT,
                 "last_date": pd.NaT})
    return pd.DataFrame(rows, columns=HISTORY_COLUMNS)


def cboe_adjustment_check(tickers: list[str] | None = None, start: str | None = None,
                          tiingo_dir: Path = PRICES_DIR,
                          cboe_dir: Path = CBOE_PRICES_DIR) -> pd.DataFrame:
    """Show empirically how Cboe's bars are adjusted, by comparing them with Tiingo's three closes.

    For each ticker, Cboe's close is compared with Tiingo's (a) raw `close`, (b) raw
    close restated for splits only, and (c) `adjClose` (splits and dividends). The
    convention that matches (median ~0, share_within ~1) is the one Cboe uses; for
    Cboe that is (b). Tidy columns: ticker, convention, n_days, n_splits, n_dividends
    (counted over the overlap), median_abs_pct_diff, share_within_0.1pct. Tickers that
    never split or paid a dividend cannot tell the conventions apart, so look at rows
    with n_splits > 0 (split adjustment) and n_dividends > 0 (dividend adjustment).

    `start` (an ISO date) limits the comparison to dates on or after it; the split
    restatement still uses every later split, so it stays correct. Use
    start='2017-01-01' to skip Cboe's older, unreliable years (see collectors/prices_cboe.py).
    """
    names = sorted(_stems(tiingo_dir) & _stems(cboe_dir)) if tickers is None else list(tickers)
    rows = []
    for ticker in names:
        tiingo = read_prices(Path(tiingo_dir) / f"{ticker}.csv.gz")
        cboe = read_prices(Path(cboe_dir) / f"{ticker}.csv.gz")
        if tiingo is None or cboe is None:
            continue
        overlap = tiingo.index.intersection(cboe.index)
        if start is not None:
            overlap = overlap[overlap >= pd.Timestamp(start)]
        n_splits = int((tiingo.loc[overlap, "splitFactor"].fillna(1.0) != 1.0).sum())
        n_div = int((tiingo.loc[overlap, "divCash"].fillna(0.0) > 0).sum())
        candidates = {"raw": tiingo["close"], "split_adjusted": split_adjusted_close(tiingo),
                      "split_and_dividend_adjusted": tiingo["adjClose"]}
        for convention, series in candidates.items():
            s = _diff_summary(abs_pct_diff(series.loc[overlap], cboe["close"].loc[overlap]))
            rows.append({"ticker": ticker, "convention": convention, "n_days": s["n_days"],
                         "n_splits": n_splits, "n_dividends": n_div,
                         "median_abs_pct_diff": s["median_abs_pct_diff"],
                         "share_within_0.1pct": s["share_within_0.1pct"]})
    return pd.DataFrame(rows, columns=ADJUSTMENT_COLUMNS)


def _bar_flags(tiingo: pd.DataFrame, cboe_close: pd.Series) -> tuple[pd.Series, dict]:
    """Tiingo's split-adjusted close plus one boolean mask per kind of suspicious bar.

    The masks are indexed by date (the mismatch mask only by the dates both vendors have).
    See `bad_price_bars` for what each kind means and why the mismatch uses a local ratio.
    """
    adjusted = split_adjusted_close(tiingo)
    prices = tiingo[[c for c in ("open", "high", "low", "close", "adjClose") if c in tiingo]]
    flat = ((tiingo["open"] == tiingo["close"]) & (tiingo["high"] == tiingo["close"])
            & (tiingo["low"] == tiingo["close"]) & (tiingo["volume"] > 0))

    ratio = _aligned_ratio(adjusted, cboe_close)
    # Centred median of the shared sessions around each day, the day itself included: one bad bar
    # among BAD_BAR_WINDOW barely moves it, and a persistent vendor offset is absorbed.
    # (src.labels.bar_problem applies a similar test when labelling, but leaves the bar itself out
    # of its window and uses its own tolerance.)
    usual = ratio.rolling(BAD_BAR_WINDOW, center=True, min_periods=3).median()
    implied = cboe_close.reindex(ratio.index) * usual     # Tiingo's close if the usual ratio held
    tolerance = np.maximum(implied * BAD_BAR_PCT / 100, BAD_BAR_MIN_USD)
    recent = ratio.index >= pd.Timestamp(BAD_BAR_FROM)
    mismatch = ((adjusted.reindex(ratio.index) - implied).abs() > tolerance) & recent
    if mismatch.sum() > max(5, BAD_BAR_MAX_SHARE * recent.sum()):     # systematic, not bad bars
        mismatch = pd.Series(False, index=mismatch.index)
    return adjusted, {"non_positive_price": ~(prices > 0).all(axis=1), "flat_bar": flat,
                      "cboe_mismatch": mismatch}


def bad_price_bars(tickers: list[str] | None = None, tiingo_dir: Path = PRICES_DIR,
                   cboe_dir: Path = CBOE_PRICES_DIR) -> pd.DataFrame:
    """List the suspicious Tiingo bars, so labels can drop events that rest on them.

    Tidy output, one row per (bar, kind), columns ticker, date (Timestamp, the same key as
    the price index), kind, tiingo_close, cboe_close; sorted by ticker, date, kind. A bar
    can appear under several kinds. `tiingo_close` is Tiingo's raw close restated for
    splits (`split_adjusted_close`), i.e. the number that is compared with `cboe_close`
    (NaN where Cboe has no bar). Kinds:

      non_positive_price  open, high, low, close or adjClose is zero, negative or missing
      flat_bar            open = high = low = close with volume > 0: a liquid stock does not
                          trade at one price all day, so this is a placeholder (the previous
                          close carried forward, e.g. ADSK 2014-08-15). If `cboe_close`
                          equals `tiingo_close` the close itself is confirmed.
      cboe_mismatch       the close is more than BAD_BAR_PCT % (and BAD_BAR_MIN_USD) away from
                          the value Cboe's close implies, see below

    Why the mismatch is not simply |tiingo / cboe - 1| > 2 %: Cboe's old history is wrong
    for long stretches (split seams in 2004-2007 are off by exact split multiples for
    hundreds of days; AZN's ADR switch is never restated; spin-offs and special dividends
    are partly adjusted), and several percent of all ticker-days would be flagged although
    Tiingo is right. So each day's Tiingo/Cboe ratio is compared with the MEDIAN ratio of the
    BAD_BAR_WINDOW shared sessions around it: a persistent offset is absorbed, a single bad
    bar stands out. Cboe rounds to the cent, which is 2-3 % of NVDA's split-adjusted price
    before 2013, hence the BAD_BAR_MIN_USD floor. Before BAD_BAR_FROM (2010) Cboe's bars are
    also quantised coarsely (GILD 2004-2007: steps of 0.3-0.6 on a price of 15), so the
    mismatch kind starts there; earlier bars get only the other two kinds.

    Two limits. The comparison cannot tell which vendor is wrong, so a bad Cboe bar (CMCSA,
    CPRT and GILD on 2013-12-18) is listed too; excluding such an event is the safe
    choice. And if more than BAD_BAR_MAX_SHARE of a ticker's days (and more than 5 days) are flagged, the
    ratio is not constant but moves with the price (EXC: Cboe subtracts the Constellation
    spin-off instead of scaling), so the disagreement is systematic rather than bar errors
    and that ticker gets no cboe_mismatch rows; `tiingo_vs_cboe_history` shows its size.

    `tickers=None` checks every Tiingo file (flat and non-positive bars need no Cboe file);
    a ticker without a Cboe file gets only those two kinds. Use it as:
        bad = bad_price_bars(); keys = set(zip(bad["ticker"], bad["date"]))
        suspect = (ticker, pre_close_day) in keys or (ticker, reaction_day) in keys
    where the days are pd.Timestamp. Only the bars themselves are listed: the 20-day
    volatility windows of other events may also contain one.
    """
    names = sorted(_stems(tiingo_dir)) if tickers is None else list(tickers)
    parts = []
    for ticker in names:
        tiingo = read_prices(Path(tiingo_dir) / f"{ticker}.csv.gz")
        if tiingo is None:
            continue
        cboe = read_prices(Path(cboe_dir) / f"{ticker}.csv.gz")
        cboe_close = (cboe["close"] if cboe is not None
                      else pd.Series(dtype=float, index=pd.DatetimeIndex([])))
        adjusted, flags = _bar_flags(tiingo, cboe_close)
        for kind, mask in flags.items():
            days = mask.index[mask.to_numpy(dtype=bool)]
            if len(days):
                parts.append(pd.DataFrame({
                    "ticker": ticker, "date": days, "kind": kind,
                    "tiingo_close": adjusted.reindex(days).to_numpy(),
                    "cboe_close": cboe_close.reindex(days).to_numpy()}))
    if not parts:
        return pd.DataFrame(columns=BAD_BAR_COLUMNS)
    return (pd.concat(parts, ignore_index=True).sort_values(["ticker", "date", "kind"])
            .reset_index(drop=True)[BAD_BAR_COLUMNS])


# ---------------------------------------------------------------------- snapshot logs
def load_snapshot_logs(snapshot_dir: Path = SNAPSHOT_DIR) -> pd.DataFrame:
    """Concatenate every options-snapshot log (one file per run) into one table.

    Adds `collected_utc` / `collected_et` (our request) and `cboe_utc` / `cboe_et` (the
    time Cboe stamped on the chain), all timezone-aware, parsed from `collected_at_utc`
    and `cboe_timestamp_utc`; ET comes from zoneinfo, so DST is handled. Unreadable or
    empty log files are skipped.
    """
    frames = []
    for path in sorted(Path(snapshot_dir).glob("*/*_log.csv")):
        try:
            frames.append(pd.read_csv(path))
        except (pd.errors.EmptyDataError, pd.errors.ParserError):
            continue
    needed = ["run_id", "trigger", "collected_at_utc", "cboe_timestamp_utc", "ticker", "status",
              "close", "cboe_lag_min"]
    log = pd.concat(frames, ignore_index=True) if frames else pd.DataFrame(columns=needed)
    # So callers can index these columns even when some or all of the logs lack them.
    for col in needed:
        if col not in log.columns:
            log[col] = np.nan
    # errors="coerce": an unparsable timestamp becomes NaT instead of aborting the whole table.
    log["collected_utc"] = pd.to_datetime(log["collected_at_utc"], utc=True, errors="coerce")
    log["collected_et"] = log["collected_utc"].dt.tz_convert(ET)
    log["cboe_utc"] = pd.to_datetime(log["cboe_timestamp_utc"], utc=True, errors="coerce")
    log["cboe_et"] = log["cboe_utc"].dt.tz_convert(ET)
    return log


def _minutes_et(et: pd.Series) -> pd.Series:
    """Minutes after midnight of a timezone-aware Eastern-time Series."""
    return et.dt.hour * 60 + et.dt.minute


def tiingo_vs_snapshot_close(detail: bool = False, snapshot_dir: Path = SNAPSHOT_DIR,
                             tiingo_dir: Path = PRICES_DIR) -> pd.DataFrame:
    """Compare Tiingo's raw close with the `close` in our own after-the-bell option snapshots.

    Only status-ok rows whose chain was stamped by Cboe at or after 16:00 ET are used:
    before the bell `close` is just the latest intraday price, and some chains are only
    regenerated once a day (STATUS.md), so a late request can still hold an old chain.
    Cboe's own timestamp (`cboe_timestamp_utc`) decides, our request time is the fallback
    when a log has none. Each row is matched to Tiingo's raw (as-traded) `close` on the
    chain's Eastern-time date; unmatched rows (no Tiingo file yet, no bar for that date,
    holiday) are left out. A chain that several runs read before Cboe regenerated it is
    counted once, in the first run, so the pooled row is not inflated.

    Default output: one row per snapshot run plus a pooled 'ALL' row with n,
    median_abs_diff_usd, median_abs_pct_diff, max_abs_pct_diff, share_within_0.1pct.
    `detail=True` returns one row per ticker-run instead (to list the worst offenders).
    Empty (with columns) until an after-close snapshot and a matching Tiingo date exist.
    """
    columns = SNAPSHOT_CLOSE_DETAIL if detail else SNAPSHOT_CLOSE_COLUMNS
    log = load_snapshot_logs(snapshot_dir)
    log = log[(log["status"] == "ok") & log["collected_et"].notna()].copy()
    chain_et = log["cboe_et"].fillna(log["collected_et"])     # when the quotes were stamped
    log = log[_minutes_et(chain_et) >= MARKET_CLOSE_MIN].copy()
    log["chain_et"] = chain_et[log.index]
    log = log.drop_duplicates(subset=["ticker", "chain_et"])      # files are read oldest first
    log["date_et"] = log["chain_et"].dt.strftime("%Y-%m-%d")
    log["snapshot_close"] = pd.to_numeric(log["close"], errors="coerce")

    matched = []
    for ticker, group in log.groupby("ticker"):
        prices = read_prices(Path(tiingo_dir) / f"{ticker}.csv.gz")
        if prices is None:
            continue
        tiingo_close = prices["close"].reindex(pd.to_datetime(group["date_et"])).to_numpy()
        matched.append(group.assign(tiingo_close=tiingo_close))
    if not matched:
        return pd.DataFrame(columns=columns)
    both = pd.concat(matched).dropna(subset=["snapshot_close", "tiingo_close"])
    both = both[both["tiingo_close"] > 0]
    if both.empty:
        return pd.DataFrame(columns=columns)
    both["abs_diff_usd"] = (both["snapshot_close"] - both["tiingo_close"]).abs()
    both["abs_pct_diff"] = both["abs_diff_usd"] / both["tiingo_close"] * 100
    if detail:
        return both.sort_values(["run_id", "ticker"])[SNAPSHOT_CLOSE_DETAIL].reset_index(drop=True)

    def summarise(g: pd.DataFrame) -> dict:
        """n, median $ and % difference, worst % difference and share within 0.1 %."""
        return {"n": len(g), "median_abs_diff_usd": float(g["abs_diff_usd"].median()),
                "median_abs_pct_diff": float(g["abs_pct_diff"].median()),
                "max_abs_pct_diff": float(g["abs_pct_diff"].max()),
                "share_within_0.1pct": float((g["abs_pct_diff"] <= WITHIN_PCT + 1e-9).mean())}

    rows = [{"run_id": run_id, "date_et": g["date_et"].iloc[0], **summarise(g)}
            for run_id, g in both.groupby("run_id", sort=True)]
    rows.append({"run_id": "ALL", "date_et": f"{both['date_et'].min()}..{both['date_et'].max()}",
                 **summarise(both)})
    return pd.DataFrame(rows, columns=columns)


def snapshot_health(snapshot_dir: Path = SNAPSHOT_DIR) -> pd.DataFrame:
    """One row per options-snapshot run: how many tickers worked, and how fresh the data was.

    Columns: run_id, trigger, collected_at_utc (first request of the run), date_et,
    market_open (run started on a weekday between 09:30 and 16:00 ET), n_tickers, n_ok,
    n_failed (any status other than 'ok'), failed_tickers, median_lag_min and
    max_lag_min (minutes between Cboe's file timestamp and our request, ok tickers),
    n_lag_gt_30min, and share_stale.

    share_stale = n_lag_gt_30min / ok tickers with a lag, reported only when the market
    was open: during trading hours a chain older than 30 minutes was not refreshed (Cboe
    regenerates some chains once a day), whereas after the bell a large lag is normal.
    A holiday counts as open on a weekday, so it shows up as 100 % stale, which is
    the right alarm: the run expected fresh quotes and got none.
    """
    log = load_snapshot_logs(snapshot_dir)
    log = log[log["run_id"].notna()]
    if log.empty:
        return pd.DataFrame(columns=HEALTH_COLUMNS)
    log = log.assign(lag=pd.to_numeric(log["cboe_lag_min"], errors="coerce"))
    rows = []
    for run_id, g in log.groupby("run_id", sort=True):
        start = g["collected_utc"].min()
        start_et = start.tz_convert(ET) if pd.notna(start) else None
        market_open = bool(start_et is not None and start_et.weekday() < 5 and
                           MARKET_OPEN_MIN <= start_et.hour * 60 + start_et.minute
                           < MARKET_CLOSE_MIN)
        ok = g[g["status"] == "ok"]
        lag = ok["lag"].dropna()
        n_old = int((lag > STALE_LAG_MIN).sum())
        rows.append({
            "run_id": run_id,
            "trigger": g["trigger"].dropna().iloc[0] if g["trigger"].notna().any() else "",
            "collected_at_utc": start,
            "date_et": start_et.strftime("%Y-%m-%d") if start_et is not None else "",
            "market_open": market_open,
            "n_tickers": len(g), "n_ok": len(ok), "n_failed": len(g) - len(ok),
            "failed_tickers": ",".join(g.loc[g["status"] != "ok", "ticker"].astype(str)),
            "median_lag_min": float(lag.median()) if len(lag) else np.nan,
            "max_lag_min": float(lag.max()) if len(lag) else np.nan,
            "n_lag_gt_30min": n_old,
            "share_stale": n_old / len(lag) if market_open and len(lag) else np.nan,
        })
    return pd.DataFrame(rows, columns=HEALTH_COLUMNS)


# ----------------------------------------------------------------------- event timing
def _timing_frame(events: pd.DataFrame) -> pd.DataFrame:
    """Add compared / agree / session_mismatch / year flags used by the timing tables."""
    ev = events.copy()
    sec = pd.to_datetime(ev["sec_reaction_day"], errors="coerce")
    av = pd.to_datetime(ev["av_reaction_day"], errors="coerce")
    ev["compared"] = sec.notna() & av.notna()          # both sources gave a reaction day
    ev["agree"] = ev["compared"] & (sec == av)
    ev["session_mismatch"] = ev["compared"] & (ev["sec_session"] != ev["av_session"])
    # Nullable Int64 first, then text: a plain float year would print as "2021.0", and a missing
    # date stays <NA> instead of becoming "nan".
    ev["year"] = pd.to_datetime(ev["release_date_et"]).dt.year.astype("Int64").astype("string")
    return ev


def timing_agreement(events: pd.DataFrame) -> pd.DataFrame:
    """How often the SEC and Alpha Vantage give the same reaction day (EDGE_CASES A.6).

    The 8-K can be filed after the press release, so its acceptance time is only a
    proxy for when the news came out; Alpha Vantage's `reportTime` is an independent
    second opinion. Only events with both sources can be compared (Alpha Vantage is
    pulled gradually and covers fewer quarters).

    Tidy output, one row per group, columns: level ('overall', 'ticker', 'year',
    'sec_session'), key, n_events, n_compared (both sources present), n_agree (same
    reaction day), n_disagree (the reaction day differs: these are the conflicts),
    agree_rate = n_agree / n_compared (NaN if nothing compared) and n_session_mismatch
    (the session labels differ, which matters only when it changes the reaction day,
    e.g. SEC says pre_market while Alpha Vantage says after_close on the previous day).
    """
    ev = _timing_frame(events)
    groupings = [("overall", pd.Series("all", index=ev.index)), ("ticker", ev["ticker"]),
                 ("year", ev["year"]), ("sec_session", ev["sec_session"])]
    parts = []
    for level, key in groupings:
        agg = ev.groupby(key).agg(
            n_events=("compared", "size"), n_compared=("compared", "sum"),
            n_agree=("agree", "sum"), n_session_mismatch=("session_mismatch", "sum"))
        agg.index.name = "key"
        agg = agg.reset_index()
        if level == "sec_session":
            # Chronological order of the day, not alphabetical (after_close would come first).
            agg["_order"] = agg["key"].map({s: i for i, s in enumerate(SESSION_ORDER)})
            agg = agg.sort_values("_order").drop(columns="_order")
        agg.insert(0, "level", level)
        parts.append(agg)
    out = pd.concat(parts, ignore_index=True)
    out["n_disagree"] = out["n_compared"] - out["n_agree"]
    out["agree_rate"] = out["n_agree"] / out["n_compared"].where(out["n_compared"] > 0)
    for col in ("n_events", "n_compared", "n_agree", "n_disagree", "n_session_mismatch"):
        out[col] = out[col].astype(int)
    return out[TIMING_COLUMNS]


def timing_conflicts(events: pd.DataFrame) -> pd.DataFrame:
    """The events whose reaction day differs between SEC and Alpha Vantage, for manual review.

    Uses the events table's `timing_conflict == 1` flag (or recomputes it when the column
    is missing). `days_apart` = SEC reaction day minus Alpha Vantage's, in calendar days
    (+1: the SEC timestamp puts the move a day later than Alpha Vantage's report time).
    """
    ev = _timing_frame(events)
    if "timing_conflict" in ev.columns:
        flag = ev["timing_conflict"].fillna(0).astype(int) == 1
    else:
        flag = ev["compared"] & ~ev["agree"]
    out = ev.loc[flag].copy()
    out["days_apart"] = (pd.to_datetime(out["sec_reaction_day"])
                         - pd.to_datetime(out["av_reaction_day"])).dt.days
    cols = [c for c in CONFLICT_COLUMNS if c in out.columns]
    return out[cols].reset_index(drop=True)


# ------------------------------------------------------------------------- missingness
def _is_missing(s: pd.Series) -> pd.Series:
    """True for NaN/None, and for empty or whitespace-only strings in text columns."""
    miss = s.isna()
    if s.dtype == object or pd.api.types.is_string_dtype(s):
        # .eq("") is <NA> for missing entries; those are already counted by isna(), so fillna(False).
        blank = s.astype("string").str.strip().eq("").fillna(False).astype(bool)
        miss = miss | blank
    return miss


def missingness(df: pd.DataFrame, cols: list[str] | None = None,
                split_col: str = "split") -> pd.DataFrame:
    """Share of missing values per column, overall and (if present) within each split.

    Missing means NaN/None or, in text columns, an empty string. Tidy output with columns
    column, split, n_rows, n_missing, share_missing; split is 'all' for the whole table
    and, when `df` has a `split_col` column (train/val/test), one extra row per split
    value in order of first appearance ('(none)' for rows without a split). Missingness
    that differs by split (e.g. a feature that exists only in recent years) is a source
    of bias, which is why the report shows it per split.
    """
    cols = [c for c in (df.columns if cols is None else cols) if c != split_col]
    groups = [("all", df)]
    if split_col in df.columns:
        keyed = df.assign(**{split_col: df[split_col].astype("object").fillna("(none)")})
        groups += [(str(name), g) for name, g in keyed.groupby(split_col, sort=False)]
    rows = []
    for col in cols:
        for name, frame in groups:
            miss = _is_missing(frame[col])
            rows.append({"column": col, "split": name, "n_rows": len(frame),
                         "n_missing": int(miss.sum()),
                         "share_missing": float(miss.mean()) if len(frame) else np.nan})
    return pd.DataFrame(rows, columns=MISSING_COLUMNS)
