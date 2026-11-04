"""Live test: pre-registered predictions vs the options-implied move (PLAN_DETAILS 7).

Before each release in the live window (reports from the Nov 4, 2026 close to Dec 11,
2026) a prediction is appended to data/live/predictions.csv and committed, so the git
history proves it was made before the news. Models are staged: B0 (mean |move| of the
last 8 events) first, a frozen v0 around Nov 13, the final model around Nov 22.

implied_move = (call_mid + put_mid) / forward at the ATM strike of the first expiry on
or after the reaction day (EDGE_CASES F.30-F.34):
  * a same-day weekly expiry still contains the move (it expires at that day's close);
  * only the standard option root counts (adjusted roots such as PANW1 or HON2 are
    leftovers of splits and spin-offs with odd deliverables);
  * ATM = the strike closest to the underlying whose call and put both have bid > 0, ask
    >= bid and a spread <= 50% of mid; otherwise the next-closest strike (the choice is
    logged). NaN quotes fail these tests;
  * the denominator is the put-call-parity forward K + C - P at that strike (quotes are
    simultaneous and it ignores after-hours trades); the snapshot's spot is kept too.

evaluation_implied_move() picks the snapshot for the final evaluation (F.32-F.33) and
refuses stale chains; implied_move() only does the arithmetic on one chain.

Run:  python -m src.live predict [--model B0] [--dry-run]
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

from .config import AV_DIR, CONFIG, ET, LIVE, PROCESSED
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
    strikes = sorted(set(calls.index) & set(puts.index), key=lambda k: (abs(k - spot), k))
    for rank, k in enumerate(strikes):
        call_mid = two_sided_mid(float(calls.at[k, "bid"]), float(calls.at[k, "ask"]))
        put_mid = two_sided_mid(float(puts.at[k, "bid"]), float(puts.at[k, "ask"]))
        if call_mid is None or put_mid is None:
            continue
        forward = k + call_mid - put_mid
        if forward <= 0:
            continue
        return {"implied_move": (call_mid + put_mid) / forward, "expiry": expiry,
                "strike": k, "call_mid": call_mid, "put_mid": put_mid,
                "forward": forward, "strike_rank": rank, "spot": spot, "root": root,
                "note": "" if rank == 0 else f"closest strike failed quality checks; used #{rank + 1}"}
    return {"expiry": expiry, "note": "no strike with two-sided quotes within spread limit"}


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
    put_mid, forward, spot, snapshot, snapshot_role, snapshot_utc, cboe_timestamp_utc,
    cboe_lag_min, flags, rejected, note.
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
        candidates = ([(after[-1], "post_close", True)] if after else []) + \
                     ([(before[-1], "pre_close_fallback", False)] if before else [])
    else:
        day = cal.prev_session(report_date)
        release = release_ts_et or datetime.combine(report_date, OPEN, tzinfo=ET)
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
            imp = implied_move(chains[chains["ticker"] == ticker], reaction_day,
                               float(row["current_price"]), ticker)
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
                                                  "put_mid", "forward", "spot", "root")},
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
    path = files[-1]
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
    """B0 = mean |move| of the last 8 labelled events before `before` (fallback: last 4)."""
    h = history[(history["ticker"] == ticker) & (history["label_status"] == "ok")]
    h = h[pd.to_datetime(h["reaction_day"]).dt.date < before].sort_values("reaction_day")
    last = h["abs_move"].tail(8)
    if len(last) < 4:
        return {"predicted_abs_move": np.nan, "n_history_events": len(last)}
    return {"predicted_abs_move": float(last.mean()), "n_history_events": len(last),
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


def predict(model: str = "B0", version: str = "b0-2026-11-04", dry_run: bool = False,
            horizon_days: int = 1, now_utc: datetime | None = None) -> pd.DataFrame:
    """Append predictions for live events reporting within `horizon_days` sessions.

    Events whose release may already have happened (see `release_deadline`) are skipped
    and listed on stderr, so a late run can never write a "prediction" after the news.
    """
    now_utc = now_utc or datetime.now(timezone.utc)
    cal = TradingCalendar.from_prices()
    history, av_events = history_table(cal)
    events = pd.read_csv(PROCESSED / "events.csv")
    upcoming = live_calendar(cal, events, av_events)
    today = now_utc.astimezone(ET).date()
    window_end = cal.offset(cal.session_on_or_after(today), horizon_days)
    upcoming = upcoming[(upcoming["report_date"] >= today) & (upcoming["report_date"] <= window_end)]
    done = set()
    if PREDICTIONS.exists():
        old = pd.read_csv(PREDICTIONS)
        done = set(zip(old["ticker"], old["report_date"], old["model"], old["model_version"]))
    snap = latest_snapshot(now_utc)
    chains = pd.read_csv(snap[0]) if snap else None
    snaplog = pd.read_csv(snap[1]).set_index("ticker") if snap else None

    rows, too_late = [], []
    for _, u in upcoming.iterrows():
        key = (u["ticker"], u["report_date"].isoformat(), model, version)
        if key in done:
            continue
        if now_utc >= release_deadline(u["report_date"], u["expected_session"], cal):
            too_late.append(f"{u['ticker']} {u['report_date']} {u['expected_session']}")
            continue
        asof = cal.prev_session(today) if now_utc.astimezone(ET).hour < 17 else today
        b0 = b0_prediction(u["ticker"], u["report_date"], history)
        s20, used = sigma20_asof(u["ticker"], asof)   # `used`: the close really in the price file
        imp: dict = {}
        if chains is not None and u["ticker"] in snaplog.index:
            ch = chains[chains["ticker"] == u["ticker"]]
            spot = float(snaplog.loc[u["ticker"], "current_price"])
            if len(ch):
                imp = implied_move(ch, u["expected_reaction_day"], spot)
            imp["spot"] = spot
            imp["lag"] = snaplog.loc[u["ticker"], "cboe_lag_min"]
        pred = b0.get("predicted_abs_move", np.nan)
        rows.append({
            "prediction_id": f"{u['ticker']}_{u['report_date']:%Y%m%d}_{model}_{version}",
            "created_at_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"), "model": model,
            "model_version": version, "ticker": u["ticker"],
            "report_date": u["report_date"].isoformat(), "expected_session": u["expected_session"],
            "session_source": u["session_source"],
            "expected_reaction_day": u["expected_reaction_day"].isoformat(),
            "asof_close_date": (used or asof).isoformat(),
            "predicted_abs_move": round(pred, 6) if np.isfinite(pred) else "",
            "predicted_big_move": int(pred > 2 * s20) if np.isfinite(pred) and np.isfinite(s20) else "",
            "sigma20_asof": round(s20, 6) if np.isfinite(s20) else "",
            "n_history_events": b0.get("n_history_events", 0),
            "history_source": b0.get("history_source", ""),
            "implied_move_at_prediction": round(imp["implied_move"], 6) if "implied_move" in imp else "",
            "implied_snapshot": f"{snap[0].parent.name}/{snap[0].name}" if snap else "",
            "implied_expiry": str(imp.get("expiry", "")), "implied_strike": imp.get("strike", ""),
            "implied_forward": round(imp["forward"], 4) if "forward" in imp else "",
            "snapshot_spot": imp.get("spot", ""), "cboe_lag_min": imp.get("lag", ""),
            "notes": imp.get("note", ""),
        })
    out = pd.DataFrame(rows, columns=PRED_FIELDS)
    if too_late:
        print("not predicted (release may have happened): " + "; ".join(too_late), file=sys.stderr)
    if not dry_run and len(out):
        out.to_csv(PREDICTIONS, mode="a", header=not PREDICTIONS.exists(), index=False)
    return out


def main(argv: list[str] | None = None) -> None:
    """Command line: `predict` appends pre-registered predictions, `calendar` lists upcoming reports."""
    parser = argparse.ArgumentParser(description="live test helpers")
    parser.add_argument("command", choices=["predict", "calendar"])
    parser.add_argument("--model", default="B0")
    parser.add_argument("--version", default="b0-2026-11-04")
    parser.add_argument("--horizon", type=int, default=1, help="sessions ahead to predict")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    if args.command == "calendar":
        cal = TradingCalendar.from_prices()
        events = pd.read_csv(PROCESSED / "events.csv")
        no_8k = sorted(set(pd.read_csv(CONFIG / "universe.csv")["ticker"]) - set(events["ticker"]))
        print(live_calendar(cal, events, build_av_events(no_8k, cal)).to_string())
        return
    out = predict(args.model, args.version, args.dry_run, args.horizon)
    with pd.option_context("display.width", 250, "display.max_columns", 30):
        print(out.drop(columns=["prediction_id", "created_at_utc"]).to_string())


if __name__ == "__main__":
    main()
