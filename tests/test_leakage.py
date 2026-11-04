"""[T] EDGE_CASES D.20-D.23: the model table must not look past the release.

Strategy
  * Plant a huge price / volume / VIX / index spike on a day after an event's pre-close day and
    check that none of that event's features move. A window that is off by one session (reaching
    the reaction day) would pick the spike up and fail these tests.
  * Strongest form: delete every price and market observation after the pre-close day and check
    the event's features are unchanged. If they are, nothing after the pre-close day was used.
  * Check the previous-event rule at its boundary: an event counts as history only when its
    reaction day is on or before the pre-close day, so the current and later events never do.
  * Check that the event's own surprise never reaches its features.
  * Check that assert_no_leakage rejects rows that did look ahead, including around DST, early
    closes and exact-close timestamps, and rows whose pre-close / reaction days do not match the
    release time. (Each rule in the module was also weakened one at a time in a scratch copy, 72
    variants, and a test failed every time.)
  * sigma20 / sigma60 / beta250 are copied from labels.csv: re-price later days and check
    src.labels.label_event does not see them.
The synthetic world is 400 weekday sessions with random-walk prices (seed 42).
"""
from __future__ import annotations

from datetime import datetime, time

import numpy as np
import pandas as pd
import pytest

from src import features as F
from src.config import ET
from src.tradingcal import EARLY_CLOSE, TradingCalendar

SESSIONS = pd.bdate_range("2023-01-03", periods=400)
CAL = TradingCalendar([d.date() for d in SESSIONS])
N = len(SESSIONS)
CHECKED = F.FEATURE_COLUMNS + F.FLAG_COLUMNS + ["max_feature_date"]


# ------------------------------------------------------------------ synthetic world
def prices_frame(rng, drift=0.0005, vol=0.01) -> pd.DataFrame:
    adj = 100 * np.cumprod(1 + rng.normal(drift, vol, N))
    volume = rng.integers(900_000, 1_100_000, N).astype(float)
    return pd.DataFrame({"open": adj, "high": adj, "low": adj, "close": adj, "volume": volume,
                         "adjClose": adj, "adjVolume": volume, "divCash": 0.0,
                         "splitFactor": 1.0}, index=SESSIONS)


def make_world(seed: int = 42):
    """Prices for AAA, BBB and QQQ plus synthetic VIX and index series."""
    rng = np.random.default_rng(seed)
    prices = {t: prices_frame(rng) for t in ("AAA", "BBB", "QQQ")}
    vix = pd.Series(rng.uniform(12, 30, N), index=SESSIONS)
    ndx = pd.Series(10_000 * np.cumprod(1 + rng.normal(0, 0.01, N)), index=SESSIONS)
    return prices, vix, ndx


def event(ticker: str, i: int, hhmm=(16, 5), cik: int = 1, **extra) -> dict:
    """An events.csv-style row released on session number `i` at hh:mm New York time."""
    d = SESSIONS[i].date()
    assert CAL.close_time(d) != EARLY_CLOSE, "keep synthetic events off early-close days"
    ts = datetime.combine(d, time(*hhmm), tzinfo=ET)
    rd = CAL.reaction_day(ts)
    session, _ = CAL.session_of(ts)
    row = {"event_id": f"{ticker}_{d:%Y%m%d}", "ticker": ticker, "cik": cik,
           "accession": f"acc-{ticker}-{d:%Y%m%d}", "release_ts_et": ts.isoformat(),
           "release_date_et": d.isoformat(), "reaction_day": rd.isoformat(),
           "pre_close_day": CAL.pre_close_day(rd).isoformat(), "session": session,
           "intraday": int(session == "intraday"), "timing_conflict": 0,
           "fiscal_period_end": None, "surprise_pct": 5.0, "tech": 1,
           "member_2026_11_04": 1, "sic": 7372}
    return {**row, **extra}


def standard_events() -> pd.DataFrame:
    """AAA reports after the close, BBB before the open on AAA's reaction days (same-day reactions)."""
    rows = [event("AAA", 100 + 25 * k, (16, 5), cik=1) for k in range(10)]
    rows += [event("BBB", 101 + 25 * k, (8, 0), cik=2) for k in range(10)]
    return pd.DataFrame(rows)


def labels_for(events: pd.DataFrame, prices: dict) -> pd.DataFrame:
    """Labels computed straight from the synthetic prices (beta fixed at 1)."""
    rows = []
    for e in events.itertuples():
        p, q = prices[e.ticker], prices["QQQ"]
        pc, rd = pd.Timestamp(e.pre_close_day), pd.Timestamp(e.reaction_day)
        ret = p["adjClose"].pct_change().loc[:pc]
        move = p.at[rd, "adjClose"] / p.at[pc, "adjClose"] - 1
        abn = move - (q.at[rd, "adjClose"] / q.at[pc, "adjClose"] - 1)
        s20 = ret.iloc[-20:].std(ddof=1)
        rows.append({"event_id": e.event_id, "label_status": "ok", "move": move,
                     "abs_move": abs(move), "big_move": int(abs(move) > 2 * s20),
                     "abnormal_move": abn, "abs_abnormal_move": abs(abn), "sigma20": s20,
                     "sigma60": ret.iloc[-60:].std(ddof=1), "beta250": 1.0})
    return pd.DataFrame(rows)


def build(events, prices, vix, ndx, labels=None, **kw) -> pd.DataFrame:
    labels = labels_for(events, prices) if labels is None else labels
    return F.build_model_table(events, labels, prices, CAL, vix=vix, ndx=ndx, **kw)


def with_spike(prices, vix, ndx, day):
    """Copies of the world with a one-day spike on `day`: prices x3, volume x100, VIX 500, index x3."""
    out = {}
    for t, p in prices.items():
        p = p.copy()
        p.loc[day, ["close", "adjClose", "open", "high", "low"]] *= 3.0
        p.loc[day, ["volume", "adjVolume"]] *= 100.0
        out[t] = p
    v, n = vix.copy(), ndx.copy()
    v[day], n[day] = 500.0, n[day] * 3.0
    return out, v, n


# ----------------------------------------------------------- D.20: windows end at pre-close
@pytest.mark.parametrize("offset", [0, 1, 2, 7])
def test_future_spike_does_not_change_features_of_earlier_events(offset):
    prices, vix, ndx = make_world()
    events = standard_events()
    target = events[events["event_id"].str.startswith("AAA")].iloc[5]      # a mid-sample event
    spike_day = SESSIONS[SESSIONS.get_loc(pd.Timestamp(target["reaction_day"])) + offset]
    clean = build(events, prices, vix, ndx).set_index("event_id")
    spiked = build(events, *with_spike(prices, vix, ndx, spike_day)).set_index("event_id")

    before = clean.index[pd.to_datetime(clean["pre_close_day"]) < spike_day]
    assert len(before) >= 10 and target["event_id"] in before
    pd.testing.assert_frame_equal(clean.loc[before, CHECKED], spiked.loc[before, CHECKED])
    if offset == 0:   # the spike is visible to the target, so the test is not vacuous
        assert spiked.at[target["event_id"], "abs_move"] != pytest.approx(
            clean.at[target["event_id"], "abs_move"])


def test_spike_on_the_pre_close_day_itself_is_used():
    """Power check: a spike ON pre_close_day (public before the release) must change the features."""
    prices, vix, ndx = make_world()
    events = standard_events()
    target = events[events["event_id"].str.startswith("AAA")].iloc[5]
    pc = pd.Timestamp(target["pre_close_day"])
    clean = build(events, prices, vix, ndx).set_index("event_id")
    spiked = build(events, *with_spike(prices, vix, ndx, pc)).set_index("event_id")
    a, b = clean.loc[target["event_id"]], spiked.loc[target["event_id"]]
    for col in ("runup20", "vol_ratio_5_60", "qqq_ret20", "ndx_vol20", "vix_close"):
        assert a[col] != pytest.approx(b[col]), col
    assert b["max_feature_date"] == a["max_feature_date"] == target["pre_close_day"]


@pytest.mark.parametrize("k", [3, 5, 8])
def test_features_are_unchanged_when_all_data_after_pre_close_is_deleted(k):
    prices, vix, ndx = make_world()
    events = pd.DataFrame([event("AAA", 100 + 25 * j) for j in range(10)])
    labels = labels_for(events, prices)                       # labels may look ahead; features may not
    full = build(events, prices, vix, ndx, labels).set_index("event_id")
    pc = pd.Timestamp(events.iloc[k]["pre_close_day"])
    cut = {t: p.loc[:pc] for t, p in prices.items()}
    short = build(events, cut, vix.loc[:pc], ndx.loc[:pc], labels).set_index("event_id")
    ids = events["event_id"].iloc[:k + 1]
    pd.testing.assert_frame_equal(full.loc[ids, CHECKED], short.loc[ids, CHECKED])


def test_max_feature_date_is_the_pre_close_day_and_never_after_it():
    prices, vix, ndx = make_world()
    table = build(standard_events(), prices, vix, ndx)
    assert (pd.to_datetime(table["max_feature_date"]) <= pd.to_datetime(table["pre_close_day"])).all()
    assert (table["max_feature_date"] == table["pre_close_day"]).all()
    # pre-market BBB releases use the previous session; after-close AAA releases use the same day
    bbb = table[table["ticker"] == "BBB"]
    assert (pd.to_datetime(bbb["max_feature_date"]) < pd.to_datetime(bbb["release_date_et"])).all()


def test_build_fails_loudly_when_an_events_table_has_a_wrong_pre_close_day():
    prices, vix, ndx = make_world()
    events = standard_events()
    bad = events.index[events["ticker"] == "BBB"][4]          # pre-market release, same-day reaction
    events.loc[bad, "pre_close_day"] = events.loc[bad, "reaction_day"]   # window would include the reaction
    with pytest.raises(F.LeakageError, match="after the release"):
        build(events, prices, vix, ndx)


# --------------------------------------------------------- D.22: previous events only
def history_frame(rows: list[dict], moves, surprises=None) -> pd.DataFrame:
    ev = pd.DataFrame(rows)
    ev["label_status"] = "ok"
    ev["abs_move"] = moves
    ev["abs_abnormal_move"] = np.asarray(moves) / 2
    if surprises is not None:
        ev["surprise_pct"] = surprises
    return ev


def test_previous_event_must_have_reacted_by_the_pre_close_day():
    """Boundary: an event is history only if its reaction day is on or before the pre-close day."""
    s = 100
    A = event("A", s, (16, 5))          # after close on s: reacts on s+1
    B = event("B", s + 1, (16, 5))      # after close on s+1: pre_close = s+1, so events reacting on s+1 count
    C = event("C", s + 1, (8, 0))       # pre-market on s+1: pre_close = s, A reacts on s+1 -> not public yet
    D = event("D", s + 1, (11, 0))      # intraday on s+1: pre_close = s, same
    E = event("E", s + 2, (8, 0))       # pre-market on s+2: pre_close = s+1; B reacts on s+2 -> not public
    ev = history_frame([{**x, "cik": 7} for x in (A, B, C, D, E)], [0.1, 0.2, 0.3, 0.4, 0.5])
    res = F.prior_event_features(ev).set_axis(ev["event_id"])
    pre_close = ev.set_index("event_id")["pre_close_day"]
    n = res["n_prior_events"]
    assert [n[x["event_id"]] for x in (A, C, D)] == [0, 0, 0]      # nothing reacted by the previous close
    assert n[B["event_id"]] == 3 and n[E["event_id"]] == 3          # A, C, D (all react on s+1), never B
    assert res.loc[E["event_id"], "prev_event_id"] == D["event_id"]
    assert res.loc[B["event_id"], "prev_event_id"] == D["event_id"]
    has_prev = res["prev_event_reaction_day"].notna()
    assert (pd.to_datetime(res.loc[has_prev, "prev_event_reaction_day"])
            <= pd.to_datetime(pre_close[has_prev])).all()


@pytest.mark.parametrize("moves", [np.arange(1, 11) / 100.0, np.arange(10, 0, -1) / 100.0],
                         ids=["rising", "falling"])
def test_prior_event_features_ignore_the_current_and_later_events(moves):
    rows = [event("AAA", 100 + 25 * k) for k in range(10)]
    base = F.prior_event_features(history_frame(rows, moves))
    for k in range(10):
        altered = moves.copy()
        altered[k:] = 9.99                                    # corrupt the current event and every later one
        res = F.prior_event_features(history_frame(rows, altered))
        cols = [c for c in base.columns if c != "prev_event_reaction_day"]
        pd.testing.assert_frame_equal(base.loc[:k, cols], res.loc[:k, cols])
    assert base.loc[9, "hist_mean4"] == pytest.approx(moves[5:9].mean())     # events 5..8, never 9
    assert base.loc[9, "hist_mean8"] == pytest.approx(moves[1:9].mean())
    assert base.loc[9, "hist_max8"] == pytest.approx(moves[1:9].max())
    assert base.loc[9, "hist_max4"] == pytest.approx(moves[5:9].max())
    assert base.loc[9, "n_prior_events"] == 9


def test_history_is_per_company_not_pooled_across_companies():
    a = [event("AAA", 100 + 25 * k, cik=1) for k in range(6)]
    b = [event("BBB", 101 + 25 * k, (8, 0), cik=2) for k in range(6)]
    ev = history_frame(a + b, [0.01] * 6 + [0.50] * 6)
    res = F.prior_event_features(ev)
    assert res.loc[:5, "hist_mean4"].dropna().eq(0.01).all()
    assert res.loc[6:, "hist_mean4"].dropna().eq(0.50).all()
    assert res.loc[5, "n_prior_events"] == 5 and res.loc[11, "n_prior_events"] == 5


# ------------------------------------------------- D.23 and own-quarter surprise
def test_own_quarter_surprise_never_enters_its_own_features():
    prices, vix, ndx = make_world()
    rows = [event("AAA", 100 + 25 * k, surprise_pct=float(k + 1)) for k in range(8)]
    base = build(pd.DataFrame(rows), prices, vix, ndx).set_index("event_id")
    rows[5]["surprise_pct"] = 1e6                              # the event's own surprise becomes absurd
    hit = build(pd.DataFrame(rows), prices, vix, ndx).set_index("event_id")
    e5, e6 = rows[5]["event_id"], rows[6]["event_id"]
    pd.testing.assert_series_equal(base.loc[e5, CHECKED], hit.loc[e5, CHECKED])
    assert hit.loc[e5, "hist_abs_surprise4"] == pytest.approx(np.mean([2, 3, 4, 5]))
    assert hit.loc[e6, "hist_abs_surprise4"] == pytest.approx(np.mean([3, 4, 5, 1e6]))   # next event may use it
    assert not set(F.FORBIDDEN_FEATURES) & set(hit.reset_index().columns)
    assert not set(F.FORBIDDEN_FEATURES) & set(F.FEATURE_COLUMNS)


def test_targets_are_never_listed_as_features():
    assert not set(F.TARGET_COLUMNS) & set(F.FEATURE_COLUMNS + F.FLAG_COLUMNS)
    assert len(F.TABLE_COLUMNS) == len(set(F.TABLE_COLUMNS))


def test_previous_release_text_only():
    prices, vix, ndx = make_world()
    events = pd.DataFrame([event("AAA", 100 + 25 * k) for k in range(5)])
    press = pd.DataFrame({"accession": events["accession"], "cik": 1, "n_words": 1000,
                          "ai_terms_total": 1, "ai_rate_per_1k": [1.0, 2.0, 3.0, 4.0, 5.0],
                          "status": "ok"})
    table = build(events, prices, vix, ndx, press=press)
    assert table["prev_ai_rate_per_1k"].tolist()[1:] == [1.0, 2.0, 3.0, 4.0]   # shifted by one event
    assert np.isnan(table["prev_ai_rate_per_1k"].iloc[0])


def test_text_of_a_previous_event_without_a_price_label_is_still_used():
    """The previous release was public whether or not its price label could be built."""
    prices, vix, ndx = make_world()
    events = pd.DataFrame([event("AAA", 100 + 25 * k) for k in range(5)])
    labels = labels_for(events, prices)
    labels.loc[2, "label_status"] = "dropped: missing reaction-day price"
    press = pd.DataFrame({"accession": events["accession"], "n_words": 1000, "ai_rate_per_1k": [1.0, 2.0, 3.0, 4.0, 5.0],
                          "status": "ok"})
    table = build(events, prices, vix, ndx, labels=labels, press=press).set_index("event_id")
    assert events["event_id"].iloc[2] not in table.index
    assert table.loc[events["event_id"].iloc[3], "prev_ai_rate_per_1k"] == 3.0     # the dropped event's release
    assert table.loc[events["event_id"].iloc[3], "n_prior_events"] == 2           # but its move is not history


def test_poisoning_an_events_own_press_row_changes_only_the_next_events_text():
    """The text join is by the previous event's accession: poisoning the event's own row changes nothing."""
    prices, vix, ndx = make_world()
    events = pd.DataFrame([event("AAA", 100 + 25 * k) for k in range(5)])
    press = pd.DataFrame({"accession": events["accession"], "n_words": 1000, "ai_rate_per_1k": [1.0, 2.0, 3.0, 4.0, 5.0],
                          "status": "ok"})
    base = build(events, prices, vix, ndx, press=press).set_index("event_id")
    poisoned = press.copy()
    poisoned.loc[3, ["ai_rate_per_1k", "n_words"]] = [999.0, 99999]
    hit = build(events, prices, vix, ndx, press=poisoned).set_index("event_id")
    e3, e4 = events["event_id"].iloc[3], events["event_id"].iloc[4]
    assert hit.loc[e3, "prev_ai_rate_per_1k"] == base.loc[e3, "prev_ai_rate_per_1k"] == 3.0   # own row unused
    assert hit.loc[e4, "prev_ai_rate_per_1k"] == 999.0                                        # the next event may use it


# ------------------------------------------------------------- assert_no_leakage
def clean_table() -> pd.DataFrame:
    prices, vix, ndx = make_world()
    events = standard_events()
    fund = pd.DataFrame({"event_id": events["event_id"],
                         "fund_asof_filed": [(pd.Timestamp(d) - pd.Timedelta(days=10)).date().isoformat()
                                             for d in events["release_date_et"]],
                         "shares_filed": [(pd.Timestamp(d) - pd.Timedelta(days=10)).date().isoformat()
                                          for d in events["release_date_et"]],
                         "shares_outstanding": 1e9, "revenue_yoy_growth": 0.1})
    return build(events, prices, vix, ndx, fundamentals=fund)


def test_assert_no_leakage_accepts_a_clean_table(tmp_path):
    table = clean_table()
    F.assert_no_leakage(table)
    path = tmp_path / "model_table.csv"
    table.to_csv(path, index=False)
    F.assert_no_leakage(pd.read_csv(path))                   # and what is read back from disk


@pytest.mark.parametrize("ticker,column,shift", [
    ("BBB", "max_feature_date", "reaction_day"),      # pre-market: data from the reaction day itself
    ("AAA", "max_feature_date", "reaction_day"),      # after close: data from the next session's close
])
def test_assert_no_leakage_catches_features_dated_after_the_release(ticker, column, shift):
    t = clean_table()
    i = t.index[t["ticker"] == ticker][3]
    t.loc[i, column] = t.loc[i, shift]
    with pytest.raises(F.LeakageError, match="after the release"):
        F.assert_no_leakage(t)


def test_assert_no_leakage_catches_fundamentals_filed_on_or_after_the_release_date():
    for col in ("fund_asof_filed", "shares_filed"):
        t = clean_table()
        t.loc[2, col] = t.loc[2, "release_date_et"]            # same day: not strictly before
        with pytest.raises(F.LeakageError, match=col):
            F.assert_no_leakage(t)
        t.loc[2, col] = (pd.Timestamp(t.loc[2, "release_date_et"]) - pd.Timedelta(days=1)).date().isoformat()
        F.assert_no_leakage(t)                                  # one day earlier is fine


def test_assert_no_leakage_catches_previous_event_that_reacted_after_the_pre_close_day():
    t = clean_table()
    t.loc[4, "prev_event_reaction_day"] = t.loc[4, "reaction_day"]
    with pytest.raises(F.LeakageError, match="previous-event"):
        F.assert_no_leakage(t)


def test_assert_no_leakage_catches_missing_dates_forbidden_columns_and_bad_windows():
    t = clean_table()
    t.loc[0, "max_feature_date"] = np.nan
    with pytest.raises(F.LeakageError, match="cannot verify"):
        F.assert_no_leakage(t)
    for col in F.FORBIDDEN_FEATURES:
        t = clean_table().assign(**{col: 1.0})
        with pytest.raises(F.LeakageError, match="own-quarter"):
            F.assert_no_leakage(t)
    t = clean_table()
    t.loc[1, "pre_close_day"] = t.loc[1, "reaction_day"]
    with pytest.raises(F.LeakageError, match="not before reaction_day"):
        F.assert_no_leakage(t)


def minimal_row(release: str, last: str) -> pd.DataFrame:
    """Just the columns assert_no_leakage needs: a release timestamp and the latest data date used."""
    next_day = (pd.Timestamp(last) + pd.Timedelta(days=1)).date().isoformat()
    return pd.DataFrame([{"event_id": "X_1", "release_ts_et": release, "release_date_et": release[:10],
                          "pre_close_day": last, "reaction_day": next_day, "max_feature_date": last}])


@pytest.mark.parametrize("release,last,leaks", [
    ("2023-05-04T16:05:00-04:00", "2023-05-04", False),   # after the close, same-day data
    ("2023-05-04T16:00:00-04:00", "2023-05-04", False),   # exactly at the close: the close is public
    ("2023-05-04T15:59:59-04:00", "2023-05-04", True),    # one second before the close
    ("2023-05-04T09:00:00-04:00", "2023-05-03", False),   # pre-market, previous close
    ("2023-05-04T09:00:00-04:00", "2023-05-04", True),    # pre-market but uses that day's close
    ("2023-03-10T16:05:00-05:00", "2023-03-10", False),   # EST, day before the DST switch
    ("2023-03-10T15:55:00-05:00", "2023-03-10", True),
    ("2023-03-13T16:05:00-04:00", "2023-03-13", False),   # EDT, day after the switch
    ("2023-03-13T15:55:00-04:00", "2023-03-13", True),
    ("2023-11-24T13:10:00-05:00", "2023-11-24", False),   # day after Thanksgiving closes at 13:00
    ("2023-11-24T12:30:00-05:00", "2023-11-24", True),
    ("2023-11-23T10:00:00-05:00", "2023-11-22", False),   # Thanksgiving Day: last close was Nov 22
])
def test_assert_no_leakage_close_time_boundaries(release, last, leaks):
    row = minimal_row(release, last)
    if leaks:
        with pytest.raises(F.LeakageError):
            F.assert_no_leakage(row)
    else:
        F.assert_no_leakage(row)


def test_assert_no_leakage_accepts_a_previous_event_reacting_exactly_on_the_pre_close_day():
    t = clean_table()
    t.loc[4, "prev_event_reaction_day"] = t.loc[4, "pre_close_day"]        # reacted on the last closed session
    F.assert_no_leakage(t)
    t.loc[4, "prev_event_reaction_day"] = t.loc[4, "reaction_day"]         # one session later: not public yet
    with pytest.raises(F.LeakageError, match="previous-event"):
        F.assert_no_leakage(t)


def row(release: str, pre_close: str, reaction: str, last: str | None = None) -> pd.DataFrame:
    """One table row with explicit release / pre-close / reaction / latest-feature dates."""
    return pd.DataFrame([{"event_id": "X_1", "release_ts_et": release, "release_date_et": release[:10],
                          "pre_close_day": pre_close, "reaction_day": reaction,
                          "max_feature_date": pre_close if last is None else last}])


def test_assert_no_leakage_checks_the_session_definitions_against_the_release_time():
    F.assert_no_leakage(row("2023-05-04T09:00:00-04:00", "2023-05-03", "2023-05-04"), CAL)      # pre-market
    F.assert_no_leakage(row("2023-05-04T16:05:00-04:00", "2023-05-04", "2023-05-05"), CAL)      # after the close
    # pre_close_day is the release day itself although the release came before that day's close
    with pytest.raises(F.LeakageError, match="pre_close_day closes after the release"):
        F.assert_no_leakage(row("2023-05-04T09:00:00-04:00", "2023-05-04", "2023-05-05", last="2023-05-03"), CAL)
    # reaction_day closed before the release (an after-close release placed on its own day)
    with pytest.raises(F.LeakageError, match="reaction_day closes before the release"):
        F.assert_no_leakage(row("2023-05-04T16:05:00-04:00", "2023-05-03", "2023-05-04"), CAL)
    # windows end two sessions before the reaction day: no look-ahead, but not the documented pre_close_day
    with pytest.raises(F.LeakageError, match="not the session before reaction_day"):
        F.assert_no_leakage(row("2023-05-03T16:05:00-04:00", "2023-05-02", "2023-05-04"), CAL)


def test_assert_no_leakage_checks_max_feature_date_against_pre_close_day_and_the_release_date():
    # the latest data date is after pre_close_day although its close precedes the release
    with pytest.raises(F.LeakageError, match="max_feature_date is after pre_close_day"):
        F.assert_no_leakage(row("2023-05-04T09:00:00-04:00", "2023-05-02", "2023-05-04", last="2023-05-03"))
    # release_date_et must be the New York date of the timestamp (a UTC date would be one day off)
    r = row("2023-05-03T20:30:00-04:00", "2023-05-03", "2023-05-04")
    F.assert_no_leakage(r)
    r["release_date_et"] = "2023-05-04"                                    # the UTC calendar date of 00:30Z
    with pytest.raises(F.LeakageError, match="New York date"):
        F.assert_no_leakage(r)
    r = row("2023-05-03T20:30:00-04:00", "2023-05-03", "2023-05-04")
    r["release_ts_et"] = np.nan
    with pytest.raises(F.LeakageError, match="release_ts_et missing"):
        F.assert_no_leakage(r)


def test_assert_no_leakage_accepts_real_style_rows_on_both_sides_of_a_dst_change():
    for release, pc, rd in [("2023-03-10T16:05:00-05:00", "2023-03-10", "2023-03-13"),     # Friday EST -> Monday EDT
                            ("2023-03-13T08:00:00-04:00", "2023-03-10", "2023-03-13"),
                            ("2023-11-03T16:05:00-04:00", "2023-11-03", "2023-11-06"),     # Friday EDT -> Monday EST
                            ("2023-11-06T08:00:00-05:00", "2023-11-03", "2023-11-06")]:
        F.assert_no_leakage(row(release, pc, rd), CAL)


# ------------------------------------------- features that are copied from labels.csv (sigma, beta)
def test_label_sourced_features_end_at_pre_close_and_two_sessions_before_the_reaction_day():
    """sigma20, sigma60 and beta250 are features but are computed by src.labels, outside this module's windows.

    Re-price the days from a chosen session onward and see which label columns move: a shock starting on the
    reaction day must change the move only; one on pre_close_day changes sigma but not beta (the beta window
    ends two sessions before the reaction day); one a session earlier changes beta.
    """
    from src.labels import label_event
    rng = np.random.default_rng(42)

    def bars(adj: np.ndarray) -> pd.DataFrame:
        df = pd.DataFrame({"open": adj * 0.999, "high": adj * 1.01, "low": adj * 0.99, "close": adj,
                           "volume": 1e6, "adjClose": adj}, index=SESSIONS)
        df["ret"] = df["adjClose"].pct_change()
        return df

    stock = 100 * np.cumprod(1 + rng.normal(0.0005, 0.02, N))
    index = 50 * np.cumprod(1 + rng.normal(0.0004, 0.01, N))
    ev = pd.Series(event("AAA", 300))                                   # after close: pre-close 300, reaction 301
    pc, rd = pd.Timestamp(ev["pre_close_day"]), pd.Timestamp(ev["reaction_day"])
    assert SESSIONS.get_loc(rd) == SESSIONS.get_loc(pc) + 1
    base = label_event(ev, bars(stock), bars(index), CAL)
    assert base["label_status"] == "ok" and base["beta_n"] == 250

    def shocked(first_day: pd.Timestamp) -> dict:
        """Labels after multiplying both price paths by random noise from `first_day` onward."""
        noise = lambda: np.cumprod(np.where(SESSIONS >= first_day, 1 + rng.normal(0, 0.3, N), 1.0))
        return label_event(ev, bars(stock * noise()), bars(index * noise()), CAL)

    after = shocked(rd)
    assert after["move"] != pytest.approx(base["move"])                 # the shock is real ...
    for col in ("sigma20", "sigma60", "beta250"):
        assert after[col] == pytest.approx(base[col]), col              # ... but invisible to the feature columns
    at_pc = shocked(pc)
    assert at_pc["sigma20"] != pytest.approx(base["sigma20"]) and at_pc["sigma60"] != pytest.approx(base["sigma60"])
    assert at_pc["beta250"] == pytest.approx(base["beta250"])
    before_pc = shocked(SESSIONS[SESSIONS.get_loc(pc) - 1])
    assert before_pc["beta250"] != pytest.approx(base["beta250"])


def test_assert_no_leakage_rejects_a_target_registered_as_a_feature(monkeypatch):
    table = clean_table()
    monkeypatch.setattr(F, "FEATURE_COLUMNS", F.FEATURE_COLUMNS + ["abs_move"])
    with pytest.raises(F.LeakageError, match="targets listed as features"):
        F.assert_no_leakage(table)


def test_missing_reaction_or_pre_close_day_is_an_error_not_a_look_ahead():
    ev = history_frame([event("AAA", 100 + 25 * k) for k in range(6)], [0.1] * 6)
    ev.loc[3, "pre_close_day"] = None             # a NaT would sort after every date and so see all later events
    with pytest.raises(ValueError, match="missing"):
        F.prior_event_features(ev)
