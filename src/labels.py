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

from .config import MARKET_TICKER, PRICES_DIR, PROCESSED
from .tradingcal import TradingCalendar

MIN_BETA_OBS = 120
BETA_WINDOW = 250

LABEL_COLUMNS = [
    "event_id", "label_status", "pre_close", "react_close", "pre_close_raw", "react_close_raw",
    "react_volume", "zero_volume", "move", "abs_move", "sigma20", "sigma60", "big_move",
    "beta250", "beta_n", "qqq_move", "abnormal_move", "abs_abnormal_move",
]


def load_prices(ticker: str) -> pd.DataFrame | None:
    """Tiingo daily prices indexed by date, with daily adjusted returns `ret`."""
    path = PRICES_DIR / f"{ticker}.csv.gz"
    if not path.exists():
        return None
    p = pd.read_csv(path, parse_dates=["date"]).set_index("date").sort_index()
    p = p[~p.index.duplicated(keep="last")]
    p["ret"] = p["adjClose"].pct_change()
    return p


def ols_beta(y: pd.Series, x: pd.Series) -> tuple[float, int]:
    """Slope of y on x by least squares, cov(x, y) / var(x), on the overlapping days."""
    both = pd.concat([y, x], axis=1, join="inner").dropna()
    n = len(both)
    if n < MIN_BETA_OBS:
        return np.nan, n
    xv, yv = both.iloc[:, 1].to_numpy(), both.iloc[:, 0].to_numpy()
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
    window = p.loc[:pc, "ret"].iloc[-(n + 1):]
    if not window.index.equals(pd.DatetimeIndex(cal.sessions[i - n:i + 1])):
        return np.nan
    returns = window.iloc[1:]
    return float(returns.std(ddof=1)) if returns.notna().all() else np.nan


def label_event(ev: pd.Series, p: pd.DataFrame, mkt: pd.DataFrame,
                cal: TradingCalendar) -> dict:
    """All label columns for one event (or a status saying why it has none).

    Status "pending": the reaction day is after the last market price date (not yet
    happened as far as the data know). Status "dropped: ...": a price needed for the
    move is missing or not a positive number.
    """
    out = {"event_id": ev["event_id"]}
    pc, rd = pd.Timestamp(ev["pre_close_day"]), pd.Timestamp(ev["reaction_day"])
    if rd > mkt.index[-1]:
        return {**out, "label_status": "pending"}
    if pc not in p.index or not p.at[pc, "adjClose"] > 0:
        return {**out, "label_status": "dropped: missing pre-close price"}
    if rd not in p.index or not p.at[rd, "adjClose"] > 0:
        return {**out, "label_status": "dropped: missing reaction-day price"}
    pre, react = p.at[pc, "adjClose"], p.at[rd, "adjClose"]
    move = react / pre - 1
    sigma20, sigma60 = trailing_sd(p, pc, 20, cal), trailing_sd(p, pc, 60, cal)

    beta_end = pd.Timestamp(cal.offset(rd.date(), -2))
    y = p.loc[:beta_end, "ret"].iloc[-BETA_WINDOW:]
    beta, n = ols_beta(y, mkt["ret"])
    qqq_move = (mkt.at[rd, "adjClose"] / mkt.at[pc, "adjClose"] - 1
                if rd in mkt.index and pc in mkt.index else np.nan)
    abnormal = move - beta * qqq_move if np.isfinite(beta) and np.isfinite(qqq_move) else np.nan
    vol = p.at[rd, "volume"]
    return {
        **out, "label_status": "ok", "pre_close": pre, "react_close": react,
        "pre_close_raw": p.at[pc, "close"], "react_close_raw": p.at[rd, "close"],
        "react_volume": vol, "zero_volume": int(vol == 0), "move": move, "abs_move": abs(move),
        "sigma20": sigma20, "sigma60": sigma60,
        "big_move": int(abs(move) > 2 * sigma20) if np.isfinite(sigma20) else np.nan,
        "beta250": beta, "beta_n": n, "qqq_move": qqq_move, "abnormal_move": abnormal,
        "abs_abnormal_move": abs(abnormal) if np.isfinite(abnormal) else np.nan,
    }


def build_labels(events: pd.DataFrame, cal: TradingCalendar | None = None) -> pd.DataFrame:
    """Label every event; tickers without a price file get status 'dropped: no prices'."""
    cal = cal or TradingCalendar.from_prices()
    mkt = load_prices(MARKET_TICKER)
    if mkt is None:
        raise FileNotFoundError(f"{MARKET_TICKER} prices are needed for beta / abnormal moves")
    rows = []
    for ticker, grp in events.groupby("ticker", sort=False):
        p = load_prices(ticker)
        for _, ev in grp.iterrows():
            if p is None:
                rows.append({"event_id": ev["event_id"], "label_status": "dropped: no price file"})
            else:
                rows.append(label_event(ev, p, mkt, cal))
    lab = pd.DataFrame(rows)
    for col in LABEL_COLUMNS:
        if col not in lab:
            lab[col] = np.nan
    return lab[LABEL_COLUMNS]


def main() -> None:
    events = pd.read_csv(PROCESSED / "events.csv")
    lab = build_labels(events)
    lab.to_csv(PROCESSED / "labels.csv", index=False)
    lab[lab["label_status"].str.startswith("dropped")].merge(
        events[["event_id", "ticker", "reaction_day"]], on="event_id"
    ).to_csv(PROCESSED / "labels_dropped.csv", index=False)
    print(lab["label_status"].value_counts().to_string())
    ok = lab[lab["label_status"] == "ok"]
    print(ok[["abs_move", "sigma20", "big_move", "beta250", "abs_abnormal_move"]].describe().round(4))


if __name__ == "__main__":
    main()
