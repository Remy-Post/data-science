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

A filing row dated after the build time cannot be real (nothing is accepted in the future), so
`load_filings` drops it before any matching: it can neither confirm a report nor fix a reaction day.

A report without such a filing is `confirmed: false`, with a note saying which case it is: the company
has no 8-K history in the project's data (it appears in neither data/processed/events.csv nor the
Item 2.02 list, so no 8-K will ever confirm its day) or its 8-K is simply not on file yet. Both stay
in the scores.

Fields for the story's opening chart (`price_path`, `sigma20`, `results_day`, `results_session`)
  `price_path`: adjusted closes for trading days -20..+3 around the reaction day actually used, indexed so
  the last close before the report = 100 (`pricepath.indexed_closes`), cut at the newest bar on file.
  `sigma20`: read from predictions.csv (`sigma20_asof`, written by `src.live.sigma20_asof` as of the
  `asof_close_date` the locked prediction saw), not recomputed here: it is what the models saw.
  `sigma20_preclose`: the same 20-session figure on the last close before the report (day -1 of the
  price path), by `src.labels.trailing_sd` from the price files: the typical day the chart draws around
  that close. It is 1 to 3 sessions newer than `sigma20` when the prediction was locked earlier.
  `results_day`, `results_session`: the New York day and part of day of the filing's acceptance time, by
  `TradingCalendar.session_of`; null without a qualifying filing.

This module and everything it calls need only pandas (no FastAPI, no pydantic): the pydantic
models are imported inside `build_live`, so the logic is tested in CI.
"""
from __future__ import annotations

import math
import re
import sys
from datetime import date, datetime, timezone
from typing import NamedTuple

import pandas as pd

from src.config import SEC_FILINGS
from src.live import LIVE_END, LIVE_MODELS, LIVE_START, PREDICTIONS, release_deadline
from src.tradingcal import TradingCalendar, to_et

from .. import data
from . import pricepath, sources

FILING_WINDOW_DAYS = 4          # |acceptance date (ET) - expected report date| must not exceed this
IMPLIED = "implied"
PRICE_PATH_DAYS = list(range(-20, 4))     # trading days around the reaction day drawn by the story's opening chart


# ------------------------------------------------------------------------------------ filings
DAMAGED_MIN, DAMAGED_SHARE = 5, 0.10       # damaged rows among the recent filings: more than max(5, 10 %) fails the build
RECENT_FILINGS_DAYS = 60       # filings this recent (before the newest one) must never disappear from the file
SKIPPED_LIMIT = 0.05            # more malformed filing rows than this share of the file = the file is unusable


def load_filings(path=None, now_utc: datetime | None = None) -> pd.DataFrame:
    """Item 2.02 8-Ks: columns tickers (frozenset), accession, acceptance_utc (str), accepted (UTC timestamp).

    Rows accepted after `now_utc` (the build time; None = the current time) are dropped and counted in
    `df.attrs["future"]`: a filing cannot be accepted in the future, so such a row is bad data and must
    never be matched to a report. They still count in `rows` and `accessions` (the row guard sees the
    file as it is) but are not among the filings returned.

    The file as a whole must be usable or this raises (`sources.read_strict`: missing, empty, header
    only, cut off, wrong columns), so a bad file never turns into an empty list that silently moves
    every filed report back to its calendar day. Individual malformed rows (an empty field, an
    unparseable time) are skipped and counted in `df.attrs["skipped"]`, with the companies they name in
    `skipped_tickers` and the rows whose company is unreadable in `unattributed`; more than 5 % of the
    rows malformed counts as an unusable file. `df.attrs["rows"]` is the number of data rows read and
    `df.attrs["accessions"]` the accession numbers of every row that has one (damaged or not), which
    the row guard compares with: a damaged row keeps its id, so it is skipped with a warning rather than
    failing the build; a row that loses its id too is a loss and does fail it.
    """
    path = path or SEC_FILINGS
    cols = ["tickers", "form", "accession", "acceptance_utc", "items"]
    f = sources.read_strict(path, cols, dtype=str, usecols=lambda c: c in cols)
    total = len(f)
    accessions = set(f["accession"].dropna().astype(str))   # every filing the file holds, readable row or not
    f["accepted"] = pd.to_datetime(f["acceptance_utc"], utc=True, errors="coerce", format="ISO8601")
    bad = f[cols].isna().any(axis=1) | f["accepted"].isna() | f["tickers"].fillna("").str.strip().eq("")
    skipped = int(bad.sum())
    if skipped > SKIPPED_LIMIT * total:
        raise ValueError(f"{path.name}: {skipped} of {total} rows are malformed (cut off?)")
    named = f.loc[bad, "tickers"].dropna().astype(str).str.strip()
    named = named[named != ""]
    skipped_tickers = sorted({t for v in named for t in re.split(r"[\s,;]+", v)})
    unattributed = skipped - len(named)                  # malformed rows whose company cannot be read
    f = f[~bad]
    now = pd.Timestamp(now_utc or datetime.now(timezone.utc))
    now = now.tz_localize("UTC") if now.tzinfo is None else now.tz_convert("UTC")
    future = f["accepted"] > now
    f = f[~future]
    has_202 = f["items"].str.split(",").apply(lambda xs: "2.02" in [x.strip() for x in xs])
    f = f[f["form"].eq("8-K") & has_202].copy()
    f["tickers"] = f["tickers"].apply(lambda t: frozenset(re.split(r"[\s,;]+", t.strip())))
    out = f[["tickers", "accession", "acceptance_utc", "accepted"]].reset_index(drop=True)
    out.attrs.update(rows=total, accessions=accessions, skipped=skipped, skipped_tickers=skipped_tickers,
                     unattributed=unattributed, future=int(future.sum()))
    return out


def filings_after(now_utc: datetime | None = None, path=None) -> int | None:
    """How many rows of the filing list were accepted after `now_utc` (None = the current time): the rows
    `load_filings` drops for the same time. A cheap read of one column, for cache keys; None when the file
    cannot be read (the build itself reports why)."""
    try:
        col = pd.read_csv(path or SEC_FILINGS, usecols=["acceptance_utc"], dtype=str)["acceptance_utc"]
    except (OSError, ValueError):
        return None
    now = pd.Timestamp(now_utc or datetime.now(timezone.utc))
    now = now.tz_localize("UTC") if now.tzinfo is None else now.tz_convert("UTC")
    return int((pd.to_datetime(col, utc=True, errors="coerce", format="ISO8601") > now).sum())


def in_window(filings: pd.DataFrame, ticker: str, report_date: date):
    """(row, acceptance in New York) of the ticker's filings within FILING_WINDOW_DAYS of the
    expected report date, earliest first."""
    if filings.empty:
        return
    mine = filings[filings["tickers"].apply(lambda s: ticker in s)].sort_values("accepted")
    # `filings.attrs` holds every accession number the file has (thousands of ids), and pandas deep-copies
    # attrs into each row `iterrows` makes: that copy was two thirds of the live build (1.55 s -> 0.56 s). Rows need no attrs.
    mine.attrs = {}
    for _, row in mine.iterrows():
        et = to_et(row["accepted"])
        if abs((et.date() - report_date).days) <= FILING_WINDOW_DAYS:
            yield row, et


def filed_release(filings: pd.DataFrame, ticker: str, report_date: date, locked_at: pd.Timestamp | None,
                  cal: TradingCalendar) -> dict | None:
    """The filing that fixes this report's reaction day (rule in the module docstring), or None.

    `locked_at` is the report's lock time (UTC); None skips rule 2 (reports not locked yet).
    Returns accepted_utc, session, reaction_day and report_date (the acceptance date in New York).
    """
    for row, et in in_window(filings, ticker, report_date):
        if locked_at is None or row["accepted"] > locked_at:
            session, _ = cal.session_of(et)
            return {"accepted_utc": row["acceptance_utc"], "session": session,
                    "reaction_day": cal.reaction_day(et), "report_date": et.date()}
    return None


def filed_before_lock(filings: pd.DataFrame, ticker: str, report_date: date, locked_at: pd.Timestamp) -> bool:
    """True when a filing inside the window exists but was accepted at or before the lock (it cannot count)."""
    return any(row["accepted"] <= locked_at for row, _ in in_window(filings, ticker, report_date))


# ------------------------------------------------------------------------------------ reports
# Foreign private issuers that file 6-K reports instead of 8-Ks, as documented in the project's own notes
# (src/events.py, collectors/sec_events.py, docs/RESOURCES.md). Only these are said to be unconfirmable.
FOREIGN_6K = frozenset({"ARM", "ASML", "PDD", "TRI", "CCEP", "FER", "AZN"})
NOT_ON_FILE = "No qualifying 8-K is on file yet; the reaction day is the earnings calendar's."
BEFORE_LOCK = ("An 8-K for this report was already on file when the prediction was locked, so it does not "
               "count; the reaction day is the earnings calendar's.")
FOREIGN_FILER = ("This company reports on form 6-K as a foreign private issuer (per the project's data notes), so "
                 "no 8-K will confirm its report day; the reaction day is the earnings calendar's.")
NO_8K_HISTORY = ("The project's data holds no 8-K for this company, so its report day cannot be checked against a "
                 "filing; the reaction day is the earnings calendar's.")


SKIPPED_ROW = ("A row of the SEC filing list that may be this company's could not be read, so a filing that "
               "would confirm this report may be missing; the reaction day is the earnings calendar's.")


def basis_note(ticker: str, filings: pd.DataFrame, report_date: date, locked: pd.Timestamp,
               filers: set[str] | None) -> str:
    """Why a report rests on the calendar day (no qualifying filing): five distinct situations.

    In order: a readable 8-K that predates the lock; a filing row that could not be read and may be this
    company's (named in the row, or its company unreadable); a documented 6-K filer that also has no
    Item 2.02 data; no 8-K for the company in the project's data; otherwise the filing is not on file yet.
    """
    if filed_before_lock(filings, ticker, report_date, locked):
        return BEFORE_LOCK
    if ticker in filings.attrs.get("skipped_tickers", ()) or filings.attrs.get("unattributed", 0):
        return SKIPPED_ROW
    if ticker in FOREIGN_6K and filers is not None and ticker not in filers:
        return FOREIGN_FILER
    if filers is not None and ticker not in filers:
        return NO_8K_HISTORY
    return NOT_ON_FILE


def finite_move(ticker: str, day: str, cal: TradingCalendar, closes: data.Closes) -> float | None:
    """The realized move on `day`, or None when it cannot be measured.

    `data.realized_move` (V0, unchanged) returns NaN when a bar exists but holds no price; here that
    counts as a missing bar, never as a scored report.
    """
    v = data.realized_move(ticker, day, cal, closes)
    return v if v is not None and math.isfinite(v) else None


def report_price_path(series: pd.Series | None, cal: TradingCalendar, reaction_day: date,
                      market: date | None) -> list[dict] | None:
    """Closes for PRICE_PATH_DAYS around `reaction_day`, indexed to the last close before the report = 100.

    One dict per day (day offset, session date, indexed close; None where the bar is missing). The path
    stops at the newest bar on file, the ticker's or the market's (`market`, the newest QQQ bar), whichever
    is later: days after it have not happened yet, so they are left out, while a past day with no bar of the
    ticker's own stays as a null. None as a whole when the day -1 bar is missing (`pricepath.indexed_closes`).
    """
    rows = pricepath.indexed_closes(series, cal, reaction_day, PRICE_PATH_DAYS)
    if rows is None:
        return None
    last = [d for d in (market, series.index.max().date() if series is not None and len(series) else None) if d]
    newest = max(last) if last else None
    return [{"day": k, "date": d.isoformat(), "close": v} for k, d, v in rows
            if d is not None and newest is not None and d <= newest]


def model_keys(pred: pd.DataFrame) -> list[str]:
    """Models in display order: the frozen set first, then any other model found in the file."""
    known = [m for m, _ in LIVE_MODELS]
    extra = [m for m in dict.fromkeys(pred["model"]) if m not in known] if "model" in pred else []
    return known + extra


def build_reports(pred: pd.DataFrame, cal: TradingCalendar, closes: data.Closes, filings: pd.DataFrame,
                  names: dict[str, str], market: date | None, keys: list[str],
                  filers: set[str] | None = None) -> list[dict]:
    """One dict per locked report.

    `pred` should be deduped to one row per prediction_id (`data.dedupe_predictions`); rows that are
    not are still resolved to the earliest one. `filers` = tickers with 8-K history (None: all).
    """
    out = []
    group_keys = ["ticker", "report_date", "expected_session", "expected_reaction_day"]
    for k, g in pred.groupby(group_keys, sort=False):
        ticker, report_date, session, expected = k
        g = g.sort_values("created_at_utc", kind="stable")       # earliest first: it is the locked one
        first = g.iloc[0]
        locked = pd.Timestamp(first["created_at_utc"])
        locked = locked.tz_localize("UTC") if locked.tzinfo is None else locked.tz_convert("UTC")
        filed = filed_release(filings, ticker, date.fromisoformat(str(report_date)), locked, cal)
        used = filed["reaction_day"].isoformat() if filed else str(expected)
        realized = finite_move(ticker, used, cal, closes)
        if realized is not None:
            status = "scored"
        elif market and used <= market.isoformat():
            status = "bar missing"
        else:
            status = "pending"
        series = closes.get(ticker)
        reaction = date.fromisoformat(used[:10])
        path = report_price_path(series, cal, reaction, market)
        sigma_pre = pricepath.sigma20_on(series, cal, pricepath.session_at(cal, reaction, -1))
        sigma_pre = None if sigma_pre is None else round(sigma_pre, 6)           # as predictions.csv rounds sigma20_asof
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
            "realized_basis": "filing" if filed else "calendar", "confirmed": filed is not None,
            "basis_note": None if filed else basis_note(ticker, filings, date.fromisoformat(str(report_date)), locked, filers),
            "status": status,
            "price_path": path,
            "sigma20": data.clean(first.get("sigma20_asof")),
            "sigma20_preclose": sigma_pre,
            "results_day": filed["report_date"].isoformat() if filed else None,
            "results_session": filed["session"] if filed else None,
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

    def unconfirmed(rows: list[dict]) -> int:
        return sum(not r["confirmed"] for r in rows)

    own = {}
    for k in all_keys:
        have = [r for r in scored if predicted(r, k) is not None]
        own[k] = {"n": len(have), "n_unconfirmed": unconfirmed(have), "mae": mae(have, k)}
    return {"keys": all_keys,
            "common": {"n": len(common), "n_unconfirmed": unconfirmed(common), "n_scored": len(scored),
                       "excluded": excluded, "mae": {k: mae(common, k) for k in all_keys}},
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
    """The live window from the project's trading calendar (`src.tradingcal`): its session dates in order
    (weekdays minus the NYSE holidays, so Thanksgiving is out and the day after is in) and their count."""
    window = [d for d in cal.sessions if LIVE_START <= d <= LIVE_END]
    return {"start": LIVE_START.isoformat(), "end": LIVE_END.isoformat(), "today": today.isoformat(),
            "sessions": len(window), "session_dates": [d.isoformat() for d in window],
            "sessions_done": sum(d < today for d in window)}


def release_passed(report_date: date, session: str, now_utc: datetime, cal: TradingCalendar) -> bool:
    """True once the report's results may already be out at `now_utc`, by the project's own rule.

    The rule is `src.live.release_deadline`, the one `src.live predict` uses to refuse a late prediction:
    an after-close report from the day's close (16:00 New York, 13:00 on an early-close day), a
    pre-market report from 06:00 New York on the report date, an intraday one from the 09:30 open. At or
    after that moment the news could have been seen, so this is true (`now >= deadline`, as `predict`
    tests it). A report date that is not a session (a weekend) uses the same clock times on that date;
    a report dated before today has long passed. A naive `now_utc` is read as UTC.
    """
    now = pd.Timestamp(now_utc)
    now = now.tz_localize("UTC") if now.tzinfo is None else now.tz_convert("UTC")
    return now >= pd.Timestamp(release_deadline(report_date, session, cal))


def upcoming_rows(cal: TradingCalendar, today: date, registered: set[tuple[str, str]],
                  names: dict[str, str]) -> list[dict]:
    """Every calendar report from `today` to the end of the live window, as V0 computes them
    (`app.api.data.upcoming`, here without its cap of 40), with company names. No time-of-day fields:
    these rows depend only on the day, so a caller can reuse them (`mark_released` adds the clock)."""
    rows = data.upcoming(cal, today, registered, limit=sys.maxsize)       # a slice bound, not a cap
    return [{"ticker": u["ticker"], "company": names.get(u["ticker"]), "report_date": u["report_date"],
             "session": u["expected_session"], "session_source": u["session_source"],
             "reaction_day_expected": u["expected_reaction_day"], "registered": u["registered"]} for u in rows]


def mark_released(rows: list[dict], cal: TradingCalendar, now_utc: datetime) -> list[dict]:
    """The rows with `expected_release_passed` added, decided at `now_utc` (`release_passed`)."""
    return [{**r, "expected_release_passed": release_passed(date.fromisoformat(r["report_date"]), r["session"],
                                                            now_utc, cal)} for r in rows]


def upcoming_reports(cal: TradingCalendar, today: date, registered: set[tuple[str, str]],
                     names: dict[str, str], now_utc: datetime) -> list[dict]:
    """`upcoming_rows` with `expected_release_passed` decided at the build time `now_utc`."""
    return mark_released(upcoming_rows(cal, today, registered, names), cal, now_utc)


class RecentFilings(NamedTuple):
    known: set[str]             # recorded filings of the window that are still in the file, readable or not
    damaged: set[str]           # those whose row is damaged now: the ones the cap counts
    cap: float                  # at most this many may be damaged
    record_ids: dict[str, str]  # id -> YYYY-MM-DD to record: the window's readable filings plus the damaged ones carried


def recent_filings(filings: pd.DataFrame, record: dict, now_utc: datetime) -> RecentFilings:
    """The filings of the last RECENT_FILINGS_DAYS as the row guard sees them.

    The window ends at the newest filing accepted no later than `now_utc` (the build time), never at a
    filing dated in the future: an acceptance time cannot be after the build, so a row that says so is
    damaged, however well it parses. Such a row is not among the readable ones here, and cannot move the
    window past every recorded id (one future date would otherwise switch the damage cap off).

    A recorded filing whose row is damaged now (its accession number is in the file, but the row is not
    among the readable ones) is carried in the record while it is inside the window: forgetting it at once
    would let the next build lose it unnoticed. It counts toward the damage cap only while it is inside the
    window, and then it ages out of the record, so a row that stays damaged cannot hold the cap for ever.
    A damaged row's age is the acceptance day recorded while it was still readable; an id recorded without
    a date (an older record) is stamped with today's build date, so it ages out 60 days after that.
    """
    now = pd.Timestamp(now_utc)
    now = now.tz_localize("UTC") if now.tzinfo is None else now.tz_convert("UTC")
    readable = filings[filings["accepted"] <= now]                 # a future-dated row is damaged, not recent
    anchor = readable["accepted"].max() if len(readable) else now
    cutoff = anchor - pd.Timedelta(days=RECENT_FILINGS_DAYS)
    recent = readable[readable["accepted"] >= cutoff]
    recent_dates = dict(zip(recent["accession"], recent["accepted"].dt.strftime("%Y-%m-%d")))
    recorded = sources.recorded_ids("filings", record) & filings.attrs["accessions"]
    when = sources.recorded_dates("filings", record)
    today = sources.now_utc_str(now_utc)[:10]
    damaged = {i for i in recorded - set(readable["accession"]) if when.get(i, today) >= cutoff.strftime("%Y-%m-%d")}
    known = (recorded & set(recent_dates)) | damaged
    return RecentFilings(known, damaged, max(DAMAGED_MIN, DAMAGED_SHARE * len(known)),
                         {**recent_dates, **{i: when.get(i, today) for i in damaged}})


def build_live(now_utc: datetime | None = None, source: str = "live", record: bool = True):
    """The `/live` payload (a `models.LivePayload`). Raises when predictions.csv, the filing list or
    the price calendar cannot be read, or an append-only input has lost ids, so the cache keeps the last
    good payload. `record=True` writes the row-guard record once the payload is built; the publish run
    passes False and records only after its whole v1 copy is written (`publish.write_v1`)."""
    payload, rec = build_live_pending(now_utc, source)
    if record:
        sources.record_rows(rec)
    return payload


def build_live_pending(now_utc: datetime | None = None, source: str = "live"):
    """(payload, record): the live payload and the row-guard record it would leave once accepted."""
    from .models import LivePayload
    now_utc = now_utc or datetime.now(data.timezone.utc)
    cal = TradingCalendar.from_prices()
    today = now_utc.astimezone(data.ET).date()
    names = sources.names()
    raw = sources.read_strict(
        PREDICTIONS, ["prediction_id", "created_at_utc", "model", "ticker", "report_date", "expected_session",
                      "session_source", "expected_reaction_day", "asof_close_date", "predicted_abs_move",
                      "predicted_big_move", "sigma20_asof", "implied_move_at_prediction", "notes"],
        not_null=["prediction_id", "created_at_utc", "model", "ticker", "report_date", "expected_session",
                  "expected_reaction_day"])
    pred = data.dedupe_predictions(raw)
    filings = load_filings(now_utc=now_utc)
    pred_ids = sorted(set(raw["prediction_id"].astype(str)))
    all_acc = filings.attrs["accessions"]
    record = sources.load_record()                                   # loaded (and, if unusable, logged) once per build
    sources.guard_rows("predictions", len(pred_ids), pred_ids, record, rows=len(raw))      # append-only inputs never lose an id
    sources.guard_rows("filings", len(all_acc), all_acc, record, rows=filings.attrs["rows"])
    window = recent_filings(filings, record, now_utc)
    if len(window.damaged) > window.cap:                             # one bad row is skipped; a wave of them is a bad file
        raise ValueError(f"filings: {len(window.damaged)} of the {len(window.known)} filings of the last {RECENT_FILINGS_DAYS} days "
                         f"are damaged (at most {int(window.cap)} tolerated). {sources.RESET_HINT}")
    market = data.market_last()
    if market is None:
        raise FileNotFoundError("QQQ price file")
    keys = model_keys(pred)
    reports = build_reports(pred, cal, data.Closes(), filings, names, market, keys,
                            filers=sources.tickers_with_8k_history())
    registered = {(r["ticker"], r["report_date"]) for r in reports}
    upcoming = upcoming_reports(cal, today, registered, names, now_utc)
    # The last trading session (New York date) covered: the newest price bar or the newest close a prediction saw.
    as_of = sources.newest(market, pred["asof_close_date"].dropna().max() if len(pred) else None)
    skipped = filings.attrs["skipped"]
    warnings = []
    if skipped:
        named = filings.attrs["skipped_tickers"]
        who = (f" Companies named in them: {', '.join(named)}." if named else "") + (
            f" {filings.attrs['unattributed']} had no readable company." if filings.attrs["unattributed"] else "")
        warnings.append(f"{skipped} of {filings.attrs['rows']} SEC filing rows were malformed and were skipped.{who}")
    if filings.attrs["future"]:
        warnings.append(f"{filings.attrs['future']} SEC filing rows are dated after the build time and were ignored.")
    payload = LivePayload.model_validate({
        "generated_at_utc": sources.now_utc_str(now_utc), "source": source, "data_as_of": as_of,
        "provisional": True, "warnings": warnings, "reports": reports, "scoreboard": scoreboard(reports, keys),
        "running_error": running_error(reports, keys), "upcoming": upcoming})
    return payload, {"predictions": (len(pred_ids), pred_ids), "filings": (len(all_acc), window.record_ids)}
