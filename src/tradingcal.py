"""NYSE trading calendar, release sessions and reaction days.

Past sessions are taken from the price data itself: every date on which QQQ or SPY
traded (EDGE_CASES A.4). That automatically includes one-off closures such as
Hurricane Sandy (2012-10-29/30) or the national day of mourning on 2025-01-09.
Future sessions (the live window) are weekdays minus the NYSE holidays published at
https://www.nyse.com/markets/hours-calendars.

Definitions (PLAN_DETAILS 2):
  session       pre_market (< 09:30 ET), intraday (09:30 to the close), after_close
                (>= the close: 16:00, or 13:00 on early-close days). A release on a
                weekend or holiday counts as pre_market for the next session and is
                flagged non_trading_day=1 (A.4).
  reaction_day  the first session whose close happens after the release
                (after_close -> next session; pre_market and intraday -> same session).
  pre_close_day the last session that closed before the release = the session before
                the reaction day.
"""
from __future__ import annotations

from bisect import bisect_left, bisect_right
from datetime import date, datetime, time, timedelta
from typing import Iterable

import pandas as pd

from .config import ET, PRICES_DIR

OPEN = time(9, 30)
CLOSE = time(16, 0)
EARLY_CLOSE = time(13, 0)

# Full-day NYSE closures for dates after the last price row (nyse.com, checked 2026-11-04).
NYSE_HOLIDAYS = {
    date(2026, 1, 1), date(2026, 1, 19), date(2026, 2, 16), date(2026, 4, 3), date(2026, 5, 25),
    date(2026, 6, 19), date(2026, 7, 3), date(2026, 9, 7), date(2026, 11, 26), date(2026, 12, 25),
    date(2027, 1, 1), date(2027, 1, 18), date(2027, 2, 15), date(2027, 3, 26), date(2027, 5, 31),
    date(2027, 6, 18), date(2027, 7, 5), date(2027, 9, 6), date(2027, 11, 25), date(2027, 12, 24),
}
# A little past the end of the live window (2027-03-14, EDGE_CASES G.41), so every live
# release still has a next session to take as its reaction day.
FUTURE_UNTIL = date(2027, 3, 31)


def early_close(d: date) -> bool:
    """NYSE 1 pm closes: the day after Thanksgiving, Christmas Eve and July 3 (weekdays).

    July 3 is an early close only when July 4 falls Tuesday-Friday; Christmas Eve when
    it is Monday-Thursday. (Rule-based; matches NYSE's published schedules 2004-2027
    closely enough for classifying release times, which almost never fall on these days.)
    """
    if d.weekday() >= 5:
        return False
    if d.month == 11:
        # Thanksgiving is the 4th Thursday of November (weekday() == 3); the early close is
        # the Friday after it.
        thursdays = [x for x in range(1, 31) if date(d.year, 11, x).weekday() == 3]
        return d.day == thursdays[3] + 1
    if d.month == 12 and d.day == 24:
        return d.weekday() <= 3
    if d.month == 7 and d.day == 3:
        return date(d.year, 7, 4).weekday() in (1, 2, 3, 4)
    return False


class TradingCalendar:
    """Sorted list of NYSE sessions with the lookups the event logic needs."""

    def __init__(self, sessions: Iterable[date]) -> None:
        """Build the calendar from any iterable of session dates.

        Duplicates are removed and the dates sorted, because every lookup below relies on a
        sorted list (bisect) and the set only serves the O(1) is_session membership test.
        """
        self.sessions: list[date] = sorted(set(sessions))
        self._set = set(self.sessions)

    # ----------------------------------------------------------------- building
    @classmethod
    def from_prices(cls, tickers: tuple[str, ...] = ("QQQ", "SPY"),
                    future_until: date = FUTURE_UNTIL) -> "TradingCalendar":
        """Sessions = union of trading dates of the market ETFs, then rule-based future days."""
        days: set[date] = set()
        for t in tickers:
            path = PRICES_DIR / f"{t}.csv.gz"
            if path.exists():
                days |= set(pd.to_datetime(pd.read_csv(path, usecols=["date"])["date"]).dt.date)
        if not days:
            raise FileNotFoundError("no QQQ/SPY price files: run collectors.prices_tiingo first")
        # Rule-based days start only after the last price date. Earlier closures (holidays and
        # one-offs) are simply absent from the price files, so NYSE_HOLIDAYS only has to cover
        # the future.
        last = max(days)
        d = last + timedelta(days=1)
        while d <= future_until:
            if d.weekday() < 5 and d not in NYSE_HOLIDAYS:
                days.add(d)
            d += timedelta(days=1)
        return cls(days)

    # ------------------------------------------------------------------ lookups
    def is_session(self, d: date) -> bool:
        """True if NYSE traded on calendar date d."""
        return d in self._set

    def close_time(self, d: date) -> time:
        """Regular-session close on d: 13:00 on early-close days, otherwise 16:00 (ET)."""
        return EARLY_CLOSE if early_close(d) else CLOSE

    def next_session(self, d: date) -> date:
        """First session strictly after d."""
        # bisect_right lands after d when d itself is a session, and at the next session when
        # it is not, so one call covers both cases.
        i = bisect_right(self.sessions, d)
        if i >= len(self.sessions):
            raise ValueError(f"no session after {d}")
        return self.sessions[i]

    def prev_session(self, d: date) -> date:
        """Last session strictly before d."""
        # bisect_left is the position of d (or of the next session when d is not one), so the
        # entry before it is strictly earlier than d.
        i = bisect_left(self.sessions, d)
        if i == 0:
            raise ValueError(f"no session before {d}")
        return self.sessions[i - 1]

    def session_on_or_after(self, d: date) -> date:
        """d itself if it is a session, otherwise the next session (weekend/holiday roll)."""
        return d if d in self._set else self.next_session(d)

    def index(self, d: date) -> int:
        """Position of session d (d must be a session)."""
        i = bisect_left(self.sessions, d)
        if i >= len(self.sessions) or self.sessions[i] != d:
            raise ValueError(f"{d} is not a session")
        return i

    def offset(self, d: date, k: int) -> date:
        """Session k sessions after (k > 0) or before (k < 0) session d.

        Raises ValueError outside the calendar (a negative list index would otherwise
        silently wrap around to the end of the list).
        """
        i = self.index(d) + k
        if not 0 <= i < len(self.sessions):
            raise ValueError(f"{k:+d} sessions from {d} is outside the calendar")
        return self.sessions[i]

    def distance(self, a: date, b: date) -> int:
        """Signed number of sessions from a to b (dates rolled forward to sessions)."""
        return self.index(self.session_on_or_after(b)) - self.index(self.session_on_or_after(a))

    # ------------------------------------------------------- release timing
    def session_of(self, ts_et: datetime) -> tuple[str, int]:
        """(session, non_trading_day) for a release time in New York time.

        A timezone-aware input in any zone is first converted to New York time, so
        passing a UTC datetime cannot silently misclassify the session; a naive
        input is taken to be New York wall-clock time.
        """
        ts_et = _in_et(ts_et)
        d, t = ts_et.date(), ts_et.time()
        # Weekend or holiday release: treated as pre_market of the next session (A.4), but
        # flagged so the event can be audited or excluded.
        if not self.is_session(d):
            return "pre_market", 1
        if t < OPEN:
            return "pre_market", 0
        if t < self.close_time(d):
            return "intraday", 0
        return "after_close", 0

    def reaction_day(self, ts_et: datetime) -> date:
        """First session whose close happens after the release (PLAN_DETAILS 2)."""
        ts_et = _in_et(ts_et)
        d = ts_et.date()
        if self.is_session(d) and ts_et.time() < self.close_time(d):
            return d
        return self.next_session(d)

    def reaction_day_from_session(self, report_date: date, session: str) -> date:
        """Reaction day when only a date and a session label are known (Alpha Vantage)."""
        if session == "after_close":
            return self.next_session(report_date)
        return self.session_on_or_after(report_date)

    def pre_close_day(self, reaction_day: date) -> date:
        """Last session that closed before the release: the session before the reaction day."""
        return self.prev_session(reaction_day)


def _in_et(ts: datetime) -> datetime:
    """Aware datetimes are converted to New York time; naive ones are assumed to be New York."""
    return ts.astimezone(ET) if ts.tzinfo is not None else ts.replace(tzinfo=ET)


def to_et(utc_iso: str | pd.Timestamp) -> datetime:
    """'2026-08-26T20:21:19Z' (UTC) -> aware datetime in America/New_York."""
    ts = pd.Timestamp(utc_iso)
    if ts.tzinfo is None:
        ts = ts.tz_localize("UTC")
    return ts.tz_convert(ET).to_pydatetime()
