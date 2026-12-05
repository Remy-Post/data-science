"""src.run_all: step order, the rebuild switch, the live-score skip and stop-on-failure.

No test runs a real subprocess: subprocess.run and the notebook glob are patched.
"""
from __future__ import annotations

import subprocess
import sys
from types import SimpleNamespace
from unittest import mock

import pytest

from src import run_all

PY = sys.executable
NB = "/x/notebooks/01_data_quality.ipynb"
NB_CMD = [PY, "-m", "nbconvert", "--to", "notebook", "--execute", "--inplace", NB]


def fake_run(has_score=True, fail_on=None):
    """A subprocess.run stand-in: records commands, answers the --help probe, fails on one module."""
    calls = []

    def run(cmd, **kwargs):
        if cmd[-1] == "--help":
            return SimpleNamespace(returncode=0, stdout="{predict,calendar,score}" if has_score
                                   else "{predict,calendar}")
        calls.append(cmd)
        return SimpleNamespace(returncode=3 if fail_on and fail_on in cmd else 0)

    return run, calls


def go(argv, notebooks=(NB,), **kw):
    run, calls = fake_run(**kw)
    with mock.patch.object(run_all.subprocess, "run", run), \
            mock.patch.object(run_all.glob, "glob", return_value=list(notebooks)):
        code = run_all.main(argv)
    return code, calls


def test_default_skips_rebuild_steps():
    code, calls = go([])
    assert code == 0
    assert calls == [[PY, "-m", "src.evaluate", "--final"],
                     [PY, "-m", "src.live", "score"], NB_CMD]


def test_rebuild_runs_builders_first_in_order():
    code, calls = go(["--rebuild"])
    assert code == 0
    assert calls[:5] == [[PY, "-m", m] for m in
                         ("src.events", "src.labels", "src.fundamentals", "src.features")] \
        + [[PY, "-m", "src.evaluate", "--final"]]
    assert calls[5:] == [[PY, "-m", "src.live", "score"], NB_CMD]


def test_live_score_skipped_when_absent(capsys):
    code, calls = go([], has_score=False)
    assert code == 0
    assert [PY, "-m", "src.live", "score"] not in calls
    assert calls[-1] == NB_CMD
    assert "skipped: src.live has no score subcommand yet" in capsys.readouterr().out


def test_no_notebooks_is_skipped(capsys):
    code, calls = go([], notebooks=())
    assert code == 0
    assert calls[-1] == [PY, "-m", "src.live", "score"]
    assert "no notebooks" in capsys.readouterr().out


def test_failure_stops_later_steps():
    code, calls = go(["--rebuild"], fail_on="src.labels")
    assert code == 3
    assert calls == [[PY, "-m", "src.events"], [PY, "-m", "src.labels"]]


def test_rebuild_flags_are_mutually_exclusive():
    with pytest.raises(SystemExit):
        run_all.main(["--rebuild", "--skip-rebuild"])
