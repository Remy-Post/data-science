"""`/api/v1/live`: every locked report with its outcome, the like-for-like scoreboard, the running
error and the upcoming calendar. Display logic only: the official scorer is separate, hence
`provisional: true`.

Filed reaction day (the rule, in full)
  A report's `reaction_day_filed` comes from the SEC filing of its results. A filing counts when ALL hold:
    1. it is an Item 2.02 8-K (form "8-K", not an amendment) in data/raw/sec/item202_filings.csv whose
       `tickers` contain the report's ticker;
    2. it was accepted strictly AFTER the report was locked (the earliest `created_at_utc` of its
       predictions), so a filing the prediction could already have seen never counts;
    3. its acceptance time, in New York, falls within 4 calendar days of the expected report date
       (the same window design/3d/surface/build_grid.py uses): a filing for another quarter or an
       unrelated 8-K does not count.
  Of the filings that pass, the earliest is used. Its acceptance time is turned into a session and a
  reaction day with the project's own rules (`src.tradingcal.TradingCalendar.session_of` and
  `.reaction_day`: after the close -> next session; before the close -> same session; a weekend or
  holiday release rolls to the next session). `realized` is then measured on that day
  (`realized_basis = "filing"`); without such a filing it is measured on the expected day
  (`realized_basis = "calendar"`).
"""
from __future__ import annotations

import re
from datetime import date, datetime

import pandas as pd

from src.config import SEC_FILINGS
from src.live import LIVE_END, LIVE_MODELS, LIVE_START, PREDICTIONS
from src.tradingcal import TradingCalendar, to_et

from .. import data
from . import sources
from .models import LivePayload

FILING_WINDOW_DAYS = 4          # |acceptance date (ET) - expected report date| must not exceed this
IMPLIED = "implied"
UPCOMING_LIMIT = 40             # V0 shows the next 40 calendar reports


# ------------------------------------------------------------------------------------ filings
def load_filings(path=SEC_FILINGS) -> pd.DataFrame:
    """Item 2.02 8-Ks: columns tickers (frozenset), accession, acceptance_utc (str), accepted (UTC timestamp)."""
    cols = ["tickers", "form", "accession", "acceptance_utc", "items"]
    f = data.read_csv(path, dtype=str, usecols=lambda c: c in cols)
    empty = pd.DataFrame({"tickers": [], "accession": [], "acceptance_utc": [],
                          "accepted": pd.Series(dtype="datetime64[ns, UTC]")})
    if f is None or not set(cols) <= set(f.columns):
        return empty
    has_202 = f["items"].fillna("").str.split(",").apply(lambda xs: "2.02" in [x.strip() for x in xs])
    f = f[f["form"].eq("8-K") & has_202].copy()
    f["accepted"] = pd.to_datetime(f["acceptance_utc"], utc=True, errors="coerce")
    f = f.dropna(subset=["accepted", "tickers"])
    f["tickers"] = f["tickers"].apply(lambda s: frozenset(re.split(r"[\s,;]+", s.strip())))
    return f[["tickers", "accession", "acceptance_utc", "accepted"]].reset_index(drop=True)


def filed_release(filings: pd.DataFrame, ticker: str, report_date: date, locked_at: pd.Timestamp | None,
                  cal: TradingCalendar) -> dict | None:
    """The filing that fixes this report's reaction day (rule in the module docstring), or None.

    `locked_at` is the report's lock time (UTC); None skips rule 2 (reports not locked yet).
    Returns accepted_utc, session, reaction_day and report_date (the acceptance date in New York).
    """
    if filings.empty:
        return None
    mine = filings[filings["tickers"].apply(lambda s: ticker in s)]
    if locked_at is not None:
        mine = mine[mine["accepted"] > locked_at]
    for _, row in mine.sort_values("accepted").iterrows():
        et = to_et(row["accepted"])
        if abs((et.date() - report_date).days) <= FILING_WINDOW_DAYS:
            session, _ = cal.session_of(et)
            return {"accepted_utc": row["acceptance_utc"], "session": session,
                    "reaction_day": cal.reaction_day(et), "report_date": et.date()}
    return None


# ------------------------------------------------------------------------------------ reports
def model_keys(pred: pd.DataFrame) -> list[str]:
    """Models in display order: the frozen set first, then any other model found in the file."""
    known = [m for m, _ in LIVE_MODELS]
    extra = [m for m in dict.fromkeys(pred["model"]) if m not in known] if "model" in pred else []
    return known + extra


def build_reports(pred: pd.DataFrame, cal: TradingCalendar, closes: data.Closes, filings: pd.DataFrame,
                  names: dict[str, str], market: date | None, keys: list[str]) -> list[dict]:
    """One dict per locked report (`pred` is deduped to one row per prediction_id)."""
    out = []
    group_keys = ["ticker", "report_date", "expected_session", "expected_reaction_day"]
    for k, g in pred.groupby(group_keys, sort=False):
        ticker, report_date, session, expected = k
        first = g.sort_values("created_at_utc", kind="stable").iloc[0]
        locked = pd.Timestamp(first["created_at_utc"])
        locked = locked.tz_localize("UTC") if locked.tzinfo is None else locked.tz_convert("UTC")
        filed = filed_release(filings, ticker, date.fromisoformat(str(report_date)), locked, cal)
        used = filed["reaction_day"].isoformat() if filed else str(expected)
        realized = data.realized_move(ticker, used, cal, closes)
        if realized is not None:
            status = "scored"
        elif market and used <= market.isoformat():
            status = "bar missing"
        else:
            status = "pending"
        preds = {m: data.clean(v) for m, v in g.groupby("model")["predicted_abs_move"].first().items()}
        big = {m: data.clean(v) for m, v in g.groupby("model")["predicted_big_move"].first().items()}
        out.append({
            "ticker": ticker, "company": names.get(ticker), "report_date": str(report_date), "session": session,
            "session_source": data.clean(first.get("session_source")),
            "locked_at_utc": str(first["created_at_utc"]), "asof_close_date": data.clean(first["asof_close_date"]),
            "predictions": {m: preds.get(m) for m in keys},
            "big_move": {m: (None if big.get(m) is None else int(big[m])) for m in keys},
            "implied": data.clean(first["implied_move_at_prediction"]),
            "notes": "; ".join(sorted({str(n) for n in g["notes"].dropna() if str(n)})),
            "reaction_day_expected": str(expected),
            "reaction_day_filed": filed["reaction_day"].isoformat() if filed else None,
            "filing_accepted_utc": filed["accepted_utc"] if filed else None,
            "reaction_day": used, "realized": realized,
            "realized_basis": "filing" if filed else "calendar", "status": status,
        })
    return sorted(out, key=lambda r: (r["report_date"], r["ticker"]), reverse=True)


# ------------------------------------------------------------------------------------ scoring
def predicted(report: dict, key: str) -> float | None:
    return report["implied"] if key == IMPLIED else report["predictions"].get(key)


def scoreboard(reports: list[dict], keys: list[str]) -> dict:
    """Mean absolute error per model and for the implied move.

    `common`: only the scored reports that EVERY model and the implied move predicted, so the numbers
    compare like with like; `excluded` lists the scored reports left out and who was missing.
    `own`: each predictor on every scored report it has (different sets, so not comparable).
    """
    all_keys = [*keys, IMPLIED]
    scored = [r for r in reports if r["realized"] is not None]
    common, excluded = [], []
    for r in scored:
        missing = [k for k in all_keys if predicted(r, k) is None]
        if missing:
            excluded.append({"ticker": r["ticker"], "report_date": r["report_date"], "missing": missing})
        else:
            common.append(r)

    def mae(rows: list[dict], key: str) -> float | None:
        errs = [abs(predicted(r, key) - r["realized"]) for r in rows if predicted(r, key) is not None]
        return sum(errs) / len(errs) if errs else None

    own = {}
    for k in all_keys:
        have = [r for r in scored if predicted(r, k) is not None]
        own[k] = {"n": len(have), "mae": mae(have, k)}
    return {"keys": all_keys,
            "common": {"n": len(common), "n_scored": len(scored), "excluded": excluded,
                       "mae": {k: mae(common, k) for k in all_keys}},
            "own": own}


def running_error(reports: list[dict], keys: list[str]) -> list[dict]:
    """Cumulative mean absolute error on the common set, one point per reaction day.

    The common set is the one the scoreboard uses. Days are the reaction days (the filed day when
    known) of the common-set reports, in date order; a day with no common-set report adds no point.
    Each point is computed from every common-set report up to and including that day.
    """
    all_keys = [*keys, IMPLIED]
    common = [r for r in reports if r["realized"] is not None and all(predicted(r, k) is not None for k in all_keys)]
    by_day: dict[str, list[dict]] = {}
    for r in common:
        by_day.setdefault(r["reaction_day"], []).append(r)
    sums = {k: 0.0 for k in all_keys}
    n = 0
    points = []
    for day in sorted(by_day):
        for r in by_day[day]:
            n += 1
            for k in all_keys:
                sums[k] += abs(predicted(r, k) - r["realized"])
        points.append({"reaction_day": day, "n": n, "mae": {k: sums[k] / n for k in all_keys}})
    return points


# ------------------------------------------------------------------------------------ payload
def live_window(cal: TradingCalendar, today: date) -> dict:
    window = [d for d in cal.sessions if LIVE_START <= d <= LIVE_END]
    return {"start": LIVE_START.isoformat(), "end": LIVE_END.isoformat(), "today": today.isoformat(),
            "sessions": len(window), "sessions_done": sum(d < today for d in window)}


def upcoming_reports(cal: TradingCalendar, today: date, registered: set[tuple[str, str]],
                     names: dict[str, str], limit: int | None) -> list[dict]:
    """Calendar reports from today to the end of the live window, as V0 computes them
    (`app.api.data.upcoming`), with company names. `limit` None = all."""
    rows = data.upcoming(cal, today, registered, limit=limit if limit is not None else 10_000)
    return [{"ticker": u["ticker"], "company": names.get(u["ticker"]), "report_date": u["report_date"],
             "session": u["expected_session"], "session_source": u["session_source"],
             "reaction_day_expected": u["expected_reaction_day"], "registered": u["registered"]} for u in rows]


def build_live(now_utc: datetime | None = None, source: str = "live") -> LivePayload:
    now_utc = now_utc or datetime.now(data.timezone.utc)
    cal = TradingCalendar.from_prices()
    today = now_utc.astimezone(data.ET).date()
    names = sources.names()
    raw = data.read_csv(PREDICTIONS)
    if raw is None or raw.empty:
        pred = pd.DataFrame(columns=["prediction_id", "created_at_utc", "model", "ticker", "report_date",
                                     "expected_session", "expected_reaction_day"])
    else:
        pred = data.dedupe_predictions(raw)
    keys = model_keys(pred)
    reports = (build_reports(pred, cal, data.Closes(), load_filings(), names, data.market_last(), keys)
               if len(pred) else [])
    registered = {(r["ticker"], r["report_date"]) for r in reports}
    upcoming = upcoming_reports(cal, today, registered, names, limit=UPCOMING_LIMIT)
    return LivePayload.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source, "provisional": True,
        "reports": reports, "scoreboard": scoreboard(reports, keys),
        "running_error": running_error(reports, keys), "upcoming": upcoming})
