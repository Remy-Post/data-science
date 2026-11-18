"""API v1: `health.jobs` (recent runs, schedule, `history_available`) and `health.processed.table_present`.

Sections 1-2 test the pure logic on small hand-made fixtures with a fixed build time and a fake git; they
need only pandas, so CI runs them. Section 3 builds the real health payload and checks the contract and
that V0's own output keeps its shape; it skips when FastAPI/pydantic are missing (CI installs
requirements.txt without them). No network, no job, no write to the repository; the persistent cache is
redirected to a temporary folder.
"""
from __future__ import annotations

import importlib
import importlib.util
import json
import os
import subprocess
from datetime import datetime, timedelta, timezone

import pytest

from app.api import data
from app.api.v1 import pipeline
from src.config import PROCESSED

HAVE_WEB = all(importlib.util.find_spec(m) for m in ("pydantic", "fastapi", "httpx"))
web = pytest.mark.skipif(not HAVE_WEB, reason="fastapi/pydantic/httpx not installed (CI installs requirements.txt only)")
NOW = datetime(2026, 11, 18, 15, 0, tzinfo=timezone.utc)        # Wednesday 10:00 in New York (EST)


@pytest.fixture(scope="module", autouse=True)
def isolated_cache(tmp_path_factory):
    mp = pytest.MonkeyPatch()
    mp.setenv("EARNINGS_CACHE_DIR", str(tmp_path_factory.mktemp("cache")))
    yield
    mp.undo()


def utc(y, m, d, h=0, mi=0, s=0) -> datetime:
    return datetime(y, m, d, h, mi, s, tzinfo=timezone.utc)


# ======================================================================== 1. job history and schedules
TRIGGER_CASES = [
    ("options snapshot 2026-11-18T03:00:52Z (schedule)", "schedule"),
    ("options snapshot 2026-11-17T20:00:00Z (push)", "push"),
    ("options snapshot 2026-11-17T20:00:00Z (workflow_dispatch)", "workflow_dispatch"),
    ("options snapshot 2026-11-17T20:00:00Z (schedule)  ", "schedule"),
    ("daily-data 2026-11-18T04:59:35Z", None),
    ("sec-collect: collectors.sec_events 2026-11-04T10:00:00Z", None),
    ("options snapshot 2026-11-17T20:00:00Z (pull_request)", None),
    ("options snapshot (schedule) retried by hand", None),                      # only a trailing marker counts
    ("", None),
]


@pytest.mark.parametrize("subject,trigger", TRIGGER_CASES)
def test_trigger_is_read_from_the_end_of_the_subject(subject, trigger):
    assert pipeline.parse_trigger(subject) == trigger


def test_parse_log_skips_lines_that_are_not_a_commit():
    text = "\n".join(["abc1234\t2026-11-18T03:00:52Z\toptions snapshot (schedule)", "no tabs here",
                      "def5678\tnot a time\tdaily-data", "\t2026-11-18T03:00:52Z\tno sha",
                      "9999999\t2026-11-18T04:00:00+00:00\tsubject\twith\ttabs", ""])
    assert pipeline.parse_log(text) == [
        {"sha": "abc1234", "committed": "2026-11-18T03:00:52Z", "subject": "options snapshot (schedule)"},
        {"sha": "9999999", "committed": "2026-11-18T04:00:00+00:00", "subject": "subject\twith\ttabs"}]


WORKFLOWS = {
    "block": ('name: opts\n\non:\n  schedule:\n    - cron: "37 19 * * 1-5"\n    - cron: "23 21 * * 1-5"\n'
              '  workflow_dispatch:\n  push:\n    branches: [main]\n\njobs:\n  x:\n    steps:\n'
              '      - run: echo "cron: 1 2 3 4 5"\n', ("opts", ["37 19 * * 1-5", "23 21 * * 1-5"])),
    "single quotes, same-indent list, comments": (
        "# cron: '9 9 * * *'\nname: 'nightly'\n'on':\n  schedule:\n  - cron: '15 3 * * *'   # 3:15 UTC\n"
        "  # - cron: '0 0 * * *'\n  - cron: 30 4 * * 6\n  workflow_dispatch:\n", ("nightly", ["15 3 * * *", "30 4 * * 6"])),
    "flow style": ('name: flow\non:\n  schedule: [{cron: "5 4 * * *"}, {cron: \'6 7 * * *\'}]\n  push:\n',
                   ("flow", ["5 4 * * *", "6 7 * * *"])),
    "schedule first, then jobs": ('on:\n  schedule:\n    - cron: "0 12 * * 1"\njobs:\n  schedule:\n    - cron: "no"\n',
                                  (None, ["0 12 * * 1"])),
    "no schedule": ("name: manual\non:\n  workflow_dispatch:\n    inputs:\n      modules:\n        default: x\n"
                    "  push:\n    branches: [main]\n", ("manual", [])),
    "inline on": ("name: tiny\non: [push]\n", ("tiny", [])),
    "no on at all": ("name: bare\n", ("bare", [])),
    "empty": ("", (None, [])),
}


@pytest.mark.parametrize("text,expected", WORKFLOWS.values(), ids=WORKFLOWS.keys())
def test_parse_workflow_reads_the_cron_lines_of_the_on_block_only(text, expected):
    assert pipeline.parse_workflow(text) == expected


def test_schedules_maps_by_workflow_name_falls_back_to_the_file_name_and_skips_unreadable_files(tmp_path):
    (tmp_path / "a.yml").write_text('name: named-job\non:\n  schedule:\n    - cron: "1 2 * * *"\n')
    (tmp_path / "b.yaml").write_text("on:\n  workflow_dispatch:\n")                        # no name: its file name
    (tmp_path / "bad.yml").write_bytes(b"name: \xff\xfe broken\n")
    (tmp_path / "notes.txt").write_text("name: ignored\n")
    assert pipeline.schedules(tmp_path) == {"named-job": (True, ["1 2 * * *"]), "b": (False, [])}
    assert pipeline.schedules(tmp_path / "missing") == {}


def test_the_projects_own_workflows_are_read_for_every_job():
    plans = pipeline.schedules()
    assert set(pipeline.SUBJECT_PREFIX) <= set(plans), "a tracked job has no workflow file of that name"
    for job in pipeline.SUBJECT_PREFIX:
        scheduled, cron = plans[job]
        assert scheduled is bool(cron)
        assert all(len(c.split()) == 5 for c in cron), (job, cron)
    # the lede of /health relies on these two running on a schedule
    assert plans["options-snapshot"][0] and plans["daily-data"][0]


def log(*commits) -> str:
    return "\n".join(f"{sha}\t{when}\t{subject}" for sha, when, subject in commits)


class FakeGit:
    """A stand-in for `pipeline.run_git`: answers by the git sub-command; None = the command failed."""

    def __init__(self, shallow="false", main="", head="", **fail):
        self.answers = {"rev-parse": shallow, "origin/main": main, "HEAD": head}
        self.fail = fail
        self.calls = []

    def __call__(self, *args):
        self.calls.append(args)
        key = "rev-parse" if args[0] == "rev-parse" else args[-1]
        return None if self.fail.get(key) else self.answers[key]


COMMITS = log(
    ("a1", "2026-11-18T04:59:35Z", "daily-data 2026-11-18T04:59:35Z"),
    ("b2", "2026-11-18T03:00:52Z", "options snapshot 2026-11-18T03:00:52Z (schedule)"),
    ("c3", "2026-11-17T20:00:00Z", "secrets rotate for the SEC job"),                     # a person's commit: no job
    ("d4", "2026-11-17T22:10:00Z", "options snapshot 2026-11-17T22:10:00Z (push)"),
    ("e5", "2026-11-14T03:49:45Z", "daily-data 2026-11-14T03:49:45Z"),
    ("f6", "2026-11-12T01:00:00Z", "sec-collect: collectors.sec_events 2026-11-12T01:00:00Z"),
    ("g7", "2026-11-18T01:53:43Z", "options snapshot 2026-11-18T01:53:43Z (schedule)"),
)


def test_read_history_asks_for_exactly_the_ten_days_before_the_build_time():
    git = FakeGit(main=COMMITS)
    commits = pipeline.read_history(NOW, git=git)
    assert [c["sha"] for c in commits] == ["a1", "b2", "c3", "d4", "e5", "f6", "g7"]
    log_call = next(c for c in git.calls if c[0] == "log")
    assert "--since=2026-11-08T15:00:00Z" in log_call and "--until=2026-11-18T15:00:00Z" in log_call
    assert log_call[-1] == "origin/main"
    assert not any(c[-1] == "HEAD" for c in git.calls)                    # origin/main had commits: no fallback


def test_read_history_falls_back_to_the_checked_out_history_like_v0():
    only_head = FakeGit(main="", head=COMMITS)                            # origin/main has nothing in the window
    assert len(pipeline.read_history(NOW, git=only_head)) == 7
    no_remote = FakeGit(head=COMMITS, **{"origin/main": True})            # no origin/main ref at all
    assert len(pipeline.read_history(NOW, git=no_remote)) == 7


def test_read_history_says_unavailable_only_when_git_cannot_answer():
    assert pipeline.read_history(NOW, git=FakeGit(main="", head="")) == []               # answered: nothing in the window
    assert pipeline.read_history(NOW, git=FakeGit(main="", head=None, **{"HEAD": True})) == []   # origin/main answered
    assert pipeline.read_history(NOW, git=FakeGit(**{"origin/main": True, "HEAD": True})) is None   # both log calls failed
    assert pipeline.read_history(NOW, git=FakeGit(main=COMMITS, **{"rev-parse": True})) is None      # not a repository / no git
    assert pipeline.read_history(NOW, git=FakeGit(shallow="true", main=COMMITS)) is None             # history cut short


def test_run_git_returns_none_on_failure_not_an_empty_string(monkeypatch, tmp_path):
    def boom(*a, **k):
        raise FileNotFoundError("git")
    monkeypatch.setattr(pipeline.subprocess, "run", boom)
    assert pipeline.run_git("log") is None
    monkeypatch.undo()
    monkeypatch.setattr(data, "ROOT", tmp_path)                           # a folder that is not a repository
    assert pipeline.run_git("log", "-1") is None
    assert pipeline.run_git("--version").startswith("git version")


def test_run_git_reads_a_real_repository(tmp_path, monkeypatch):
    env = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t",
           "GIT_COMMITTER_DATE": "2026-11-17T20:00:00Z", "GIT_AUTHOR_DATE": "2026-11-17T20:00:00Z",
           "PATH": os.environ["PATH"], "HOME": str(tmp_path)}
    run = lambda *a: subprocess.run(["git", *a], cwd=tmp_path, env=env, check=True, capture_output=True)   # noqa: E731
    run("init", "-q")
    run("commit", "-q", "--allow-empty", "-m", "options snapshot 2026-11-17T20:00:00Z (schedule)")
    monkeypatch.setattr(data, "ROOT", tmp_path)
    commits = pipeline.read_history(NOW)                                  # no origin/main here: the HEAD fallback
    assert [(c["committed"][:19], c["subject"]) for c in commits] == [
        ("2026-11-17T20:00:00", "options snapshot 2026-11-17T20:00:00Z (schedule)")]
    assert pipeline.read_history(utc(2026, 12, 20)) == []                 # 33 days on: nothing in the window, still available


def test_jobs_lists_every_job_with_recent_runs_newest_first_and_the_schedule(tmp_path):
    (tmp_path / "options-snapshot.yml").write_text('name: options-snapshot\non:\n  schedule:\n    - cron: "37 19 * * 1-5"\n')
    (tmp_path / "daily-data.yml").write_text('name: daily-data\non:\n  schedule:\n    - cron: "45 23 * * 1-5"\n')
    (tmp_path / "sec-collect.yml").write_text("name: sec-collect\non:\n  workflow_dispatch:\n")
    out = pipeline.jobs(NOW, git=FakeGit(main=COMMITS), workflows=tmp_path)
    assert list(out) == ["options-snapshot", "daily-data", "sec-collect"]
    opts = out["options-snapshot"]
    assert [(r["sha"], r["trigger"]) for r in opts["recent"]] == [("b2", "schedule"), ("g7", "schedule"), ("d4", "push")]
    assert (opts["sha"], opts["committed"], opts["subject"]) == ("b2", "2026-11-18T03:00:52Z",
                                                                  "options snapshot 2026-11-18T03:00:52Z (schedule)")
    assert opts["scheduled"] is True and opts["cron"] == ["37 19 * * 1-5"] and opts["history_available"] is True
    daily = out["daily-data"]
    assert [r["sha"] for r in daily["recent"]] == ["a1", "e5"] and {r["trigger"] for r in daily["recent"]} == {None}
    assert daily["cron"] == ["45 23 * * 1-5"]
    sec = out["sec-collect"]
    assert [r["sha"] for r in sec["recent"]] == ["f6"]                    # the person's "secrets rotate..." is not its run (V0's bare "sec" prefix would take it)
    assert sec["scheduled"] is False and sec["cron"] == []
    assert set(opts["recent"][0]) == {"sha", "committed", "trigger"}


def test_the_newest_commit_is_by_commit_time_even_when_git_lists_a_merge_out_of_order(tmp_path):
    git = FakeGit(main=log(("old", "2026-11-17T01:00:00Z", "daily-data 1"), ("new", "2026-11-18T01:00:00+00:00", "daily-data 2"),
                           ("mid", "2026-11-17T20:00:00-05:00", "daily-data 3")))       # 2026-11-18T01:00Z
    daily = pipeline.jobs(NOW, git=git, workflows=tmp_path)["daily-data"]
    assert [r["sha"] for r in daily["recent"]] == ["new", "mid", "old"] and daily["sha"] == "new"      # a tie keeps git's order


def test_a_job_without_commits_is_present_with_nulls_and_is_not_marked_unavailable(tmp_path):
    out = pipeline.jobs(NOW, git=FakeGit(main="", head=""), workflows=tmp_path)
    assert set(out) == set(pipeline.SUBJECT_PREFIX)
    for job in out.values():
        assert (job["sha"], job["committed"], job["subject"], job["recent"]) == (None, None, None, [])
        assert job["history_available"] is True
        assert job["scheduled"] is None and job["cron"] == []              # no workflow file here: unknown, not "not scheduled"


def test_without_git_history_every_job_says_so_and_keeps_its_schedule(tmp_path):
    (tmp_path / "daily-data.yml").write_text('name: daily-data\non:\n  schedule:\n    - cron: "45 23 * * 1-5"\n')
    for git in (FakeGit(**{"rev-parse": True}), FakeGit(shallow="true", main=COMMITS)):
        out = pipeline.jobs(NOW, git=git, workflows=tmp_path)
        assert {j["history_available"] for j in out.values()} == {False}
        assert all(j["recent"] == [] and j["sha"] is None for j in out.values())
        assert out["daily-data"]["scheduled"] is True and out["daily-data"]["cron"] == ["45 23 * * 1-5"]


# ======================================================================== 2. the processed table
def test_table_present_is_false_for_a_missing_empty_header_only_or_garbled_table(tmp_path):
    assert pipeline.table_present(tmp_path) is False                                      # missing
    path = tmp_path / "model_table.csv"
    path.write_text("")
    assert pipeline.table_present(tmp_path) is False                                      # zero bytes
    path.write_text("ticker,fiscal_q\n")
    assert pipeline.table_present(tmp_path) is False                                      # header only: no rows
    path.write_bytes(b"\x00\x01\xff\xfe garbage \xff\n\x00\x00")
    assert pipeline.table_present(tmp_path) is False                                      # unreadable
    path.write_text("other,columns\n1,2\n")
    assert pipeline.table_present(tmp_path) is False                                      # not the model table
    path.unlink()
    path.mkdir()
    assert pipeline.table_present(tmp_path) is False                                      # a folder, not a file
    path.rmdir()
    path.write_text("ticker,fiscal_q\nAAA,2026Q3\n")
    assert pipeline.table_present(tmp_path) is True
    path.write_text("ticker,fiscal_q\nAAA,\n")
    assert pipeline.table_present(tmp_path) is True                                       # rows with an empty history are still a table


def test_table_present_follows_data_processed_by_default(tmp_path, monkeypatch):
    monkeypatch.setattr(data, "PROCESSED", tmp_path)
    assert pipeline.table_present() is False
    (tmp_path / "model_table.csv").write_text("ticker,fiscal_q\nAAA,2026Q3\n")
    assert pipeline.table_present() is True


# ======================================================================== 3. the real payload and the contract
@pytest.fixture(scope="module")
def models():
    pytest.importorskip("pydantic")
    return importlib.import_module("app.api.v1.models")


@pytest.fixture(scope="module")
def tables():
    pytest.importorskip("pydantic")
    return importlib.import_module("app.api.v1.tables")


@pytest.fixture(scope="module")
def real_health(models, tables):
    if not (PROCESSED / "model_table.csv").exists():
        pytest.skip("data/processed is missing")
    return tables.build_health(NOW)


@web
def test_health_jobs_in_the_real_payload_are_consistent(real_health, models):
    h = models.HealthPayload.model_validate_json(real_health.model_dump_json())
    assert list(h.jobs) == ["options-snapshot", "daily-data", "sec-collect"]
    assert h.processed.table_present is True
    for name, job in h.jobs.items():
        times = [datetime.fromisoformat(r.committed) for r in job.recent]
        assert times == sorted(times, reverse=True), name
        assert all(NOW - timedelta(days=10) <= t <= NOW for t in times), name
        assert (job.sha, job.committed) == ((job.recent[0].sha, job.recent[0].committed) if job.recent else (None, None))
        assert job.scheduled is bool(job.cron) and all(len(c.split()) == 5 for c in job.cron), name
        if not job.history_available:
            assert job.recent == [] and job.sha is None, name


@web
def test_health_without_git_says_history_unavailable_instead_of_no_runs(tables, monkeypatch):
    if not (PROCESSED / "model_table.csv").exists():
        pytest.skip("data/processed is missing")

    def no_git(*a, **k):
        raise FileNotFoundError("git")
    monkeypatch.setattr(subprocess, "run", no_git)
    h = tables.build_health(NOW)
    assert {j.history_available for j in h.jobs.values()} == {False}
    assert all(j.recent == [] for j in h.jobs.values())
    assert h.jobs["daily-data"].scheduled is True and h.jobs["daily-data"].cron        # the schedule does not need git


@web
def test_health_processed_without_a_table_is_not_current_it_is_nothing_to_check(tables, tmp_path, monkeypatch):
    monkeypatch.setattr(data, "PROCESSED", tmp_path)                       # no model_table.csv here
    h = tables.build_health(NOW)
    assert h.processed.table_present is False
    assert h.processed.rebuild_needed is False and h.processed.stale_tickers == []


@web
def test_openapi_carries_the_job_and_processed_fields_with_their_rules():
    from app.api.v1 import schema
    schemas = schema.build_openapi()["components"]["schemas"]
    job, commit = schemas["Job"], schemas["JobCommit"]
    assert set(job["required"]) == set(job["properties"]) == {"sha", "committed", "subject", "recent", "scheduled", "cron",
                                                             "history_available"}
    assert set(commit["required"]) == set(commit["properties"]) == {"sha", "committed", "trigger"}
    assert job["properties"]["history_available"]["type"] == "boolean"
    assert {"type": "null"} in job["properties"]["scheduled"]["anyOf"]
    assert {"type": "null"} in job["properties"]["sha"]["anyOf"]
    trigger = commit["properties"]["trigger"]["anyOf"]
    assert {"type": "null"} in trigger and any(set(t.get("enum", ())) == {"schedule", "push", "workflow_dispatch"} for t in trigger)
    assert schemas["HealthPayload"]["properties"]["jobs"]["additionalProperties"] == {"$ref": "#/components/schemas/Job"}
    proc = schemas["Processed"]
    assert set(proc["required"]) == {"rebuild_needed", "stale_tickers", "table_present"}
    assert "nothing to check" in proc["properties"]["table_present"]["description"]
    assert "BotRun" not in schemas


@web
def test_v0_snapshot_is_unchanged_by_the_v1_additions(tmp_path_factory):
    """V0's own jobs, upcoming and processed keep their shape (the cap of 40 and the newest-commit-only jobs)."""
    if not (PROCESSED / "events.csv").exists():
        pytest.skip("data/processed is missing")
    snap = data.snapshot(NOW)
    assert len(snap["live"]["upcoming"]) <= 40
    assert all(set(u) == {"ticker", "report_date", "expected_session", "session_source", "expected_reaction_day", "registered"}
               for u in snap["live"]["upcoming"])
    assert all(set(j) == {"sha", "committed", "subject"} for j in snap["health"]["jobs"].values())
    assert set(snap["health"]["processed"]) == {"rebuild_needed", "stale_tickers"}
    json.dumps(snap, allow_nan=False)
