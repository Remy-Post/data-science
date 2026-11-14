"""`/api/v1/companies` and `/api/v1/companies/{ticker}`.

Past events come from data/processed/events.csv + labels.csv (descriptive moves, every split). The
price paths come from the Tiingo adjusted closes. Live predictions and the implied-move history are
taken from the already-built live and surface payloads. Model output is never attached to a past event.
"""
from __future__ import annotations

from datetime import date, datetime

import pandas as pd

from src.tradingcal import TradingCalendar

from .. import data
from . import live as live_mod
from . import sources
from .models import CompaniesPayload, CompanyPayload, LivePayload, SurfacePayload

PATH_DAYS = list(range(-20, 6))      # trading days around the reaction day; -1 = the pre-report close
PATH_EVENTS = 8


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


def live_tickers(cal: TradingCalendar, today: date, live: LivePayload, names: dict[str, str]) -> set[str]:
    locked = {r.ticker for r in live.reports}
    registered = {(r.ticker, r.report_date.isoformat()) for r in live.reports}
    return locked | {u["ticker"] for u in live_mod.upcoming_reports(cal, today, registered, names, limit=None)}


def build_companies(live: LivePayload, now_utc: datetime | None = None, source: str = "live",
                    events: pd.DataFrame | None = None) -> CompaniesPayload:
    now_utc = now_utc or datetime.now(data.timezone.utc)
    cal = TradingCalendar.from_prices()
    uni = sources.universe()
    names = sources.names()
    events = sources.event_table()[0] if events is None else events
    stats = event_stats(events)
    profiles, clusters = cluster_tables()
    in_window = live_tickers(cal, now_utc.astimezone(data.ET).date(), live, names)
    rows = []
    for _, u in uni.sort_values("ticker").iterrows():
        n, mean = stats.get(u["ticker"], (0, None))
        rows.append({"ticker": u["ticker"], "company": u["company"], "tech": bool(u["tech"]),
                     "cluster": clusters.get(u["ticker"]), "n_events": n, "mean_abs_move": mean,
                     "in_live_window": u["ticker"] in in_window})
    return CompaniesPayload.model_validate({"generated_at_utc": sources.now_utc_str(now_utc), "source": source,
                                            "clusters": profiles, "companies": rows})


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


def build_company(ticker: str, live: LivePayload, surface: SurfacePayload, events: pd.DataFrame,
                  now_utc: datetime | None = None, source: str = "live") -> CompanyPayload:
    """`ticker` must already be validated against the universe by the caller."""
    now_utc = now_utc or datetime.now(data.timezone.utc)
    cal = TradingCalendar.from_prices()
    uni = sources.universe().set_index("ticker")
    names = sources.names()
    if ticker not in uni.index:
        raise KeyError(ticker)
    _, clusters = cluster_tables()
    mine = events[events["ticker"] == ticker].sort_values("release_date_et", ascending=False, kind="stable")
    past = [{"report_date": r["release_date_et"], "reaction_day": r["reaction_day"], "session": r["session"],
             "move": float(r["move"]), "abs_move": float(r["abs_move"]), "sigma20": data.clean(r["sigma20"]),
             "split": r["split"]} for _, r in mine.iterrows()]
    closes = data.Closes().get(ticker)
    paths = [{"report_date": r["release_date_et"], "reaction_day": r["reaction_day"], "session": r["session"],
              "closes": price_path(closes, cal, date.fromisoformat(r["reaction_day"]))}
             for _, r in mine.head(PATH_EVENTS).iterrows()]
    today = now_utc.astimezone(data.ET).date()
    locked = [r for r in live.reports if r.ticker == ticker]
    registered = {(r.ticker, r.report_date.isoformat()) for r in live.reports}
    upcoming = [u for u in live_mod.upcoming_reports(cal, today, registered, names, limit=None) if u["ticker"] == ticker]
    row = next((t for t in surface.tickers if t.ticker == ticker), None)
    implied = None if row is None else {
        "sessions": surface.meta.sessions, "h_norm": row.h_norm, "h_raw": row.h_raw, "dte": row.dte,
        "quality": row.quality, "null_reason": row.null_reason}
    return CompanyPayload.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source, "ticker": ticker,
        "company": uni.at[ticker, "company"], "tech": bool(uni.at[ticker, "tech"]), "cluster": clusters.get(ticker),
        "n_events": len(mine), "mean_abs_move": float(mine["abs_move"].mean()) if len(mine) else None,
        "events": past, "price_paths": {"days": PATH_DAYS, "paths": paths},
        "live": [r.model_dump(mode="json") for r in locked], "upcoming": upcoming, "implied_history": implied})
