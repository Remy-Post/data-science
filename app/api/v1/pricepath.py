"""Adjusted closes around a reaction day, indexed to the last close before the report = 100.

Shared by `companies` (days -20..+5 around each past event) and `live` (days -20..+3 around each locked
report). Needs only pandas, so it is tested in CI.
"""
from __future__ import annotations

from datetime import date

import pandas as pd

from src.labels import trailing_sd
from src.tradingcal import TradingCalendar


def session_at(cal: TradingCalendar, reaction_day: date, k: int) -> date | None:
    """The session k sessions from `reaction_day` (negative = before); None outside the calendar or when
    `reaction_day` is not a session."""
    try:
        return cal.offset(reaction_day, k)
    except ValueError:
        return None


def close_on(closes: pd.Series | None, day: date | None) -> float | None:
    """The adjusted close on `day`; None when there is no bar or it holds no price."""
    if closes is None or day is None:
        return None
    v = closes.get(pd.Timestamp(day))
    return None if v is None or pd.isna(v) else float(v)


def indexed_closes(closes: pd.Series | None, cal: TradingCalendar, reaction_day: date,
                   days: list[int]) -> list[tuple[int, date | None, float | None]] | None:
    """(day offset, session date, indexed close) for each offset in `days` around `reaction_day`.

    The close of day -1 (the last close before the report) is 100. A day without a bar is None; so is a
    day outside the calendar, whose date is None too. The whole result is None when that pre-report close
    is missing or zero: nothing can be indexed without it.
    """
    base = close_on(closes, session_at(cal, reaction_day, -1))
    if not base:
        return None
    out = []
    for k in days:
        day = session_at(cal, reaction_day, k)
        v = close_on(closes, day)
        out.append((k, day, None if v is None else round(100.0 * v / base, 4)))
    return out


def sigma20_on(closes: pd.Series | None, cal: TradingCalendar, day: date | None) -> float | None:
    """The standard deviation (ddof 1) of the 20 daily returns ending at the close of `day`, by the project's
    own `src.labels.trailing_sd` (the function that writes every event's sigma20), from adjusted closes.

    None when the bars are not there: `trailing_sd` needs the 21 closes on 21 consecutive sessions, so a
    missing bar or price anywhere in the window, a `day` that is not a session or too little history all
    give None, never a figure over a stretched window.
    """
    if closes is None or day is None or not len(closes):
        return None
    closes = closes.sort_index()
    p = pd.DataFrame({"ret": closes.pct_change()})        # as src.labels.load_prices builds it
    v = trailing_sd(p, pd.Timestamp(day), 20, cal)
    return None if pd.isna(v) else float(v)
