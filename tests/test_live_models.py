"""Live predictions from frozen models: live_features, load_frozen, predict(model != B0), predict_all.

The risk these tests guard against is train/serve skew and look-ahead in the live path: the
live feature rows must be built exactly like the model table's rows (same functions, same
windows), must never read a price after the as-of close, and a frozen model must never
predict from features the live builder cannot compute.

Synthetic world: two companies (AAA with 10 past events, NEW with 2) and QQQ on the real NYSE
calendar, random-walk prices from a seeded generator. The real-data parity test at the end
compares live_features with data/processed/model_table.csv and is skipped without that file.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import numpy as np
import pandas as pd
import pytest

from src import features as F
from src import live
from src import models as M
from src.tradingcal import TradingCalendar

START, END = date(2023, 1, 3), date(2026, 11, 13)


def random_prices(cal: TradingCalendar, seed: int, start=START, end=END) -> pd.DataFrame:
    """Tiingo-like frame (as src.labels.load_prices returns it) on the calendar's sessions."""
    days = pd.DatetimeIndex([d for d in cal.sessions if start <= d <= end])
    rng = np.random.default_rng(seed)
    close = 100 * np.cumprod(1 + rng.normal(0, 0.015, len(days)))
    vol = rng.integers(1_000_000, 3_000_000, len(days)).astype(float)
    p = pd.DataFrame({"close": close, "adjClose": close, "open": close * 0.999, "high": close * 1.01,
                      "low": close * 0.99, "volume": vol, "adjVolume": vol, "splitFactor": 1.0},
                     index=days)
    p.index.name = "date"
    p["ret"] = p["adjClose"].pct_change()
    return p


def history_events(cal: TradingCalendar, ticker: str, cik: int, n: int, last_rd: date) -> pd.DataFrame:
    """n labelled after-close events, one per ~63 sessions, the last reacting on `last_rd`."""
    rows = []
    for k in range(n):
        rd = cal.offset(last_rd, -63 * (n - 1 - k))
        pc = cal.prev_session(rd)
        rows.append({"ticker": ticker, "cik": cik, "event_id": f"{ticker}_{pc:%Y%m%d}",
                     "accession": f"acc-{ticker}-{k}", "release_ts_et": f"{pc}T16:05:00-05:00",
                     "release_date_et": pc.isoformat(), "reaction_day": rd.isoformat(),
                     "pre_close_day": pc.isoformat(), "label_status": "ok",
                     "abs_move": 0.01 * (k + 1), "abs_abnormal_move": 0.008 * (k + 1),
                     "surprise_pct": 5.0 + k, "event_source": "sec"})
    return pd.DataFrame(rows)


@pytest.fixture
def world(tmp_path, monkeypatch, cal):
    """Prices, universe, history and empty optional inputs, all redirected to tmp_path."""
    prices = {"AAA": random_prices(cal, 1), "NEW": random_prices(cal, 2), "QQQ": random_prices(cal, 3)}
    config = tmp_path / "config"
    config.mkdir()
    pd.DataFrame([{"ticker": "AAA", "cik": 1, "sic": 7372, "in_ndxt_2026_05_01": 1},
                  {"ticker": "NEW", "cik": 2, "sic": 2834, "in_ndxt_2026_05_01": 0}]
                 ).to_csv(config / "universe.csv", index=False)
    monkeypatch.setattr(live, "CONFIG", config)
    monkeypatch.setattr(live, "load_prices", lambda t: prices[t].copy() if t in prices else None)
    for name in ("VIX_PATH", "NDX_PATH", "PRESS_PATH"):
        monkeypatch.setattr(F, name, tmp_path / f"missing_{name}.csv")
    monkeypatch.setattr(F, "AV_DIR", tmp_path / "no_av")
    history = pd.concat([history_events(cal, "AAA", 1, 10, date(2026, 8, 6)),
                         history_events(cal, "NEW", 2, 2, date(2026, 8, 6))], ignore_index=True)
    return {"prices": prices, "history": history, "cal": cal}


def upcoming(cal, *reports) -> pd.DataFrame:
    """The live calendar frame for (ticker, report date, session) triples."""
    return pd.DataFrame([{"ticker": t, "report_date": d, "expected_session": s,
                          "session_source": "av_calendar",
                          "expected_reaction_day": cal.reaction_day_from_session(d, s),
                          "fiscal_period_end": "2026-09-30"} for t, d, s in reports])


# ------------------------------------------------------------------------- as-of rule
@pytest.mark.parametrize("now, expected", [
    (datetime(2026, 11, 17, 19, 37, tzinfo=timezone.utc), date(2026, 11, 16)),   # 14:37 ET Tue: Monday's close
    (datetime(2026, 11, 17, 22, 0, tzinfo=timezone.utc), date(2026, 11, 17)),    # 17:00 ET: today's
    (datetime(2026, 11, 21, 23, 0, tzinfo=timezone.utc), date(2026, 11, 20)),    # Saturday evening: Friday's
    (datetime(2026, 11, 26, 23, 0, tzinfo=timezone.utc), date(2026, 11, 25)),    # Thanksgiving evening
])
def test_prediction_asof_is_the_latest_close_that_can_be_loaded(cal, now, expected):
    assert live.prediction_asof(now, cal) == expected


# ------------------------------------------------------------------------- live_features
def test_live_features_never_read_a_price_after_the_asof_close(world):
    cal, prices = world["cal"], world["prices"]
    up = upcoming(cal, ("AAA", date(2026, 11, 12), "after_close"))
    before = live.live_features(up, world["history"], cal, date(2026, 11, 10))
    # Wreck every bar after the as-of close: nothing may change.
    for t in ("AAA", "QQQ"):
        late = prices[t].index > pd.Timestamp("2026-11-10")
        prices[t].loc[late, ["close", "adjClose", "adjVolume", "volume"]] *= 7.0
        prices[t]["ret"] = prices[t]["adjClose"].pct_change()
    after = live.live_features(up, world["history"], cal, date(2026, 11, 10))
    pd.testing.assert_frame_equal(before, after)
    assert before.at[0, "asof_close_date"] == "2026-11-10"


def test_live_feature_values_follow_the_model_table_definitions(world):
    cal, p, q = world["cal"], world["prices"]["AAA"], world["prices"]["QQQ"]
    up = upcoming(cal, ("AAA", date(2026, 11, 12), "after_close"))
    f = live.live_features(up, world["history"], cal, date(2026, 11, 10)).iloc[0]
    pc = pd.Timestamp("2026-11-10")
    upto = p.loc[:pc]
    assert f["sigma20"] == pytest.approx(upto["ret"].iloc[-20:].std(ddof=1))
    assert f["sigma60"] == pytest.approx(upto["ret"].iloc[-60:].std(ddof=1))
    assert f["runup20"] == pytest.approx(upto["adjClose"].iloc[-1] / upto["adjClose"].iloc[-21] - 1)
    assert f["mom60"] == pytest.approx(upto["adjClose"].iloc[-1] / upto["adjClose"].iloc[-61] - 1)
    assert f["vol_ratio_5_60"] == pytest.approx(upto["adjVolume"].iloc[-5:].mean() / upto["adjVolume"].iloc[-60:].mean())
    rd = cal.reaction_day_from_session(date(2026, 11, 12), "after_close")      # Nov 13
    beta_end = pd.Timestamp(cal.offset(rd, -2))                                # Nov 11 -> capped at Nov 10
    y = p.loc[:min(beta_end, pc), "ret"].iloc[-250:]
    both = pd.concat([y, q["ret"]], axis=1, join="inner").dropna()
    assert f["beta250"] == pytest.approx(np.cov(both.iloc[:, 1], both.iloc[:, 0], ddof=1)[0, 1]
                                         / np.var(both.iloc[:, 1], ddof=1))
    assert f["qqq_ret20"] == pytest.approx(q.loc[:pc, "adjClose"].iloc[-1] / q.loc[:pc, "adjClose"].iloc[-21] - 1)
    moves = world["history"].query("ticker == 'AAA'")["abs_move"].to_numpy()
    assert f["hist_mean8"] == pytest.approx(moves[-8:].mean()) and f["hist_max4"] == pytest.approx(moves[-4:].max())
    assert f["hist_mean4"] == pytest.approx(moves[-4:].mean()) and f["n_prior_events"] == 10
    assert f["hist_abs_surprise4"] == pytest.approx(np.mean([11, 12, 13, 14]))
    assert f["sess_after_close"] == 1 and f["sess_pre_market"] == 0 and f["weekday"] == 4    # reacts Friday
    assert f["month"] == 11 and f["tech"] == 1 and f["sic2"] == 73 and f["short_history"] == 0
    assert np.isnan(f["vix_close"]) and np.isnan(f["prev_ai_rate_per_1k"])                  # inputs absent
    for c in live.LIVE_UNSUPPORTED:
        assert np.isnan(f[c])


def test_history_only_counts_events_known_by_the_asof_close(world, cal):
    """An event reacting the session after the as-of close is not history yet (EDGE_CASES D.22)."""
    hist = world["history"]
    extra = hist[hist["ticker"] == "AAA"].iloc[[-1]].copy()
    extra["event_id"], extra["reaction_day"], extra["abs_move"] = "AAA_extra", "2026-11-11", 0.9
    extra["pre_close_day"] = extra["release_date_et"] = "2026-11-10"
    up = upcoming(cal, ("AAA", date(2026, 11, 12), "after_close"))
    f10 = live.live_features(up, pd.concat([hist, extra], ignore_index=True), cal, date(2026, 11, 10)).iloc[0]
    f11 = live.live_features(up, pd.concat([hist, extra], ignore_index=True), cal, date(2026, 11, 11)).iloc[0]
    assert f10["n_prior_events"] == 10 and f10["hist_max4"] < 0.9
    assert f11["n_prior_events"] == 11 and f11["hist_max4"] == pytest.approx(0.9)


def test_alpha_vantage_events_never_double_a_company_that_has_sec_events(world, cal, tmp_path, monkeypatch):
    """GOOG and GOOGL share Alphabet's CIK; GOOG's Alpha Vantage events must not join GOOGL's SEC history."""
    hist = world["history"]
    av = hist[hist["ticker"] == "AAA"].copy()
    av["ticker"], av["event_source"], av["abs_move"] = "AAB", "av", 0.5        # same CIK 1, other ticker
    av["event_id"] = av["event_id"].str.replace("AAA", "AAB")
    up = upcoming(cal, ("AAA", date(2026, 11, 12), "after_close"))
    plain = live.live_features(up, hist, cal, date(2026, 11, 10)).iloc[0]
    mixed = live.live_features(up, pd.concat([hist, av], ignore_index=True), cal, date(2026, 11, 10)).iloc[0]
    assert mixed["n_prior_events"] == plain["n_prior_events"] == 10
    assert mixed["hist_mean8"] == pytest.approx(plain["hist_mean8"])
    # a company with only Alpha Vantage events keeps them (ARM, PDD ...)
    only_av = hist[hist["ticker"] == "NEW"].assign(event_source="av")
    f = live.live_features(upcoming(cal, ("NEW", date(2026, 11, 12), "after_close")), only_av, cal,
                           date(2026, 11, 10)).iloc[0]
    assert f["n_prior_events"] == 2


def test_short_history_and_missing_prices_are_flagged(world, cal):
    up = upcoming(cal, ("NEW", date(2026, 11, 12), "after_close"), ("ZZZ", date(2026, 11, 12), "pre_market"))
    f = live.live_features(up, world["history"], cal, date(2026, 11, 10))
    assert f.at[0, "short_history"] == 1 and f.at[0, "n_prior_events"] == 2 and f.at[0, "has_price_row"] == 1
    assert f.at[1, "has_price_row"] == 0 and pd.isna(f.at[1, "asof_close_date"]) and np.isnan(f.at[1, "sigma20"])


def test_live_features_of_an_empty_calendar_is_an_empty_frame(world, cal):
    out = live.live_features(upcoming(cal).reindex(columns=["ticker", "report_date", "expected_session",
                                                             "expected_reaction_day"]),
                             world["history"], cal, date(2026, 11, 10))
    assert out.empty and "sigma20" in out.columns


# ------------------------------------------------------------------------- frozen models in predict()
def training_table(n: int = 400, seed: int = 0) -> pd.DataFrame:
    """A small model table with every column prepare_table needs (all events in 2015-2019)."""
    rng = np.random.default_rng(seed)
    rel = pd.to_datetime("2015-01-05") + pd.to_timedelta(rng.integers(0, 365 * 5, n), unit="D")
    t = pd.DataFrame({c: rng.normal(0.03, 0.01, n) for c in M.FEATURE_SETS["full"]})
    t["sess_pre_market"] = rng.integers(0, 2, n)
    t["sess_intraday"] = 0
    t["sess_after_close"] = 1 - t["sess_pre_market"]
    t["abs_move"] = (0.5 * t["hist_mean8"] + 2 * t["sigma20"] + rng.normal(0, 0.01, n)).abs()
    t["event_id"] = [f"T{i}_{d:%Y%m%d}" for i, d in enumerate(rel)]
    t["ticker"], t["cik"] = "T", 1
    t["release_date_et"] = rel.strftime("%Y-%m-%d")
    t["reaction_day"] = (rel + pd.Timedelta(days=1)).strftime("%Y-%m-%d")
    t["split"] = F.assign_split(t["release_date_et"])
    t["session"], t["intraday"], t["timing_conflict"], t["short_history"] = "after_close", 0, 0, 0
    t["big_move"] = (t["abs_move"] > 2 * t["sigma20"]).astype(int)
    t["abs_abnormal_move"] = t["abs_move"]
    return t


@pytest.fixture
def frozen_v0(tmp_path, monkeypatch):
    """A v0 linear model frozen into a temp models/ folder and registered as LIVE_MODELS' v0."""
    models_dir = tmp_path / "models"
    monkeypatch.setattr(M, "MODELS_DIR", models_dir)
    M.freeze("v0-test", M.ModelSpec("linear", "v0"), "2019-12-31", table=training_table(), models_dir=models_dir)
    monkeypatch.setattr(live, "LIVE_MODELS", (("B0", "b0-2026-11-04"), ("v0", "v0-test")))
    return models_dir


@pytest.fixture
def sandbox(world, tmp_path, monkeypatch, cal):
    """predict() redirected to temp files, with the synthetic world as its history and prices."""
    live_dir, processed = tmp_path / "live", tmp_path / "processed"
    live_dir.mkdir(), processed.mkdir()
    (processed / "events.csv").write_text("ticker\nAAA\n")
    state = {"upcoming": pd.DataFrame(), "predictions": live_dir / "predictions.csv"}
    monkeypatch.setattr(live, "LIVE", live_dir)
    monkeypatch.setattr(live, "PREDICTIONS", state["predictions"])
    monkeypatch.setattr(live, "PROCESSED", processed)
    monkeypatch.setattr(live, "SEC_FILINGS", tmp_path / "item202_filings.csv")     # none unless a test writes it
    state["filings"] = tmp_path / "item202_filings.csv"
    monkeypatch.setattr(live.TradingCalendar, "from_prices", classmethod(lambda c, *a, **k: cal))
    monkeypatch.setattr(live, "history_table", lambda c: (world["history"], pd.DataFrame()))
    monkeypatch.setattr(live, "live_calendar", lambda c, e, a: state["upcoming"])
    return state


def test_frozen_model_prediction_equals_the_pipeline_on_the_live_features(sandbox, frozen_v0, world, cal):
    sandbox["upcoming"] = upcoming(cal, ("AAA", date(2026, 11, 12), "after_close"),
                                   ("NEW", date(2026, 11, 12), "after_close"))
    now = datetime(2026, 11, 11, 23, 0, tzinfo=timezone.utc)                  # 18:00 ET: Nov 11 close usable
    out = live.predict("v0", "v0-test", now_utc=now).set_index("ticker")
    pipe, meta = M.load("v0-test", frozen_v0)
    feats = live.live_features(sandbox["upcoming"], world["history"], cal, date(2026, 11, 11))
    expected = M.predict_spec(M.ModelSpec.from_dict(meta["spec"]), pipe, feats.iloc[[0]])[0]
    assert out.at["AAA", "predicted_abs_move"] == pytest.approx(round(expected, 6))
    assert out.at["AAA", "asof_close_date"] == "2026-11-11" and out.at["AAA", "n_history_events"] == 8
    assert out.at["AAA", "sigma20_asof"] == pytest.approx(round(feats.at[0, "sigma20"], 6))
    assert out.at["AAA", "predicted_big_move"] == int(expected > 2 * feats.at[0, "sigma20"])
    assert out.at["AAA", "prediction_id"] == "AAA_20261112_v0_v0-test"
    # NEW has 2 earlier events: the model never trained on such rows, so no prediction (not a zero)
    assert out.at["NEW", "predicted_abs_move"] == "" or pd.isna(out.at["NEW", "predicted_abs_move"])
    assert "short history" in out.at["NEW", "notes"]


def test_frozen_model_respects_the_release_guard_and_never_duplicates(sandbox, frozen_v0, cal, capsys):
    sandbox["upcoming"] = upcoming(cal, ("AAA", date(2026, 11, 12), "after_close"))
    late = datetime(2026, 11, 12, 21, 0, tzinfo=timezone.utc)                 # 16:00 ET on the report day
    assert live.predict("v0", "v0-test", now_utc=late).empty and "v0: not predicted" in capsys.readouterr().err
    early = datetime(2026, 11, 12, 15, 0, tzinfo=timezone.utc)
    assert len(live.predict("v0", "v0-test", now_utc=early)) == 1
    assert live.predict("v0", "v0-test", now_utc=early + timedelta(hours=1)).empty     # one per event and version
    assert len(pd.read_csv(sandbox["predictions"])) == 1


def test_a_lagging_price_file_is_noted_on_the_prediction(sandbox, world, cal):
    """WBD was predicted from a close a month old without a word: the row now says so."""
    sandbox["upcoming"] = upcoming(cal, ("AAA", date(2026, 11, 12), "after_close"))
    now = datetime(2026, 11, 11, 23, 0, tzinfo=timezone.utc)                  # as-of close: Nov 11
    assert live.predict("B0", "b0-2026-11-04", dry_run=True, now_utc=now).at[0, "notes"] == ""
    world["prices"]["AAA"] = world["prices"]["AAA"].loc[:"2026-11-04"]       # 5 sessions behind
    row = live.predict("B0", "b0-2026-11-04", dry_run=True, now_utc=now).iloc[0]
    assert row["asof_close_date"] == "2026-11-04"
    assert row["notes"] == "price file ends 2026-11-04 (5 sessions before 2026-11-11)"


def test_a_report_already_out_on_sec_is_never_predicted_whatever_the_calendar_says(sandbox, cal, capsys):
    """The AV calendar says Nov 20, but AAA's 8-K came on Nov 18: a run on Nov 19 must not predict it.
    An 8-K from the previous quarter (more than 45 days back) does not block the next report, and a
    filing accepted after the run cannot either."""
    sandbox["upcoming"] = upcoming(cal, ("AAA", date(2026, 11, 20), "after_close"))
    now = datetime(2026, 11, 19, 19, 37, tzinfo=timezone.utc)
    sandbox["filings"].write_text("cik,acceptance_utc\n1,2026-08-06T20:05:00Z\n1,2026-11-19T21:00:00Z\n")
    assert len(live.predict("B0", "b0-2026-11-04", dry_run=True, now_utc=now)) == 1
    sandbox["filings"].write_text("cik,acceptance_utc\n1,2026-08-06T20:05:00Z\n1,2026-11-18T21:05:00Z\n")
    assert live.predict("B0", "b0-2026-11-04", now_utc=now).empty
    assert "AAA 2026-11-20 (already released: SEC 8-K 2026-11-18 16:05 ET)" in capsys.readouterr().err
    assert not sandbox["predictions"].exists()


def test_a_frozen_model_with_unsupported_features_is_refused(sandbox, tmp_path, monkeypatch, cal):
    models_dir = tmp_path / "models_full"
    monkeypatch.setattr(M, "MODELS_DIR", models_dir)
    M.freeze("full-test", M.ModelSpec("linear", "full"), "2019-12-31", table=training_table(), models_dir=models_dir)
    sandbox["upcoming"] = upcoming(cal, ("AAA", date(2026, 11, 12), "after_close"))
    with pytest.raises(ValueError, match="cannot compute yet"):
        live.predict("full", "full-test", now_utc=datetime(2026, 11, 12, 15, 0, tzinfo=timezone.utc))
    assert not sandbox["predictions"].exists()


def test_predict_all_runs_b0_then_each_frozen_model(sandbox, frozen_v0, cal):
    sandbox["upcoming"] = upcoming(cal, ("AAA", date(2026, 11, 12), "after_close"))
    out = live.predict_all(now_utc=datetime(2026, 11, 12, 15, 0, tzinfo=timezone.utc))
    assert list(out["model"]) == ["B0", "v0"] and list(out["model_version"]) == ["b0-2026-11-04", "v0-test"]


def test_predict_all_skips_a_model_that_is_not_frozen_yet(sandbox, tmp_path, monkeypatch, cal, capsys):
    monkeypatch.setattr(M, "MODELS_DIR", tmp_path / "empty_models")
    sandbox["upcoming"] = upcoming(cal, ("AAA", date(2026, 11, 12), "after_close"))
    out = live.predict_all(now_utc=datetime(2026, 11, 12, 15, 0, tzinfo=timezone.utc))
    assert list(out["model"]) == ["B0"] and "not frozen yet" in capsys.readouterr().err


def test_predict_all_still_registers_b0_when_a_frozen_model_is_broken(sandbox, frozen_v0, cal):
    (frozen_v0 / "v0-test.joblib").write_bytes(b"tampered")                  # hash check fails on load
    sandbox["upcoming"] = upcoming(cal, ("AAA", date(2026, 11, 12), "after_close"))
    with pytest.raises(RuntimeError, match="v0 v0-test"):
        live.predict_all(now_utc=datetime(2026, 11, 12, 15, 0, tzinfo=timezone.utc))
    assert list(pd.read_csv(sandbox["predictions"])["model"]) == ["B0"]


def test_cli_defaults_to_every_live_model(monkeypatch):
    seen = {}
    monkeypatch.setattr(live, "predict_all", lambda dry, h: seen.setdefault("all", (dry, h)) and pd.DataFrame(
        columns=live.PRED_FIELDS))
    live.main(["predict", "--dry-run"])
    assert seen["all"] == (True, 1)


def test_cli_single_model_takes_its_version_from_live_models(monkeypatch):
    seen = {}

    def fake(model, version, dry, horizon):
        seen["args"] = (model, version)
        return pd.DataFrame(columns=live.PRED_FIELDS)
    monkeypatch.setattr(live, "predict", fake)
    live.main(["predict", "--model", "v0"])
    assert seen["args"] == ("v0", dict(live.LIVE_MODELS)["v0"])


# ------------------------------------------------------------------------- real data: no train/serve skew
TABLE = F.TABLE_PATH
PARITY_COLUMNS = (M.FEATURE_SETS["v0"]
                  + ["n_prior_events", "hist_mean_abn8", "days_since_prev_event", "hist_abs_surprise4",
                     "vix_close", "qqq_ret20", "ndx_vol20", "weekday", "month", "fiscal_q", "tech", "sic2",
                     "prev_ai_rate_per_1k", "prev_n_words"])


@pytest.mark.skipif(not TABLE.exists(), reason="needs data/processed/model_table.csv (python -m src.features)")
def test_live_features_reproduce_the_model_table_on_real_events():
    """Past events replayed through the live path, as of their own pre-close day, give the table's values.

    This is the check that the live model sees the inputs it was trained on: every feature the live
    builder supports, for a sample of 2025-2026 events of every session type.
    """
    cal = TradingCalendar.from_prices()
    table = pd.read_csv(TABLE)
    # The live path reads the raw Alpha Vantage files directly, the table only when it is rebuilt,
    # so a new AV history (24 a day until every ticker is in) makes the two disagree on fiscal_q
    # until data/processed is rebuilt. Say so plainly (an expected failure, so CI stays green while
    # the rebuild waits for the last AV histories) instead of failing on a feature mismatch.
    fye_now = F.load_fye_months(sorted(table["ticker"].unique()))
    built_without = table.groupby("ticker")["fiscal_q"].apply(lambda s: s.isna().all())
    stale = sorted(t for t in fye_now if built_without.get(t, False))
    if stale:
        pytest.xfail(f"data/processed is older than data/raw/earnings_av ({len(stale)} tickers have a new "
                    f"Alpha Vantage history: {', '.join(stale)}). Rebuild it: python -m src.events, python -m src.labels, "
                    "python -m src.fundamentals, python -m src.features")
    events = pd.read_csv(F.PROCESSED / "events.csv").set_index("event_id")
    recent = table[table["release_date_et"] >= "2025-01-01"]
    sample = pd.concat([recent[recent["session"] == s].sample(min(10, (recent["session"] == s).sum()),
                                                               random_state=42)
                        for s in ("pre_market", "intraday", "after_close")])
    history, _ = live.history_table(cal)
    for _, e in sample.iterrows():
        up = pd.DataFrame([{"ticker": e["ticker"], "report_date": date.fromisoformat(e["release_date_et"]),
                            "expected_session": e["session"],
                            "expected_reaction_day": date.fromisoformat(e["reaction_day"]),
                            "fiscal_period_end": events.at[e["event_id"], "fiscal_period_end"]}])
        got = live.live_features(up, history, cal, date.fromisoformat(e["pre_close_day"])).iloc[0]
        assert got["asof_close_date"] == e["pre_close_day"], e["event_id"]
        for c in PARITY_COLUMNS:
            want, have = float(e[c]), float(got[c])
            assert (np.isnan(want) and np.isnan(have)) or have == pytest.approx(want, rel=1e-9, abs=1e-12), \
                f"{e['event_id']} {c}: table {want}, live {have}"
