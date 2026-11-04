"""Live test: pre-registered predictions vs the options-implied move (PLAN_DETAILS 7).

Before each release in the live window (reports from the Nov 4, 2026 close to Dec 11,
2026) a prediction is appended to data/live/predictions.csv and committed, so the git
history proves it was made before the news. Models are staged: B0 (mean |move| of the
last 8 events) first, a frozen v0 around Nov 13, the final model around Nov 22.

implied_move = (call_mid + put_mid) / forward at the ATM strike of the first expiry on
or after the reaction day (EDGE_CASES F.30-F.34):
  * a same-day weekly expiry still contains the move (it expires at that day's close);
  * ATM = the strike closest to the underlying whose call and put both have bid > 0 and a
    spread <= 50% of mid; otherwise the next-closest strike (the choice is logged);
  * the denominator is the put-call-parity forward K + C - P at that strike (quotes are
    simultaneous and it ignores after-hours trades); the snapshot's spot is kept too.

Run:  python -m src.live predict [--model B0] [--dry-run]
      python -m src.live calendar
"""
from __future__ import annotations

import argparse
import glob
import json
from datetime import date, datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from .config import AV_DIR, CONFIG, LIVE, PROCESSED
from .events import build_av_events
from .labels import build_labels
from .tradingcal import TradingCalendar

LIVE_START = date(2026, 11, 4)    # first report date in the live window (after close only)
LIVE_END = date(2026, 12, 11)
MAX_SPREAD = 0.50                 # (ask - bid) / mid, per leg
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
def implied_move(chain: pd.DataFrame, reaction_day: date, spot: float) -> dict:
    """ATM straddle mid / forward for the first expiry on or after the reaction day."""
    c = chain.copy()
    c["expiry"] = pd.to_datetime(c["expiry"]).dt.date
    c = c[c["expiry"] >= reaction_day]
    if c.empty:
        return {"note": "no expiry on/after reaction day"}
    expiry = c["expiry"].min()
    c = c[c["expiry"] == expiry]
    roots = c["root"].value_counts()
    c = c[c["root"] == roots.index[0]]          # standard root only (no adjusted options)
    calls = c[c["cp"] == "C"].set_index("strike")
    puts = c[c["cp"] == "P"].set_index("strike")
    strikes = sorted(set(calls.index) & set(puts.index), key=lambda k: abs(k - spot))
    for rank, k in enumerate(strikes):
        legs = []
        for leg in (calls.loc[k], puts.loc[k]):
            bid, ask = float(leg["bid"]), float(leg["ask"])
            mid = (bid + ask) / 2
            if bid <= 0 or ask <= 0 or mid <= 0 or (ask - bid) / mid > MAX_SPREAD:
                break
            legs.append(mid)
        if len(legs) == 2:
            call_mid, put_mid = legs
            forward = k + call_mid - put_mid
            return {"implied_move": (call_mid + put_mid) / forward, "expiry": expiry,
                    "strike": k, "call_mid": call_mid, "put_mid": put_mid,
                    "forward": forward, "strike_rank": rank,
                    "note": "" if rank == 0 else f"closest strike failed quality checks; used #{rank + 1}"}
    return {"expiry": expiry, "note": "no strike with two-sided quotes within spread limit"}


def latest_snapshot(before_utc: datetime | None = None) -> tuple[Path, Path] | None:
    """(chains, log) of the newest snapshot collected before `before_utc` (default: now)."""
    logs = sorted(glob.glob(str(LIVE / "options" / "*" / "*_log.csv")))
    for log in reversed(logs):
        stamp = Path(log).parent.name + "T" + Path(log).name[:7]
        ts = datetime.strptime(stamp, "%Y-%m-%dT%H%M%SZ").replace(tzinfo=timezone.utc)
        if before_utc is None or ts < before_utc:
            return Path(log.replace("_log.csv", "_chains.csv.gz")), Path(log)
    return None


# -------------------------------------------------------------------- calendar
def historical_session(ticker: str, events: pd.DataFrame) -> str | None:
    """Most common session of the company's last 8 events (for calendar rows without a time)."""
    s = events[events["ticker"] == ticker].sort_values("release_ts_et")["session"].tail(8)
    return s.mode().iloc[0] if len(s) else None


def live_calendar(cal: TradingCalendar, events: pd.DataFrame, av_events: pd.DataFrame) -> pd.DataFrame:
    """Universe reports in the live window, from the newest Alpha Vantage calendar file."""
    path = sorted(AV_DIR.glob("calendar_*.csv"))[-1]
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
    return pd.DataFrame(rows).sort_values(["report_date", "ticker"]).reset_index(drop=True)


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


def sigma20_asof(ticker: str, asof: date) -> float:
    from .labels import load_prices
    p = load_prices(ticker)
    if p is None:
        return np.nan
    r = p.loc[:pd.Timestamp(asof), "ret"].iloc[-20:]
    return float(r.std(ddof=1)) if len(r) == 20 else np.nan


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


def predict(model: str = "B0", version: str = "b0-2026-11-04", dry_run: bool = False,
            horizon_days: int = 1, now_utc: datetime | None = None) -> pd.DataFrame:
    """Append predictions for live events reporting within `horizon_days` sessions."""
    now_utc = now_utc or datetime.now(timezone.utc)
    cal = TradingCalendar.from_prices()
    history, av_events = history_table(cal)
    events = pd.read_csv(PROCESSED / "events.csv")
    upcoming = live_calendar(cal, events, av_events)
    today = now_utc.astimezone(cal_tz()).date()
    window_end = cal.offset(cal.session_on_or_after(today), horizon_days)
    upcoming = upcoming[(upcoming["report_date"] >= today) & (upcoming["report_date"] <= window_end)]
    done = set()
    if PREDICTIONS.exists():
        old = pd.read_csv(PREDICTIONS)
        done = set(zip(old["ticker"], old["report_date"], old["model"], old["model_version"]))
    snap = latest_snapshot(now_utc)
    chains = pd.read_csv(snap[0]) if snap else None
    snaplog = pd.read_csv(snap[1]).set_index("ticker") if snap else None

    rows = []
    for _, u in upcoming.iterrows():
        key = (u["ticker"], u["report_date"].isoformat(), model, version)
        if key in done:
            continue
        asof = cal.prev_session(today) if now_utc.astimezone(cal_tz()).hour < 17 else today
        b0 = b0_prediction(u["ticker"], u["report_date"], history)
        s20 = sigma20_asof(u["ticker"], asof)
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
            "asof_close_date": asof.isoformat(),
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
    if not dry_run and len(out):
        out.to_csv(PREDICTIONS, mode="a", header=not PREDICTIONS.exists(), index=False)
    return out


def cal_tz():
    from .config import ET
    return ET


def main(argv: list[str] | None = None) -> None:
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
