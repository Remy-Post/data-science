"""Targets for each event: the earnings-day move and the pre-event volatility that scales it.

Definitions (PLAN_DETAILS 2, EDGE_CASES C):
  move           adj_close(reaction_day) / adj_close(pre_close_day) - 1
  abs_move       |move|
  sigma20/60     sample SD (ddof=1) of daily simple returns over the 20 / 60 sessions
                 ending at pre_close_day
  big_move       abs_move > 2 * sigma20
  beta250        OLS slope of the stock's daily returns on QQQ's over the 250 sessions
                 ending two sessions before the reaction day (needs >= 120 pairs, C.17)
  qqq_move       QQQ's return over the same pre_close -> reaction interval
  abnormal_move  move - beta250 * qqq_move  (removes market-wide days: FOMC, CPI, ...)

Returns use split- and dividend-adjusted closes; raw closes are kept because option
strikes are quoted against raw prices (C.15). A missing pre-close or reaction-day price
drops the event with a logged reason; a zero-volume reaction day is flagged (C.16).

Suspect price bars (C.16). A label built on a bad bar is silently wrong, so the pre-close and
reaction-day bars are checked and the event is dropped as "suspect price bar (...)" when
  * the bar is flat (open = high = low = close with volume > 0): a liquid stock does not trade at
    one price all day, so it is a placeholder, e.g. ADSK 2014-08-15 (the previous close, 14.3 M
    shares), or
  * Tiingo's split-adjusted close differs by more than 2% (+ one cent) from Cboe's close (data/raw/prices/
    cboe, which is split- but not dividend-adjusted). Cboe's own history has artefacts (split
    seams 2004-2007, a dividend-adjusted vintage: COST sits 5% off for years), so the test is on
    the DEVIATION FROM THE NEIGHBOURING BARS' OFFSET: a constant offset over +-5 sessions is a
    vendor artefact and cancels, an isolated 7% gap (ADSK) does not. Without Cboe data the bar
    is not checked. Bars inside the sigma and beta windows are not checked.
Events whose reaction day is after the last market (QQQ) price date are left unlabelled
("pending"); a reaction day inside the market's history but missing from the company's own
file is a data gap and is dropped, not pending. Volatility windows must be 20 / 60 (+1 base
day) consecutive sessions in the company's file, otherwise sigma is left missing rather than
computed over a window that silently spans a gap.

Output: data/processed/labels.csv, data/processed/labels_dropped.csv
Run:    python -m src.labels
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .config import MARKET_TICKER, PRICES_DIR, PROCESSED, RAW
from .tradingcal import TradingCalendar

# C.17: beta is the slope of 250 daily returns, and below 120 usable pairs the slope is too noisy
# to subtract from a move, so abnormal_move is left missing instead.
MIN_BETA_OBS = 120
BETA_WINDOW = 250
CBOE_DIR = RAW / "prices" / "cboe"
SUSPECT_DEVIATION = 0.02   # C.16: Tiingo vs Cboe close, relative to the neighbouring bars' offset
OFFSET_WINDOW = 5          # sessions either side of a bar that define the "normal" offset
MIN_NEIGHBOURS = 3         # fewer compared neighbours: fall back to the plain level difference

# Fixed schema and order. Dropped and pending events carry only event_id and label_status, and
# build_labels fills the rest with NaN so labels.csv has the same columns whatever mix of
# statuses a run produces.
LABEL_COLUMNS = [
    "event_id", "label_status", "pre_close", "react_close", "pre_close_raw", "react_close_raw",
    "react_volume", "zero_volume", "move", "abs_move", "sigma20", "sigma60", "big_move",
    "beta250", "beta_n", "qqq_move", "abnormal_move", "abs_abnormal_move",
]


def load_prices(ticker: str) -> pd.DataFrame | None:
    """Tiingo daily prices indexed by date, with daily adjusted returns `ret`.

    Returns None when the ticker has no price file. `ret` is the simple return of `adjClose`
    from the previous row, so it is NaN on the first row, and it is only a one-session return
    when the rows are consecutive sessions (trailing_sd checks that against the calendar).
    """
    path = PRICES_DIR / f"{ticker}.csv.gz"
    if not path.exists():
        return None
    p = pd.read_csv(path, parse_dates=["date"]).set_index("date").sort_index()
    # One row per date: a repeated date would make the `.at[day, ...]` lookups return a
    # Series instead of a scalar.
    p = p[~p.index.duplicated(keep="last")]
    # Adjusted close, so splits and dividends do not show up as fake price jumps (C.15).
    p["ret"] = p["adjClose"].pct_change()
    return p


def cboe_check(p: pd.DataFrame, cboe: pd.DataFrame | None) -> pd.DataFrame | None:
    """Per shared date: Tiingo's split-adjusted close / Cboe's close (`ratio`) and its tolerance.

    Cboe restates every earlier close for each later split, so Tiingo's raw close is divided
    by the product of the split factors AFTER each date (same rule as
    src.quality.split_adjusted_close). 1.0 means the sources agree. `tol` is SUSPECT_DEVIATION
    plus one cent over Cboe's close, because Cboe rounds to the cent: on NVDA's split-adjusted
    2005-2010 prices (below $1) that rounding alone is several percent. None without Cboe data.
    """
    if cboe is None or "splitFactor" not in p:
        return None
    factor = p["splitFactor"].fillna(1.0)
    # Reverse cumulative product = product of the split factors from each row to the end of the
    # file; shift(-1) makes it the factors strictly AFTER the row (a split's own ex-date close
    # is already post-split), and the last row gets 1.0.
    later = factor[::-1].cumprod()[::-1].shift(-1, fill_value=1.0)
    both = pd.DataFrame({"ratio": (p["close"] / later) / cboe["close"],
                         "tol": SUSPECT_DEVIATION + 0.01 / cboe["close"]})
    # A zero or negative close is not a real price and would make the ratio meaningless;
    # dropna() then keeps only the dates both sources have, since the DataFrame is built on the
    # union of the two date indexes.
    return both[(p["close"] > 0) & (cboe["close"] > 0)].dropna()


def bar_problem(p: pd.DataFrame, check: pd.DataFrame | None, day: pd.Timestamp) -> str | None:
    """Why the Tiingo bar on `day` is suspect ("flat bar" / "Cboe mismatch"), or None if fine.

    Flat bar: open = high = low = close with positive volume. Cboe mismatch: the bar's
    Tiingo/Cboe ratio differs by more than its tolerance from the median ratio of the
    OFFSET_WINDOW sessions on each side (the bar itself excluded), so a constant vendor
    offset is ignored; with fewer than MIN_NEIGHBOURS neighbours the plain |ratio - 1| is used.
    """
    if {"open", "high", "low"} <= set(p.columns):
        o, h, lo, c = (p.at[day, k] for k in ("open", "high", "low", "close"))
        # Volume > 0 matters: a flat bar with no volume is a day nothing traded, not a placeholder
        # price (a zero-volume reaction day is flagged by zero_volume instead, C.16).
        if o == h == lo == c and p.at[day, "volume"] > 0:
            return "flat bar"
    # No Cboe row for this day: the bar cannot be cross-checked, so it passes.
    if check is None or day not in check.index:
        return None
    i = check.index.get_loc(day)
    ratio = check["ratio"]
    # The OFFSET_WINDOW rows either side of the bar, the bar itself excluded so a bad bar cannot
    # pull its own reference; the median ignores a second bad neighbour.
    near = pd.concat([ratio.iloc[max(0, i - OFFSET_WINDOW):i], ratio.iloc[i + 1:i + 1 + OFFSET_WINDOW]])
    base = float(near.median()) if len(near) >= MIN_NEIGHBOURS else 1.0
    # ratio / base - 1 is the deviation from the usual offset, so a constant vendor offset
    # (dividend-adjusted Cboe vintage, split seams) cancels and only an isolated gap trips it.
    return "Cboe mismatch" if abs(ratio.iloc[i] / base - 1) > check["tol"].iloc[i] else None


def ols_beta(y: pd.Series, x: pd.Series) -> tuple[float, int]:
    """Slope of y on x by least squares, cov(x, y) / var(x), on the overlapping days.

    This is the simple-regression slope b1 = Sxy / Sxx of the course (identical to the OLS
    slope of y = b0 + b1 x). Returns (beta, n) with n the number of dates on which both
    series have a value; beta is NaN when n < MIN_BETA_OBS (C.17).
    """
    both = pd.concat([y, x], axis=1, join="inner").dropna()
    n = len(both)
    if n < MIN_BETA_OBS:
        return np.nan, n
    xv, yv = both.iloc[:, 1].to_numpy(), both.iloc[:, 0].to_numpy()
    # ddof=1 on BOTH terms: np.var defaults to ddof=0 while np.cov defaults to ddof=1, and
    # mixing them would scale beta by n / (n - 1).
    return float(np.cov(xv, yv, ddof=1)[0, 1] / np.var(xv, ddof=1)), n


def trailing_sd(p: pd.DataFrame, pc: pd.Timestamp, n: int, cal: TradingCalendar) -> float:
    """Sample SD (ddof=1) of the n daily returns ending at pre-close day `pc`, inclusive.

    The n returns need n + 1 prices on consecutive sessions (the first return is relative
    to the day before the window), so the rows must equal the calendar's sessions exactly;
    a gap or a missing price gives NaN instead of an SD over a stretched window.
    """
    try:
        i = cal.index(pc.date())
    except ValueError:
        return np.nan
    if i < n:
        return np.nan
    # n + 1 rows ending at pc: the first row is only there to prove the price one session before
    # the first return exists (its own `ret` is dropped below). `.loc[:pc]` stops at the
    # pre-close day, so the reaction-day return can never enter the SD.
    window = p.loc[:pc, "ret"].iloc[-(n + 1):]
    if not window.index.equals(pd.DatetimeIndex(cal.sessions[i - n:i + 1])):
        return np.nan
    returns = window.iloc[1:]
    return float(returns.std(ddof=1)) if returns.notna().all() else np.nan


def label_event(ev: pd.Series, p: pd.DataFrame, mkt: pd.DataFrame,
                cal: TradingCalendar, check: pd.DataFrame | None = None) -> dict:
    """All label columns for one event (or a status saying why it has none).

    Status "pending": the reaction day is after the last market price date (not yet
    happened as far as the data know). Status "dropped: ...": a price needed for the
    move is missing or not a positive number, or a bar is suspect (see the module
    docstring; `check` is `cboe_check` for this ticker, None skips the Cboe test).
    """
    out = {"event_id": ev["event_id"]}
    pc, rd = pd.Timestamp(ev["pre_close_day"]), pd.Timestamp(ev["reaction_day"])
    # QQQ's last date is the data's clock: beyond it the reaction day has not happened yet
    # (pending), whereas a day inside QQQ's history that the stock's own file lacks is a data
    # gap and falls through to the "dropped" statuses below.
    if rd > mkt.index[-1]:
        return {**out, "label_status": "pending"}
    # `not x > 0` rather than `x <= 0`: a NaN price compares False both ways and must be dropped too.
    if pc not in p.index or not p.at[pc, "adjClose"] > 0:
        return {**out, "label_status": "dropped: missing pre-close price"}
    if rd not in p.index or not p.at[rd, "adjClose"] > 0:
        return {**out, "label_status": "dropped: missing reaction-day price"}
    for name, day in (("pre-close", pc), ("reaction-day", rd)):
        problem = bar_problem(p, check, day)
        if problem:
            return {**out, "label_status": f"dropped: suspect price bar ({name} {problem})"}
    pre, react = p.at[pc, "adjClose"], p.at[rd, "adjClose"]
    move = react / pre - 1
    sigma20, sigma60 = trailing_sd(p, pc, 20, cal), trailing_sd(p, pc, 60, cal)

    # PLAN_DETAILS 2: the beta window ends two sessions before the reaction day, i.e. one session
    # before pre_close_day, so there is a one-session buffer between the estimation window and
    # the event. The last 250 rows of the stock's file are then paired with QQQ by date; days
    # missing on either side shrink beta_n, which ols_beta checks against MIN_BETA_OBS.
    beta_end = pd.Timestamp(cal.offset(rd.date(), -2))
    y = p.loc[:beta_end, "ret"].iloc[-BETA_WINDOW:]
    beta, n = ols_beta(y, mkt["ret"])
    # QQQ over the same pre_close -> reaction interval as `move`; NaN if QQQ lacks either day.
    qqq_move = (mkt.at[rd, "adjClose"] / mkt.at[pc, "adjClose"] - 1
                if rd in mkt.index and pc in mkt.index else np.nan)
    # abnormal_move = move - beta * qqq_move; a missing beta or QQQ move gives NaN, not a raw move.
    abnormal = move - beta * qqq_move if np.isfinite(beta) and np.isfinite(qqq_move) else np.nan
    vol = p.at[rd, "volume"]
    return {
        **out, "label_status": "ok", "pre_close": pre, "react_close": react,
        "pre_close_raw": p.at[pc, "close"], "react_close_raw": p.at[rd, "close"],
        "react_volume": vol, "zero_volume": int(vol == 0), "move": move, "abs_move": abs(move),
        "sigma20": sigma20, "sigma60": sigma60,
        # big_move = |move| > 2 * sigma20. Without a sigma the class is unknown (NaN), not 0,
        # so those events cannot pass as "not big" in the classifier's training data.
        "big_move": int(abs(move) > 2 * sigma20) if np.isfinite(sigma20) else np.nan,
        "beta250": beta, "beta_n": n, "qqq_move": qqq_move, "abnormal_move": abnormal,
        "abs_abnormal_move": abs(abnormal) if np.isfinite(abnormal) else np.nan,
    }


def build_labels(events: pd.DataFrame, cal: TradingCalendar | None = None) -> pd.DataFrame:
    """Label every event; tickers without a price file get status 'dropped: no price file'.

    Returns one row per event with exactly the LABEL_COLUMNS, in the order of `events`
    grouped by ticker. `cal` defaults to the calendar built from the QQQ/SPY price files.
    Raises FileNotFoundError when QQQ prices are missing, since beta and abnormal moves
    cannot be computed for any event without them.
    """
    cal = cal or TradingCalendar.from_prices()
    mkt = load_prices(MARKET_TICKER)
    if mkt is None:
        raise FileNotFoundError(f"{MARKET_TICKER} prices are needed for beta / abnormal moves")
    rows = []
    # Grouped by ticker so each price file (and its Cboe check) is read once, not once per event.
    for ticker, grp in events.groupby("ticker", sort=False):
        p = load_prices(ticker)
        check = None
        if p is not None:
            cboe_path = CBOE_DIR / f"{ticker}.csv.gz"
            cboe = (pd.read_csv(cboe_path, parse_dates=["date"]).set_index("date").sort_index()
                    if cboe_path.exists() else None)
            if cboe is not None:
                cboe = cboe[~cboe.index.duplicated(keep="last")]
            check = cboe_check(p, cboe)
        for _, ev in grp.iterrows():
            if p is None:
                rows.append({"event_id": ev["event_id"], "label_status": "dropped: no price file"})
            else:
                rows.append(label_event(ev, p, mkt, cal, check))
    lab = pd.DataFrame(rows)
    for col in LABEL_COLUMNS:
        if col not in lab:
            lab[col] = np.nan
    return lab[LABEL_COLUMNS]


def main() -> None:
    """Label every event in data/processed/events.csv and write labels.csv + labels_dropped.csv."""
    events = pd.read_csv(PROCESSED / "events.csv")
    lab = build_labels(events)
    lab.to_csv(PROCESSED / "labels.csv", index=False)
    # Audit file for the exclusions table: ticker and reaction_day are not label columns, so
    # they are joined back from the events.
    lab[lab["label_status"].str.startswith("dropped")].merge(
        events[["event_id", "ticker", "reaction_day"]], on="event_id"
    ).to_csv(PROCESSED / "labels_dropped.csv", index=False)
    print(lab["label_status"].value_counts().to_string())
    ok = lab[lab["label_status"] == "ok"]
    print(ok[["abs_move", "sigma20", "big_move", "beta250", "abs_abnormal_move"]].describe().round(4))


if __name__ == "__main__":
    main()
