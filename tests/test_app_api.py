"""The web app's backend (app/api): data assembly, the job runner and the HTTP routes.

Sections 1-3 need only pandas and the standard library, so they run in CI, which installs
requirements.txt without FastAPI. The route tests (section 4) skip when fastapi/httpx are missing.

No test runs a real job: the runner tests replace `JOBS` with harmless `python -c` commands, and one
test reads the real allowlist (without starting anything) to prove that no job can spend a quota.
No test uses the real run token: servers are built with create_app(token='x' * 40).
"""
from __future__ import annotations

import json
import signal
import sys
import threading
import time
from datetime import date, datetime, timezone

import numpy as np
import pandas as pd
import pytest

from app.api import data, jobs
from src.config import PROCESSED

PY = sys.executable
TOKEN = "x" * 40
AUTH = {"Authorization": f"Bearer {TOKEN}"}


# ======================================================================== 1. data.py
def pred_rows(*rows):
    cols = ["prediction_id", "created_at_utc", "model", "ticker", "report_date", "expected_session",
            "expected_reaction_day", "implied_move_at_prediction", "asof_close_date", "predicted_abs_move",
            "predicted_big_move", "notes"]
    base = dict(model="B0", ticker="AAA", report_date="2026-11-05", expected_session="after_close",
                expected_reaction_day="2026-11-06", implied_move_at_prediction=0.05,
                asof_close_date="2026-11-05", predicted_abs_move=0.04, predicted_big_move=0, notes=None)
    return pd.DataFrame([{**base, **r} for r in rows], columns=cols)


def test_dedupe_keeps_the_earliest_created_at_utc():
    df = pred_rows(
        dict(prediction_id="p1", created_at_utc="2026-11-05T20:00:00Z", predicted_abs_move=0.09),
        dict(prediction_id="p1", created_at_utc="2026-11-05T09:00:00Z", predicted_abs_move=0.01),
        dict(prediction_id="p1", created_at_utc="2026-11-05T15:00:00Z", predicted_abs_move=0.05),
        dict(prediction_id="p2", created_at_utc="2026-11-05T12:00:00Z", predicted_abs_move=0.02),
    )
    out = data.dedupe_predictions(df)
    assert sorted(out["prediction_id"]) == ["p1", "p2"]
    assert out.set_index("prediction_id").loc["p1", "predicted_abs_move"] == 0.01
    assert list(out.index) == [0, 1]


def test_dedupe_is_stable_for_equal_timestamps_and_does_not_mutate_input():
    df = pred_rows(
        dict(prediction_id="p1", created_at_utc="t", predicted_abs_move=0.01),
        dict(prediction_id="p1", created_at_utc="t", predicted_abs_move=0.02))
    before = df.copy()
    out = data.dedupe_predictions(df)
    assert len(out) == 1 and out["predicted_abs_move"].iloc[0] == 0.01
    pd.testing.assert_frame_equal(df, before)


class StubClosesDir:
    """A Closes object over in-memory series instead of price files."""

    def __init__(self, series):
        self.series = series

    def get(self, ticker):
        return self.series.get(ticker)


def series(values: dict[str, float]) -> pd.Series:
    return pd.Series(values.values(), index=pd.to_datetime(list(values)), dtype=float)


def test_realized_move_is_abs_close_to_close_around_the_report(cal):
    # Reaction day Fri 2026-11-06 (after-close report on Thu); pre-close day is Thu 2026-11-05.
    closes = StubClosesDir({"AAA": series({"2026-11-04": 90.0, "2026-11-05": 100.0, "2026-11-06": 92.0}),
                            "UP": series({"2026-11-05": 50.0, "2026-11-06": 55.0})})
    assert data.realized_move("AAA", "2026-11-06", cal, closes) == pytest.approx(0.08)      # a fall counts positive
    assert data.realized_move("UP", "2026-11-06", cal, closes) == pytest.approx(0.10)
    assert data.realized_move("AAA", "2026-11-06T00:00:00", cal, closes) == pytest.approx(0.08)  # time part ignored


def test_realized_move_is_none_when_a_bar_or_the_file_is_missing(cal):
    closes = StubClosesDir({"AAA": series({"2026-11-05": 100.0}),            # reaction-day bar not in yet
                            "ZERO": series({"2026-11-05": 0.0, "2026-11-06": 1.0})})
    assert data.realized_move("AAA", "2026-11-06", cal, closes) is None
    assert data.realized_move("NOFILE", "2026-11-06", cal, closes) is None
    assert data.realized_move("ZERO", "2026-11-06", cal, closes) is None      # no division by zero
    assert data.realized_move("AAA", "not a date", cal, closes) is None


def test_closes_reads_price_files_once_and_keeps_the_last_duplicate(tmp_path):
    pd.DataFrame({"date": ["2026-11-05", "2026-11-05", "2026-11-06"], "adjClose": [1.0, 2.0, 3.0]}
                 ).to_csv(tmp_path / "AAA.csv.gz", index=False)
    closes = data.Closes(tmp_path)
    s = closes.get("AAA")
    assert s[pd.Timestamp("2026-11-05")] == 2.0 and len(s) == 2
    assert closes.get("AAA") is s                      # cached
    assert closes.get("MISSING") is None


def test_live_events_status_and_realized(cal):
    pred = pred_rows(
        dict(prediction_id="a", created_at_utc="2026-11-05T21:00:00Z", model="B0", predicted_abs_move=0.04),
        dict(prediction_id="b", created_at_utc="2026-11-05T21:00:00Z", model="v0", predicted_abs_move=0.06),
        dict(prediction_id="c", created_at_utc="2026-11-05T21:00:00Z", ticker="BBB", predicted_abs_move=0.03),
        dict(prediction_id="d", created_at_utc="2026-11-05T21:00:00Z", ticker="CCC", report_date="2026-11-10",
             expected_reaction_day="2026-11-11"))
    closes = StubClosesDir({"AAA": series({"2026-11-05": 100.0, "2026-11-06": 94.0})})
    ev = data.live_events(pred, cal, closes, market=date(2026, 11, 6))
    by = {e["ticker"]: e for e in ev}
    assert by["AAA"]["status"] == "scored" and by["AAA"]["realized"] == pytest.approx(0.06)
    assert by["AAA"]["predictions"] == {"B0": 0.04, "v0": 0.06}
    assert by["BBB"]["status"] == "bar missing"          # market closed that day, file lags
    assert by["CCC"]["status"] == "pending"
    assert [e["report_date"] for e in ev] == sorted((e["report_date"] for e in ev), reverse=True)
    assert data.live_events(pred.iloc[0:0], cal, closes) == []


def test_live_scores_mae_over_scored_events_only():
    ev = [{"realized": 0.10, "implied": 0.06, "predictions": {"B0": 0.04, "v0": None}},
          {"realized": 0.02, "implied": None, "predictions": {"B0": 0.05, "v0": 0.03}},
          {"realized": None, "implied": 0.5, "predictions": {"B0": 0.9, "v0": 0.9}}]
    s = data.live_scores(ev, ["B0", "v0"])
    assert s["n_scored"] == 2 and s["n_registered"] == 3
    assert s["mae"]["B0"] == pytest.approx((0.06 + 0.03) / 2)
    assert s["mae"]["v0"] == pytest.approx(0.01)         # the None prediction is skipped
    assert s["mae"]["implied"] == pytest.approx(0.04)    # the None implied move is skipped


def test_live_scores_with_nothing_scored_gives_none_not_a_crash():
    s = data.live_scores([{"realized": None, "implied": 0.1, "predictions": {"B0": 0.1}}], ["B0"])
    assert s == {"n_scored": 0, "n_registered": 1, "mae": {"B0": None, "implied": None}}
    assert data.live_scores([], []) == {"n_scored": 0, "n_registered": 0, "mae": {"implied": None}}


def test_clean_maps_nan_inf_numpy_and_dates_to_json_safe_values():
    assert data.clean(None) is None
    assert data.clean(float("nan")) is None
    assert data.clean(float("inf")) is None and data.clean(float("-inf")) is None
    assert data.clean(np.float64("nan")) is None
    assert data.clean(np.float64(1.5)) == 1.5 and json.dumps(data.clean(np.float64(1.5))) == "1.5"
    assert data.clean(np.int64(3)) == 3 and type(data.clean(np.int64(3))) is int
    assert data.clean(np.bool_(True)) is True
    assert data.clean(date(2026, 11, 5)) == "2026-11-05"
    assert data.clean(datetime(2026, 11, 5, 1, 2, 3)) == "2026-11-05T01:02:03"
    assert data.clean(pd.Timestamp("2026-11-05")) == "2026-11-05T00:00:00"
    assert data.clean("text") == "text" and data.clean(0) == 0 and data.clean(False) is False


def test_records_are_strictly_json_serialisable_and_filter_columns():
    df = pd.DataFrame({"a": [1.0, np.nan, np.inf], "b": np.array([1, 2, 3], dtype=np.int64), "c": ["x", None, "z"]})
    rows = data.records(df, ["a", "b", "missing"])
    assert rows[1]["a"] is None and rows[2]["a"] is None and "c" not in rows[0] and "missing" not in rows[0]
    json.dumps(rows, allow_nan=False)
    assert data.records(df)[1]["c"] is None


def test_read_csv_tolerates_missing_empty_and_half_written_files(tmp_path):
    assert data.read_csv(tmp_path / "nope.csv") is None
    (tmp_path / "empty.csv").write_text("")
    assert data.read_csv(tmp_path / "empty.csv") is None
    (tmp_path / "bad.csv").write_text('a,b\n1,2\n"unterminated,3\n4,5,6,7,8\n')
    assert data.read_csv(tmp_path / "bad.csv") is None            # ParserError must not fail the snapshot
    (tmp_path / "bin.csv").write_bytes(b"a,b\n\xff\xfe,1\n")
    assert data.read_csv(tmp_path / "bin.csv") is None
    (tmp_path / "ok.csv").write_text("a,b\n1,2\n")
    assert data.read_csv(tmp_path / "ok.csv").shape == (1, 2)


def test_results_section_survives_a_truncated_selected_specs_file(tmp_path, monkeypatch):
    (tmp_path / "selected_specs.json").write_text('{"regression": {"a": ')
    monkeypatch.setattr(data, "TABLES", tmp_path)
    out = data.results_section()
    assert out["selected"] is None and out["regression"] == [] and out["classification"] == []
    (tmp_path / "selected_specs.json").write_text('{"best_regression": "ridge"}')
    assert data.results_section()["selected"] == {"best_regression": "ridge"}


def test_health_section_survives_a_truncated_events_summary(tmp_path, monkeypatch):
    (tmp_path / "events_summary.json").write_text("{")
    monkeypatch.setattr(data, "PROCESSED", tmp_path)
    monkeypatch.setattr(data, "market_last", lambda: None)
    monkeypatch.setattr(data, "price_freshness", lambda m: {})
    monkeypatch.setattr(data, "av_coverage", lambda: {})
    monkeypatch.setattr(data, "snapshot_runs", lambda: [])
    monkeypatch.setattr(data, "bot_runs", lambda: {})
    monkeypatch.setattr(data, "PROVENANCE", tmp_path / "none.csv")
    assert data.health_section()["events"] == {}


def test_git_returns_empty_string_when_git_fails(monkeypatch):
    def boom(*a, **k):
        raise FileNotFoundError("git")
    monkeypatch.setattr(data.subprocess, "run", boom)
    assert data.git("log") == ""


# ---------------------------------------------------------------- snapshot on the real repository data
@pytest.fixture(scope="module")
def real_snapshot():
    if not (PROCESSED / "events.csv").exists():
        pytest.skip("data/processed is missing")
    return data.snapshot(datetime(2026, 11, 5, 18, 0, tzinfo=timezone.utc))


def test_snapshot_has_the_four_sections_and_is_strict_json(real_snapshot):
    assert set(real_snapshot) == {"meta", "live", "results", "health"}
    text = json.dumps(real_snapshot, allow_nan=False)           # raises on NaN/inf or numpy leftovers
    assert json.loads(text) == real_snapshot
    assert real_snapshot["meta"]["generated_at_utc"] == "2026-11-05T18:00:00Z"
    assert real_snapshot["live"]["window"]["today"] == "2026-11-05"


def test_snapshot_contains_no_local_paths_urls_or_secrets(real_snapshot):
    text = json.dumps(real_snapshot).lower()
    for needle in ("/users/", "/home/", "http://", "https://", "apikey", "api_key", "token", "@"):
        assert needle not in text, needle


def test_snapshot_never_reads_the_test_set(real_snapshot):
    assert "never read" in real_snapshot["results"]["split"]


def test_realized_move_matches_label_abs_move_on_real_events(real_snapshot):
    ev = pd.read_csv(PROCESSED / "events.csv")
    labels = pd.read_csv(PROCESSED / "labels.csv")
    if "abs_move" not in labels or "reaction_day" not in ev:
        pytest.skip("label columns not present")
    from src.tradingcal import TradingCalendar
    key = [c for c in ("ticker", "event_id") if c in ev and c in labels]
    if not key:
        pytest.skip("no shared key")
    m = ev.merge(labels[key + ["abs_move"]].dropna(), on=key).tail(25)
    cal = TradingCalendar.from_prices()
    closes = data.Closes()
    checked = 0
    for r in m.itertuples():
        got = data.realized_move(r.ticker, str(r.reaction_day), cal, closes)
        if got is not None:
            assert got == pytest.approx(r.abs_move, abs=1e-9)
            checked += 1
    assert checked > 0


# ======================================================================== 2. quota-safe allowlist
def test_every_real_job_is_quota_safe_and_never_commits_or_trades():
    real = jobs.JOBS
    assert real, "no jobs"
    for jid, spec in real.items():
        cmd = spec["cmd"]
        text = " ".join(map(str, cmd))
        assert cmd[0] == sys.executable, jid
        assert all(isinstance(a, str) for a in cmd), jid
        assert "prices_tiingo" not in text and "tiingo" not in text.lower().replace("tiingo.", ""), jid
        assert "git" not in [a.lower() for a in cmd], jid
        assert "git " not in text.lower(), jid
        assert "--final" not in cmd, jid
        assert spec["timeout"] > 0 and spec["title"] and spec["about"], jid
    for jid, spec in real.items():
        cmd = spec["cmd"]
        if "collectors.av_earnings" in cmd:
            assert cmd[cmd.index("--max-requests") + 1] == "0", jid
        if "src.live" in cmd and "predict" in cmd:
            assert "--dry-run" in cmd, jid
        if "collectors.options_snapshot" in cmd:
            assert "--dry-run" in cmd, jid
    mods = [spec["cmd"][spec["cmd"].index("-m") + 1] for spec in real.values() if "-m" in spec["cmd"]]
    assert "collectors.av_earnings" in mods and "src.live" in mods and "collectors.options_snapshot" in mods
    assert not any(m.startswith("collectors.prices") for m in mods)
    assert sorted(real) == sorted(j["id"] for j in jobs.public_jobs())


def test_public_jobs_hide_the_interpreter_path():
    for j in jobs.public_jobs():
        assert j["command"].startswith("python ") and sys.executable not in j["command"]


# ======================================================================== 3. the runner
def py(code: str, timeout: int = 30) -> dict:
    return {"title": "stand-in", "cmd": [PY, "-c", code], "timeout": timeout, "about": "test"}


@pytest.fixture
def fake_jobs(monkeypatch):
    """Replace the allowlist with harmless commands (and a short SIGKILL grace)."""
    table = {
        "quick": py("print('a'); print('b'); print('c')"),
        "fail": py("import sys; print('boom'); sys.exit(3)"),
        "slow": py("import time; print('started', flush=True); time.sleep(60)"),
        "stubborn": py("import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN);"
                       "print('ready', flush=True); time.sleep(60)"),
        "badbytes": py("import sys; sys.stdout.buffer.write(b'caf\\xe9\\n'); sys.stdout.flush();"
                       "import time; time.sleep(0.5); [print('x' * 1000) for _ in range(200)]; print('done')"),
        "chatty": py("[print(i) for i in range(30)]"),
        "short": py("import time; print('tick', flush=True); time.sleep(60)", timeout=1),
    }
    monkeypatch.setattr(jobs, "JOBS", table)
    kill = jobs._kill
    monkeypatch.setattr(jobs, "_kill", lambda proc, grace=0.5: kill(proc, grace=min(grace, 0.5)))
    return table


@pytest.fixture
def runner():
    r = jobs.Runner()
    yield r
    for run in r.recent():                       # never leave a stand-in process behind
        if run.proc is not None and run.proc.poll() is None:
            jobs._kill(run.proc, grace=0.2)
    time.sleep(0.05)


def wait_for(cond, timeout=15.0, what="condition"):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return
        time.sleep(0.02)
    raise AssertionError(f"timed out waiting for {what}")


def finish(run, timeout=15.0):
    wait_for(lambda: run.finished, timeout, f"{run.job} to finish")
    return run


def test_runner_collects_output_and_exit_status(fake_jobs, runner):
    run = finish(runner.start("quick"))
    assert (run.status, run.exit_code, list(run.lines)) == ("ok", 0, ["a", "b", "c"])
    assert run.ended_utc and run.public()["lines"] == 3
    bad = finish(runner.start("fail"))
    assert (bad.status, bad.exit_code, list(bad.lines)) == ("failed", 3, ["boom"])


def test_runner_unknown_job_is_keyerror_and_runs_are_kept(fake_jobs, runner):
    with pytest.raises(KeyError):
        runner.start("../../etc/passwd")
    first = finish(runner.start("quick"))
    second = finish(runner.start("quick"))
    assert runner.get(first.id) is first and runner.get("nope") is None
    assert [r.id for r in runner.recent()] == [second.id, first.id]


def test_runner_keeps_only_the_last_runs(fake_jobs, runner, monkeypatch):
    monkeypatch.setattr(jobs, "KEEP_RUNS", 2)
    runner = jobs.Runner()
    runner.runs = type(runner.runs)(maxlen=2)
    ids = [finish(runner.start("quick")).id for _ in range(3)]
    assert [r.id for r in runner.recent()] == ids[:0:-1]


def test_second_start_while_running_is_refused(fake_jobs, runner):
    run = runner.start("slow")
    with pytest.raises(RuntimeError, match="slow is running"):
        runner.start("quick")
    assert runner.cancel(run.id)
    finish(run)
    finish(runner.start("quick"))                # free again once the process is gone


def test_cancel_stops_the_process_group_and_reports_cancelled(fake_jobs, runner):
    run = runner.start("slow")
    wait_for(lambda: list(run.lines) == ["started"], what="first line")
    assert runner.cancel(run.id) is True
    finish(run)
    assert run.status == "cancelled" and run.exit_code == -signal.SIGTERM
    assert runner.cancel(run.id) is False        # already over
    assert runner.cancel("unknown") is False


def test_cancelled_job_still_blocks_a_new_start_until_the_process_is_dead(fake_jobs, runner):
    """Finding: cancel() used to free the slot at once, so a SIGTERM-ignoring job overlapped the next one."""
    run = runner.start("stubborn")
    wait_for(lambda: list(run.lines) == ["ready"], what="child ready")
    result = []
    t = threading.Thread(target=lambda: result.append(runner.cancel(run.id)))
    t.start()
    wait_for(lambda: run.status == "cancelled", what="cancelled status")
    assert run.proc.poll() is None and not run.finished         # SIGTERM ignored, still alive
    with pytest.raises(RuntimeError):
        runner.start("quick")
    t.join(10)
    finish(run)
    assert run.proc.poll() is not None and result == [True]
    assert run.exit_code == -signal.SIGKILL
    finish(runner.start("quick"))


def test_timeout_kills_the_job_and_keeps_the_slot_until_it_is_gone(fake_jobs, runner):
    run = finish(runner.start("short"), timeout=15)
    assert run.status == "timed out" and run.proc.poll() is not None
    assert run.exit_code is not None


def test_non_utf8_output_does_not_orphan_the_job(fake_jobs, runner):
    """Finding: one invalid byte killed the pump thread and left the child running, unread."""
    run = finish(runner.start("badbytes"))
    assert run.status == "ok" and run.exit_code == 0
    assert run.lines[0] == "caf�"
    assert run.lines[-1] == "done" and len(run.lines) == 202
    assert run.proc.poll() == 0


def test_pump_failure_kills_the_child_instead_of_orphaning_it(fake_jobs, runner, monkeypatch):
    run_holder = {}

    class Exploding:
        def __init__(self, real):
            self.real = real

        def __iter__(self):
            raise OSError("pipe broke")

        def close(self):
            self.real.close()

    real_popen = jobs.subprocess.Popen

    def popen(*a, **k):
        p = real_popen(*a, **k)
        p.stdout = Exploding(p.stdout)
        run_holder["proc"] = p
        return p

    monkeypatch.setattr(jobs.subprocess, "Popen", popen)
    run = finish(runner.start("slow"))
    assert run.status == "failed" and run.exit_code is not None
    assert run_holder["proc"].poll() is not None                 # reaped, not left running
    assert any("OSError" in line for line in run.lines)


def test_dropped_lines_keep_absolute_indexes(fake_jobs, runner, monkeypatch):
    monkeypatch.setattr(jobs, "MAX_LINES", 10)
    run = finish(runner.start("chatty"))
    assert run.dropped == 20 and len(run.lines) == 10 and run.public()["lines"] == 30
    first, lines, nxt = run.chunk(0)
    assert (first, nxt, lines[0], lines[-1]) == (20, 30, "20", "29")
    first, lines, nxt = run.chunk(25)
    assert (first, lines, nxt) == (25, ["25", "26", "27", "28", "29"], 30)
    assert run.chunk(30) == (30, [], 30) and run.chunk(99)[1] == []
    assert run.output_since(25) == (["25", "26", "27", "28", "29"], 30)


def test_iterating_runs_while_another_thread_starts_runs_is_safe(fake_jobs):
    r = jobs.Runner()
    stop, errors = threading.Event(), []

    def reader():
        try:
            for _ in range(3000):
                r.recent()
                r.get("x")
        except Exception as e:                      # RuntimeError: deque mutated during iteration
            errors.append(e)

    # The writer takes the lock like start() does.
    def locked_writer():
        while not stop.is_set():
            with r.lock:
                r.runs.appendleft(jobs.Run("quick"))

    ts = [threading.Thread(target=locked_writer)] + [threading.Thread(target=reader) for _ in range(2)]
    for t in ts:
        t.start()
    for t in ts[1:]:
        t.join(30)
    stop.set()
    ts[0].join(5)
    assert errors == []


def test_secret_env_is_removed_from_the_child_environment(fake_jobs, runner, monkeypatch):
    monkeypatch.setenv("APP_RUN_TOKEN", "not-the-real-token-" + "y" * 20)
    fake_jobs["env"] = py("import os; print('APP_RUN_TOKEN' in os.environ, os.environ.get('PYTHONUNBUFFERED'))")
    run = finish(runner.start("env"))
    assert list(run.lines) == ["False 1"]


def test_load_dotenv_does_not_put_app_keys_back(tmp_path, monkeypatch):
    """Finding: collectors.common.load_dotenv() re-read APP_RUN_TOKEN from .env into the child."""
    from collectors import common
    env = tmp_path / ".env"
    env.write_text("APP_RUN_TOKEN=" + "z" * 40 + "\nZZ_NORMAL=1\n")
    monkeypatch.delenv("APP_RUN_TOKEN", raising=False)
    monkeypatch.delenv("ZZ_NORMAL", raising=False)
    try:
        common.load_dotenv(env)
        import os
        assert "APP_RUN_TOKEN" not in os.environ and os.environ["ZZ_NORMAL"] == "1"
    finally:
        monkeypatch.delenv("ZZ_NORMAL", raising=False)


def test_finish_listeners_run_before_the_run_is_published_as_ended(fake_jobs):
    seen = []
    r = jobs.Runner(on_finish=lambda run: seen.append((run.job, run.finished)))
    r.listeners.append(lambda run: 1 / 0)             # a broken listener must not break the run
    run = finish(r.start("quick"))
    assert seen == [("quick", False)] and run.status == "ok"


# ======================================================================== 4. HTTP routes
@pytest.fixture
def api(fake_jobs, monkeypatch):
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    from fastapi.testclient import TestClient

    from app.api import server
    monkeypatch.setattr(server, "JOBS", fake_jobs)
    monkeypatch.setattr(server.data, "snapshot", lambda: {"meta": {}, "live": {}, "results": {}, "health": {}})
    monkeypatch.setattr(server.data, "git", lambda *a: "abc1234")
    r = jobs.Runner()
    client = TestClient(server.create_app(token=TOKEN, runner=r))
    client.runner, client.server = r, server
    yield client
    for run in r.recent():
        if run.proc is not None and run.proc.poll() is None:
            jobs._kill(run.proc, grace=0.2)


def sse(text: str) -> list[tuple[str, str, str | None]]:
    """(event, data, id) of every event in an SSE body."""
    out = []
    for block in text.split("\n\n"):
        fields = dict(line.split(": ", 1) for line in block.splitlines() if ": " in line)
        if "event" in fields:
            out.append((fields["event"], fields.get("data", ""), fields.get("id")))
    return out


def start(api, job="quick"):
    r = api.post(f"/api/jobs/{job}/runs", headers=AUTH)
    assert r.status_code == 201, r.text
    return r.json()


PROTECTED = [("post", "/api/auth"), ("post", "/api/jobs/quick/runs"), ("post", "/api/runs/abc/cancel"),
             ("get", "/api/runs/abc/stream")]


def test_public_reads_work_without_a_token(api):
    h = api.get("/api/health")
    assert h.status_code == 200 and h.json()["ok"] is True and h.json()["runs_enabled"] is True
    assert h.json()["commit"] == "abc1234" and h.headers["cache-control"] == "no-store"
    s = api.get("/api/snapshot")
    assert s.status_code == 200 and s.json()["source"] == "live" and s.json()["runs_enabled"] is True
    j = api.get("/api/jobs").json()
    assert {x["id"] for x in j["jobs"]} == set(api.server.JOBS) and j["runs"] == []
    assert "cmd" not in j["jobs"][0] and "output" not in json.dumps(j)


@pytest.mark.parametrize("method,path", PROTECTED)
def test_protected_routes_reject_missing_wrong_and_basic_tokens(api, method, path):
    call = getattr(api, method)
    assert call(path).status_code == 401
    assert call(path).headers["www-authenticate"] == "Bearer"
    assert call(path, headers={"Authorization": "Bearer " + "y" * 40}).status_code == 401
    assert call(path, headers={"Authorization": f"Basic {TOKEN}"}).status_code == 401
    assert call(path, headers={"Authorization": f"Bearer {TOKEN[:-1]}"}).status_code == 401
    assert api.runner.recent() == []


@pytest.mark.parametrize("method,path", PROTECTED)
@pytest.mark.parametrize("token", ["", "short"])      # (None would fall back to the real .env)
def test_protected_routes_are_disabled_with_403_when_the_server_has_no_valid_token(api, method, path, token):
    from fastapi.testclient import TestClient
    client = TestClient(api.server.create_app(token=token, runner=jobs.Runner()))
    assert getattr(client, method)(path, headers=AUTH).status_code == 403
    assert client.get("/api/health").json()["runs_enabled"] is False
    assert client.get("/api/snapshot").json()["runs_enabled"] is False


def test_correct_token_unlocks_auth_check(api):
    r = api.post("/api/auth", headers=AUTH)
    assert r.status_code == 204 and r.content == b""
    assert api.post("/api/auth", headers={"authorization": f"bearer {TOKEN}"}).status_code == 204   # scheme is case-insensitive


def test_ten_wrong_tokens_lock_the_address_out_even_for_the_right_token(api):
    for _ in range(api.server.FAIL_LIMIT):
        assert api.post("/api/auth", headers={"Authorization": "Bearer nope"}).status_code == 401
    assert api.post("/api/auth", headers=AUTH).status_code == 429
    assert api.post("/api/jobs/quick/runs", headers=AUTH).status_code == 429
    assert api.get("/api/health").status_code == 200            # public reads are never rate limited


def test_failures_expire_after_the_window(api, monkeypatch):
    for _ in range(api.server.FAIL_LIMIT):
        api.post("/api/auth", headers={"Authorization": "Bearer nope"})
    assert api.post("/api/auth", headers=AUTH).status_code == 429
    real = time.monotonic
    monkeypatch.setattr(api.server.time, "monotonic", lambda: real() + api.server.FAIL_WINDOW + 1)
    assert api.post("/api/auth", headers=AUTH).status_code == 204


def fake_request(headers: dict[str, str], host: str = "10.0.0.9"):
    from starlette.requests import Request
    scope = {"type": "http", "method": "POST", "path": "/", "query_string": b"",
             "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()], "client": (host, 1)}
    return Request(scope)


def test_client_ip_uses_the_right_most_forwarded_address_and_caps_its_length(api):
    ip = api.server.client_ip
    assert ip(fake_request({})) == "10.0.0.9"
    assert ip(fake_request({"X-Forwarded-For": "203.0.113.7"})) == "203.0.113.7"
    assert ip(fake_request({"X-Forwarded-For": "6.6.6.6, 198.51.100.4"})) == "198.51.100.4"      # left part is client-made
    assert ip(fake_request({"X-Forwarded-For": "6.6.6.6, "})) == "10.0.0.9"
    assert len(ip(fake_request({"X-Forwarded-For": "a" * 60000}))) <= api.server.MAX_KEY


def test_rotating_the_leftmost_forwarded_value_does_not_reset_the_lockout(api):
    for i in range(api.server.FAIL_LIMIT):
        r = api.post("/api/auth", headers={"Authorization": "Bearer nope", "X-Forwarded-For": f"10.1.1.{i}, 198.51.100.4"})
        assert r.status_code == 401
    r = api.post("/api/auth", headers={**AUTH, "X-Forwarded-For": "1.2.3.4, 198.51.100.4"})
    assert r.status_code == 429


def test_auth_failure_table_does_not_grow_for_good_requests_and_is_pruned(api):
    server = api.server
    auth = server.Auth(TOKEN)
    for i in range(50):
        auth.check(fake_request({"Authorization": f"Bearer {TOKEN}", "X-Forwarded-For": f"9.9.9.{i}"}))
    assert len(auth.fails) == 0
    server_max = server.MAX_TRACKED_IPS
    old = time.monotonic() - server.FAIL_WINDOW - 5
    for i in range(server_max + 5):
        auth.fails[f"old{i}"].append(old)
    auth.check(fake_request({"Authorization": f"Bearer {TOKEN}"}))
    assert len(auth.fails) == 0


def test_figures_only_serve_png_files_of_the_figures_folder(api, tmp_path, monkeypatch):
    (tmp_path / "good_one.png").write_bytes(b"\x89PNG fake")
    (tmp_path / "secret.txt").write_text("nope")
    monkeypatch.setattr(api.server, "FIGURES", tmp_path)
    ok = api.get("/api/figures/good_one.png")
    assert ok.status_code == 200 and ok.headers["content-type"] == "image/png" and ok.content == b"\x89PNG fake"
    for bad in ["../secret", "..%2Fsecret", "%2e%2e%2fsecret", "..", "good_one.png", "GOOD_ONE", "good-one", "nope",
                "good_one%00", "good_one%0a", "%2Fetc%2Fpasswd", "a/b", "good.one", "secret.txt"]:
        assert api.get(f"/api/figures/{bad}.png").status_code == 404, bad
    assert api.get("/api/figures/secret.txt").status_code in (404, 405)


def test_figure_traversal_cannot_reach_the_env_file(api):
    for bad in ["../.env", "..%2F.env", "%2e%2e/%2e%2e/.env", "....//.env"]:
        r = api.get(f"/api/figures/{bad}.png")
        assert r.status_code == 404
        assert TOKEN not in r.text


def test_unknown_job_is_404_and_does_not_start_anything(api):
    for job in ["nope", "..", "quick%20", "QUICK", "tests;ls"]:
        assert api.post(f"/api/jobs/{job}/runs", headers=AUTH).status_code == 404, job
    assert api.runner.recent() == []


def test_unknown_run_is_404_for_stream_and_cancel(api):
    assert api.get("/api/runs/nope/stream", headers=AUTH).status_code == 404
    assert api.post("/api/runs/nope/cancel", headers=AUTH).status_code == 404


def test_second_start_while_running_is_409_over_http(api):
    run = start(api, "slow")
    assert run["status"] == "running" and run["job"] == "slow" and "cmd" not in run
    r = api.post("/api/jobs/quick/runs", headers=AUTH)
    assert r.status_code == 409 and "slow is running" in r.json()["detail"]
    assert api.post(f"/api/runs/{run['id']}/cancel", headers=AUTH).status_code == 200


def test_ten_simultaneous_starts_give_exactly_one_201(api):
    codes = []
    barrier = threading.Barrier(10)

    def go():
        barrier.wait()
        codes.append(api.post("/api/jobs/slow/runs", headers=AUTH).status_code)

    ts = [threading.Thread(target=go) for _ in range(10)]
    [t.start() for t in ts]
    [t.join(30) for t in ts]
    assert sorted(codes) == [201] + [409] * 9


def test_stream_sends_the_lines_then_an_end_event(api):
    run = start(api, "quick")
    r = api.get(f"/api/runs/{run['id']}/stream", headers=AUTH)
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    assert r.headers["x-accel-buffering"] == "no"
    ev = sse(r.text)
    assert [(e, json.loads(d), i) for e, d, i in ev[:3]] == [("line", "a", "1"), ("line", "b", "2"), ("line", "c", "3")]
    kind, body, _ = ev[3]
    end = json.loads(body)
    assert kind == "end" and len(ev) == 4
    assert end["status"] == "ok" and end["exit_code"] == 0 and end["lines"] == 3 and end["ended_utc"]


def test_stream_resumes_from_start_and_ignores_negative_offsets(api):
    run = start(api, "quick")
    r = api.get(f"/api/runs/{run['id']}/stream?start=2", headers=AUTH)
    assert [(e, json.loads(d), i) for e, d, i in sse(r.text) if e == "line"] == [("line", "c", "3")]
    r = api.get(f"/api/runs/{run['id']}/stream?start=-5", headers=AUTH)
    assert [json.loads(d) for e, d, _ in sse(r.text) if e == "line"] == ["a", "b", "c"]
    r = api.get(f"/api/runs/{run['id']}/stream?start=99", headers=AUTH)
    assert [e for e, _, _ in sse(r.text)] == ["end"]


def test_stream_ids_stay_absolute_and_a_gap_is_reported_after_lines_were_dropped(api, monkeypatch):
    monkeypatch.setattr(jobs, "MAX_LINES", 10)
    run = start(api, "chatty")
    finish(api.runner.get(run["id"]))
    ev = sse(api.get(f"/api/runs/{run['id']}/stream", headers=AUTH).text)
    assert ev[0][0] == "gap" and json.loads(ev[0][1]) == {"lost": 20}
    lines = [(json.loads(d), i) for e, d, i in ev if e == "line"]
    assert lines[0] == ("20", "21") and lines[-1] == ("29", "30") and len(lines) == 10
    ev = sse(api.get(f"/api/runs/{run['id']}/stream?start=25", headers=AUTH).text)
    assert not any(e == "gap" for e, _, _ in ev)
    assert [(json.loads(d), i) for e, d, i in ev if e == "line"][0] == ("25", "26")


def test_stream_of_a_live_run_follows_output_until_it_is_cancelled(api):
    run = start(api, "slow")
    wait_for(lambda: list(api.runner.get(run["id"]).lines) == ["started"])
    threading.Timer(0.3, lambda: api.post(f"/api/runs/{run['id']}/cancel", headers=AUTH)).start()
    ev = sse(api.get(f"/api/runs/{run['id']}/stream", headers=AUTH).text)
    assert [(e, json.loads(d)) for e, d, _ in ev[:1]] == [("line", "started")]
    assert ev[-1][0] == "end" and json.loads(ev[-1][1])["status"] == "cancelled"


def test_stream_opened_during_the_kill_grace_period_waits_instead_of_spinning(api, monkeypatch):
    """Finding: with status != running but the process alive, _wait returned at once (13k calls in 2 s)."""
    run = api.runner.start("stubborn")
    wait_for(lambda: list(run.lines) == ["ready"])
    killer = threading.Thread(target=api.runner.cancel, args=(run.id,))
    killer.start()
    wait_for(lambda: run.status == "cancelled")
    assert not run.finished
    calls = []
    real_wait = api.server._wait

    def counting_wait(*a, **k):
        calls.append(1)
        return real_wait(*a, **k)

    monkeypatch.setattr(api.server, "_wait", counting_wait)
    ev = sse(api.get(f"/api/runs/{run.id}/stream", headers=AUTH).text)
    killer.join(10)
    assert ev[-1][0] == "end" and json.loads(ev[-1][1])["status"] == "cancelled"
    assert len(calls) < 20, f"{len(calls)} wait calls: busy loop"


def test_wait_returns_on_output_or_end_but_not_on_a_status_change_alone(api):
    wait = api.server._wait
    run = jobs.Run("quick")
    assert wait(run, 0, timeout=0.05) is False                    # nothing yet: times out
    run.status = "cancelled"                                      # process still alive: not an end
    assert wait(run, 0, timeout=0.05) is False
    with run.changed:
        run.lines.append("x")
    assert wait(run, 0, timeout=0.05) is True                     # output past line 0
    assert wait(run, 1, timeout=0.05) is False
    run.ended_utc = jobs.now_utc()
    assert wait(run, 1, timeout=0.05) is True                     # ended


def test_cancel_over_http_stops_the_job_and_frees_the_slot(api):
    run = start(api, "slow")
    r = api.post(f"/api/runs/{run['id']}/cancel", headers=AUTH)
    assert r.status_code == 200 and r.json() == {"cancelled": run["id"]}
    finish(api.runner.get(run["id"]))
    runs = api.get("/api/jobs").json()["runs"]
    assert runs[0]["status"] == "cancelled" and runs[0]["id"] == run["id"]
    assert api.post(f"/api/runs/{run['id']}/cancel", headers=AUTH).status_code == 404      # nothing left to cancel
    start(api, "quick")


def test_jobs_lists_recent_runs_without_output(api):
    run = start(api, "quick")
    finish(api.runner.get(run["id"]))
    runs = api.get("/api/jobs").json()["runs"]
    assert len(runs) == 1 and runs[0]["lines"] == 3 and "output" not in runs[0] and "a" not in runs[0].values()


def test_snapshot_is_cached_and_dropped_when_a_job_starts_and_when_it_ends(api, monkeypatch):
    builds = []
    server = api.server

    def snap():
        builds.append(1)
        return {"n": len(builds)}

    monkeypatch.setattr(server.data, "snapshot", snap)
    from fastapi.testclient import TestClient
    client = TestClient(server.create_app(token=TOKEN, runner=jobs.Runner()))
    assert client.get("/api/snapshot").json()["n"] == 1
    assert client.get("/api/snapshot").json()["n"] == 1                 # cached
    run = client.post("/api/jobs/quick/runs", headers=AUTH).json()
    client.get(f"/api/runs/{run['id']}/stream", headers=AUTH)           # returns once the job has ended
    assert client.get("/api/snapshot").json()["n"] == 2                 # rebuilt after the job
    assert client.get("/api/snapshot").json()["n"] == 2
    assert len(builds) == 2


def test_health_commit_is_cached_not_a_git_call_per_request(api, monkeypatch):
    calls = []
    server = api.server
    monkeypatch.setattr(server.data, "git", lambda *a: calls.append(a) or "deadbee")
    from fastapi.testclient import TestClient
    client = TestClient(server.create_app(token=TOKEN, runner=jobs.Runner()))
    for _ in range(20):
        assert client.get("/api/health").json()["commit"] == "deadbee"
    assert len(calls) == 1


# ---------------------------------------------------------------- SnapshotCache / TtlValue
def test_snapshot_cache_serves_the_last_good_value_when_a_rebuild_fails(api):
    server = api.server
    state = {"fail": False, "n": 0}

    def build():
        state["n"] += 1
        if state["fail"]:
            raise ValueError("half-written csv")
        return {"n": state["n"]}

    cache = server.SnapshotCache(ttl=0.0, build=build)
    assert cache.get() == {"n": 1}
    state["fail"] = True
    assert cache.get() == {"n": 1}                      # stale value, no exception
    n = state["n"]
    cache.get()
    assert state["n"] == n                              # not retried at once (SNAPSHOT_RETRY)
    state["fail"] = False
    cache.at = 0.0
    assert cache.get() == {"n": state["n"]} and state["n"] > n


def test_snapshot_cache_repeats_a_first_failure_briefly_instead_of_rebuilding_every_request(api):
    server = api.server
    calls = []

    def build():
        calls.append(1)
        raise ValueError("no data")

    cache = server.SnapshotCache(build=build)
    for _ in range(8):
        with pytest.raises(ValueError):
            cache.get()
    assert len(calls) == 1
    cache.error_at -= server.SNAPSHOT_RETRY + 1
    with pytest.raises(ValueError):
        cache.get()
    assert len(calls) == 2


def test_snapshot_500_during_a_failed_first_build_but_recovers(api, monkeypatch):
    from fastapi.testclient import TestClient
    server = api.server
    state = {"fail": True}

    def snap():
        if state["fail"]:
            raise ValueError("truncated")
        return {"ok": 1}

    monkeypatch.setattr(server.data, "snapshot", snap)
    client = TestClient(server.create_app(token=TOKEN, runner=jobs.Runner()), raise_server_exceptions=False)
    assert client.get("/api/snapshot").status_code == 500
    state["fail"] = False
    monkeypatch.setattr(server, "SNAPSHOT_RETRY", 0.0)
    assert client.get("/api/snapshot").json()["ok"] == 1


def test_a_rebuild_that_started_before_an_invalidate_is_not_kept_as_fresh(api):
    server = api.server
    cache = server.SnapshotCache(ttl=60.0, build=lambda: (cache.invalidate(), {"n": 1})[1])
    cache.get()
    assert cache.at == 0.0                              # next get rebuilds


def test_ttl_value_computes_once_per_ttl(api):
    server = api.server
    calls = []
    v = server.TtlValue(lambda: calls.append(1) or len(calls), ttl=60)
    assert [v.get(), v.get(), v.get()] == [1, 1, 1]
    v.at -= 120
    assert v.get() == 2


def test_load_env_reads_app_keys_only_from_the_process_environment_and_file(api, tmp_path, monkeypatch):
    env = tmp_path / ".env"
    env.write_text('# c\nAPP_RUN_TOKEN="' + "a" * 40 + '"\nOTHER=1\nbad line\n')
    monkeypatch.delenv("APP_RUN_TOKEN", raising=False)
    got = api.server.load_env(env)
    assert got["APP_RUN_TOKEN"] == "a" * 40 and got["OTHER"] == "1"
    monkeypatch.setenv("APP_RUN_TOKEN", "b" * 40)
    assert api.server.load_env(env)["APP_RUN_TOKEN"] == "b" * 40       # the process environment wins
    assert api.server.load_env(tmp_path / "missing") .get("APP_RUN_TOKEN") == "b" * 40
