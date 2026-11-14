"""API v1 (app/api/v1): live outcomes and scoring, the other payloads, the contract and the static copy.

Sections 1-4 test the builders on small hand-made fixtures (no price or option files). Sections 5-8 run
the real committed data through the real router. They skip when FastAPI/pydantic/httpx are missing
(CI installs requirements.txt without them). Nothing here calls the network or starts a job.
"""
from __future__ import annotations

import json
from datetime import date, datetime, timezone

import pandas as pd
import pytest

pytest.importorskip("pydantic")
pytest.importorskip("fastapi")
pytest.importorskip("httpx")

from fastapi.testclient import TestClient  # noqa: E402

from app.api import data, publish  # noqa: E402
from app.api.v1 import cache, companies, live, models, schema, sources, surface, tables  # noqa: E402
from src.config import PROCESSED  # noqa: E402

NOW = datetime(2026, 11, 14, 15, 0, tzinfo=timezone.utc)
ENDPOINTS = {"meta": models.Meta, "live": models.LivePayload, "companies": models.CompaniesPayload,
             "events": models.EventsPayload, "validation": models.ValidationPayload,
             "surface": models.SurfacePayload, "health": models.HealthPayload}


# ======================================================================== 1. the filed reaction day
def filings(*rows) -> pd.DataFrame:
    """Item 2.02 filings in the shape of `live.load_filings`: (tickers, acceptance_utc)."""
    return pd.DataFrame({
        "tickers": [frozenset(r[0].split()) for r in rows], "accession": [f"acc{i}" for i in range(len(rows))],
        "acceptance_utc": [r[1] for r in rows],
        "accepted": [pd.Timestamp(r[1]) for r in rows]})


LOCK = pd.Timestamp("2026-11-10T18:00:00Z")


def test_cisco_filed_after_the_close_a_day_late_moves_to_the_next_session(cal):
    # Expected Wed 2026-11-11 after the close; the 8-K was accepted Thu 2026-11-12 21:06 UTC = 16:06 ET.
    f = filings(("CSCO", "2026-11-12T21:06:24Z"))
    r = live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal)
    assert r["session"] == "after_close"
    assert r["report_date"] == date(2026, 11, 12)
    assert r["reaction_day"] == date(2026, 11, 13)          # expected day was 2026-11-12


def test_a_filing_on_the_expected_day_confirms_it(cal):
    f = filings(("AMAT", "2026-11-12T21:02:46Z"))
    r = live.filed_release(f, "AMAT", date(2026, 11, 12), LOCK, cal)
    assert r["reaction_day"] == date(2026, 11, 13)


def test_pre_market_filing_reacts_the_same_day_and_a_weekend_one_rolls_to_monday(cal):
    f = filings(("CEG", "2026-11-09T11:53:11Z"), ("ZZZ", "2026-11-14T15:00:00Z"))      # Sat 10:00 ET
    lock = pd.Timestamp("2026-11-06T22:00:00Z")
    assert live.filed_release(f, "CEG", date(2026, 11, 9), lock, cal)["reaction_day"] == date(2026, 11, 9)
    assert live.filed_release(f, "ZZZ", date(2026, 11, 13), lock, cal)["reaction_day"] == date(2026, 11, 16)


def test_a_filing_accepted_before_the_lock_never_counts(cal):
    f = filings(("CSCO", "2026-11-10T17:59:59Z"))
    assert live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal) is None
    f = filings(("CSCO", "2026-11-10T18:00:00Z"))                                       # not strictly after
    assert live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal) is None


def test_a_filing_more_than_four_days_from_the_expected_date_does_not_count(cal):
    f = filings(("CSCO", "2026-11-16T21:00:00Z"))                                       # 5 days after 11-11
    assert live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal) is None
    f = filings(("CSCO", "2026-11-15T21:00:00Z"))                                       # Sunday, 4 days
    assert live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal)["reaction_day"] == date(2026, 11, 16)


def test_the_earliest_qualifying_filing_wins_and_other_tickers_are_ignored(cal):
    f = filings(("CSCO", "2026-11-13T21:00:00Z"), ("CSCO", "2026-11-12T21:06:24Z"), ("AAPL", "2026-11-11T21:00:00Z"))
    assert live.filed_release(f, "CSCO", date(2026, 11, 11), LOCK, cal)["accepted_utc"] == "2026-11-12T21:06:24Z"
    assert live.filed_release(f, "NVDA", date(2026, 11, 11), LOCK, cal) is None


def test_a_dual_class_filing_matches_either_ticker(cal):
    f = filings(("GOOG GOOGL", "2026-11-11T21:01:33Z"))             # 16:01 ET, just after the close
    assert live.filed_release(f, "GOOGL", date(2026, 11, 11), LOCK, cal)["reaction_day"] == date(2026, 11, 12)
    assert live.filed_release(f, "GOOG", date(2026, 11, 11), LOCK, cal) is not None


def test_load_filings_keeps_only_item_202_eight_ks_not_amendments(tmp_path):
    path = tmp_path / "f.csv"
    path.write_text("tickers,form,accession,acceptance_utc,items\n"
                    "AAA,8-K,a1,2026-11-05T21:00:00Z,\"2.02,9.01\"\n"
                    "BBB,8-K,a2,2026-11-05T21:00:00Z,\"5.02\"\n"
                    "CCC,8-K/A,a3,2026-11-05T21:00:00Z,\"2.02\"\n"
                    "DDD,8-K,a4,2026-11-05T21:00:00Z,\"12.02\"\n")
    f = live.load_filings(path)
    assert [set(t) for t in f["tickers"]] == [{"AAA"}]
    assert live.load_filings(tmp_path / "missing.csv").empty


def pred_frame(*rows) -> pd.DataFrame:
    cols = ["prediction_id", "created_at_utc", "model", "ticker", "report_date", "expected_session",
            "session_source", "expected_reaction_day", "asof_close_date", "predicted_abs_move",
            "predicted_big_move", "implied_move_at_prediction", "notes"]
    base = dict(created_at_utc="2026-11-10T18:00:00Z", model="B0", ticker="AAA", report_date="2026-11-11",
                expected_session="after_close", session_source="av_calendar", expected_reaction_day="2026-11-12",
                asof_close_date="2026-11-10", predicted_abs_move=0.04, predicted_big_move=0,
                implied_move_at_prediction=0.05, notes=None)
    return pd.DataFrame([{**base, **r} for r in rows], columns=cols)


class StubCloses:
    def __init__(self, series):
        self.series = series

    def get(self, ticker):
        return self.series.get(ticker)


def series(values: dict[str, float]) -> pd.Series:
    return pd.Series(list(values.values()), index=pd.to_datetime(list(values)), dtype=float)


def test_build_reports_measures_the_move_on_the_filed_day(cal):
    # Expected 11-12 (after the close on 11-11) but filed 11-12 after the close: reaction day 11-13.
    closes = StubCloses({"AAA": series({"2026-11-11": 100.0, "2026-11-12": 101.0, "2026-11-13": 94.0})})
    pred = pred_frame(dict(prediction_id="a_b0"), dict(prediction_id="a_v0", model="v0", predicted_abs_move=0.07))
    f = filings(("AAA", "2026-11-12T21:06:00Z"))
    [r] = live.build_reports(pred, cal, closes, f, {"AAA": "Alpha Inc."}, date(2026, 11, 13), ["B0", "v0"])
    assert r["reaction_day_expected"] == "2026-11-12" and r["reaction_day_filed"] == "2026-11-13"
    assert r["reaction_day"] == "2026-11-13" and r["realized_basis"] == "filing"
    assert r["realized"] == pytest.approx(abs(94.0 / 101.0 - 1))        # not the 1% of the expected day
    assert r["status"] == "scored" and r["company"] == "Alpha Inc."
    assert r["predictions"] == {"B0": 0.04, "v0": 0.07}
    assert r["filing_accepted_utc"] == "2026-11-12T21:06:00Z"


def test_build_reports_without_a_filing_uses_the_calendar_day_and_pending_status(cal):
    closes = StubCloses({"AAA": series({"2026-11-11": 100.0, "2026-11-12": 90.0})})
    pred = pred_frame(dict(prediction_id="a_b0"))
    [r] = live.build_reports(pred, cal, closes, filings(), {}, date(2026, 11, 12), ["B0", "v0"])
    assert r["realized_basis"] == "calendar" and r["reaction_day_filed"] is None and r["filing_accepted_utc"] is None
    assert r["realized"] == pytest.approx(0.10) and r["status"] == "scored"
    assert r["predictions"] == {"B0": 0.04, "v0": None}                  # v0 did not predict this report
    [late] = live.build_reports(pred, cal, StubCloses({}), filings(), {}, date(2026, 11, 12), ["B0"])
    assert late["realized"] is None and late["status"] == "bar missing"  # the market closed that day
    [future] = live.build_reports(pred, cal, StubCloses({}), filings(), {}, date(2026, 11, 11), ["B0"])
    assert future["status"] == "pending"


# ======================================================================== 2. scoring arithmetic
def report(ticker, day, realized, implied, **preds):
    return {"ticker": ticker, "report_date": "2026-11-05", "reaction_day": day, "realized": realized,
            "implied": implied, "predictions": preds}


FIXTURE = [
    report("A", "2026-11-06", 0.10, 0.06, B0=0.04, v0=0.12),      # errors: .06 .02 .04
    report("B", "2026-11-06", 0.05, 0.05, B0=0.03, v0=0.09),      # errors: .02 .04 .00
    report("C", "2026-11-09", 0.20, 0.10, B0=0.10, v0=None),      # v0 missing: excluded from common
    report("D", "2026-11-09", 0.02, None, B0=0.05, v0=0.01),      # implied missing: excluded from common
    report("E", "2026-11-10", 0.08, 0.07, B0=0.06, v0=0.10),      # errors: .02 .02 .01
    report("F", "2026-11-10", None, 0.07, B0=0.06, v0=0.10),      # not scored yet: in neither set
]


def test_scoreboard_common_set_is_the_reports_every_predictor_has():
    s = live.scoreboard(FIXTURE, ["B0", "v0"])
    assert s["keys"] == ["B0", "v0", "implied"]
    assert s["common"]["n"] == 3 and s["common"]["n_scored"] == 5
    assert s["common"]["mae"]["B0"] == pytest.approx((0.06 + 0.02 + 0.02) / 3)
    assert s["common"]["mae"]["v0"] == pytest.approx((0.02 + 0.04 + 0.02) / 3)
    assert s["common"]["mae"]["implied"] == pytest.approx((0.04 + 0.00 + 0.01) / 3)
    assert s["common"]["excluded"] == [{"ticker": "C", "report_date": "2026-11-05", "missing": ["v0"]},
                                       {"ticker": "D", "report_date": "2026-11-05", "missing": ["implied"]}]


def test_scoreboard_own_set_is_each_predictors_scored_reports():
    own = live.scoreboard(FIXTURE, ["B0", "v0"])["own"]
    assert own["B0"]["n"] == 5 and own["B0"]["mae"] == pytest.approx((0.06 + 0.02 + 0.10 + 0.03 + 0.02) / 5)
    assert own["v0"]["n"] == 4 and own["v0"]["mae"] == pytest.approx((0.02 + 0.04 + 0.01 + 0.02) / 4)
    assert own["implied"]["n"] == 4 and own["implied"]["mae"] == pytest.approx((0.04 + 0.00 + 0.10 + 0.01) / 4)


def test_scoreboard_with_nothing_scored_is_empty_not_a_crash():
    s = live.scoreboard([report("F", "2026-11-10", None, 0.07, B0=0.06)], ["B0"])
    assert s["common"]["n"] == 0 and s["common"]["mae"] == {"B0": None, "implied": None}
    assert s["own"]["B0"] == {"n": 0, "mae": None}


def test_running_error_is_cumulative_on_the_common_set_by_reaction_day():
    pts = live.running_error(FIXTURE, ["B0", "v0"])
    assert [p["reaction_day"] for p in pts] == ["2026-11-06", "2026-11-10"]   # 11-09 has no common report
    assert [p["n"] for p in pts] == [2, 3]
    assert pts[0]["mae"]["B0"] == pytest.approx((0.06 + 0.02) / 2)
    assert pts[0]["mae"]["v0"] == pytest.approx((0.02 + 0.04) / 2)
    assert pts[0]["mae"]["implied"] == pytest.approx((0.04 + 0.00) / 2)
    assert pts[1]["mae"]["B0"] == pytest.approx((0.06 + 0.02 + 0.02) / 3)
    last = live.scoreboard(FIXTURE, ["B0", "v0"])["common"]["mae"]
    assert pts[-1]["mae"] == pytest.approx(last)                              # the curve ends at the scoreboard


def test_running_error_uses_the_filed_reaction_day():
    rows = [{**report("A", "2026-11-13", 0.1, 0.1, B0=0.1), "reaction_day_expected": "2026-11-12"}]
    assert [p["reaction_day"] for p in live.running_error(rows, ["B0"])] == ["2026-11-13"]


# ======================================================================== 3. companies and the surface
def test_price_path_is_indexed_to_the_pre_report_close_with_gaps_as_null(cal):
    rd = date(2026, 11, 6)                       # reaction day (after-close report on Thu 11-05)
    days = [cal.offset(rd, k) for k in companies.PATH_DAYS]
    values = {d.isoformat(): 50.0 for d in days}
    values[cal.offset(rd, -1).isoformat()] = 40.0        # pre-report close = 100 after indexing
    values[rd.isoformat()] = 44.0                         # +10 %
    del values[cal.offset(rd, 3).isoformat()]            # a missing bar
    out = companies.price_path(series(values), cal, rd)
    assert len(out) == len(companies.PATH_DAYS) == 26 and companies.PATH_DAYS[0] == -20 and companies.PATH_DAYS[-1] == 5
    assert out[companies.PATH_DAYS.index(-1)] == 100.0
    assert out[companies.PATH_DAYS.index(0)] == pytest.approx(110.0)
    assert out[companies.PATH_DAYS.index(3)] is None
    assert out[companies.PATH_DAYS.index(-20)] == pytest.approx(125.0)
    assert companies.price_path(None, cal, rd) == [None] * 26
    no_base = series({k: v for k, v in values.items() if k != cal.offset(rd, -1).isoformat()})
    assert companies.price_path(no_base, cal, rd) == [None] * 26


def test_theoretical_tier_rejects_a_strike_far_from_the_forward():
    chain = pd.DataFrame({"root": "AAA", "expiry": "2026-11-20", "cp": ["C", "P"], "strike": 100.0,
                          "bid": 1.0, "ask": 1.1, "theo": [3.0, 2.0]})
    out = surface.theo_move(chain, date(2026, 11, 16), 100.0, "AAA")
    assert out["implied_move"] == pytest.approx(5.0 / 101.0)                  # (3 + 2) / (100 + 3 - 2)
    far = chain.assign(theo=[30.0, 2.0])                                       # forward 128: strike 22 % away
    assert "implied_move" not in surface.theo_move(far, date(2026, 11, 16), 100.0, "AAA")
    assert "implied_move" not in surface.theo_move(chain, date(2026, 11, 23), 100.0, "AAA")      # no such expiry
    assert surface.theo_move(chain, date(2026, 11, 16), float("nan"), "AAA")["note"] == "no valid spot price"


# ======================================================================== 4. caches
def test_cached_serves_the_last_good_value_when_a_rebuild_fails():
    calls = {"n": 0, "fail": False}

    def build():
        calls["n"] += 1
        if calls["fail"]:
            raise RuntimeError("boom")
        return calls["n"]

    c = cache.Cached(build, ttl=0.0)
    assert c.get() == 1
    calls["fail"] = True
    assert c.get() == 1                      # the failed rebuild serves the old value
    calls["fail"] = False
    c.invalidate()
    assert c.get() == 3


def test_cached_repeats_the_error_briefly_instead_of_rebuilding_each_request():
    calls = {"n": 0}

    def build():
        calls["n"] += 1
        raise RuntimeError("nothing yet")

    c = cache.Cached(build, ttl=30.0)
    for _ in range(3):
        with pytest.raises(RuntimeError):
            c.get()
    assert calls["n"] == 1


def test_cached_with_a_fingerprint_rebuilds_only_when_the_inputs_change():
    state = {"fp": "a", "builds": 0}
    c = cache.Cached(lambda: state.__setitem__("builds", state["builds"] + 1) or state["builds"], ttl=0.0,
                     key=lambda: state["fp"])
    assert c.get() == 1 and c.get() == 1 and c.get() == 1
    state["fp"] = "b"
    assert c.get() == 2


# ======================================================================== 5. the real data, through the router
@pytest.fixture(scope="module")
def client():
    if not (PROCESSED / "events.csv").exists():
        pytest.skip("data/processed is missing")
    from app.api.server import create_app
    return TestClient(create_app(token="x" * 40))


@pytest.fixture(scope="module")
def bodies(client):
    out = {}
    for name in ENDPOINTS:
        r = client.get(f"/api/v1/{name}")
        assert r.status_code == 200, (name, r.text[:200])
        out[name] = r.content
    return out


@pytest.mark.parametrize("name", list(ENDPOINTS))
def test_every_endpoint_round_trips_through_its_model(bodies, name):
    raw = bodies[name]
    model = ENDPOINTS[name].model_validate_json(raw)
    assert json.loads(model.model_dump_json()) == json.loads(raw)
    json.loads(raw, parse_constant=lambda c: pytest.fail(f"non-finite number {c} in {name}"))
    assert model.source == "live"


def test_a_company_round_trips_for_every_ticker_kind(client):
    for ticker in ("AAPL", "CSCO", "GOOGL", "ARM"):         # ARM: no 8-K history, so no past events
        r = client.get(f"/api/v1/companies/{ticker}")
        assert r.status_code == 200, ticker
        m = models.CompanyPayload.model_validate_json(r.content)
        assert json.loads(m.model_dump_json()) == r.json()
        assert m.ticker == ticker and m.company
        assert len(m.price_paths.days) == 26
        assert all(len(p.closes) == 26 for p in m.price_paths.paths)
        assert len(m.price_paths.paths) == min(8, m.n_events) and len(m.events) == m.n_events


def test_company_price_paths_are_the_eight_newest_events_indexed_to_100(client):
    m = models.CompanyPayload.model_validate_json(client.get("/api/v1/companies/AAPL").content)
    assert len(m.price_paths.paths) == 8
    assert [p.reaction_day for p in m.price_paths.paths] == [e.reaction_day for e in m.events[:8]]
    assert [e.report_date for e in m.events] == sorted((e.report_date for e in m.events), reverse=True)
    i = m.price_paths.days.index(-1)
    assert all(p.closes[i] == 100.0 for p in m.price_paths.paths)
    e, p = m.events[0], m.price_paths.paths[0]
    assert p.closes[m.price_paths.days.index(0)] / 100 - 1 == pytest.approx(e.move, abs=0.01)   # the label's move


def test_unknown_or_malformed_ticker_is_404_and_never_touches_the_filesystem(client):
    for bad in ("NOPE", "nope", "AAPL%00", "..%2F..%2Fetc%2Fpasswd", "A" * 300, "AAPL.csv", "%2e%2e"):
        assert client.get(f"/api/v1/companies/{bad}").status_code == 404, bad
    assert client.get("/api/v1/companies/aapl").status_code == 200       # case-insensitive


def test_companies_lists_the_whole_universe_with_names_and_flags(bodies):
    m = models.CompaniesPayload.model_validate_json(bodies["companies"])
    uni = pd.read_csv(sources.CONFIG / "universe.csv")
    assert [c.ticker for c in m.companies] == sorted(uni["ticker"])
    assert {c.ticker: c.company for c in m.companies} == dict(zip(uni["ticker"], uni["company"]))
    assert {c.ticker: c.tech for c in m.companies} == dict(zip(uni["ticker"], uni["in_ndxt_2026_05_01"].fillna(0).astype(bool)))
    assert next(c for c in m.companies if c.ticker == "ARM").n_events == 0
    assert next(c for c in m.companies if c.ticker == "CSCO").in_live_window
    assert len(m.clusters) == 4


def test_the_cisco_case_in_the_real_payload(bodies):
    lv = models.LivePayload.model_validate_json(bodies["live"])
    csco = next(r for r in lv.reports if r.ticker == "CSCO")
    assert csco.reaction_day_expected == date(2026, 11, 12)
    assert csco.reaction_day_filed == date(2026, 11, 13) and csco.reaction_day == date(2026, 11, 13)
    assert csco.filing_accepted_utc == "2026-11-12T21:06:24Z"
    assert csco.realized_basis == "filing" and csco.status == "scored"
    assert csco.realized == pytest.approx(0.0624, abs=0.002)            # 102.01 -> 95.64, not V0's 1.2 %
    assert "CISCO" in csco.company.upper()
    assert lv.provisional is True


def test_live_payload_is_consistent_with_itself(bodies):
    lv = models.LivePayload.model_validate_json(bodies["live"])
    keys = lv.scoreboard.keys
    assert keys[-1] == "implied" and set(keys) == set(lv.reports[0].predictions) | {"implied"}
    again = live.scoreboard([r.model_dump(mode="json") for r in lv.reports], keys[:-1])
    assert lv.scoreboard.common.n == again["common"]["n"]
    assert lv.scoreboard.common.mae["B0"] == pytest.approx(again["common"]["mae"]["B0"])
    if lv.running_error:
        assert lv.running_error[-1].n == lv.scoreboard.common.n
        assert lv.running_error[-1].mae["implied"] == pytest.approx(lv.scoreboard.common.mae["implied"])
    assert [r.report_date for r in lv.reports] == sorted((r.report_date for r in lv.reports), reverse=True)
    assert all(r.reaction_day == (r.reaction_day_filed or r.reaction_day_expected) for r in lv.reports)
    assert all((r.realized_basis == "filing") == (r.reaction_day_filed is not None) for r in lv.reports)


def test_meta_names_the_predictors_in_plain_words(bodies):
    m = models.Meta.model_validate_json(bodies["meta"])
    by_key = {x.key: x for x in m.models}
    assert list(by_key) == ["B0", "v0", "implied"]
    assert "typical past earnings-day move" in by_key["B0"].description
    assert by_key["v0"].frozen_on == date(2026, 11, 4) and by_key["implied"].frozen_on is None
    assert "priced into options" in by_key["implied"].description
    assert m.live_window.start == date(2026, 11, 4) and m.live_window.end == date(2026, 12, 11)


def test_surface_grid_shape_and_null_reasons(bodies):
    s = models.SurfacePayload.model_validate_json(bodies["surface"])
    n = len(s.meta.sessions)
    assert n > 0 and len(s.tickers) == len(sources.universe())
    for t in s.tickers:
        for field in (t.h_norm, t.h_raw, t.dte, t.expiry, t.iv30, t.quality, t.snapshot, t.null_reason):
            assert len(field) == n
        for i in range(n):
            if t.h_norm[i] is None:
                assert t.null_reason[i] and t.quality[i] is None          # nothing interpolated: a null says why
            else:
                assert t.quality[i] in ("quotes", "theo") and t.dte[i] >= 1 and t.null_reason[i] is None
                assert t.h_norm[i] == pytest.approx(t.h_raw[i] / t.dte[i] ** 0.5, abs=2e-6)
    assert s.meta.cells["total"] == len(s.tickers) * n
    groups = [t.group for t in s.tickers]
    assert groups == sorted(groups, key=["reported", "upcoming", "none"].index)       # the grid's ordering


def test_a_failing_build_is_a_503_without_details(monkeypatch):
    from app.api.server import create_app
    from app.api.v1 import router as r

    def boom():
        raise RuntimeError("secret path /Users/x/file")

    monkeypatch.setattr(live, "build_live", boom)
    c = TestClient(create_app(token="x" * 40))
    resp = c.get("/api/v1/live")
    assert resp.status_code == 503 and "secret" not in resp.text and "/Users" not in resp.text
    assert r.TTL == 30.0


# ======================================================================== 6. no test-split model output
def test_events_carry_descriptive_moves_for_every_split_and_nothing_model_derived(bodies):
    raw = json.loads(bodies["events"])
    assert set(raw) == {"generated_at_utc", "source", "tickers", "n", "date", "ticker_index", "abs_move", "tech",
                        "split", "session", "unmeasured"}
    n = raw["n"]
    assert all(len(raw[k]) == n for k in ("date", "ticker_index", "abs_move", "tech", "split", "session"))
    assert set(raw["split"]) == {"train", "val", "test"}
    assert max(raw["ticker_index"]) < len(raw["tickers"])
    ev = pd.read_csv(PROCESSED / "events.csv", usecols=["release_date_et"])
    assert n + raw["unmeasured"] == len(ev)
    for d, s in zip(raw["date"], raw["split"]):                        # train <= 2021, val <= 2023, test after
        assert s == ("train" if d <= "2021-12-31" else "val" if d <= "2023-12-31" else "test")
    text = json.dumps(raw).lower()
    for word in ("predict", "error", "mae", "model", "b0", "v0", "implied"):
        assert word not in text, word


def test_validation_scores_the_validation_split_only(bodies):
    v = models.ValidationPayload.model_validate_json(bodies["validation"])
    assert "test set is never read" in v.split
    assert v.per_report_predictions_available is False
    assert len(v.regression) > 1 and len(v.classification) > 1 and v.tests
    dates = pd.read_csv(PROCESSED / "events.csv", usecols=["release_date_et"])["release_date_et"]
    assert max(r.n for r in v.regression) <= int(((dates >= "2022-01-01") & (dates <= "2023-12-31")).sum())
    assert all(not name.startswith("test") for name in (f.name for f in v.figures))
    assert "test_results" not in bodies["validation"].decode()


def test_no_v1_payload_contains_local_paths_urls_or_secrets(bodies, client):
    texts = [b.decode().lower() for b in bodies.values()] + [client.get("/api/v1/companies/AAPL").text.lower()]
    for text in texts:
        for needle in ("/users/", "/home/", "http://", "https://", "apikey", "api_key", "app_run_token"):
            assert needle not in text, needle


# ======================================================================== 7. the contract
def test_openapi_json_is_current():
    path = schema.PATH
    assert path.exists(), "run python -m app.api.v1.schema"
    assert path.read_text(encoding="utf-8") == schema.render(), "stale: run python -m app.api.v1.schema"


def test_openapi_describes_every_endpoint_and_marks_nullability_exactly():
    doc = schema.build_openapi()
    assert set(doc["paths"]) == {f"/api/v1/{p}" for p in
                                 ("meta", "live", "companies", "companies/{ticker}", "events", "validation", "surface", "health")}
    ids = {op["operationId"] for p in doc["paths"].values() for op in p.values()}
    assert ids == {"getMeta", "getLive", "getCompanies", "getCompany", "getEvents", "getValidation", "getSurface", "getHealth"}
    assert "404" in doc["paths"]["/api/v1/companies/{ticker}"]["get"]["responses"]
    schemas = doc["components"]["schemas"]
    report = schemas["LiveReport"]
    assert set(report["required"]) == set(report["properties"])            # nothing optional: every field is always there
    filed = report["properties"]["reaction_day_filed"]
    assert {"type": "null"} in filed["anyOf"]                               # nullable exactly where it can be missing
    assert not any({"type": "null"} in report["properties"][k].get("anyOf", []) for k in
                   ("ticker", "report_date", "reaction_day", "realized_basis", "status"))
    assert "0.062" in schemas["LiveReport"]["properties"]["realized"]["description"] or "fraction" in schemas["LiveReport"]["properties"]["realized"]["description"]
    assert "provisional" in schemas["LivePayload"]["required"]


# ======================================================================== 8. the static copy and V0
@pytest.fixture(scope="module")
def published(tmp_path_factory, client):
    out = tmp_path_factory.mktemp("site")
    publish.publish(out)
    return out


def test_publish_writes_every_v1_payload_atomically_and_leaves_v0_as_it_was(published):
    v1 = published / "v1"
    names = {"meta", "live", "companies", "events", "validation", "surface", "health"}
    assert {p.stem for p in v1.glob("*.json")} == names
    uni = pd.read_csv(sources.CONFIG / "universe.csv")
    assert {p.stem for p in (v1 / "companies").glob("*.json")} == set(uni["ticker"])
    assert not list(published.rglob("*.tmp"))
    for name, model in ENDPOINTS.items():
        m = model.model_validate_json((v1 / f"{name}.json").read_text())
        assert m.source == "static", name
    c = models.CompanyPayload.model_validate_json((v1 / "companies" / "CSCO.json").read_text())
    assert c.source == "static" and c.ticker == "CSCO"
    # V0 files: written as before
    assert (published / "snapshot.json").exists() and (published / "jobs.json").exists()
    snap = json.loads((published / "snapshot.json").read_text())
    assert snap["source"] == "static" and snap["runs_enabled"] is False and set(snap) >= {"meta", "live", "results", "health"}


def test_a_failing_v1_build_writes_no_v1_files_and_keeps_the_v0_copy(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(publish, "snapshot", lambda: {"meta": {}, "live": {}, "results": {}, "health": {}})
    monkeypatch.setattr(publish, "build_v1", lambda now_utc=None: (_ for _ in ()).throw(RuntimeError("no surface")))
    publish.publish(tmp_path)
    assert (tmp_path / "snapshot.json").exists() and not (tmp_path / "v1").exists()
    assert "v1 static copy skipped" in capsys.readouterr().err


def test_v0_snapshot_endpoint_keeps_its_shape(client):
    r = client.get("/api/snapshot")
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"meta", "live", "results", "health", "source", "runs_enabled"}
    assert body["source"] == "live"
    assert set(body["live"]) == {"window", "models", "score", "events", "upcoming"}
    assert set(body["live"]["window"]) == {"start", "end", "today", "sessions", "sessions_done"}
    assert set(body["results"]) == {"split", "regression", "classification", "tests", "class_balance", "selected", "figures"}
    assert set(body["health"]) == {"events", "prices", "alpha_vantage", "snapshots", "jobs", "processed", "provenance"}
    assert body["live"]["events"] and set(body["live"]["events"][0]) >= {"ticker", "realized", "status", "predictions", "implied"}
    assert client.get("/api/health").json()["ok"] is True
    assert client.get("/api/jobs").status_code == 200
    assert client.post("/api/auth").status_code in (401, 403)           # the runs endpoints still need the token
