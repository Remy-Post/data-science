"""`/api/v1/companies` and `/api/v1/companies/{ticker}`.

Past events come from data/processed/events.csv + labels.csv (descriptive moves, every split). The
price paths come from the Tiingo adjusted closes. Live predictions and the implied-move history are
taken from the already-built live and surface payloads. Model output is never attached to a past event.

Needs only pandas (the pydantic models are imported inside the builders), so `price_path` is tested in CI.
"""
from __future__ import annotations

from datetime import date, datetime

import pandas as pd

from src.tradingcal import TradingCalendar

from .. import data
from . import live as live_mod
from . import sources

PATH_DAYS = list(range(-20, 6))      # trading days around the reaction day; -1 = the pre-report close
PATH_EVENTS = 8


class Shared:
    """What every company build needs, loaded once (the publish run builds 110 companies):
    calendar, universe, names, k-means profiles and the price closes (read once per ticker)."""

    def __init__(self) -> None:
        self.cal = TradingCalendar.from_prices()
        self.uni = sources.universe().set_index("ticker")
        self.names = sources.names()
        self.profiles, self.clusters = cluster_tables()
        self.closes = data.Closes()
        self._upcoming: dict = {}

    def upcoming(self, today: date, registered: set[tuple[str, str]]) -> list[dict]:
        """The whole calendar from today (`live_mod.upcoming_reports`), computed once per run."""
        key = (today, frozenset(registered))
        if key not in self._upcoming:
            self._upcoming = {key: live_mod.upcoming_reports(self.cal, today, registered, self.names, limit=None)}
        return self._upcoming[key]


def cluster_tables() -> tuple[list[dict], dict[str, int]]:
    """(cluster profiles, ticker -> cluster) from reports/tables/kmeans_*.csv."""
    prof = data.read_csv(sources.TABLES / "kmeans_clusters.csv")
    comp = data.read_csv(sources.TABLES / "kmeans_companies.csv")
    profiles = [] if prof is None else [
        {"cluster": int(r["cluster"]), "n_companies": int(r["n_companies"]), "tech_share": float(r["tech_share"]),
         "mean_abs_move": float(r["mean_abs_move"]), "mean_sigma20": float(r["mean_sigma20"])}
        for _, r in prof.sort_values("cluster").iterrows()]
    by_ticker = {} if comp is None else {r["ticker"]: int(r["cluster"]) for _, r in comp.iterrows()}
    return profiles, by_ticker


def event_stats(events: pd.DataFrame) -> dict[str, tuple[int, float]]:
    g = events.groupby("ticker")["abs_move"].agg(["count", "mean"])
    return {t: (int(r["count"]), float(r["mean"])) for t, r in g.iterrows()}


def build_companies(live, now_utc: datetime | None = None, source: str = "live",
                    events: pd.DataFrame | None = None, shared: Shared | None = None):
    """The `/companies` payload (a `models.CompaniesPayload`); `live` is the built live payload."""
    from .models import CompaniesPayload
    now_utc = now_utc or datetime.now(data.timezone.utc)
    sh = shared or Shared()
    events = sources.event_table()[0] if events is None else events
    stats = event_stats(events)
    today = now_utc.astimezone(data.ET).date()
    registered = {(r.ticker, r.report_date.isoformat()) for r in live.reports}
    in_window = {r.ticker for r in live.reports} | {u["ticker"] for u in sh.upcoming(today, registered)}
    rows = []
    for ticker, u in sh.uni.sort_index().iterrows():
        n, mean = stats.get(ticker, (0, None))
        rows.append({"ticker": ticker, "company": u["company"], "tech": bool(u["tech"]),
                     "cluster": sh.clusters.get(ticker), "n_events": n, "mean_abs_move": mean,
                     "in_live_window": ticker in in_window})
    as_of = sources.newest(events["reaction_day"].max() if len(events) else None, live.data_as_of)
    return CompaniesPayload.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source, "data_as_of": as_of,
        "clusters": sh.profiles, "companies": rows})


def price_path(closes: pd.Series | None, cal: TradingCalendar, reaction_day: date) -> list[float | None]:
    """Adjusted closes for PATH_DAYS around `reaction_day`, indexed to the pre-report close = 100.

    Null for a day without a bar (or outside the calendar); all null when the pre-report close is missing.
    """
    def close(k: int) -> float | None:
        if closes is None:
            return None
        try:
            v = closes.get(pd.Timestamp(cal.offset(reaction_day, k)))
        except ValueError:
            return None
        return None if v is None or pd.isna(v) else float(v)

    base = close(-1)
    if not base:
        return [None] * len(PATH_DAYS)
    out = []
    for k in PATH_DAYS:
        v = close(k)
        out.append(None if v is None else round(100.0 * v / base, 4))
    return out


def build_company(ticker: str, live, surface, events: pd.DataFrame, now_utc: datetime | None = None,
                  source: str = "live", shared: Shared | None = None):
    """The `/companies/{ticker}` payload (a `models.CompanyPayload`).

    `ticker` must already be validated against the universe by the caller (KeyError otherwise);
    `live` and `surface` are the built payloads."""
    from .models import CompanyPayload
    now_utc = now_utc or datetime.now(data.timezone.utc)
    sh = shared or Shared()
    if ticker not in sh.uni.index:
        raise KeyError(ticker)
    mine = events[events["ticker"] == ticker].sort_values("release_date_et", ascending=False, kind="stable")
    past = [{"report_date": r["release_date_et"], "reaction_day": r["reaction_day"], "session": r["session"],
             "move": float(r["move"]), "abs_move": float(r["abs_move"]), "sigma20": data.clean(r["sigma20"]),
             "split": r["split"]} for _, r in mine.iterrows()]
    closes = sh.closes.get(ticker)
    paths = [{"report_date": r["release_date_et"], "reaction_day": r["reaction_day"], "session": r["session"],
              "sigma20": data.clean(r["sigma20"]), "closes": price_path(closes, sh.cal, date.fromisoformat(r["reaction_day"]))}
             for _, r in mine.head(PATH_EVENTS).iterrows()]
    today = now_utc.astimezone(data.ET).date()
    locked = [r for r in live.reports if r.ticker == ticker]
    registered = {(r.ticker, r.report_date.isoformat()) for r in live.reports}
    upcoming = [u for u in sh.upcoming(today, registered) if u["ticker"] == ticker]
    row = next((t for t in surface.tickers if t.ticker == ticker), None)
    implied = None if row is None else {
        "sessions": surface.meta.sessions, "h_norm": row.h_norm, "h_raw": row.h_raw, "dte": row.dte,
        "quality": row.quality, "null_reason": row.null_reason}
    last_bar = None if closes is None or not len(closes) else closes.index.max()
    as_of = sources.newest(mine["reaction_day"].max() if len(mine) else None, last_bar, live.data_as_of)
    return CompanyPayload.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source, "data_as_of": as_of, "ticker": ticker,
        "company": sh.uni.at[ticker, "company"], "tech": bool(sh.uni.at[ticker, "tech"]),
        "cluster": sh.clusters.get(ticker), "n_events": len(mine),
        "mean_abs_move": float(mine["abs_move"].mean()) if len(mine) else None,
        "events": past, "price_paths": {"days": PATH_DAYS, "paths": paths},
        "live": [r.model_dump(mode="json") for r in locked], "upcoming": upcoming, "implied_history": implied})
