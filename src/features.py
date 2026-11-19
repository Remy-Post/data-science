"""Model table: one row per labelled earnings event, with targets and pre-release features.

Why this module exists
  Every model in the project (baseline, linear regression, kNN, logistic regression,
  k-means) reads data/processed/model_table.csv. The table joins the event list
  (src.events), the labels (src.labels), Tiingo prices, market series and the optional
  fundamentals / press-release inputs, and it is where the leakage rules of EDGE_CASES
  D.20-D.25 are enforced. A feature is only allowed to use information that was public
  before the release; the module records the latest date each row used (`max_feature_date`)
  and `assert_no_leakage` re-checks every row against the release timestamp.

Leakage rules implemented here (EDGE_CASES D)
  D.20  Every price / volume / market window ends at `pre_close_day`, the last session that
        closed before the release (the session before the reaction day). Nothing from the
        reaction day or later enters a window. `max_feature_date` is the latest date any
        feature of the row used, and `assert_no_leakage` verifies that it is not after
        `pre_close_day` and that its close (16:00 ET, or 13:00 on early-close days) is not
        after `release_ts_et`; it also checks that `pre_close_day` and `reaction_day` really
        are the sessions just before and just after the release.
        sigma20, sigma60 and beta250 are copied from labels.csv, where they are computed over the 20 / 60
        sessions ending pre_close_day and the 250 sessions ending two sessions before the reaction day;
        tests/test_leakage.py re-prices later days to prove that. Move-history, cadence, surprise and
        text features only use events whose reaction day is on or before pre_close_day (D.22, D.23).
  D.21  Fundamentals are joined by FILED date (`fund_asof_filed`, `shares_filed`), which must
        be strictly before the release date; period-end dates are never used for timing.
  D.22  Move-history features use only earlier events: an event is "earlier" when its
        reaction day is on or before this event's pre_close_day (so its closing price, and
        therefore its move, was already public). The current and later events never count.
  D.23  Text features come from the company's PREVIOUS press release only.
  D.24  Imputation and scaling are not done here; they belong inside sklearn Pipelines that
        are fit on training folds (NaN means "unknown" in this table).
  Own-quarter surprise (`surprise_pct`, `eps_reported`, `eps_estimated`) is ex-post and is
  deliberately NOT a column of this table. Only the surprises of earlier events enter, as
  `hist_abs_surprise4`.

Which events are used as history
  * Move history (`hist_*`, `n_prior_events`): earlier events whose label_status is "ok".
  * Cadence, surprise and text features (`days_since_prev_event`, `hist_abs_surprise4`,
    `prev_*`): earlier events of any label status, because their release dates, surprises and
    press releases were public whether or not a price label could be built.
  Companies are matched by CIK (GOOG/GOOGL share one), never by ticker.

Inputs (optional ones may be missing; their columns are then NaN)
  data/processed/events.csv, data/processed/labels.csv    required
  data/raw/prices/tiingo/{T}.csv.gz (via src.labels.load_prices); QQQ needed for qqq_ret20
  data/raw/market/vix.csv (date, close), data/raw/market/nasdaq100.csv (date, close)
  data/processed/fundamentals_pit.csv, data/processed/press_text_features.csv
  data/raw/earnings_av/{T}.json (annualEarnings gives the fiscal-year-end month)

Output: data/processed/model_table.csv.   Run:  python -m src.features

Feature dictionary (every column of model_table.csv, in file order)
  Identifiers (copied from events.csv)
    event_id          "<TICKER>_<release date>", unique
    ticker, cik       Tiingo price ticker (GOOGL for Alphabet) and SEC CIK
    release_ts_et     release time, ISO 8601 with the New York UTC offset
    release_date_et   calendar date of the release in New York
    reaction_day      first session whose close is after the release
    pre_close_day     last session that closed before the release (end of every window)
    session           pre_market | intraday | after_close
    intraday          1 if the release came during trading hours
    timing_conflict   1 if Alpha Vantage disagrees with SEC on the reaction day (robustness filter)
    label_status      always "ok" here (pending and dropped events are not in the table)
    split             train (release date <= 2021-12-31), val (<= 2023-12-31), else test
  Targets (from labels.csv; ex-post, never features)
    move              adj_close(reaction_day) / adj_close(pre_close_day) - 1
    abs_move          |move|
    log1p_abs_move    log(1 + abs_move), the alternative regression target (EDGE_CASES E.26)
    big_move          1 if abs_move > 2 * sigma20, else 0
    abnormal_move     move - beta250 * (QQQ return over the same interval)
    abs_abnormal_move |abnormal_move|
  History features (earlier events of the same company)
    hist_mean4        mean abs_move of the previous 4 labelled events (NaN if fewer than 4)
    hist_max4         max abs_move of the previous 4 labelled events
    hist_mean8        mean abs_move of the previous 8 labelled events (NaN if fewer than 8)
    hist_max8         max abs_move of the previous 8 labelled events
    n_prior_events    number of earlier labelled events (all of them, not capped at 8)
    hist_mean_abn8    mean abs_abnormal_move of the previous 8 labelled events (>= 4 non-null)
    days_since_prev_event  calendar days from the previous event's release to this release
  Price and volatility features (data up to and including pre_close_day)
    sigma20, sigma60  SD (ddof=1) of daily returns over the 20 / 60 sessions ending pre_close_day
    beta250           OLS beta to QQQ over 250 sessions ending two sessions before the reaction day
    runup20           adjClose(pre_close_day) / adjClose(20 sessions earlier) - 1
    mom60             adjClose(pre_close_day) / adjClose(60 sessions earlier) - 1
    vol_ratio_5_60    mean adjVolume of the last 5 sessions / mean of the last 60 (ending pre_close_day)
    log_mcap          ln(raw close x shares outstanding), shares split-adjusted from the filing date of
                      the count to pre_close_day with Tiingo's splitFactor (USD). NaN when the count is
                      missing, older than 200 days (multi-class filers: Charter, Comcast, Meta ...) or
                      outside 1e6-5e10 shares (unit errors in some early XBRL filings)
  Market features
    vix_close         last VIX close on an NYSE session on or before pre_close_day (NaN if older than 7
                      days; the 34 holiday rows of Cboe's file are ignored). Cboe strikes the VIX close at
                      16:15 ET, so a release between 16:00 and 16:15 on pre_close_day can precede the final
                      print by minutes; the VIX is market-wide, so this is negligible.
    qqq_ret20         QQQ 20-session return ending pre_close_day
    ndx_vol20         SD (ddof=1) of NASDAQ-100 daily returns over the 20 sessions ending pre_close_day
                      (FRED NASDAQ100 from 2006-01-01; QQQ returns before that, because FRED's series
                      does not track QQQ in 2003-2005: daily correlation 0.86-0.94 and SD 30-40% too high)
  Calendar features (the scheduled release timing is known in advance)
    sess_pre_market, sess_intraday, sess_after_close   one-hot of `session`
    weekday           weekday of the reaction day (Monday = 0 ... Friday = 4); categorical code
    fiscal_q          fiscal quarter 1-4 of the quarter being reported (needs the fiscal-year-end
                      month from Alpha Vantage annualEarnings; NaN if unknown); categorical code
    month             calendar month of the release date; categorical code
  Fundamentals (latest 10-Q/10-K filed before the release; data/processed/fundamentals_pit.csv)
    revenue_yoy_growth  revenue of the latest visible quarter / revenue a year earlier - 1
    rnd_to_revenue      R&D expense / revenue of that quarter (NaN for companies without R&D)
    gross_margin        gross profit / revenue of that quarter (NaN if above 1: mismatched XBRL line)
    loss_maker          1 if that quarter's net income is negative, else 0
                        All four are NaN before about 2010 (XBRL phase-in) and when the newest filing
                        used is more than 200 days before pre_close_day. Heavy-tailed (revenue growth
                        reaches 24,000% for Moderna 2021): winsorize inside the training Pipeline.
  Surprise history
    hist_abs_surprise4  mean |surprise_pct| of the previous 4 events (>= 2 non-null), in percent. Heavy-tailed:
                        surprise_pct blows up when the EPS estimate is near zero (maximum about 2,000).
  Text features (previous event's press release; data/processed/press_text_features.csv)
    prev_ai_rate_per_1k  AI-term occurrences per 1,000 words in the previous release
    prev_n_words         length of the previous release in words
  Group features
    tech              1 if the company is in the NASDAQ-100 Technology index (2026-05-01 list)
    sic2              first two digits of the SIC code (categorical code: one-hot it, it is not a quantity)
  Flags kept for filtering (not predictors)
    short_history     1 if n_prior_events < 4 (EDGE_CASES B.13: excluded from training, kept here)
    member_2026_11_04 1 if the company is a Nasdaq-100 member on 2026-11-04. Descriptive only: it
                      is decided after the event, so using it as a predictor would look ahead.
  Leakage audit columns
    max_feature_date       latest calendar date any feature of the row used
    prev_event_id          the previous event whose text / cadence / surprise the row used
    prev_event_reaction_day  that event's reaction day (must be <= pre_close_day)
    fund_asof_filed        filing date of the fundamentals used (must be < release_date_et)
    shares_filed           filing date of the share count used (must be < release_date_et)
"""
from __future__ import annotations

import json
from collections import Counter
from datetime import datetime
from typing import Mapping

import numpy as np
import pandas as pd

from .config import AV_DIR, ET, MARKET_TICKER, PROCESSED, RAW, TRAIN_END, VAL_END
from .labels import load_prices
from .tradingcal import TradingCalendar

VIX_PATH = RAW / "market" / "vix.csv"
NDX_PATH = RAW / "market" / "nasdaq100.csv"
FUNDAMENTALS_PATH = PROCESSED / "fundamentals_pit.csv"
PRESS_PATH = PROCESSED / "press_text_features.csv"
TABLE_PATH = PROCESSED / "model_table.csv"

SHORT_WINDOW, LONG_WINDOW = 4, 8       # events in the short / long move-history windows
MIN_ABN_OBS = 4                        # non-null abnormal moves needed inside the 8-event window
SURPRISE_WINDOW, MIN_SURPRISE_OBS = 4, 2
MAX_MARKET_AGE_DAYS = 7                # a VIX close older than this is treated as missing
# FRED's NASDAQ100 does not follow QQQ before 2006 (daily correlation 0.86-0.94, SD 30-40% too
# high in 2003-2005, against 0.99+ and ratio 1.0 afterwards), so earlier returns come from QQQ.
NDX_TRUSTED_FROM = pd.Timestamp("2006-01-01")
# SEC XBRL data problems seen in the first full build: cover-page share counts that are not
# updated for years (multi-class filers), counts in the wrong unit (0, 1, 1e12, 5e14) and
# fundamentals whose latest visible quarter is more than two quarters old. They become NaN.
MAX_FUNDAMENTALS_AGE_DAYS = 200        # calendar days from filing (or share-count date) to pre_close_day
SHARES_RANGE = (1e6, 5e10)             # plausible raw share count of a Nasdaq-100 company

# --------------------------------------------------------------------------- columns
ID_COLUMNS = ["event_id", "ticker", "cik", "release_ts_et", "release_date_et", "reaction_day",
              "pre_close_day", "session", "intraday", "timing_conflict", "label_status", "split"]
TARGET_COLUMNS = ["move", "abs_move", "log1p_abs_move", "big_move", "abnormal_move",
                  "abs_abnormal_move"]
HISTORY_FEATURES = ["hist_mean4", "hist_max4", "hist_mean8", "hist_max8", "n_prior_events",
                    "hist_mean_abn8", "days_since_prev_event"]
PRICE_FEATURES = ["sigma20", "sigma60", "beta250", "runup20", "mom60", "vol_ratio_5_60",
                  "log_mcap"]
MARKET_FEATURES = ["vix_close", "qqq_ret20", "ndx_vol20"]
CALENDAR_FEATURES = ["sess_pre_market", "sess_intraday", "sess_after_close", "weekday",
                     "fiscal_q", "month"]
FUNDAMENTAL_FEATURES = ["revenue_yoy_growth", "rnd_to_revenue", "gross_margin", "loss_maker"]
SURPRISE_FEATURES = ["hist_abs_surprise4"]
TEXT_FEATURES = ["prev_ai_rate_per_1k", "prev_n_words"]
GROUP_FEATURES = ["tech", "sic2"]
FEATURE_COLUMNS = (HISTORY_FEATURES + PRICE_FEATURES + MARKET_FEATURES + CALENDAR_FEATURES
                   + FUNDAMENTAL_FEATURES + SURPRISE_FEATURES + TEXT_FEATURES + GROUP_FEATURES)
FLAG_COLUMNS = ["short_history", "member_2026_11_04"]
AUDIT_COLUMNS = ["max_feature_date", "prev_event_id", "prev_event_reaction_day",
                 "fund_asof_filed", "shares_filed"]
TABLE_COLUMNS = ID_COLUMNS + TARGET_COLUMNS + FEATURE_COLUMNS + FLAG_COLUMNS + AUDIT_COLUMNS
# Ex-post facts about the event's own quarter; they may never appear in the table.
FORBIDDEN_FEATURES = ("surprise_pct", "eps_reported", "eps_estimated")

FUND_INPUT_COLUMNS = ["event_id", "fund_asof_filed", "revenue_yoy_growth", "rnd_to_revenue",
                      "gross_margin", "loss_maker", "shares_outstanding", "shares_end",
                      "shares_filed"]
# The labels.csv columns this table copies (a subset of src.labels.LABEL_COLUMNS: raw closes,
# volumes and beta_n are not model columns). Not the same list despite the shared name.
LABEL_COLUMNS = ["event_id", "label_status", "move", "abs_move", "big_move", "abnormal_move",
                 "abs_abnormal_move", "sigma20", "sigma60", "beta250"]


class LeakageError(AssertionError):
    """Raised when a row of the model table could have used information from after its release."""


# ------------------------------------------------------------------------- small helpers
def _ns(x):
    """Convert a Series / Index of dates to datetime64[ns] so different sources compare cleanly."""
    return x.astype("datetime64[ns]")


def _day(values) -> np.ndarray:
    """ISO date strings -> numpy datetime64[D] (NaT for missing)."""
    return pd.to_datetime(pd.Series(values)).to_numpy().astype("datetime64[D]")


def _iso(s: pd.Series) -> pd.Series:
    """Datetime Series -> 'YYYY-MM-DD' strings (NaN where missing), the CSV representation."""
    return pd.to_datetime(s).dt.strftime("%Y-%m-%d")


def assign_split(release_date_et) -> pd.Series:
    """Chronological split of PLAN_DETAILS 6 from the release date in New York.

    train: release_date_et <= 2021-12-31; val: <= 2023-12-31; test: everything later.
    Dates are compared as dates, so 2021-12-31 (even a 17:00 release) is train and
    2022-01-01 is val. Never shuffle across these groups.
    """
    d = pd.to_datetime(pd.Series(release_date_et))
    if d.isna().any():                    # NaT <= date is False, so it would silently become "test"
        raise ValueError(f"assign_split: {int(d.isna().sum())} release date(s) missing")
    out = pd.Series("test", index=d.index, dtype="object")
    out[d <= pd.Timestamp(VAL_END)] = "val"
    out[d <= pd.Timestamp(TRAIN_END)] = "train"
    return out


def asof_lookup(series: pd.Series, dates, max_age_days: int = MAX_MARKET_AGE_DAYS
                ) -> tuple[np.ndarray, pd.DatetimeIndex]:
    """Last observation of `series` on or before each date, and the date it was observed.

    Used for the VIX: "the last close <= pre_close_day". An observation older than
    `max_age_days` calendar days is treated as missing, so a gap in the file shows up as
    NaN instead of a silently stale value. Returns (values, observation dates); both are
    NaN / NaT where nothing qualifies.
    """
    dates = _ns(pd.DatetimeIndex(dates))
    s = series.dropna().sort_index()
    if s.empty:
        return np.full(len(dates), np.nan), pd.DatetimeIndex([pd.NaT] * len(dates))
    obs = _ns(pd.DatetimeIndex(s.index))
    pos = obs.searchsorted(dates, side="right") - 1           # last observation <= date
    # pos is -1 when no observation is on or before the date; clamp it so the indexing below is
    # valid, and let `ok` (pos >= 0) turn those rows into NaN / NaT.
    safe = np.maximum(pos, 0)
    used = obs[safe]
    ok = (pos >= 0) & np.asarray((dates - used).days <= max_age_days)
    return np.where(ok, s.to_numpy(float)[safe], np.nan), used.where(ok)


# --------------------------------------------------------------------- fiscal calendar
def nominal_month(d) -> int:
    """Calendar month of the nearest month end (52/53-week fiscal years end a few days off).

    A period ending 2026-01-25 (NVIDIA) or 2026-01-03 (a 52/53-week December year) is
    assigned to January and December: subtracting 15 days before reading the month
    snaps the date to the nearest month end.
    """
    return (pd.Timestamp(d) - pd.Timedelta(days=15)).month


def fye_month_from_annual(fiscal_dates: list[str]) -> int | None:
    """Most common fiscal-year-end month among Alpha Vantage's annualEarnings dates.

    The newest annual row is usually a partial current year dated at the latest quarter end,
    so the mode is used rather than the newest date, and ties go to the older rows.
    """
    months = [nominal_month(d) for d in sorted(fiscal_dates, reverse=True)]
    if not months:
        return None
    counts = Counter(months)
    # Most frequent month; on a tie `months.index(m)` (first position in the newest-first list)
    # is larger for the month whose first appearance is older, so the older rows win.
    return max(counts, key=lambda m: (counts[m], months.index(m)))


def fiscal_quarter(fye_month: int | None, period_end=None, release_date=None) -> float:
    """Fiscal quarter number 1-4 of the quarter being reported (NaN if the FYE month is unknown).

    With the quarter's `period_end` (Alpha Vantage fiscalDateEnding) the quarter is the number of
    months after the fiscal year end, in blocks of three: FYE January gives April = Q1, July = Q2,
    October = Q3, January = Q4. When the period end is missing, the reported quarter is taken to be
    the latest quarter-end month that finished before the release date.
    """
    if fye_month is None or pd.isna(fye_month):
        return np.nan
    if period_end is not None and not pd.isna(period_end):
        m = nominal_month(period_end)
    elif release_date is not None and not pd.isna(release_date):
        month = pd.Timestamp(release_date).month
        # The 1-3 months before the release month, nearest first, wrapped into 1-12. They are three
        # consecutive months and quarter ends are three months apart, so exactly one qualifies.
        m = next(c for c in (((month - 1 - k) % 12) + 1 for k in (1, 2, 3))
                 if (c - fye_month) % 3 == 0)
    else:
        return np.nan
    # m is a quarter-end month; months after the fiscal year end, in blocks of three, give Q1..Q4
    # (the FYE month itself is 12 after, hence Q4).
    return float(((m - int(fye_month) - 1) % 12) // 3 + 1)


def load_fye_months(tickers) -> dict[str, int]:
    """Fiscal-year-end month per ticker from data/raw/earnings_av/{T}.json (missing -> absent)."""
    out: dict[str, int] = {}
    for t in tickers:
        path = AV_DIR / f"{t}.json"
        if not path.exists():
            continue
        annual = json.loads(path.read_text(encoding="utf-8")).get("annualEarnings", [])
        month = fye_month_from_annual([a["fiscalDateEnding"] for a in annual
                                       if a.get("fiscalDateEnding")])
        if month is not None:
            out[t] = month
    return out


# ---------------------------------------------------------------------- history features
def prior_event_features(ev: pd.DataFrame) -> pd.DataFrame:
    """History features of every event, computed from the company's earlier events only.

    `ev` needs: cik, event_id, accession, release_ts_et, release_date_et, reaction_day,
    pre_close_day, label_status, abs_move, abs_abnormal_move, surprise_pct. For each event
    the eligible earlier events are those of the same CIK whose reaction_day is on or before
    this event's pre_close_day (EDGE_CASES D.22). That set is a prefix of the company's events
    sorted by reaction day, found with a binary search; the event itself and every later event
    have reaction_day > pre_close_day and can never be in it.

    Returns a DataFrame aligned with `ev.index` holding the HISTORY_FEATURES, short_history,
    hist_abs_surprise4, prev_event_id, prev_event_reaction_day and prev_accession.
    """
    n = len(ev)
    rd, pc = _day(ev["reaction_day"]), _day(ev["pre_close_day"])
    if np.isnat(rd).any() or np.isnat(pc).any():   # searchsorted puts NaT last: the event would see all later ones
        raise ValueError("prior_event_features: reaction_day / pre_close_day missing")
    rel_day = _day(ev["release_date_et"])
    # Release instant as naive UTC; only used to order two events of one company that share a
    # reaction day.
    rel_utc = pd.to_datetime(ev["release_ts_et"], utc=True).dt.tz_convert(None).to_numpy()
    abs_move = ev["abs_move"].to_numpy(float)
    abs_abn = ev["abs_abnormal_move"].to_numpy(float)
    abs_sur = ev["surprise_pct"].abs().to_numpy(float)
    labelled = ((ev["label_status"] == "ok") & ev["abs_move"].notna()).to_numpy()
    ids, acc = ev["event_id"].to_numpy(object), ev["accession"].to_numpy(object)

    # NaN means "not enough history" (D.24: imputation is left to the Pipelines); a count of
    # prior events is the one column where 0 is a real value.
    out = {c: np.full(n, np.nan) for c in HISTORY_FEATURES + SURPRISE_FEATURES}
    out["n_prior_events"] = np.zeros(n)
    prev_id = np.full(n, None, dtype=object)
    prev_acc = np.full(n, None, dtype=object)
    prev_rd = np.full(n, np.datetime64("NaT", "D"))

    # CIK, not ticker: GOOG and GOOGL are one company (B.11).
    for pos in ev.groupby("cik", sort=False).indices.values():
        # np.lexsort treats its LAST key as the primary one: reaction day, then release instant.
        pos = pos[np.lexsort((rel_utc[pos], rd[pos]))]       # oldest reaction day first
        # `lab` = positions (inside `pos`) of the labelled events; rd_lab is their reaction days.
        rd_g, lab = rd[pos], np.flatnonzero(labelled[pos])
        rd_lab = rd_g[lab]
        for j, i in enumerate(pos):
            # side="right" counts reaction days <= pre_close_day: an event that reacted on the
            # pre-close day itself closed before this release, so its move was public (D.22). The
            # sorted order makes those events a prefix, and the event itself (reaction day after
            # its own pre-close day) is never in it.
            k_all = np.searchsorted(rd_g, pc[i], side="right")     # earlier events, any status
            k_lab = np.searchsorted(rd_lab, pc[i], side="right")   # earlier labelled events
            out["n_prior_events"][i] = k_lab
            moves = abs_move[pos[lab[:k_lab]]]
            if k_lab >= SHORT_WINDOW:
                out["hist_mean4"][i], out["hist_max4"][i] = moves[-4:].mean(), moves[-4:].max()
            if k_lab >= LONG_WINDOW:
                out["hist_mean8"][i], out["hist_max8"][i] = moves[-8:].mean(), moves[-8:].max()
                abn = abs_abn[pos[lab[k_lab - LONG_WINDOW:k_lab]]]
                # An abnormal move is NaN where its beta had too few observations (C.17), so the
                # mean needs MIN_ABN_OBS finite values and averages only those.
                if np.isfinite(abn).sum() >= MIN_ABN_OBS:
                    out["hist_mean_abn8"][i] = np.nanmean(abn)
            if k_all:
                # Cadence, surprise and text features use the previous event of ANY status: its
                # release, surprise and press release were public whether or not it got a label.
                last = pos[k_all - 1]
                prev_id[i], prev_acc[i], prev_rd[i] = ids[last], acc[last], rd[last]
                out["days_since_prev_event"][i] = (rel_day[i] - rel_day[last]).astype(int)
                sur = abs_sur[pos[max(0, k_all - SURPRISE_WINDOW):k_all]]
                if np.isfinite(sur).sum() >= MIN_SURPRISE_OBS:
                    out["hist_abs_surprise4"][i] = np.nanmean(sur)

    res = pd.DataFrame(out, index=ev.index)
    res["n_prior_events"] = res["n_prior_events"].astype(int)
    res["short_history"] = (res["n_prior_events"] < SHORT_WINDOW).astype(int)
    res["prev_event_id"], res["prev_accession"] = prev_id, prev_acc
    res["prev_event_reaction_day"] = prev_rd
    return res


# ----------------------------------------------------------- price and market features
def price_features(t: pd.DataFrame, prices: Mapping[str, pd.DataFrame],
                   grid: pd.DatetimeIndex) -> pd.DataFrame:
    """runup20, mom60, vol_ratio_5_60, log_mcap and a price-row-exists flag at pre_close_day.

    Each ticker's prices are laid on the trading-calendar grid (`grid`), so "20 sessions earlier"
    means 20 NYSE sessions and a missing price day shows up as NaN rather than shifting the
    window. All windows end at pre_close_day inclusive; nothing after it is read.
    `t` needs: ticker, pc (Timestamp of pre_close_day), shares_outstanding, shares_end,
    shares_filed. log_mcap = ln(raw close x split-adjusted shares): the share count is dated by
    its filing date `shares_filed` (or `shares_end` if that is missing, and never later than
    pre_close_day) and is multiplied by the product of Tiingo splitFactor over the sessions after
    that date up to pre_close_day, so a split between the filing and the close does not distort
    market cap. The filing date, not the date of the count, because a statement is restated for
    splits effective before it is issued: Alphabet's 10-Q filed 2022-07-27 gives its 2022-06-30
    count already after the 20-for-1 split of 2022-07-18.
    """
    cols = ["runup20", "mom60", "vol_ratio_5_60", "log_mcap", "has_price_row"]
    out = pd.DataFrame(np.nan, index=t.index, columns=cols)
    for ticker, idx in t.groupby("ticker").groups.items():
        p = prices.get(ticker)
        if p is None:
            continue
        pcs = pd.DatetimeIndex(t.loc[idx, "pc"])
        g = p.reindex(grid)
        adj, vol = g["adjClose"], g["adjVolume"]
        # min_periods = the full window: a missing price day gives NaN instead of an average over
        # fewer sessions. avg60.where(avg60 > 0) below avoids dividing by a zero-volume window.
        avg60 = vol.rolling(60, min_periods=60).mean()
        # Each series is computed over the whole grid and then read at the pre_close_days (the
        # reindex(pcs)); every shift / rolling window looks backwards, so nothing after the
        # pre-close day can reach a row (D.20).
        feats = pd.DataFrame({
            "runup20": adj / adj.shift(20) - 1,
            "mom60": adj / adj.shift(60) - 1,
            "vol_ratio_5_60": vol.rolling(5, min_periods=5).mean() / avg60.where(avg60 > 0),
            "raw_close": g["close"],
            "has_price_row": adj.notna().astype(float),
        }).reindex(pcs)

        # Market cap: shares as filed x raw close, with the splits since the filing applied.
        count_date = pd.to_datetime(t.loc[idx, "shares_filed"]).fillna(
            pd.to_datetime(t.loc[idx, "shares_end"]))
        count_date = _ns(count_date.where(count_date.isna() | (count_date <= t.loc[idx, "pc"]),
                                          t.loc[idx, "pc"]))      # never later than pre_close_day
        # Cumulative split factor since the start of the file: the ratio of two entries is the
        # product of the splits between those two dates.
        splits = (p["splitFactor"].fillna(1.0) if "splitFactor" in p
                  else pd.Series(1.0, index=p.index)).cumprod().to_numpy()
        rows = p.index.to_numpy()

        def cum_split(dates: pd.DatetimeIndex) -> np.ndarray:
            """Cumulative split factor on the last price row <= date (1.0 before the first row)."""
            k = np.searchsorted(rows, dates.to_numpy(), side="right") - 1
            return np.where(k >= 0, splits[np.maximum(k, 0)], 1.0)

        # Splits after the count date up to pre_close_day: restates the filed share count into the
        # units of the raw close. fillna(pc) gives rows with no count date a factor of 1.0; `valid`
        # then sets their market cap to NaN.
        factor = cum_split(pcs) / cum_split(pd.DatetimeIndex(count_date.fillna(t.loc[idx, "pc"])))
        mcap = (feats["raw_close"].to_numpy() * factor
                * t.loc[idx, "shares_outstanding"].to_numpy(float))
        valid = count_date.notna().to_numpy() & (mcap > 0)       # the log needs a positive cap
        feats["log_mcap"] = np.log(np.where(valid, mcap, np.nan))
        out.loc[idx, cols] = feats[cols].to_numpy()
    return out


def market_features(pcs: pd.Series, prices: Mapping[str, pd.DataFrame], vix: pd.Series | None,
                    ndx: pd.Series | None, grid: pd.DatetimeIndex) -> pd.DataFrame:
    """vix_close, qqq_ret20 and ndx_vol20 at each pre_close_day, plus the dates they used.

    Both index series are laid on the session grid first, so a date that is not an NYSE session
    is dropped (Cboe's VIX file has rows on 34 holidays since 2022, FRED lists Good Friday 2019)
    and a session missing from the file stays missing instead of being bridged.
    vix_close is the last VIX close on or before pre_close_day. qqq_ret20 is QQQ's 20-session
    return. ndx_vol20 is the sample SD (ddof=1) of 20 daily NASDAQ-100 returns ending at
    pre_close_day; returns dated before NDX_TRUSTED_FROM come from QQQ instead of FRED (NaN if
    QQQ is not available either), and the SD is NaN unless all 20 returns exist.
    """
    idx = pd.DatetimeIndex(_ns(pcs))
    nan, nat = np.full(len(idx), np.nan), pd.DatetimeIndex([pd.NaT] * len(idx))
    vix_close, vix_date = nan, nat
    if vix is not None:
        vix_close, vix_date = asof_lookup(vix.set_axis(_ns(pd.DatetimeIndex(vix.index))).reindex(grid), idx)
    qqq_ret20, qqq_daily = nan, np.nan
    if MARKET_TICKER in prices:
        adj = prices[MARKET_TICKER]["adjClose"].reindex(grid)
        qqq_ret20 = (adj / adj.shift(20) - 1).reindex(idx).to_numpy()
        qqq_daily = adj / adj.shift(1) - 1
    ndx_vol20, ndx_date = nan, nat
    if ndx is not None:
        level = ndx.set_axis(_ns(pd.DatetimeIndex(ndx.index))).reindex(grid)
        daily = (level / level.shift(1) - 1).where(grid >= NDX_TRUSTED_FROM, qqq_daily)
        ndx_vol20 = daily.rolling(20, min_periods=20).std(ddof=1).reindex(idx).to_numpy()
        # Audit date only where the feature exists, so a row with ndx_vol20 = NaN does not count
        # the day in its max_feature_date.
        ndx_date = idx.where(~np.isnan(ndx_vol20))
    return pd.DataFrame({"vix_close": vix_close, "vix_date": vix_date, "qqq_ret20": qqq_ret20,
                         "ndx_vol20": ndx_vol20, "ndx_date": ndx_date}, index=pcs.index)


def drop_unusable_fundamentals(t: pd.DataFrame) -> pd.DataFrame:
    """Set fundamentals and share counts that cannot be trusted at pre_close_day to NaN.

    `t` needs: pc (Timestamp of pre_close_day), the FUND_INPUT_COLUMNS. A value is unknown (NaN,
    never a guess) when
      * the fundamentals' newest filing is more than MAX_FUNDAMENTALS_AGE_DAYS before pc: the
        company's recent filings were not parsed, so the "latest quarter" is not the latest;
      * gross_margin is above 1 (cost of revenue cannot be negative: a mismatched XBRL line);
      * the share count is outside SHARES_RANGE (0, 1 and 1e12+ are unit errors in the filing)
        or was dated more than MAX_FUNDAMENTALS_AGE_DAYS before pc (multi-class filers, e.g.
        Charter, Comcast and Meta, report class counts the SEC API does not return, so the last
        count it has can be years old).
    The audit dates of a discarded value are cleared too, since the row no longer used it.
    """
    t = t.copy()
    age = lambda col: (t["pc"] - pd.to_datetime(t[col])).dt.days
    stale = age("fund_asof_filed") > MAX_FUNDAMENTALS_AGE_DAYS            # NaT -> False
    for col in ("fund_asof_filed", "revenue_yoy_growth", "rnd_to_revenue", "gross_margin", "loss_maker"):
        t[col] = t[col].mask(stale)
    t["gross_margin"] = t["gross_margin"].where(~(t["gross_margin"] > 1))
    # Age is measured from the date the count refers to (`shares_end`), the same date that
    # fundamentals.share_features applies MAX_AGE_DAYS to; the filing date only stands in when it
    # is missing. (price_features dates the split adjustment from the filing date instead.)
    count_date = pd.to_datetime(t["shares_end"]).fillna(pd.to_datetime(t["shares_filed"]))
    shares = pd.to_numeric(t["shares_outstanding"], errors="coerce")
    unusable = ~shares.between(*SHARES_RANGE) | ((t["pc"] - count_date).dt.days > MAX_FUNDAMENTALS_AGE_DAYS)
    for col in ("shares_outstanding", "shares_end", "shares_filed"):
        t[col] = t[col].mask(unusable)
    return t


# ------------------------------------------------------------------------- the table
def build_model_table(events: pd.DataFrame, labels: pd.DataFrame,
                      prices: Mapping[str, pd.DataFrame], cal: TradingCalendar,
                      vix: pd.Series | None = None, ndx: pd.Series | None = None,
                      fundamentals: pd.DataFrame | None = None,
                      press: pd.DataFrame | None = None,
                      fye_months: Mapping[str, int] | None = None) -> pd.DataFrame:
    """Targets and pre-release features for every event with label_status == "ok".

    events, labels   events.csv and labels.csv (all events: earlier unlabelled ones still
                     feed the cadence, surprise and text features)
    prices           ticker -> Tiingo frame (as src.labels.load_prices returns), incl. QQQ
    cal              trading calendar (sessions define the "N sessions earlier" windows)
    vix, ndx         Series of closes indexed by date, or None (columns become NaN)
    fundamentals     fundamentals_pit.csv as a DataFrame, or None
    press            press_text_features.csv as a DataFrame, or None
    fye_months       ticker -> fiscal-year-end month, or None

    The result is checked with `assert_no_leakage` before it is returned, so a table that
    could have looked ahead never leaves this function. Pending and dropped events are not
    in the table. Columns are documented in the module docstring (TABLE_COLUMNS).
    """
    fye_months = fye_months or {}
    prices = {k: v.set_axis(_ns(pd.DatetimeIndex(v.index))).sort_index() for k, v in prices.items()}
    if events["event_id"].duplicated().any():
        raise ValueError("events: event_id is not unique")
    # validate="many_to_one": labels must hold one row per event_id, otherwise the merge would
    # silently duplicate events (and their history features).
    ev = events.merge(labels[LABEL_COLUMNS], on="event_id", how="left", validate="many_to_one")
    # History is computed on ALL events and only then restricted to the labelled ones: unlabelled
    # earlier events still feed the cadence, surprise and text features (see the module docstring).
    ev = pd.concat([ev, prior_event_features(ev)], axis=1)
    t = ev[ev["label_status"] == "ok"].reset_index(drop=True)
    t["pc"] = _ns(pd.to_datetime(t["pre_close_day"]))

    # Fundamentals, joined by event (the builder already restricted them to filings before the release).
    fund = pd.DataFrame(columns=FUND_INPUT_COLUMNS)
    if fundamentals is not None:
        fund = fundamentals.reindex(columns=FUND_INPUT_COLUMNS)
    fund["loss_maker"] = pd.to_numeric(fund["loss_maker"].replace({"True": 1, "False": 0, True: 1, False: 0}),
                                       errors="coerce")
    t = t.merge(fund, on="event_id", how="left", validate="one_to_one")   # a duplicate would pick a filing silently
    t = drop_unusable_fundamentals(t)

    # The calendar runs on into 2027 for the live window; sessions after the last pre_close_day
    # are never read, so the grid stops there.
    grid = pd.DatetimeIndex(cal.sessions).astype("datetime64[ns]")
    grid = grid[grid <= (t["pc"].max() if len(t) else grid.max())]
    t = pd.concat([t, price_features(t, prices, grid),
                   market_features(t["pc"], prices, vix, ndx, grid)], axis=1)

    # Previous event's press release (never the event's own).
    t["prev_ai_rate_per_1k"], t["prev_n_words"] = np.nan, np.nan
    if press is not None and len(press):
        good = press
        if "status" in press:
            good = press[press["status"].isna() | press["status"].astype(str).str.lower()
                         .str.startswith("ok")]
        good = good.drop_duplicates("accession").set_index("accession")
        t["prev_ai_rate_per_1k"] = t["prev_accession"].map(good["ai_rate_per_1k"]).astype(float)
        words = t["prev_accession"].map(good["n_words"]).astype(float)
        # A word count of 0 is treated as unknown (NaN), not as a release of length 0.
        t["prev_n_words"] = words.where(words > 0)

    # Calendar and group features.
    t["sess_pre_market"] = (t["session"] == "pre_market").astype(int)
    t["sess_intraday"] = (t["session"] == "intraday").astype(int)
    t["sess_after_close"] = (t["session"] == "after_close").astype(int)
    t["weekday"] = pd.to_datetime(t["reaction_day"]).dt.weekday
    t["month"] = pd.to_datetime(t["release_date_et"]).dt.month
    t["fiscal_q"] = [fiscal_quarter(fye_months.get(tk), pe, rd)
                     for tk, pe, rd in zip(t["ticker"], t["fiscal_period_end"], t["release_date_et"])]
    t["sic2"] = t["sic"] // 100          # 4-digit SIC code -> its 2-digit industry group
    t["log1p_abs_move"] = np.log1p(t["abs_move"])
    t["split"] = assign_split(t["release_date_et"])

    # Latest date any feature of the row used (price features all end at pre_close_day).
    dates = pd.DataFrame({
        "price": t["pc"].where(t["has_price_row"] == 1),
        "vix": t["vix_date"], "ndx": t["ndx_date"],
        "prev": _ns(pd.to_datetime(t["prev_event_reaction_day"])),
        "fund": pd.to_datetime(t["fund_asof_filed"]), "shares": pd.to_datetime(t["shares_filed"]),
    })
    t["max_feature_date"] = dates.max(axis=1)

    for col in ("max_feature_date", "prev_event_reaction_day", "fund_asof_filed", "shares_filed"):
        t[col] = _iso(t[col])
    # Sort on the UTC instant: release_ts_et strings carry -04:00 or -05:00 and would not sort
    # chronologically across a DST change.
    t["_release_utc"] = pd.to_datetime(t["release_ts_et"], utc=True)
    t = t.sort_values(["_release_utc", "ticker"]).reset_index(drop=True)
    table = t[TABLE_COLUMNS]
    assert_no_leakage(table, cal)
    return table


def _close_utc(days: pd.Series, cal: TradingCalendar) -> pd.Series:
    """Regular-session close (16:00 ET, 13:00 on early-close days) of each date, in UTC (NaT where missing)."""
    days = pd.to_datetime(days)
    out = pd.Series(pd.NaT, index=days.index, dtype="datetime64[ns, UTC]")
    # Row by row because the close time depends on the date (13:00 on early-close days) and on the
    # EST / EDT offset, which zoneinfo resolves per date.
    for i, d in days.dropna().items():
        d = d.date()
        out[i] = pd.Timestamp(datetime.combine(d, cal.close_time(d), tzinfo=ET)).tz_convert("UTC")
    return out


def assert_no_leakage(df: pd.DataFrame, cal: TradingCalendar | None = None) -> None:
    """Raise LeakageError unless every row of the table could have been built before its release.

    Checks, per row (EDGE_CASES D.20-D.23):
      1. the release timestamp is present and release_date_et is its New York calendar date;
      2. pre_close_day is a session that closed (16:00 ET, or 13:00 on early-close days, as given
         by TradingCalendar.close_time) no later than release_ts_et, reaction_day is one that
         closes after it, and, when the calendar has sessions, they are consecutive sessions;
      3. max_feature_date, the latest date any feature used, is not after pre_close_day and its
         close is not after release_ts_et;
      4. fund_asof_filed and shares_filed, when present, are strictly before release_date_et;
      5. prev_event_reaction_day, when present, is on or before pre_close_day, i.e. the previous
         event's reaction (and so its move) was already public;
      6. no own-quarter surprise column is in the table and no target column is listed as a
         feature.
    max_feature_date must be present: a row whose latest data date cannot be established
    cannot be verified and is treated as a failure.
    """
    cal = cal or TradingCalendar([])        # close_time needs no session list
    problems: list[str] = []

    def flag(mask, message: str) -> None:
        """Record `message` with the offending event ids when any row of `mask` is True."""
        mask = np.asarray(mask, dtype=bool)
        if mask.any():
            ids = df.loc[mask, "event_id"].head(3).tolist() if "event_id" in df else []
            problems.append(f"{message}: {int(mask.sum())} row(s), e.g. {ids}")

    bad_cols = [c for c in FORBIDDEN_FEATURES if c in df.columns]
    if bad_cols:
        problems.append(f"own-quarter columns present in the table: {bad_cols}")
    overlap = sorted(set(FEATURE_COLUMNS) & set(TARGET_COLUMNS + list(FORBIDDEN_FEATURES)))
    if overlap:
        problems.append(f"targets listed as features: {overlap}")

    release = pd.to_datetime(df["release_ts_et"], utc=True)
    release_date = pd.to_datetime(df["release_date_et"])
    flag(release.isna(), "release_ts_et missing")
    flag(release.dt.tz_convert(ET).dt.tz_localize(None).dt.normalize() != release_date,
         "release_date_et is not the New York date of release_ts_et")
    pre_close, reaction = pd.to_datetime(df["pre_close_day"]), pd.to_datetime(df["reaction_day"])
    flag(pre_close >= reaction, "pre_close_day is not before reaction_day")
    flag((_close_utc(pre_close, cal) > release).fillna(False),
         "pre_close_day closes after the release (the window would include trading after it)")
    flag((_close_utc(reaction, cal) <= release).fillna(False), "reaction_day closes before the release")
    if cal.sessions:
        # Session -> the session after it, so pre_close_day must map exactly to reaction_day.
        next_session = pd.Series(cal.sessions[1:], index=pd.to_datetime(cal.sessions[:-1]))
        flag(pd.to_datetime(pre_close.map(next_session)) != reaction,
             "pre_close_day is not the session before reaction_day")

    last = pd.to_datetime(df["max_feature_date"])
    flag(last.isna(), "max_feature_date missing (cannot verify)")
    flag((last > pre_close).fillna(False), "max_feature_date is after pre_close_day")
    flag((_close_utc(last, cal) > release).fillna(False), "feature data dated after the release "
         "(close of max_feature_date is later than release_ts_et)")

    for col in ("fund_asof_filed", "shares_filed"):
        if col in df:
            flag((pd.to_datetime(df[col]) >= release_date).fillna(False),
                 f"{col} is not strictly before release_date_et")
    if "prev_event_reaction_day" in df:
        flag((pd.to_datetime(df["prev_event_reaction_day"]) > pre_close).fillna(False),
             "previous-event features use an event whose reaction_day is after pre_close_day")
    if problems:
        raise LeakageError("; ".join(problems))


# ------------------------------------------------------------------------- file I/O
def load_close_series(path) -> pd.Series | None:
    """A (date, close) CSV as a float Series indexed by date; None if the file is missing."""
    if not path.exists():
        return None
    d = pd.read_csv(path)
    d.columns = [c.lower() for c in d.columns]
    close = pd.to_numeric(d["close"], errors="coerce")
    s = pd.Series(close.to_numpy(), index=pd.to_datetime(d["date"])).dropna().sort_index()
    return s[~s.index.duplicated(keep="last")]


def summarize(table: pd.DataFrame) -> dict[str, pd.DataFrame]:
    """Row counts by split (and tech flag) and the share of non-null values per model column.

    `non_null_share` has one row per feature / flag, the share over the whole table in column
    `non_null_share` and the share inside each chronological split in `train`, `val`, `test`.
    """
    counts = table.groupby(["split", "tech"]).size().unstack(fill_value=0)
    counts.columns = [f"tech={c}" for c in counts.columns]
    counts["rows"] = counts.sum(axis=1)
    counts = counts.reindex(["train", "val", "test"]).fillna(0).astype(int)
    cols = FEATURE_COLUMNS + FLAG_COLUMNS
    nonnull = table[cols].notna().mean().round(3).rename("non_null_share").to_frame()
    by_split = table[cols].notna().groupby(table["split"]).mean().round(3).T
    return {"split_counts": counts,
            "non_null_share": nonnull.join(by_split.reindex(columns=["train", "val", "test"]))}


def build(write: bool = True) -> pd.DataFrame:
    """Read every input, build the model table, re-check it on disk and write model_table.csv."""
    cal = TradingCalendar.from_prices()
    events = pd.read_csv(PROCESSED / "events.csv")
    labels = pd.read_csv(PROCESSED / "labels.csv")
    ok_ids = set(labels.loc[labels["label_status"] == "ok", "event_id"])
    tickers = sorted(set(events.loc[events["event_id"].isin(ok_ids), "ticker"]) | {MARKET_TICKER})
    prices = {t: p for t in tickers if (p := load_prices(t)) is not None}
    fundamentals = pd.read_csv(FUNDAMENTALS_PATH) if FUNDAMENTALS_PATH.exists() else None
    if fundamentals is not None and set(FUND_INPUT_COLUMNS) - set(fundamentals.columns):
        raise ValueError(f"{FUNDAMENTALS_PATH.name} lacks columns "         # reindex would turn them into NaN
                         f"{sorted(set(FUND_INPUT_COLUMNS) - set(fundamentals.columns))}")
    press = pd.read_csv(PRESS_PATH) if PRESS_PATH.exists() else None
    table = build_model_table(
        events, labels, prices, cal, vix=load_close_series(VIX_PATH),
        ndx=load_close_series(NDX_PATH), fundamentals=fundamentals, press=press,
        fye_months=load_fye_months(tickers))
    if write:
        table.to_csv(TABLE_PATH, index=False)
        assert_no_leakage(pd.read_csv(TABLE_PATH), cal)      # what is on disk is clean too
    return table


def main() -> None:
    """Build and write the model table, then print row counts by split and the non-null shares."""
    table = build()
    s = summarize(table)
    print(f"model_table.csv: {len(table)} rows, {table['ticker'].nunique()} tickers, "
          f"{table['release_date_et'].min()} to {table['release_date_et'].max()}")
    print(s["split_counts"].to_string())
    print(s["non_null_share"].to_string())


if __name__ == "__main__":
    main()
