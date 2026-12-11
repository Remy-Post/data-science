"""Live test: pre-registered predictions vs the options-implied move (PLAN_DETAILS 7).

Before each release in the live window (reports from the Nov 4, 2026 close to Dec 11,
2026) a prediction is appended to data/live/predictions.csv and committed, so the git
history proves it was made before the news. Models are staged: B0 (mean |move| of the
last 8 events) from Nov 4, the frozen v0 (linear regression on history, volatility and session
features, `LIVE_MODELS`) as soon as it is frozen, the final model around Nov 22. Frozen models
get their inputs from `live_features`, which reuses the model table's feature functions.

implied_move = (call_mid + put_mid) / forward at the ATM strike of the first expiry on
or after the reaction day (EDGE_CASES F.30-F.34):
  * a same-day weekly expiry still contains the move (it expires at that day's close);
  * only the standard option root counts (adjusted roots such as PANW1 or HON2 are
    leftovers of splits and spin-offs with odd deliverables);
  * ATM = the strike closest to the underlying whose call and put both have bid > 0, ask
    >= bid and a spread <= 50% of mid; otherwise the next-closest strike (the choice is
    logged). NaN quotes fail these tests. For a chain generated after the close the
    underlying is the regular-session close, because Cboe's current price then includes
    after-hours trades that can already reflect the release (`snapshot_spot`, F.34);
  * the denominator is the put-call-parity forward K + C - P at that strike (quotes are
    simultaneous and it ignores after-hours trades); the snapshot's spot is kept too.

evaluation_implied_move() picks the snapshot for the final evaluation (F.32-F.33) and
refuses stale chains; implied_move() only does the arithmetic on one chain.

Run:  python -m src.live predict [--model all|B0|v0] [--horizon 1] [--dry-run]
      python -m src.live calendar
"""
from __future__ import annotations

import argparse
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import NamedTuple

import numpy as np
import pandas as pd
from matplotlib.figure import Figure
from scipy import stats

from .config import (AV_DIR, CONFIG, ET, FIGURES, LIVE, MARKET_TICKER, OKABE_ITO, PRICES_DIR, PROCESSED,
                     ROOT, SEC_FILINGS)
from .events import build_av_events
from .labels import build_labels, load_prices
from .tradingcal import OPEN, TradingCalendar, to_et

LIVE_START = date(2026, 11, 4)    # first report date in the live window (after close only)
LIVE_END = date(2026, 12, 11)
MAX_SPREAD = 0.50                 # (ask - bid) / mid, per leg
MAX_CHAIN_AGE_MIN = 30            # F.33: older than this while quotes still flow = stale
CBOE_DELAY_MIN = 15               # Cboe's free feed shows quotes about 15 minutes old
SPOT_FORWARD_TOL = 0.02           # flag when the parity forward is 2%+ away from the spot
PREDICTIONS = LIVE / "predictions.csv"
PRED_FIELDS = [
    "prediction_id", "created_at_utc", "model", "model_version", "ticker", "report_date",
    "expected_session", "session_source", "expected_reaction_day", "asof_close_date",
    "predicted_abs_move", "predicted_big_move", "sigma20_asof", "n_history_events",
    "history_source", "implied_move_at_prediction", "implied_snapshot", "implied_expiry",
    "implied_strike", "implied_forward", "snapshot_spot", "cboe_lag_min", "notes",
]
AV_TIME = {"pre-market": "pre_market", "post-market": "after_close"}


# ------------------------------------------------------------------ implied move
def two_sided_mid(bid: float, ask: float) -> float | None:
    """Mid price of a usable quote, or None.

    Usable = two-sided (bid > 0), not crossed (ask >= bid) and tight (spread <= 50% of
    mid, F.31). NaN fails every comparison, so a missing quote is rejected rather than
    flowing through as a NaN straddle.
    """
    if not (bid > 0 and ask >= bid):
        return None
    mid = (bid + ask) / 2
    return mid if (ask - bid) / mid <= MAX_SPREAD else None


def implied_move(chain: pd.DataFrame, reaction_day: date, spot: float,
                 ticker: str | None = None) -> dict:
    """ATM straddle mid / forward for the first expiry on or after the reaction day.

    `chain` has the snapshot columns (root, expiry, cp, strike, bid, ask, optionally
    ticker). The standard root is the ticker itself (Cboe lists split-adjusted contracts
    under roots like PANW1); if the ticker is unknown or absent from the chain, the most
    common root is used. Returns a dict with `implied_move` when a strike passes the
    quality checks, otherwise only `expiry` and a `note` saying why not.
    """
    if not (np.isfinite(spot) and spot > 0):
        return {"note": "no valid spot price"}
    c = chain.copy()
    if ticker is None and "ticker" in c and c["ticker"].nunique() == 1:
        ticker = str(c["ticker"].iloc[0])
    roots = c["root"].value_counts()
    root = ticker if ticker in roots.index else (roots.index[0] if len(roots) else None)
    c = c[c["root"] == root].copy()
    c["expiry"] = pd.to_datetime(c["expiry"]).dt.date
    c = c[c["expiry"] >= pd.Timestamp(reaction_day).date()]
    if c.empty:
        return {"note": "no expiry on/after reaction day"}
    expiry = c["expiry"].min()
    c = c[c["expiry"] == expiry]
    calls = c[c["cp"] == "C"].drop_duplicates("strike", keep="last").set_index("strike")
    puts = c[c["cp"] == "P"].drop_duplicates("strike", keep="last").set_index("strike")
    # Strikes that have both a call and a put, closest to the spot first; on an equal distance the
    # lower strike comes first (the second sort key), so the ATM choice is deterministic.
    strikes = sorted(set(calls.index) & set(puts.index), key=lambda k: (abs(k - spot), k))
    for rank, k in enumerate(strikes):
        call_mid = two_sided_mid(float(calls.at[k, "bid"]), float(calls.at[k, "ask"]))
        put_mid = two_sided_mid(float(puts.at[k, "bid"]), float(puts.at[k, "ask"]))
        if call_mid is None or put_mid is None:
            continue
        # Put-call parity forward F = K + C - P (undiscounted), from simultaneous quotes at the
        # strike itself; a non-positive value means the quotes are inconsistent, so skip the strike.
        forward = k + call_mid - put_mid
        if forward <= 0:
            continue
        return {"implied_move": (call_mid + put_mid) / forward, "expiry": expiry,
                "strike": k, "call_mid": call_mid, "put_mid": put_mid,
                "forward": forward, "strike_rank": rank, "spot": spot, "root": root,
                "note": "" if rank == 0 else f"closest strike failed quality checks; used #{rank + 1}"}
    return {"expiry": expiry, "note": "no strike with two-sided quotes within spread limit"}


def snapshot_spot(row: pd.Series, cal: TradingCalendar) -> tuple[float, str]:
    """(underlying price to centre the ATM search on, its source) for one ticker's log row.

    EDGE_CASES F.34 ("use the regular-session close ... not an after-hours last trade"), checked on
    the first post-close runs (2026-11-04, F.32): after the close Cboe's
    `current_price` includes after-hours trades, while the option quotes are still the closing
    quotes (equity options stop trading at the close). For an after-close reporter the
    after-hours price already reflects the release: MELI showed 1,650.00 after hours against a
    1,739.88 close and a parity forward of 1,741.55, and centring on 1,650 picked the 1,670
    strike and gave 7.79% instead of 7.06%. So when the chain was generated after its session's
    close, the regular-session `close` is used (source "close"); otherwise `current_price`
    ("current_price"), which during the session equals Cboe's running close.
    """
    current = pd.to_numeric(row.get("current_price"), errors="coerce")
    close = pd.to_numeric(row.get("close"), errors="coerce")
    stamp = _utc_or_none(row.get("cboe_timestamp_utc")) or _utc_or_none(row.get("collected_at_utc"))
    if stamp is not None and np.isfinite(close) and close > 0:
        local = stamp.astimezone(ET)
        day = local.date()
        if cal.is_session(day) and local >= datetime.combine(day, cal.close_time(day), tzinfo=ET):
            return float(close), "close"
    return (float(current) if np.isfinite(current) else np.nan), "current_price"


class Snapshot(NamedTuple):
    """One Cboe snapshot run: its files and the UTC time the run started."""
    start_utc: datetime
    chains: Path
    log: Path

    @property
    def trading_day(self) -> date:
        """New York date of the run (also the name of its folder)."""
        return self.start_utc.astimezone(ET).date()

    @property
    def label(self) -> str:
        """'2026-11-04/212300Z_chains.csv.gz': the form stored in predictions.csv."""
        return f"{self.chains.parent.name}/{self.chains.name}"


def list_snapshots(options_dir: Path | None = None) -> list[Snapshot]:
    """Every snapshot run under data/live/options, oldest first.

    The folder name is the New York date and the file name the UTC start time (HHMMSSZ);
    a run that starts after midnight UTC sits in the previous New York day's folder, so
    the UTC date is the folder date or the day after, whichever has that New York date.
    """
    out = []
    for log in (options_dir or LIVE / "options").glob("*/*_log.csv"):
        try:
            day = date.fromisoformat(log.parent.name)
            hms = datetime.strptime(log.name[:7], "%H%M%SZ").time()
        except ValueError:
            continue
        for extra in (0, 1):
            start = datetime.combine(day + timedelta(days=extra), hms, tzinfo=timezone.utc)
            if start.astimezone(ET).date() == day:
                out.append(Snapshot(start, log.with_name(log.name.replace("_log.csv", "_chains.csv.gz")), log))
                break
    # A NamedTuple sorts by its first field, start_utc, so this is oldest first.
    return sorted(out)


def latest_snapshot(before_utc: datetime | None = None) -> tuple[Path, Path] | None:
    """(chains, log) of the newest snapshot collected before `before_utc` (default: now)."""
    for snap in reversed(list_snapshots()):
        if before_utc is None or snap.start_utc < before_utc:
            return snap.chains, snap.log
    return None


def _utc_or_none(stamp) -> datetime | None:
    """'2026-11-04T17:10:20Z' (our UTC stamps) -> aware datetime; empty/NaN -> None."""
    if not isinstance(stamp, str) or not stamp:
        return None
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


def _et_or_none(stamp) -> datetime | None:
    """Cboe's last_trade_time ('2026-11-04T11:55:19', US Eastern, unlabelled) -> aware ET."""
    if not isinstance(stamp, str) or not stamp:
        return None
    return datetime.fromisoformat(stamp).replace(tzinfo=ET)


def _snapshot_problems(snap: Snapshot, row: pd.Series | None, cal: TradingCalendar,
                       release: datetime) -> list[str]:
    """Reasons a ticker's chain in this snapshot cannot be trusted (empty list = usable).

    The two Cboe clocks differ and are unlabelled: `cboe_timestamp_utc` is UTC while
    `last_trade_time` fields are US Eastern (already stored with an _et suffix).
    """
    if row is None:
        return ["ticker_not_in_snapshot"]
    if row["status"] != "ok":
        return [f"ticker_status_{row['status']}"]
    day = snap.trading_day
    if not cal.is_session(day):
        return ["snapshot_day_not_a_session"]
    problems = []
    open_dt = datetime.combine(day, OPEN, tzinfo=ET)
    close_dt = datetime.combine(day, cal.close_time(day), tzinfo=ET)
    collected = _utc_or_none(row["collected_at_utc"]) or snap.start_utc
    cboe = _utc_or_none(row["cboe_timestamp_utc"])
    if cboe is None:
        problems.append("no_cboe_timestamp")
    else:
        if cboe.astimezone(ET) < open_dt:
            # Chains regenerated once a day (MELI, ALNY, ... at 06:05 ET) carry the previous
            # close; this also covers a cboe date that predates the trading day.
            problems.append("cboe_timestamp_before_session_open")
        # Quotes keep arriving until the close plus the feed delay, so a chain is only
        # "old" relative to that moment, not to a collection time long after the close.
        newest_possible = min(collected, close_dt + timedelta(minutes=CBOE_DELAY_MIN))
        if (newest_possible - cboe).total_seconds() / 60 > MAX_CHAIN_AGE_MIN:
            problems.append("stale_chain_older_than_30min")
    under = _et_or_none(row["underlying_last_trade_et"])
    if under is not None and under.date() < day:
        problems.append("underlying_last_trade_predates_trading_day")
    last_option = _et_or_none(row["latest_option_trade_et"])
    if last_option is not None and last_option > release:
        problems.append("option_traded_after_release")
    return problems


def evaluation_implied_move(ticker: str, report_date: date | str, session: str,
                            release_ts_et: datetime | str | None = None, *,
                            options_dir: Path | None = None,
                            cal: TradingCalendar | None = None) -> dict:
    """Implied move for the final live evaluation: which snapshot, and how good it is.

    EDGE_CASES F.32-F.33. The snapshot must predate the release:
      * after_close reporters: the latest snapshot of the report day taken after the close
        (the 21:23 UTC run) if it holds the closing quotes, i.e. the underlying's last
        trade is at or before the close and no option traded after the release; otherwise
        the latest snapshot taken before the close (the 19:37 UTC run);
      * pre_market and intraday reporters: the previous session's latest snapshot (earlier
        snapshots of that day are fallbacks).
    A candidate is rejected if the chain is stale (Cboe timestamp before the session open,
    or more than 30 minutes older than the newest chain Cboe could have produced; the
    underlying's last trade predates the trading day), if an option traded after the
    release, or if no ATM strike has two-sided quotes. The first candidate that passes is
    used; every rejection is listed.

    `release_ts_et` (aware datetime or ISO string, optional) refines the contamination test;
    without it the release is taken as the close (after_close) or the open (otherwise).
    Returns a dict: implied_move (None if no usable snapshot), expiry, strike, call_mid,
    put_mid, forward, spot, spot_source ("close" after the close, else "current_price"),
    snapshot, snapshot_role, snapshot_utc, cboe_timestamp_utc, cboe_lag_min, flags,
    rejected, note.
    """
    if session not in ("pre_market", "intraday", "after_close"):
        raise ValueError(f"unknown session {session!r}")
    cal = cal or TradingCalendar.from_prices()
    report_date = pd.Timestamp(report_date).date()
    reaction_day = cal.reaction_day_from_session(report_date, session)
    result: dict = {"ticker": ticker, "report_date": report_date.isoformat(), "session": session,
                    "reaction_day": reaction_day.isoformat(), "implied_move": None,
                    "flags": [], "rejected": [], "note": ""}
    if release_ts_et is not None:
        if isinstance(release_ts_et, str):          # SEC-style stamp: UTC unless it carries an offset
            release_ts_et = to_et(release_ts_et)
        elif release_ts_et.tzinfo is None:          # a naive datetime is New York wall-clock time
            release_ts_et = release_ts_et.replace(tzinfo=ET)
        else:                                       # aware: compare in New York time
            release_ts_et = release_ts_et.astimezone(ET)
        result["release_ts_et"] = release_ts_et.isoformat()

    snaps = list_snapshots(options_dir)
    if session == "after_close":
        day = report_date
        if not cal.is_session(day):
            return {**result, "note": "after_close report date is not a trading day"}
        close_dt = datetime.combine(day, cal.close_time(day), tzinfo=ET)
        release = release_ts_et or close_dt
        today = [x for x in snaps if x.trading_day == day]
        after = [x for x in today if x.start_utc.astimezone(ET) >= close_dt]
        before = [x for x in today if x.start_utc.astimezone(ET) < close_dt]
        # (snapshot, role, needs_closing_quotes), in order of preference. Only the post-close run
        # has to prove it holds closing quotes; the pre-close run is the flagged fallback.
        candidates = ([(after[-1], "post_close", True)] if after else []) + \
                     ([(before[-1], "pre_close_fallback", False)] if before else [])
    else:
        day = cal.prev_session(report_date)
        release = release_ts_et or datetime.combine(report_date, OPEN, tzinfo=ET)
        # Newest first: the previous session's last snapshot, then earlier ones as fallbacks.
        previous = [x for x in snaps if x.trading_day == day][::-1]
        candidates = [(x, "previous_session_latest" if i == 0 else "previous_session_earlier", False)
                      for i, x in enumerate(previous)]
    if not candidates:
        return {**result, "note": f"no snapshot on {day}"}

    for snap, role, needs_closing_quotes in candidates:
        log = pd.read_csv(snap.log).set_index("ticker")
        row = log.loc[ticker] if ticker in log.index else None
        problems = _snapshot_problems(snap, row, cal, release)
        if row is not None and needs_closing_quotes:
            under = _et_or_none(row["underlying_last_trade_et"])
            if under is not None and under > datetime.combine(day, cal.close_time(day), tzinfo=ET):
                problems.append("underlying_traded_after_close")
        imp: dict = {}
        if not problems:
            chains = pd.read_csv(snap.chains)
            spot, spot_source = snapshot_spot(row, cal)
            imp = implied_move(chains[chains["ticker"] == ticker], reaction_day, spot, ticker)
            imp["spot_source"] = spot_source
            if "implied_move" not in imp:
                problems.append(imp["note"] or "no implied move")
        if problems:
            result["rejected"].append(f"{snap.label} ({role}): {', '.join(problems)}")
            continue
        flags = []
        if role in ("pre_close_fallback", "previous_session_earlier"):
            flags.append("fallback_snapshot")
        if imp["strike_rank"] > 0:
            flags.append("atm_strike_fell_through")
        if abs(imp["forward"] / imp["spot"] - 1) > SPOT_FORWARD_TOL:
            flags.append("forward_far_from_spot")
        if imp["expiry"] > reaction_day:
            flags.append("expiry_after_reaction_day")
        if _et_or_none(row["latest_option_trade_et"]) is None:
            flags.append("no_option_trade_time")
        return {**result, **{k: imp[k] for k in ("implied_move", "expiry", "strike", "call_mid",
                                                  "put_mid", "forward", "spot", "spot_source", "root")},
                "snapshot": snap.label, "snapshot_role": role,
                "snapshot_utc": snap.start_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "cboe_timestamp_utc": row["cboe_timestamp_utc"],
                "cboe_lag_min": row["cboe_lag_min"], "flags": flags}
    return {**result, "note": "no usable snapshot: " + "; ".join(result["rejected"])}


# -------------------------------------------------------------------- calendar
def historical_session(ticker: str, events: pd.DataFrame) -> str | None:
    """Most common session of the company's last 8 events (for calendar rows without a time)."""
    s = events[events["ticker"] == ticker].sort_values("release_ts_et")["session"].tail(8)
    return s.mode().iloc[0] if len(s) else None


def live_calendar(cal: TradingCalendar, events: pd.DataFrame, av_events: pd.DataFrame) -> pd.DataFrame:
    """Universe reports in the live window, from the newest Alpha Vantage calendar file.

    One row per (ticker, report_date), also when the window holds no report at all (empty
    frame with the usual columns).
    """
    files = sorted(AV_DIR.glob("calendar_*.csv"))
    if not files:
        raise FileNotFoundError(f"no Alpha Vantage calendar in {AV_DIR}: run collectors.av_earnings --calendar")
    path = files[-1]          # calendar_YYYY-MM-DD.csv: the last name in sorted order is the newest
    uni = pd.read_csv(CONFIG / "universe.csv")
    c = pd.read_csv(path)
    c = c[c["symbol"].isin(uni["ticker"])].copy()
    c["report_date"] = pd.to_datetime(c["reportDate"]).dt.date
    c = c[(c["report_date"] >= LIVE_START) & (c["report_date"] <= LIVE_END)]
    rows = []
    for _, r in c.iterrows():
        session = AV_TIME.get(str(r.get("timeOfTheDay")))
        source = "av_calendar"
        if session is None:
            session = historical_session(r["symbol"], pd.concat([events, av_events]))
            source = "history"
        if session is None:
            continue
        if r["report_date"] == LIVE_START and session != "after_close":
            continue   # Nov 4 pre-market reporters (DDOG, KHC) happened before the first snapshot
        rows.append({"ticker": r["symbol"], "report_date": r["report_date"],
                     "expected_session": session, "session_source": source,
                     "expected_reaction_day": cal.reaction_day_from_session(r["report_date"], session),
                     "fiscal_period_end": r["fiscalDateEnding"], "calendar_file": path.name})
    out = pd.DataFrame(rows, columns=["ticker", "report_date", "expected_session", "session_source",
                                      "expected_reaction_day", "fiscal_period_end", "calendar_file"])
    return (out.drop_duplicates(["ticker", "report_date"])
            .sort_values(["report_date", "ticker"]).reset_index(drop=True))


# -------------------------------------------------------------------- baseline
def b0_prediction(ticker: str, before: date, history: pd.DataFrame) -> dict:
    """B0 = mean |move| of the last 8 labelled events before `before`, else of the last 4.

    The same rule as `src.models.b0_predict` (hist_mean8, falling back to hist_mean4; PLAN_DETAILS 5),
    so the live baseline is the one scored in validation. NaN with fewer than 4 events.
    `n_history_events` counts every event found up to 8, not only the 4 averaged in the fallback:
    the frozen models' rows use the same column, and it should mean the same thing on both.

    Until 2026-11-19 this averaged all 4-7 events when fewer than 8 existed. Only CRWV's
    2026-11-10 report (6 events) was registered under that rule; the row stays as committed.
    """
    from .features import LONG_WINDOW, SHORT_WINDOW
    h = history[(history["ticker"] == ticker) & (history["label_status"] == "ok")]
    # Strictly before the report date, so no event reacting on the report day itself is history.
    h = h[pd.to_datetime(h["reaction_day"]).dt.date < before].sort_values("reaction_day")
    last = h["abs_move"].tail(LONG_WINDOW)
    if len(last) < SHORT_WINDOW:
        return {"predicted_abs_move": np.nan, "n_history_events": len(last)}
    window = last if len(last) == LONG_WINDOW else last.tail(SHORT_WINDOW)
    return {"predicted_abs_move": float(window.mean()), "n_history_events": len(last),
            "history_source": h["event_source"].iloc[-1] if "event_source" in h else "sec"}


def sigma20_asof(ticker: str, asof: date) -> tuple[float, date | None]:
    """(sample SD with ddof=1 of the 20 daily returns ending at the last close on or before `asof`,
    that close's date).

    The date is returned because the price file can lag `asof` (a missed daily update): the
    prediction row then records the close that was really used, not the one it hoped for.
    (NaN, None) if the ticker has no prices; NaN with a date if fewer than 20 returns exist.
    """
    p = load_prices(ticker)
    if p is None or p.loc[:pd.Timestamp(asof)].empty:
        return np.nan, None
    r = p.loc[:pd.Timestamp(asof), "ret"]
    used = r.index[-1].date()
    r = r.iloc[-20:]
    return (float(r.std(ddof=1)) if len(r) == 20 and r.notna().all() else np.nan), used


def history_table(cal: TradingCalendar) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Labelled SEC events plus Alpha Vantage events for companies without 8-Ks."""
    events = pd.read_csv(PROCESSED / "events.csv")
    labels = pd.read_csv(PROCESSED / "labels.csv")
    sec = events.merge(labels, on="event_id")
    sec["event_source"] = "sec"
    no_8k = sorted(set(pd.read_csv(CONFIG / "universe.csv")["ticker"]) - set(events["ticker"]))
    av_ev = build_av_events(no_8k, cal)
    av = av_ev.merge(build_labels(av_ev, cal), on="event_id") if len(av_ev) else av_ev
    return pd.concat([sec, av], ignore_index=True), av_ev


# ------------------------------------------------------------ frozen models (v0, final)
# Pre-registered models, predicted in this order by `python -m src.live predict`. A frozen
# model (anything but B0) is predicted once its models/{version}.joblib exists.
LIVE_MODELS = (("B0", "b0-2026-11-04"), ("v0", "v0-2026-11-04"))
# Features that need a point-in-time fundamentals row (src.fundamentals) for a release that
# has not been filed yet. `live_features` leaves them NaN, so a frozen model that uses one is
# refused instead of silently predicting from imputed values.
LIVE_UNSUPPORTED = frozenset({"log_mcap", "revenue_yoy_growth", "rnd_to_revenue", "gross_margin",
                              "loss_maker"})
_HISTORY_INPUTS = ["cik", "event_id", "accession", "release_ts_et", "release_date_et", "reaction_day",
                   "pre_close_day", "label_status", "abs_move", "abs_abnormal_move", "surprise_pct"]


def prediction_asof(now_utc: datetime, cal: TradingCalendar) -> date:
    """Latest close a run at `now_utc` may use: today's from 17:00 New York time, else the previous session's.

    Tiingo publishes the day's bar in the early evening, so before 17:00 ET only the previous
    session's close can be in the price files.
    """
    local = now_utc.astimezone(ET)
    return local.date() if local.hour >= 17 and cal.is_session(local.date()) else cal.prev_session(local.date())


def live_features(upcoming: pd.DataFrame, history: pd.DataFrame, cal: TradingCalendar,
                  asof: date) -> pd.DataFrame:
    """Model-table features of upcoming live events, computed with src.features' own functions.

    One row per row of `upcoming` (ticker, report_date, expected_session, expected_reaction_day,
    fiscal_period_end), same index, holding every model-table feature plus `asof_close_date`,
    `n_prior_events`, `short_history` and `has_price_row`. The backtest's pre_close_day is the
    close just before the release; live, that close may not exist yet (an after-close report on
    day D is predicted before D's close), so every window ends at `asof_close_date`, the last
    close in the ticker's price file on or before `asof`. The prediction row records that date;
    the live features are therefore at most a session or two older than the backtest's, never
    newer. Otherwise the rules are the model table's (EDGE_CASES D.20-D.23):
      * history (hist_*, n_prior_events, hist_mean_abn8, days_since_prev_event, surprise and the
        previous press release) uses only events of the same CIK whose reaction day is on or before
        asof_close_date, via `src.features.prior_event_features`; SEC events when the CIK has any
        (Alpha Vantage events only for companies without 8-Ks, never on top of SEC ones);
      * sigma20 / sigma60 are `src.labels.trailing_sd` over the sessions ending asof_close_date;
        beta250 keeps the labels' window, 250 sessions ending two sessions before the reaction day
        (capped at asof_close_date);
      * runup20, mom60, vol_ratio_5_60 and the market features come from
        `src.features.price_features` / `market_features` with asof_close_date as pre_close_day;
      * session one-hots, weekday (of the expected reaction day), month, fiscal_q, tech and sic2
        are known in advance.
    LIVE_UNSUPPORTED features stay NaN. A ticker without prices gets has_price_row 0 and NaN
    price features.
    """
    from .features import (FEATURE_COLUMNS, NDX_PATH, PRESS_PATH, VIX_PATH, _ns, fiscal_quarter,
                           load_close_series, load_fye_months, market_features, price_features,
                           prior_event_features)
    from .labels import BETA_WINDOW, ols_beta, trailing_sd

    cols = FEATURE_COLUMNS + ["asof_close_date", "short_history", "has_price_row"]
    # object dtype so the one text column (asof_close_date) can sit next to the numbers; the numeric
    # columns are converted back at the end.
    out = pd.DataFrame(np.nan, index=upcoming.index, columns=cols, dtype=object)
    if upcoming.empty:
        return out
    uni = pd.read_csv(CONFIG / "universe.csv").set_index("ticker")
    tickers = sorted(set(upcoming["ticker"]))
    prices = {t: p for t in sorted(set(tickers) | {MARKET_TICKER}) if (p := load_prices(t)) is not None}
    prices = {t: p.set_axis(_ns(pd.DatetimeIndex(p.index))) for t, p in prices.items()}
    asof_ts = pd.Timestamp(asof)
    last_close = {}
    for t in tickers:
        idx = prices[t].index[prices[t].index <= asof_ts] if t in prices else []
        last_close[t] = idx[-1] if len(idx) else pd.NaT
    pc = pd.to_datetime(upcoming["ticker"].map(last_close))
    has_price = pc.notna()

    # History features: the upcoming events as pending rows next to the labelled history.
    report = pd.to_datetime(upcoming["report_date"])
    rd = pd.to_datetime(upcoming["expected_reaction_day"])
    cik = upcoming["ticker"].map(uni["cik"])          # a ticker outside the universe has no history:
    cik = cik.where(cik.notna(), -1 - np.arange(len(cik)))     # a CIK no real company has
    # One pending row per upcoming event, appended after the history: it is run through the same
    # prior_event_features as the backtest (so it gets the same history features), but with no move
    # and no filing yet it adds no move history for anyone.
    pseudo = pd.DataFrame({
        "cik": cik.to_numpy(),
        "event_id": [f"{t}_{d:%Y%m%d}_live" for t, d in zip(upcoming["ticker"], report)],
        "accession": None,
        "release_ts_et": [release_deadline(d.date(), s, cal).isoformat()
                          for d, s in zip(report, upcoming["expected_session"])],
        "release_date_et": report.dt.strftime("%Y-%m-%d").to_numpy(),
        "reaction_day": rd.dt.strftime("%Y-%m-%d").to_numpy(),
        "pre_close_day": pc.fillna(asof_ts).dt.strftime("%Y-%m-%d").to_numpy(),
        "label_status": "pending", "abs_move": np.nan, "abs_abnormal_move": np.nan,
        "surprise_pct": np.nan,
    })
    hist = history.reindex(columns=_HISTORY_INPUTS + ["event_source"])
    hist = hist[hist["cik"].notna() & hist["reaction_day"].notna() & hist["pre_close_day"].notna()]
    # One history per company, as in the model table (SEC events, matched by CIK). Alpha Vantage
    # events only stand in for companies without 8-Ks; GOOG gets them because its CIK's 8-Ks are
    # filed under GOOGL, so without this rule Alphabet's quarters would count twice.
    sec_ciks = set(hist.loc[hist["event_source"].fillna("sec") == "sec", "cik"])
    hist = hist[~((hist["event_source"] == "av") & hist["cik"].isin(sec_ciks))]
    hist = hist[_HISTORY_INPUTS]
    both = pd.concat([hist, pseudo], ignore_index=True)
    both["cik"] = both["cik"].astype("int64")
    # The pseudo rows come last in `both`, so skipping len(hist) rows keeps exactly the upcoming events.
    prior = prior_event_features(both).iloc[len(hist):].set_axis(upcoming.index)
    for c in prior.columns:
        if c in out.columns:
            out[c] = prior[c]

    # Volatility (labels' definitions) at the last available close.
    mkt = prices.get(MARKET_TICKER)
    for i, u in upcoming.iterrows():
        p, d = prices.get(u["ticker"]), pc.loc[i]
        if p is None or pd.isna(d):
            continue
        out.at[i, "sigma20"] = trailing_sd(p, d, 20, cal)
        out.at[i, "sigma60"] = trailing_sd(p, d, 60, cal)
        if mkt is not None:
            beta_end = min(pd.Timestamp(cal.offset(pd.Timestamp(u["expected_reaction_day"]).date(), -2)), d)
            out.at[i, "beta250"] = ols_beta(p.loc[:beta_end, "ret"].iloc[-BETA_WINDOW:], mkt["ret"])[0]

    # Price and market features with the last available close as pre_close_day.
    if has_price.any():
        grid = pd.DatetimeIndex(cal.sessions).astype("datetime64[ns]")
        grid = grid[grid <= pc.max()]
        # No share count (a live release has no filing yet), so price_features leaves log_mcap NaN;
        # that is why log_mcap is in LIVE_UNSUPPORTED.
        t = pd.DataFrame({"ticker": upcoming["ticker"], "pc": _ns(pc), "shares_outstanding": np.nan,
                          "shares_end": pd.NaT, "shares_filed": pd.NaT})[has_price]
        pf = price_features(t, prices, grid)
        mf = market_features(t["pc"], prices, load_close_series(VIX_PATH), load_close_series(NDX_PATH), grid)
        for c in ("runup20", "mom60", "vol_ratio_5_60", "has_price_row"):
            out.loc[t.index, c] = pf[c]
        for c in ("vix_close", "qqq_ret20", "ndx_vol20"):
            out.loc[t.index, c] = mf[c]
    out["has_price_row"] = pd.to_numeric(out["has_price_row"], errors="coerce").fillna(0).astype(int)

    # Known in advance: timing, calendar and group.
    s = upcoming["expected_session"]
    out["sess_pre_market"] = (s == "pre_market").astype(int)
    out["sess_intraday"] = (s == "intraday").astype(int)
    out["sess_after_close"] = (s == "after_close").astype(int)
    out["weekday"] = rd.dt.weekday
    out["month"] = report.dt.month
    fye = load_fye_months(tickers)
    out["fiscal_q"] = [fiscal_quarter(fye.get(t), pe, d.date())
                       for t, pe, d in zip(upcoming["ticker"], upcoming.get("fiscal_period_end", [None] * len(upcoming)), report)]
    out["tech"] = upcoming["ticker"].map(uni["in_ndxt_2026_05_01"])
    out["sic2"] = upcoming["ticker"].map(uni["sic"]) // 100

    # Previous press release (never the event's own, which does not exist yet).
    if PRESS_PATH.exists():
        press = pd.read_csv(PRESS_PATH)
        good = press[press["status"].astype(str).str.lower().str.startswith("ok")]
        good = good.drop_duplicates("accession").set_index("accession")
        out["prev_ai_rate_per_1k"] = prior["prev_accession"].map(good["ai_rate_per_1k"]).astype(float)
        words = prior["prev_accession"].map(good["n_words"]).astype(float)
        out["prev_n_words"] = words.where(words > 0)

    for c in LIVE_UNSUPPORTED:
        out[c] = np.nan
    out["asof_close_date"] = pc.dt.strftime("%Y-%m-%d").where(has_price, None)
    # Back from object to numbers (everything except the date text); anything unparsable becomes NaN.
    numeric = [c for c in cols if c != "asof_close_date"]
    out[numeric] = out[numeric].apply(pd.to_numeric, errors="coerce")
    return out


def load_frozen(version: str):
    """(ModelSpec, fitted Pipeline, metadata) of a frozen live model; refuses unsupported features."""
    from .models import ModelSpec, load
    pipe, meta = load(version)
    unsupported = sorted(set(meta["features"]) & LIVE_UNSUPPORTED)
    if unsupported:
        raise ValueError(f"{version} uses features the live builder cannot compute yet: {unsupported}")
    return ModelSpec.from_dict(meta["spec"]), pipe, meta


PRE_MARKET_CUTOFF = time(6, 0)   # earliest pre-market releases in the sample are ~06:00 ET


def release_deadline(report_date: date, session: str, cal: TradingCalendar) -> datetime:
    """Latest moment a prediction still counts as pre-registered (New York time).

    after_close -> the day's close (16:00, or 13:00 on early-close days);
    pre_market  -> 06:00 ET on the report date (releases come out from about 6 am);
    intraday    -> the 09:30 open.
    A prediction made at or after this time could have seen the news, so it is not made.
    """
    if session == "after_close":
        cut = cal.close_time(report_date) if cal.is_session(report_date) else time(16, 0)
    elif session == "pre_market":
        cut = PRE_MARKET_CUTOFF
    else:
        cut = time(9, 30)
    return datetime.combine(report_date, cut, tzinfo=ET)


# An Item 2.02 8-K this close before the calendar's report date means the report is already out
# (the calendar is refreshed weekly and guessed from history for some sessions). Same spacing as
# the events' gap rule: two earnings releases are never closer than 45 days.
RELEASED_WINDOW_DAYS = 45
# A prediction from a price file this many sessions behind the as-of close says so in its notes.
STALE_PRICE_SESSIONS = 3


def sec_releases(now_utc: datetime) -> pd.DataFrame:
    """Item 2.02 filings accepted by `now_utc`: columns cik, acceptance (UTC). Empty if no file yet."""
    if not SEC_FILINGS.exists():
        return pd.DataFrame({"cik": pd.Series(dtype=int), "acceptance": pd.Series(dtype="datetime64[ns, UTC]")})
    f = pd.read_csv(SEC_FILINGS, usecols=["cik", "acceptance_utc"]).dropna()
    f = pd.DataFrame({"cik": f["cik"].astype(int), "acceptance": pd.to_datetime(f["acceptance_utc"], utc=True)})
    return f[f["acceptance"] <= pd.Timestamp(now_utc)]


def already_released(cik: int | None, report_date: date, releases: pd.DataFrame) -> str | None:
    """ET acceptance time of an Item 2.02 8-K filed for `cik` within RELEASED_WINDOW_DAYS before
    `report_date` (or on/after it), i.e. this quarter's report came out before the calendar said;
    None if there is none. Such an event is never predicted: the prediction could see the news.
    """
    if cik is None or pd.isna(cik) or releases.empty:
        return None
    lo = pd.Timestamp(report_date - timedelta(days=RELEASED_WINDOW_DAYS), tz=ET)
    hit = releases[(releases["cik"] == int(cik)) & (releases["acceptance"] >= lo)]
    return None if hit.empty else hit["acceptance"].max().tz_convert(ET).strftime("%Y-%m-%d %H:%M ET")


def predict(model: str = "B0", version: str = "b0-2026-11-04", dry_run: bool = False,
            horizon_days: int = 1, now_utc: datetime | None = None, skip_done: bool = True) -> pd.DataFrame:
    """Append predictions of one model for live events reporting within `horizon_days` sessions.

    model "B0" is the baseline (mean |move| of the last 8 events); any other model is the frozen
    pipeline models/{version}.joblib (`load_frozen`), fed by `live_features`. One prediction per
    (ticker, report date, model, version), made by the first run that sees the event and never
    rewritten. Events whose release may already have happened (see `release_deadline`, and
    `already_released` for a report that came out before the calendar's date) are skipped and
    listed on stderr, so a late run can never write a "prediction" after the news.
    A frozen model predicts nothing for short-history events (fewer than 4 earlier events: the
    model never trained on such rows) or tickers without prices; the row says why.
    `skip_done=False` also rebuilds events that already have a prediction (for dry runs only).
    """
    now_utc = now_utc or datetime.now(timezone.utc)
    cal = TradingCalendar.from_prices()
    frozen = load_frozen(version) if model != "B0" else None
    history, av_events = history_table(cal)
    events = pd.read_csv(PROCESSED / "events.csv")
    upcoming = live_calendar(cal, events, av_events)
    today = now_utc.astimezone(ET).date()
    # `horizon_days` sessions after today (after the next session when today is a weekend or holiday).
    window_end = cal.offset(cal.session_on_or_after(today), horizon_days)
    upcoming = upcoming[(upcoming["report_date"] >= today) & (upcoming["report_date"] <= window_end)]
    done = set()
    if skip_done and PREDICTIONS.exists():
        old = pd.read_csv(PREDICTIONS)
        done = set(zip(old["ticker"], old["report_date"], old["model"], old["model_version"]))
    snap = latest_snapshot(now_utc)
    chains = pd.read_csv(snap[0]) if snap else None
    snaplog = pd.read_csv(snap[1]).set_index("ticker") if snap else None
    asof = prediction_asof(now_utc, cal)

    releases = sec_releases(now_utc)
    cik_of = pd.read_csv(CONFIG / "universe.csv").set_index("ticker")["cik"]
    todo, too_late = [], []
    for i, u in upcoming.iterrows():
        if (u["ticker"], u["report_date"].isoformat(), model, version) in done:
            continue
        if now_utc >= release_deadline(u["report_date"], u["expected_session"], cal):
            too_late.append(f"{u['ticker']} {u['report_date']} {u['expected_session']}")
            continue
        out_at = already_released(cik_of.get(u["ticker"]), u["report_date"], releases)
        if out_at:
            too_late.append(f"{u['ticker']} {u['report_date']} (already released: SEC 8-K {out_at})")
            continue
        todo.append(i)
    todo = upcoming.loc[todo]

    preds = {}
    if frozen is not None and len(todo):
        spec, pipe, meta = frozen
        feats = live_features(todo, history, cal, asof)
        usable = (feats["short_history"] == 0) & (feats["has_price_row"] == 1)
        values = np.full(len(feats), np.nan)
        if usable.any():
            values[usable.to_numpy()] = predict_with(spec, pipe, feats[usable])
        for (i, f), v, ok in zip(feats.iterrows(), values, usable):
            note = ("" if ok else "short history (fewer than 4 earlier events)" if f["short_history"] == 1
                    else "no price file")
            # n_history_events is capped at 8, the size of B0's window, so the column means the same
            # thing for B0 and the frozen models.
            preds[i] = {"pred": v, "sigma20": f["sigma20"], "asof": f["asof_close_date"],
                        "n": int(min(f["n_prior_events"], 8)) if np.isfinite(f["n_prior_events"]) else 0,
                        "note": note}

    rows = []
    for i, u in todo.iterrows():
        b0 = b0_prediction(u["ticker"], u["report_date"], history)
        s20, used = sigma20_asof(u["ticker"], asof)   # `used`: the close really in the price file
        pred, n_hist, used_date, note = b0.get("predicted_abs_move", np.nan), b0.get("n_history_events", 0), used, ""
        if frozen is not None:
            f = preds[i]
            pred, n_hist, note = f["pred"], f["n"], f["note"]
            s20 = f["sigma20"] if np.isfinite(f["sigma20"]) else s20
            used_date = date.fromisoformat(f["asof"]) if isinstance(f["asof"], str) else used
        imp: dict = {}
        if chains is not None and u["ticker"] in snaplog.index:
            ch = chains[chains["ticker"] == u["ticker"]]
            spot, _ = snapshot_spot(snaplog.loc[u["ticker"]], cal)    # the close, after the close
            if len(ch):
                imp = implied_move(ch, u["expected_reaction_day"], spot)
            imp["spot"] = spot
            imp["lag"] = snaplog.loc[u["ticker"], "cboe_lag_min"]
        stale = ""
        if used_date is not None and cal.is_session(asof) and used_date < asof:
            lag = cal.distance(used_date, asof)
            if lag > STALE_PRICE_SESSIONS:
                stale = f"price file ends {used_date} ({lag} sessions before {asof})"
        notes = "; ".join(x for x in (note, stale, imp.get("note", "")) if x)
        rows.append({
            "prediction_id": f"{u['ticker']}_{u['report_date']:%Y%m%d}_{model}_{version}",
            "created_at_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"), "model": model,
            "model_version": version, "ticker": u["ticker"],
            "report_date": u["report_date"].isoformat(), "expected_session": u["expected_session"],
            "session_source": u["session_source"],
            "expected_reaction_day": u["expected_reaction_day"].isoformat(),
            "asof_close_date": (used_date or asof).isoformat(),
            "predicted_abs_move": round(pred, 6) if np.isfinite(pred) else "",
            # The label's rule (big_move = |move| > 2 * sigma20, PLAN_DETAILS 2) applied to the predicted size.
            "predicted_big_move": int(pred > 2 * s20) if np.isfinite(pred) and np.isfinite(s20) else "",
            "sigma20_asof": round(s20, 6) if np.isfinite(s20) else "",
            "n_history_events": n_hist,
            "history_source": b0.get("history_source", ""),
            "implied_move_at_prediction": round(imp["implied_move"], 6) if "implied_move" in imp else "",
            "implied_snapshot": f"{snap[0].parent.name}/{snap[0].name}" if snap else "",
            "implied_expiry": str(imp.get("expiry", "")), "implied_strike": imp.get("strike", ""),
            "implied_forward": round(imp["forward"], 4) if "forward" in imp else "",
            "snapshot_spot": imp.get("spot", ""), "cboe_lag_min": imp.get("lag", ""),
            "notes": notes,
        })
    out = pd.DataFrame(rows, columns=PRED_FIELDS)
    if too_late:
        print(f"{model}: not predicted (release may have happened): " + "; ".join(too_late), file=sys.stderr)
    if not dry_run and len(out):
        # Append only: earlier rows are never touched, and the git history of this file is the
        # proof that each prediction predates its release (module docstring).
        out.to_csv(PREDICTIONS, mode="a", header=not PREDICTIONS.exists(), index=False)
    return out


def predict_with(spec, pipe, rows: pd.DataFrame) -> np.ndarray:
    """A frozen pipeline's predictions on live feature rows (src.models.predict_spec)."""
    from .models import predict_spec
    return predict_spec(spec, pipe, rows)


def predict_all(dry_run: bool = False, horizon_days: int = 1,
                now_utc: datetime | None = None) -> pd.DataFrame:
    """`predict` for every model in LIVE_MODELS; a frozen model that is not frozen yet is skipped.

    Each model runs on its own, so one model's failure (a broken artifact, say) never blocks the
    others' pre-registration; after all of them have run, the failures are raised together so
    the run is visibly red.
    """
    from .models import MODELS_DIR
    outs, failed = [], []
    for model, version in LIVE_MODELS:
        if model != "B0" and not (MODELS_DIR / f"{version}.joblib").exists():
            print(f"{model}: {version} is not frozen yet, skipped", file=sys.stderr)
            continue
        try:
            outs.append(predict(model, version, dry_run, horizon_days, now_utc))
        except Exception as err:           # noqa: BLE001 - carry on with the next model, raise below
            print(f"{model} {version}: prediction failed: {err!r}", file=sys.stderr)
            failed.append(f"{model} {version}: {err!r}")
    if failed:
        raise RuntimeError("live predictions failed for " + "; ".join(failed))
    outs = [o for o in outs if len(o)]
    return pd.concat(outs, ignore_index=True) if outs else pd.DataFrame(columns=PRED_FIELDS)


# ------------------------------------------------------------------------ offline scorer
TABLES = ROOT / "reports" / "tables"
FILING_WINDOW_DAYS = 4            # |filing date (ET) - expected report date| must not exceed this
DESCRIPTIVE_BELOW = 10            # a group with fewer events than this is descriptive only
PRESS_FEATURES = PROCESSED / "press_text_features.csv"
# Events whose prediction cannot be scored fairly (docs/STATUS.md, 2026-12-05).
EXCLUDED = {"ZS": "prediction committed after its Nov 23 07:33 ET release",
            "CPRT": "phantom Nov 19 calendar date; the real 8-K was filed Dec 1"}
# Reporters of the live window with no locked prediction (reasons from docs/STATUS.md); they enter the
# events table as "missed".
MISSED = {"CRWD": "8-K filed Nov 23, a week before the Dec 1 calendar date, so no prediction was locked "
                  "before release",
          "MRVL": "never predicted: blocked by the 45-day already-released guard (RELEASED_WINDOW_DAYS)"}
MISSED_REPORT_DATE = date(2026, 12, 1)
EVENT_COLUMNS = ["ticker", "report_date", "session", "locked_at_utc", "reaction_day", "basis", "B0", "v0",
                 "implied", "realized", "tech", "ai_heavy", "ai_rate_per_1k", "valid", "status", "reason",
                 "implied_snapshot", "implied_flags", "implied_note", "implied_move_at_prediction",
                 "filing_accepted_utc"]


def load_item202(path: Path | None = None) -> pd.DataFrame:
    """Item 2.02 8-Ks as one row per (ticker, filing): columns ticker, accepted (UTC timestamp), sorted by time."""
    f = pd.read_csv(path or SEC_FILINGS, usecols=["tickers", "form", "acceptance_utc", "items"], dtype=str)
    f = f[f["form"].eq("8-K") & f["items"].fillna("").str.split(",").apply(lambda xs: "2.02" in [x.strip() for x in xs])]
    f = f.assign(ticker=f["tickers"].str.split(r"[\s,;]+")).explode("ticker")
    f["accepted"] = pd.to_datetime(f["acceptance_utc"], utc=True, format="ISO8601")
    return f[["ticker", "accepted"]].sort_values("accepted").reset_index(drop=True)


def dedupe_predictions(pred: pd.DataFrame) -> pd.DataFrame:
    """One row per prediction_id, keeping the earliest `created_at_utc`."""
    return (pred.sort_values("created_at_utc", kind="stable")
            .drop_duplicates("prediction_id", keep="first").reset_index(drop=True))


def locked_events(pred: pd.DataFrame) -> pd.DataFrame:
    """One row per (ticker, report_date) of a deduped prediction table.

    Columns: ticker, report_date (date), session (expected), expected_reaction_day, locked_at (UTC
    timestamp, the earliest created_at_utc of the event), one column per model with its
    predicted_abs_move, and implied_move_at_prediction (earliest row).
    """
    pred = pred.assign(created=pd.to_datetime(pred["created_at_utc"], utc=True),
                       report_date=pd.to_datetime(pred["report_date"]).dt.date)
    rows = []
    for (ticker, report_date), g in pred.groupby(["ticker", "report_date"], sort=True):
        g = g.sort_values("created", kind="stable")
        row = {"ticker": ticker, "report_date": report_date, "session": g["expected_session"].iloc[0],
               "expected_reaction_day": pd.Timestamp(g["expected_reaction_day"].iloc[0]).date(),
               "locked_at": g["created"].iloc[0],
               "implied_move_at_prediction": g["implied_move_at_prediction"].iloc[0]}
        row.update(g.drop_duplicates("model").set_index("model")["predicted_abs_move"].to_dict())
        rows.append(row)
    return pd.DataFrame(rows)


def reaction_filing(filings: pd.DataFrame, ticker: str, report_date: date, locked_at: pd.Timestamp):
    """(accepted UTC, acceptance in New York) of the ticker's first Item 2.02 8-K accepted strictly after
    `locked_at` and within FILING_WINDOW_DAYS of `report_date` (New York date), or None."""
    for accepted in filings.loc[filings["ticker"] == ticker, "accepted"]:
        et = to_et(accepted)
        if accepted > locked_at and abs((et.date() - report_date).days) <= FILING_WINDOW_DAYS:
            return accepted, et
    return None


def realized_move(closes: pd.Series | None, cal: TradingCalendar, reaction_day: date) -> float:
    """|adj close(reaction day) / adj close(pre-close day) - 1|; NaN when a bar is missing."""
    if closes is None:
        return np.nan
    a, b = closes.get(pd.Timestamp(reaction_day)), closes.get(pd.Timestamp(cal.pre_close_day(reaction_day)))
    return abs(float(a) / float(b) - 1) if a is not None and b else np.nan


def load_closes(ticker: str, prices_dir: Path | None = None) -> pd.Series | None:
    """The ticker's adjusted closes indexed by date, or None without a price file."""
    path = (prices_dir or PRICES_DIR) / f"{ticker}.csv.gz"
    if not path.exists():
        return None
    p = pd.read_csv(path, usecols=["date", "adjClose"], parse_dates=["date"])
    return p.drop_duplicates("date", keep="last").set_index("date")["adjClose"]


def latest_ai_rates(events: pd.DataFrame, universe: pd.DataFrame, press: pd.DataFrame) -> pd.Series:
    """ai_rate_per_1k of each event's company's latest press release before its report date.

    Indexed like `events`. A release counts when its acceptance date (New York) is before the report
    date and its fetch status is ok; NaN when the company has none.
    """
    cik = universe.set_index("ticker")["cik"]
    press = press[press["status"].isna() | press["status"].astype(str).str.lower().str.startswith("ok")].copy()
    press["day"] = pd.to_datetime(press["acceptance_utc"], utc=True, format="ISO8601").map(lambda t: to_et(t).date())
    press = press.sort_values("day")
    out = []
    for ticker, report_date in zip(events["ticker"], events["report_date"]):
        mine = press[(press["cik"] == cik.get(ticker)) & (press["day"] < report_date)]
        out.append(float(mine["ai_rate_per_1k"].iloc[-1]) if len(mine) else np.nan)
    return pd.Series(out, index=events.index)


def build_events(pred: pd.DataFrame, filings: pd.DataFrame, cal: TradingCalendar, closes, implied_fn,
                 universe: pd.DataFrame, press: pd.DataFrame) -> pd.DataFrame:
    """The events table (EVENT_COLUMNS), one row per locked event plus one per MISSED reporter.

    `pred` is a raw predictions table. `closes(ticker)` returns adjusted closes and
    `implied_fn(ticker, report_date, session, release_ts_et)` the dict of `evaluation_implied_move`.
    The reaction day comes from the first qualifying Item 2.02 8-K (`reaction_filing`, basis "filing"),
    otherwise from the expected report day (basis "calendar").

    ai_heavy: the company's latest ai_rate_per_1k from a release before the report date is above the
    median of that rate across all live events that have one. tech: `in_ndxt_2026_05_01` in the universe.
    valid is False for EXCLUDED and MISSED events; status is "excluded", "missed", "scored" (realized and
    implied known), "no implied" or "pending".
    """
    ev = locked_events(dedupe_predictions(pred))
    rows = []
    for e in ev.itertuples(index=False):
        hit = reaction_filing(filings, e.ticker, e.report_date, e.locked_at)
        if hit:
            accepted, et = hit
            session, report_date, release = cal.session_of(et)[0], et.date(), et
            reaction_day, basis = cal.reaction_day(et), "filing"
        else:
            accepted, session, report_date, release = None, e.session, e.report_date, None
            reaction_day, basis = e.expected_reaction_day, "calendar"
        imp = implied_fn(e.ticker, report_date, session, release)
        rows.append({
            "ticker": e.ticker, "report_date": e.report_date, "session": session,
            "locked_at_utc": e.locked_at.strftime("%Y-%m-%dT%H:%M:%SZ"), "reaction_day": reaction_day,
            "basis": basis, "B0": getattr(e, "B0", np.nan), "v0": getattr(e, "v0", np.nan),
            "implied": imp.get("implied_move") if imp.get("implied_move") is not None else np.nan,
            "realized": realized_move(closes(e.ticker), cal, reaction_day),
            "implied_snapshot": imp.get("snapshot", ""), "implied_flags": ",".join(imp.get("flags", [])),
            "implied_note": imp.get("note", ""), "implied_move_at_prediction": e.implied_move_at_prediction,
            "filing_accepted_utc": accepted.strftime("%Y-%m-%dT%H:%M:%SZ") if accepted is not None else ""})
    out = pd.DataFrame(rows)
    out["tech"] = out["ticker"].map(universe.set_index("ticker")["in_ndxt_2026_05_01"]).astype(int)
    out["ai_rate_per_1k"] = latest_ai_rates(out, universe, press)
    out["ai_heavy"] = (out["ai_rate_per_1k"] > out["ai_rate_per_1k"].median()).astype("boolean").mask(
        out["ai_rate_per_1k"].isna())
    out["reason"] = out["ticker"].map(EXCLUDED).fillna("")
    out["valid"] = ~out["ticker"].isin(EXCLUDED)
    out["status"] = np.select([~out["valid"], out["realized"].isna(), out["implied"].isna()],
                              ["excluded", "pending", "no implied"], "scored")
    out["status"] = np.where(out["valid"] & out[["B0", "v0"]].isna().any(axis=1) & (out["status"] == "scored"),
                             "no v0", out["status"])
    missed = pd.DataFrame([{"ticker": t, "report_date": MISSED_REPORT_DATE, "valid": False, "status": "missed",
                            "reason": r} for t, r in MISSED.items()])
    return pd.concat([out, missed], ignore_index=True)[EVENT_COLUMNS]


def common_events(events: pd.DataFrame) -> pd.DataFrame:
    """Valid events with realized, B0, v0 and implied all present."""
    return events[events["valid"].astype(bool)].dropna(subset=["realized", "B0", "v0", "implied"])


def _group_rows(g: pd.DataFrame, group: str) -> list[dict]:
    """MAE per model, share implied > realized and long-straddle P&L summary for one group of common events."""
    n, descriptive = len(g), len(g) < DESCRIPTIVE_BELOW
    base = {"group": group, "n": n, "descriptive": descriptive}
    pnl = g["realized"] - g["implied"]
    rows = [{"metric": "mae", "model": m, "value": float((g[m] - g["realized"]).abs().mean()), **base}
            for m in ("B0", "v0", "implied")]
    rows.append({"metric": "share_implied_gt_realized", "model": "implied",
                 "value": float((g["implied"] > g["realized"]).mean()), **base})
    rows.append({"metric": "straddle_pnl_mean", "model": "implied", "value": float(pnl.mean()), **base})
    if n > 1:
        rows.append({"metric": "straddle_pnl_sd", "model": "implied", "value": float(pnl.std(ddof=1)), **base})
    return rows


def score_table(events: pd.DataFrame) -> pd.DataFrame:
    """Long table (metric, group, model, n, value, t, p, descriptive) on the common valid events.

    group "all": MAE of B0, v0 and implied, share implied > realized, paired t-tests
    (`scipy.stats.ttest_rel`) of |error| for v0 vs B0, v0 vs implied and B0 vs implied (value = mean
    first minus second, so negative favours the first), the long-straddle P&L (realized - implied)
    mean and SD (ddof=1), its one-sample t-test against zero, and the 95% interval of the mean
    |error| difference of implied against B0, and the mean of each report's straddle P&L divided by its own
    implied move (the units of Gao et al.) with its 95% interval and one-sample t-test. Groups "ai_heavy" and "rest" (H3) repeat the MAE, share and mean P&L; a
    group with fewer than DESCRIPTIVE_BELOW events is marked descriptive.
    """
    c = common_events(events)
    rows = _group_rows(c, "all")
    err = {m: (c[m] - c["realized"]).abs() for m in ("B0", "v0", "implied")}
    for a, b in (("v0", "B0"), ("v0", "implied"), ("B0", "implied")):
        res = stats.ttest_rel(err[a], err[b])
        rows.append({"metric": "ttest_abs_error", "group": "all", "model": f"{a} vs {b}", "n": len(c),
                     "value": float((err[a] - err[b]).mean()), "t": float(res.statistic), "p": float(res.pvalue),
                     "descriptive": len(c) < DESCRIPTIVE_BELOW})
    if len(c) > 1:
        descriptive = len(c) < DESCRIPTIVE_BELOW
        pnl = c["realized"] - c["implied"]
        res = stats.ttest_1samp(pnl, 0.0)
        rows.append({"metric": "ttest_straddle_pnl", "group": "all", "model": "implied", "n": len(c),
                     "value": float(pnl.mean()), "t": float(res.statistic), "p": float(res.pvalue),
                     "descriptive": descriptive})
        diff = err["implied"] - err["B0"]
        half = stats.t.ppf(0.975, len(c) - 1) * stats.sem(diff)
        for metric, value in (("ci95_low_abs_error", diff.mean() - half), ("ci95_high_abs_error", diff.mean() + half)):
            rows.append({"metric": metric, "group": "all", "model": "implied vs B0", "n": len(c),
                         "value": float(value), "descriptive": descriptive})
        ratio = pnl / c["implied"]
        half = stats.t.ppf(0.975, len(c) - 1) * stats.sem(ratio)
        for metric, value in (("straddle_ratio_mean", ratio.mean()), ("ci95_low_straddle_ratio", ratio.mean() - half),
                              ("ci95_high_straddle_ratio", ratio.mean() + half)):
            rows.append({"metric": metric, "group": "all", "model": "implied", "n": len(c),
                         "value": float(value), "descriptive": descriptive})
        res = stats.ttest_1samp(ratio, 0.0)
        rows.append({"metric": "ttest_straddle_ratio", "group": "all", "model": "implied", "n": len(c),
                     "value": float(ratio.mean()), "t": float(res.statistic), "p": float(res.pvalue),
                     "descriptive": descriptive})
    for group, flag in (("ai_heavy", True), ("rest", False)):
        part = c[c["ai_heavy"] == flag]
        if len(part):
            rows += [r for r in _group_rows(part, group) if r["metric"] != "straddle_pnl_sd"]
    return pd.DataFrame(rows, columns=["metric", "group", "model", "n", "value", "t", "p", "descriptive"])


def plot_live(events: pd.DataFrame, path: Path) -> Path:
    """Per common event, sorted by realized move: realized as a dot, B0, v0 and implied as markers."""
    c = common_events(events).sort_values("realized").reset_index(drop=True)
    fig = Figure(figsize=(max(7, 0.45 * len(c) + 2), 4.5))
    ax = fig.subplots()
    x = np.arange(len(c))
    ax.vlines(x, 100 * c[["B0", "v0", "implied", "realized"]].min(axis=1),
              100 * c[["B0", "v0", "implied", "realized"]].max(axis=1), color="#BBBBBB", lw=1, zorder=1)
    for col, marker, color, label in (("B0", "s", OKABE_ITO[1], "B0 (last 8 events)"), ("v0", "^", OKABE_ITO[2], "v0 (linear)"),
                                      ("implied", "D", OKABE_ITO[0], "options-implied")):
        ax.scatter(x, 100 * c[col], marker=marker, s=34, color=color, label=label, zorder=3)
    ax.scatter(x, 100 * c["realized"], s=46, color=OKABE_ITO[7], label="realized", zorder=4)
    ax.set_xticks(x, c["ticker"], rotation=60, ha="right")
    ax.set(ylabel="earnings-day |move| (%)", title=f"Live test: predictions vs implied vs realized (n = {len(c)})")
    ax.legend(frameon=False, ncols=4, loc="upper left")
    ax.grid(axis="y", alpha=0.3)
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=150, bbox_inches="tight")
    return path


def score(predictions: Path | None = None, filings_path: Path | None = None, tables_dir: Path | None = None,
          figures_dir: Path | None = None, universe_path: Path | None = None, press_path: Path | None = None,
          options_dir: Path | None = None, prices_dir: Path | None = None) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Offline score of the live test: write live_events.csv, live_scores.csv and the figure; print the headline.

    No network. Reads predictions.csv, the Item 2.02 filing list, local price files, the options snapshots
    and the press text features; paths default to the project's own and can be injected. Returns
    (events, scores).
    """
    tables_dir, figures_dir = tables_dir or TABLES, figures_dir or FIGURES
    cal = TradingCalendar.from_prices()
    cache: dict = {}

    def closes(ticker: str):
        if ticker not in cache:
            cache[ticker] = load_closes(ticker, prices_dir)
        return cache[ticker]

    def implied_fn(ticker, report_date, session, release):
        return evaluation_implied_move(ticker, report_date, session, release, options_dir=options_dir, cal=cal)

    events = build_events(pd.read_csv(predictions or PREDICTIONS), load_item202(filings_path), cal, closes,
                          implied_fn, pd.read_csv(universe_path or CONFIG / "universe.csv"),
                          pd.read_csv(press_path or PRESS_FEATURES, usecols=["cik", "acceptance_utc", "ai_rate_per_1k", "status"]))
    scores = score_table(events)
    tables_dir.mkdir(parents=True, exist_ok=True)
    events.to_csv(tables_dir / "live_events.csv", index=False)
    scores.to_csv(tables_dir / "live_scores.csv", index=False)
    plot_live(events, figures_dir / "live_pred_vs_implied_vs_realized.png")
    show = scores[scores["group"] == "all"].copy()
    for col in ("value", "t", "p"):
        show[col] = show[col].round(4)
    print(f"events {len(events)}: {events['status'].value_counts().to_dict()}")
    print(show.drop(columns=["group"]).to_string(index=False))
    return events, scores


def main(argv: list[str] | None = None) -> None:
    """Command line: `predict` appends pre-registered predictions, `calendar` lists upcoming reports,
    `score` writes the offline evaluation tables and figure."""
    parser = argparse.ArgumentParser(description="live test helpers")
    parser.add_argument("command", choices=["predict", "calendar", "score"])
    parser.add_argument("--model", default="all",
                        help="all (every model in LIVE_MODELS), B0, or a frozen model name")
    parser.add_argument("--version", default=None, help="model version (default: from LIVE_MODELS)")
    parser.add_argument("--horizon", type=int, default=1, help="sessions ahead to predict")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    if args.command == "score":
        score()
        return
    if args.command == "calendar":
        cal = TradingCalendar.from_prices()
        events = pd.read_csv(PROCESSED / "events.csv")
        no_8k = sorted(set(pd.read_csv(CONFIG / "universe.csv")["ticker"]) - set(events["ticker"]))
        print(live_calendar(cal, events, build_av_events(no_8k, cal)).to_string())
        return
    if args.model == "all":
        out = predict_all(args.dry_run, args.horizon)
    else:
        version = args.version or dict(LIVE_MODELS).get(args.model)
        if version is None:
            parser.error(f"--version is needed for model {args.model!r}")
        out = predict(args.model, version, args.dry_run, args.horizon)
    with pd.option_context("display.width", 250, "display.max_columns", 30):
        print(out.drop(columns=["prediction_id", "created_at_utc"]).to_string())


if __name__ == "__main__":
    main()
