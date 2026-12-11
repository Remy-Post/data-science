"""Checks on the live test that the report quotes: the straddle-ratio test, leave-one-out, ADBE and AVGO.

Reads reports/tables/live_events.csv (written by `python -m src.live score`) and writes
reports/tables/live_sensitivity.csv. ADBE has no usable options price under the evaluation rule,
so its sensitivity prices it from the first Cboe run after the release; AVGO's prediction is
rebuilt with the price file as it stands now.

Run:  python -m src.live_sensitivity
"""
from __future__ import annotations

from datetime import datetime, timezone

import pandas as pd
from scipy import stats

from . import live
from .tradingcal import TradingCalendar

FIRST_BATCH_BEFORE = "2026-12-09"      # the pilot's first 21 reports were filed before this report date
COLUMNS = ["check", "scope", "n", "metric", "value", "t", "p"]


def _row(check: str, scope: str, n: int, metric: str, value: float, t: float | None = None,
         p: float | None = None) -> dict:
    return {"check": check, "scope": scope, "n": n, "metric": metric, "value": value, "t": t, "p": p}


def ratio_checks(c: pd.DataFrame) -> list[dict]:
    """Straddle ratio and point-difference tests on all events, the early batch, and leave-one-out."""
    pnl = c["realized"] - c["implied"]
    ratio = pnl / c["implied"]
    rows = []
    early = c["report_date"] < FIRST_BATCH_BEFORE
    for scope, mask in (("all", slice(None)), (f"report_date < {FIRST_BATCH_BEFORE}", early)):
        for metric, x in (("straddle_ratio", ratio), ("straddle_pnl", pnl)):
            res = stats.ttest_1samp(x[mask], 0.0)
            rows.append(_row("one_sample_t", scope, len(x[mask]), metric, float(x[mask].mean()),
                             float(res.statistic), float(res.pvalue)))
    loo = [stats.ttest_1samp(ratio.drop(i), 0.0).pvalue for i in c.index]
    rows.append(_row("leave_one_out", "all", len(c) - 1, "straddle_ratio_p_min", float(min(loo))))
    rows.append(_row("leave_one_out", "all", len(c) - 1, "straddle_ratio_p_max", float(max(loo))))
    return rows


def _mae(c: pd.DataFrame) -> dict:
    return {m: float((c[m] - c["realized"]).abs().mean()) for m in ("B0", "v0", "implied")}


def late_implied_move(ticker: str, reaction_day, after_utc: datetime, spot: float, options_dir=None) -> dict:
    """Implied move from the first snapshot started after `after_utc` whose chain for the ticker is ok."""
    for snap in live.list_snapshots(options_dir):
        if snap.start_utc <= after_utc:
            continue
        log = pd.read_csv(snap.log).set_index("ticker")
        if ticker not in log.index or log.loc[ticker, "status"] != "ok":
            continue
        chains = pd.read_csv(snap.chains)
        imp = live.implied_move(chains[chains["ticker"] == ticker], reaction_day, spot, ticker)
        if "implied_move" in imp:
            return {**imp, "snapshot": snap.label}
    return {}


def adbe_check(events: pd.DataFrame, ticker: str = "ADBE", options_dir=None, prices_dir=None) -> list[dict]:
    """Add the unscored report, priced from the first run after its release, to the scored ones."""
    c = live.common_events(events)
    e = events[events["ticker"] == ticker].iloc[0]
    cal = TradingCalendar.from_prices()
    reaction_day = pd.Timestamp(e["reaction_day"]).date()
    spot = float(live.load_closes(ticker, prices_dir).loc[pd.Timestamp(cal.pre_close_day(reaction_day))])
    imp = late_implied_move(ticker, reaction_day, pd.Timestamp(e["filing_accepted_utc"]).to_pydatetime(), spot,
                            options_dir)
    extra = pd.DataFrame([{**e.to_dict(), "implied": imp["implied_move"]}])
    both = pd.concat([c, extra], ignore_index=True)
    rows = [_row("adbe_implied", imp["snapshot"], 1, "implied_move", float(imp["implied_move"])),
            _row("adbe_implied", "realized", 1, "realized_move", float(e["realized"]))]
    for metric, value in _mae(both).items():
        rows.append(_row("adbe_sensitivity", f"{len(both)} reports", len(both), f"mae_{metric}", value))
    return rows


def avgo_check(events: pd.DataFrame, ticker: str = "AVGO") -> list[dict]:
    """The frozen model's prediction for one report rebuilt from the price file as it is now."""
    c = live.common_events(events)
    e = c[c["ticker"] == ticker].iloc[0]
    name, version = live.LIVE_MODELS[1]
    now_utc = datetime.fromisoformat(e["locked_at_utc"].replace("Z", "+00:00")).astimezone(timezone.utc)
    out = live.predict(name, version, dry_run=True, now_utc=now_utc, skip_done=False)
    new = float(out[(out["ticker"] == ticker) & (out["report_date"] == e["report_date"])]["predicted_abs_move"].iloc[0])
    swapped = c.copy()
    swapped.loc[swapped["ticker"] == ticker, "v0"] = new
    return [_row("avgo_counterfactual", "locked", len(c), f"{ticker}_{name}_prediction", float(e[name])),
            _row("avgo_counterfactual", "current price file", len(c), f"{ticker}_{name}_prediction", new),
            _row("avgo_counterfactual", "locked", len(c), f"mae_{name}", _mae(c)[name]),
            _row("avgo_counterfactual", "current price file", len(c), f"mae_{name}", _mae(swapped)[name])]


def sensitivity(events: pd.DataFrame, tables_dir=None) -> pd.DataFrame:
    """All checks as one long table, written to live_sensitivity.csv."""
    rows = ratio_checks(live.common_events(events)) + adbe_check(events) + avgo_check(events)
    table = pd.DataFrame(rows, columns=COLUMNS)
    tables_dir = tables_dir or live.TABLES
    tables_dir.mkdir(parents=True, exist_ok=True)
    table.to_csv(tables_dir / "live_sensitivity.csv", index=False)
    return table


def main() -> None:
    table = sensitivity(pd.read_csv(live.TABLES / "live_events.csv"))
    print(table.round(4).to_string(index=False))


if __name__ == "__main__":
    main()
