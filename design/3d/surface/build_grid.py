"""Earnings-risk grid for the implied-move surface: ticker x session, from the Cboe snapshots.

Read-only on the repository data; writes only grid.json next to this file.

Height definition (one value per ticker per trading session, as of that session's close):
  h_raw  = ATM straddle mid / put-call-parity forward (src.live.implied_move: the project's own
           arithmetic and quote-quality rules) for the FRONT expiry that is at least one trading
           session after the snapshot's session (an option expiring on the snapshot day has
           already expired by the post-close runs, and is skipped for in-session runs too so
           every cell means "the move priced in from this close onward").
  dte    = trading sessions from the snapshot's session to that expiry (1 = expires next session).
  h_norm = h_raw / sqrt(dte): the implied move per trading day. Weekly expiries make h_raw a
           sawtooth (Monday's front straddle covers 5 sessions, Thursday's covers 1); dividing by
           sqrt(dte) removes it for ordinary diffusion. An earnings jump inside the expiry window
           does not scale with time, so h_norm still rises as a report approaches (the jump is
           shared over fewer and fewer days) and falls back once it is out.
Snapshot choice per (ticker, session): the session's newest snapshot whose chain passes
src.live._snapshot_problems (status ok, not stale, not a chain Cboe regenerated before the open);
older snapshots of the same session are fallbacks.

Two quality tiers, recorded per cell in `quality`:
  "quotes"  the project's rule: the ATM strike has two-sided quotes with a spread <= 50% of mid on
            both legs, and the strike used is within 1.5% of the forward (src.live falls through to
            the next strike when the closest fails; far from the money that "straddle" carries
            intrinsic value and overstates the move, so such a result is not accepted here).
  "theo"    the scheduled runs arrive hours after the close, when many quotes have widened past
            the spread limit. Then Cboe's own theoretical values (`theo`) for the call and the put
            at the strike closest to the spot are used instead, with the same arithmetic.
Nothing is interpolated: a cell with neither is null, with the reason in `null_reason`.

Run from the repository root:  .venv/bin/python design/3d/surface/build_grid.py
"""
from __future__ import annotations

import json
import math
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT))

import pandas as pd  # noqa: E402

from src.config import CONFIG, PROCESSED, SEC_FILINGS  # noqa: E402
from src.events import build_av_events  # noqa: E402
from src.live import (LIVE_END, LIVE_START, PREDICTIONS, _snapshot_problems, implied_move,  # noqa: E402
                      list_snapshots, live_calendar, snapshot_spot)
from src.tradingcal import TradingCalendar, to_et  # noqa: E402

FAR_FUTURE = datetime(2100, 1, 1, tzinfo=timezone.utc)   # "no release yet" for the contamination test
MAX_STRIKE_GAP = 0.015            # "quotes" tier: strike used must be within 1.5% of the forward


def theo_move(chain: pd.DataFrame, target: date, spot: float, ticker: str) -> dict:
    """ATM straddle / forward from Cboe's theoretical values, first expiry on or after `target`."""
    if not (spot == spot and spot > 0):
        return {"note": "no valid spot price"}
    roots = chain["root"].value_counts()
    root = ticker if ticker in roots.index else (roots.index[0] if len(roots) else None)
    c = chain[chain["root"] == root].copy()
    c["expiry"] = pd.to_datetime(c["expiry"]).dt.date
    c = c[c["expiry"] >= target]
    if c.empty:
        return {"note": "no expiry on/after the next session"}
    expiry = c["expiry"].min()
    c = c[c["expiry"] == expiry]
    calls = c[c["cp"] == "C"].drop_duplicates("strike", keep="last").set_index("strike")["theo"]
    puts = c[c["cp"] == "P"].drop_duplicates("strike", keep="last").set_index("strike")["theo"]
    for k in sorted(set(calls.index) & set(puts.index), key=lambda k: (abs(k - spot), k))[:1]:
        cv, pv = float(calls.at[k]), float(puts.at[k])
        forward = k + cv - pv
        if cv > 0 and pv > 0 and forward > 0 and abs(k / forward - 1) <= MAX_STRIKE_GAP:
            return {"implied_move": (cv + pv) / forward, "expiry": expiry, "strike": k}
    return {"expiry": expiry, "note": "no theoretical value at the ATM strike"}
SESSION_ORDER = {"pre_market": 0, "intraday": 1, "after_close": 2}


def reports(cal: TradingCalendar, uni: pd.DataFrame) -> dict[str, dict]:
    """One live-window report per ticker: registered predictions first, then the AV calendar."""
    out: dict[str, dict] = {}
    pred = pd.read_csv(PREDICTIONS)
    pred = pred.sort_values("created_at_utc").drop_duplicates(["ticker", "report_date"])
    for _, r in pred.iterrows():
        out.setdefault(r["ticker"], {"report_date": str(r["report_date"]), "session": r["expected_session"],
                                     "reaction_day": str(r["expected_reaction_day"]), "source": "predictions.csv",
                                     "implied_at_prediction": None if pd.isna(r["implied_move_at_prediction"])
                                     else float(r["implied_move_at_prediction"])})
    try:
        events = pd.read_csv(PROCESSED / "events.csv")
        no_8k = sorted(set(uni["ticker"]) - set(events["ticker"]))
        c = live_calendar(cal, events, build_av_events(no_8k, cal))
    except (FileNotFoundError, ValueError) as exc:
        print(f"calendar unavailable ({exc}); using predictions.csv only")
        c = pd.DataFrame()
    for _, r in c.iterrows():
        out.setdefault(r["ticker"], {"report_date": r["report_date"].isoformat(), "session": r["expected_session"],
                                     "reaction_day": r["expected_reaction_day"].isoformat(),
                                     "source": r["calendar_file"], "implied_at_prediction": None})
    # The SEC acceptance time of the Item 2.02 8-K is the authoritative release time (the project's
    # own rule); where one is on file within 4 days of the calendar date it replaces the calendar's
    # date and session. Example: the calendar had CSCO on Nov 11, the 8-K came on Nov 12 at 21:06 UTC.
    try:
        sec = pd.read_csv(SEC_FILINGS, dtype=str)
        sec = sec[sec["items"].fillna("").str.contains("2.02", regex=False)]
        sec["date"] = pd.to_datetime(sec["acceptance_utc"], utc=True, errors="coerce")
        sec = sec.dropna(subset=["date"])
        sec = sec[sec["date"].dt.date >= LIVE_START - timedelta(days=4)]
    except (FileNotFoundError, KeyError):
        sec = pd.DataFrame(columns=["tickers", "date", "acceptance_utc"])
    for t, r in out.items():
        rd = date.fromisoformat(r["report_date"])
        mine = sec[sec["tickers"].fillna("").str.split(r"[\s,;]+").apply(lambda xs: t in xs)]
        mine = mine[(mine["date"].dt.date - rd).abs() <= timedelta(days=4)] if len(mine) else mine
        if len(mine):
            ts = to_et(mine.sort_values("date").iloc[0]["acceptance_utc"])
            session, _ = cal.session_of(ts)
            if ts.date().isoformat() != r["report_date"] or session != r["session"]:
                r["calendar_report_date"], r["calendar_session"] = r["report_date"], r["session"]
            r.update(report_date=ts.date().isoformat(), session=session,
                     reaction_day=cal.reaction_day(ts).isoformat(), release_utc=mine.sort_values("date").iloc[0]["acceptance_utc"],
                     source=r["source"] + " + SEC 8-K time")
    for t, r in out.items():
        rd = date.fromisoformat(r["report_date"])
        # Last session whose close comes before the release: the last "pre-report" column.
        r["last_pre_session"] = (cal.session_on_or_after(rd) if r["session"] == "after_close" and cal.is_session(rd)
                                 else cal.prev_session(date.fromisoformat(r["reaction_day"]))).isoformat()
    return out


def main() -> None:
    cal = TradingCalendar.from_prices()
    uni = pd.read_csv(CONFIG / "universe.csv")
    tickers = sorted(uni["ticker"])
    tech = dict(zip(uni["ticker"], uni["in_ndxt_2026_05_01"].fillna(0).astype(int)))
    company = dict(zip(uni["ticker"], uni["company"]))

    snaps = list_snapshots()
    by_day: dict[date, list] = {}
    for s in snaps:
        if cal.is_session(s.trading_day):
            by_day.setdefault(s.trading_day, []).append(s)
    sessions = sorted(by_day)

    cells: dict[str, list[dict]] = {t: [] for t in tickers}
    used: list[dict] = []
    agreement: list[float] = []
    for day in sessions:
        cands = sorted(by_day[day], reverse=True)                     # newest first
        target = cal.next_session(day)                                # front expiry must be >= this
        loaded: dict = {}

        def load(snap):
            if snap not in loaded:
                log = pd.read_csv(snap.log).drop_duplicates("ticker", keep="last").set_index("ticker")
                chains = pd.read_csv(snap.chains, usecols=["ticker", "root", "expiry", "cp", "strike", "bid", "ask", "theo"])
                loaded[snap] = (log, dict(tuple(chains.groupby("ticker"))))
            return loaded[snap]

        counts: dict[str, int] = {}
        for t in tickers:
            cell = {"h_raw": None, "h_norm": None, "dte": None, "expiry": None, "iv30": None,
                    "quality": None, "snapshot": None, "null_reason": None}
            reasons = []
            # Every usable snapshot is tried with the quote rule first; Cboe's theoretical values
            # are the second tier, again newest snapshot first.
            for tier in ("quotes", "theo"):
                for snap in cands:
                    log, chains = load(snap)
                    row = log.loc[t] if t in log.index else None
                    problems = _snapshot_problems(snap, row, cal, FAR_FUTURE)
                    chain = chains.get(t)
                    if problems or chain is None:
                        if tier == "quotes":
                            reasons.append(f"{snap.chains.name[:7]}: {','.join(problems) or 'no chain rows'}")
                        continue
                    spot, _ = snapshot_spot(row, cal)
                    if tier == "quotes":
                        imp = implied_move(chain, target, spot, t)
                        if "implied_move" in imp and abs(imp["strike"] / imp["forward"] - 1) > MAX_STRIKE_GAP:
                            imp = {"note": f"only an off-the-money strike had usable quotes ({imp['strike']:g})"}
                    else:
                        imp = theo_move(chain, target, spot, t)
                    if "implied_move" not in imp:
                        reasons.append(f"{snap.chains.name[:7]} {tier}: {imp.get('note') or 'no implied move'}")
                        continue
                    dte = cal.distance(day, imp["expiry"])
                    if dte < 1:
                        continue
                    iv30 = pd.to_numeric(row.get("iv30"), errors="coerce")
                    cell.update(h_raw=round(float(imp["implied_move"]), 6),
                                h_norm=round(float(imp["implied_move"]) / math.sqrt(dte), 6), dte=int(dte),
                                expiry=imp["expiry"].isoformat(), snapshot=snap.label, quality=tier,
                                iv30=None if pd.isna(iv30) else round(float(iv30), 3))
                    counts[snap.label] = counts.get(snap.label, 0) + 1
                    break
                if cell["quality"]:
                    break
            if cell["quality"] is None:
                cell["null_reason"] = "; ".join(reasons) or "no snapshot"
            elif cell["quality"] == "theo":
                # How close is the theoretical tier to the quote tier where both exist? (printed below)
                pass
            cells[t].append(cell)
        used.append({"session": day.isoformat(), "snapshots": counts})
        # Agreement check: on cells filled from quotes, what would the theoretical tier have said?
        for t in tickers:
            c = cells[t][-1]
            if c["quality"] == "quotes":
                snap = next(s for s in cands if s.label == c["snapshot"])
                log, chains = load(snap)
                th = theo_move(chains[t], target, snapshot_spot(log.loc[t], cal)[0], t)
                if "implied_move" in th and th["expiry"].isoformat() == c["expiry"]:
                    agreement.append(th["implied_move"] / c["h_raw"])
        print(day, {k.split("/")[1][:7]: v for k, v in counts.items()},
              "theo:", sum(c[-1]["quality"] == "theo" for c in cells.values()),
              "nulls:", sum(c[-1]["h_norm"] is None for c in cells.values()))

    rep = reports(cal, uni)
    first, last = sessions[0].isoformat(), sessions[-1].isoformat()

    def mean_norm(t: str) -> float:
        v = [c["h_norm"] for c in cells[t] if c["h_norm"] is not None]
        return sum(v) / len(v) if v else -1.0

    def group(t: str) -> str:
        r = rep.get(t)
        if r is None:
            return "none"
        return "reported" if r["last_pre_session"] <= last else "upcoming"

    def key(t: str):
        r, g = rep.get(t), group(t)
        if g == "none":
            return (2, "", 0, -mean_norm(t), t)
        return (0 if g == "reported" else 1, r["report_date"], SESSION_ORDER.get(r["session"], 1), -mean_norm(t), t)

    ordered = sorted(tickers, key=key)
    out = {
        "meta": {
            "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "height": "h_norm = (ATM straddle mid / parity forward, front expiry >= next session) / sqrt(trading days to expiry)",
            "unit": "fraction of price per trading day (0.02 = 2% a day)",
            "sessions": [d.isoformat() for d in sessions],
            "live_window": [LIVE_START.isoformat(), LIVE_END.isoformat()],
            "snapshots_used": used,
            "order": "reported in the grid's span (by report date), then upcoming in the live window (by report date), then the rest by mean h_norm, high to low",
        },
        "tickers": [{
            "ticker": t, "company": company.get(t), "tech": int(tech.get(t, 0)), "group": group(t),
            **({k: rep[t][k] for k in ("report_date", "session", "reaction_day", "last_pre_session", "source",
                                       "implied_at_prediction", "release_utc", "calendar_report_date",
                                       "calendar_session") if k in rep[t]} if t in rep else {}),
            "h_norm": [c["h_norm"] for c in cells[t]], "h_raw": [c["h_raw"] for c in cells[t]],
            "dte": [c["dte"] for c in cells[t]], "expiry": [c["expiry"] for c in cells[t]],
            "iv30": [c["iv30"] for c in cells[t]], "quality": [c["quality"] for c in cells[t]],
            "snapshot": [c["snapshot"] for c in cells[t]],
            "null_reason": [c["null_reason"] for c in cells[t]],
        } for t in ordered],
    }
    (HERE / "grid.json").write_text(json.dumps(out, indent=1) + "\n")

    # ---------------------------------------------------------------- summary and sanity checks
    n_cells = len(tickers) * len(sessions)
    nulls = sum(c["h_norm"] is None for cs in cells.values() for c in cs)
    vals = sorted(c["h_norm"] for cs in cells.values() for c in cs if c["h_norm"] is not None)
    q = lambda p: vals[min(len(vals) - 1, int(p * len(vals)))]  # noqa: E731
    n_theo = sum(c["quality"] == "theo" for cs in cells.values() for c in cs)
    print(f"\ngrid: {len(tickers)} tickers x {len(sessions)} sessions = {n_cells} cells; "
          f"quotes {n_cells - nulls - n_theo}, theo {n_theo} ({n_theo / n_cells:.1%}), nulls {nulls} ({nulls / n_cells:.1%})")
    if agreement:
        a = sorted(agreement)
        print(f"theo / quotes on the {len(a)} cells that have both: median {a[len(a) // 2]:.3f}, "
              f"p10 {a[len(a) // 10]:.3f}, p90 {a[9 * len(a) // 10]:.3f}")
    out["meta"]["cells"] = {"total": n_cells, "quotes": n_cells - nulls - n_theo, "theo": n_theo, "null": nulls}
    (HERE / "grid.json").write_text(json.dumps(out, indent=1) + "\n")
    print(f"h_norm: min {vals[0]:.4f}  p25 {q(.25):.4f}  median {q(.5):.4f}  p75 {q(.75):.4f}  p95 {q(.95):.4f}  max {vals[-1]:.4f}")
    print("groups:", {g: sum(group(t) == g for t in tickers) for g in ("reported", "upcoming", "none")})
    all_null = [t for t in tickers if all(c["h_norm"] is None for c in cells[t])]
    print("tickers with no cell at all:", all_null)
    print("\nreported names: h_norm by session (| marks the last pre-report close), and h_raw there vs predictions.csv")
    for t in ordered:
        if group(t) != "reported":
            continue
        r = rep[t]
        line = []
        for d, c in zip(sessions, cells[t]):
            s = "  .  " if c["h_norm"] is None else f"{c['h_norm'] * 100:5.2f}"
            line.append(s + ("|" if d.isoformat() == r["last_pre_session"] else "t" if c["quality"] == "theo" else " "))
        i = [d.isoformat() for d in sessions].index(r["last_pre_session"]) if first <= r["last_pre_session"] <= last else None
        raw = cells[t][i]["h_raw"] if i is not None else None
        ref = r.get("implied_at_prediction")
        cmp_ = "" if raw is None or ref is None else f"  raw@pre {raw * 100:5.2f}% (dte {cells[t][i]['dte']}) vs locked {ref * 100:5.2f}%"
        moved = f"  (calendar said {r['calendar_report_date']} {r['calendar_session']})" if "calendar_report_date" in r else ""
        print(f"{t:5s} {r['report_date']} {r['session'][:4]} " + "".join(line) + cmp_ + moved)


if __name__ == "__main__":
    main()
