"""The only commands the web app can start, and the runner that starts them.

Every job is a fixed argument list: nothing from the request reaches a command line. None of them
spends an API quota (Alpha Vantage, Tiingo), commits, pushes, or writes a pre-registered prediction:
`src.live predict` runs with --dry-run only, the Alpha Vantage job asks for 0 requests, the Cboe job
fetches but writes nothing. One job runs at a time; the output of the last few runs stays in memory.
"""
from __future__ import annotations

import os
import signal
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable

from src.config import ROOT

PY = sys.executable

JOBS: dict[str, dict] = {
    "tests": {
        "title": "Test suite", "cmd": [PY, "-m", "pytest", "-q", "-p", "no:cacheprovider"], "timeout": 900,
        "about": "python -m pytest -q. Reads the repository, writes nothing."},
    "predict-dry-run": {
        "title": "Live predictions, dry run", "cmd": [PY, "-m", "src.live", "predict", "--horizon", "1", "--dry-run"],
        "timeout": 300,
        "about": "What the next snapshot run would pre-register. --dry-run: nothing is written to predictions.csv."},
    "live-calendar": {
        "title": "Live calendar", "cmd": [PY, "-m", "src.live", "calendar"], "timeout": 120,
        "about": "Universe reports in the live window, from the newest Alpha Vantage calendar."},
    "live-tickers": {
        "title": "Daily price list", "cmd": [PY, "-m", "collectors.live_tickers"], "timeout": 120,
        "about": "The tickers the daily job refreshes from Tiingo. No request is made."},
    "av-status": {
        "title": "Alpha Vantage coverage", "cmd": [PY, "-m", "collectors.av_earnings", "--max-requests", "0"],
        "timeout": 120, "about": "Which histories are in and which are missing. 0 requests: the quota stays with the daily job."},
    "options-dry-run": {
        "title": "Option snapshot, dry run", "cmd": [PY, "-m", "collectors.options_snapshot", "--dry-run"],
        "timeout": 600, "about": "Fetches every Cboe chain (~2 min, 1 s apart) and writes nothing."},
    "evaluate": {
        "title": "Validation tables", "cmd": [PY, "-m", "src.evaluate"], "timeout": 900,
        "about": "python -m src.evaluate: rewrites reports/tables and reports/figures (validation only, never the test set)."},
}

MAX_LINES = 20_000      # per run, oldest dropped first
KEEP_RUNS = 10
_SECRET_ENV = ("APP_RUN_TOKEN",)


def now_utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@dataclass
class Run:
    job: str
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    started_utc: str = field(default_factory=now_utc)
    ended_utc: str | None = None
    status: str = "running"            # running | ok | failed | cancelled | timed out
    exit_code: int | None = None
    lines: deque = field(default_factory=lambda: deque(maxlen=MAX_LINES))
    dropped: int = 0                   # lines that fell off the front of `lines`
    proc: subprocess.Popen | None = None
    changed: threading.Condition = field(default_factory=threading.Condition)

    def public(self) -> dict:
        return {"id": self.id, "job": self.job, "title": JOBS[self.job]["title"], "started_utc": self.started_utc,
                "ended_utc": self.ended_utc, "status": self.status, "exit_code": self.exit_code,
                "lines": self.dropped + len(self.lines)}

    def chunk(self, n: int) -> tuple[int, list[str], int]:
        """(absolute index of the first line returned, lines from absolute index n on, next index).

        When the lines before n were dropped from the front, the first index is past n: the caller
        can tell how many lines it missed."""
        with self.changed:
            first = max(n, self.dropped)
            return first, list(self.lines)[first - self.dropped:], self.dropped + len(self.lines)

    def output_since(self, n: int) -> tuple[list[str], int]:
        """Lines from absolute index n on (those still held), and the next index."""
        _, out, nxt = self.chunk(n)
        return out, nxt

    @property
    def finished(self) -> bool:
        """True once the process has exited and the pump has recorded the result."""
        return self.ended_utc is not None


class Runner:
    def __init__(self, on_finish: Callable[[Run], None] | None = None) -> None:
        self.lock = threading.Lock()
        self.runs: deque[Run] = deque(maxlen=KEEP_RUNS)
        self.current: Run | None = None
        self.listeners: list[Callable[[Run], None]] = [on_finish] if on_finish else []

    def recent(self) -> list[Run]:
        """Newest first; a copy, safe to iterate while another thread starts a run."""
        with self.lock:
            return list(self.runs)

    def get(self, run_id: str) -> Run | None:
        return next((r for r in self.recent() if r.id == run_id), None)

    def start(self, job: str) -> Run:
        """Start `job`; raises KeyError for an unknown job, RuntimeError while another job runs.

        A job counts as running until its process has exited, also after cancel or a timeout."""
        spec = JOBS[job]
        with self.lock:
            if self.current is not None and not self.current.finished:
                raise RuntimeError(f"{self.current.job} is running (started {self.current.started_utc})")
            run = Run(job)
            env = {k: v for k, v in os.environ.items() if k not in _SECRET_ENV}
            env["PYTHONUNBUFFERED"] = "1"
            run.proc = subprocess.Popen(spec["cmd"], cwd=ROOT, env=env, stdout=subprocess.PIPE,
                                        stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, text=True,
                                        encoding="utf-8", errors="replace", bufsize=1, start_new_session=True)
            self.current = run
            self.runs.appendleft(run)
        threading.Thread(target=self._pump, args=(run, spec["timeout"]), daemon=True).start()
        return run

    def cancel(self, run_id: str) -> bool:
        run = self.get(run_id)
        if run is None or run.proc is None or not self._mark(run, "cancelled"):
            return False
        _kill(run.proc)
        return True

    @staticmethod
    def _mark(run: Run, status: str) -> bool:
        """running -> status, once. The run stays active (see Run.finished) until the process is gone."""
        with run.changed:
            if run.status != "running" or run.finished:
                return False
            run.status = status
            run.changed.notify_all()
            return True

    def _pump(self, run: Run, timeout: int) -> None:
        proc = run.proc
        timer = threading.Timer(timeout, self._timeout, args=(run,))
        timer.daemon = True
        timer.start()
        error = None
        try:
            for line in proc.stdout:
                with run.changed:
                    if len(run.lines) == run.lines.maxlen:
                        run.dropped += 1
                    run.lines.append(line.rstrip("\n"))
                    run.changed.notify_all()
        except Exception as e:
            error = e
        finally:
            timer.cancel()
            try:
                if error is not None and proc.poll() is None:
                    _kill(proc)             # nobody reads its output any more: never leave it running
                proc.wait()
                proc.stdout.close()
            finally:
                # The process is gone, so what it wrote is final: tell the listeners (the app drops its
                # cached snapshot) before the run is published as ended.
                for listener in self.listeners:
                    try:
                        listener(run)
                    except Exception:
                        pass
                with run.changed:
                    if error is not None:
                        run.lines.append(f"[runner: stopped reading the output: {type(error).__name__}]")
                    run.exit_code = proc.returncode
                    if run.status == "running":
                        run.status = "ok" if proc.returncode == 0 and error is None else "failed"
                    run.ended_utc = now_utc()
                    run.changed.notify_all()

    def _timeout(self, run: Run) -> None:
        if run.proc is not None and self._mark(run, "timed out"):
            _kill(run.proc)


def _kill(proc: subprocess.Popen, grace: float = 5.0) -> None:
    """Stop the job and its children (it runs in its own process group): SIGTERM, then SIGKILL after
    `grace` seconds, or at once for whatever is left in the group when the job itself has exited."""
    try:
        os.killpg(proc.pid, signal.SIGTERM)
        deadline = time.monotonic() + grace
        while proc.poll() is None and time.monotonic() < deadline:
            time.sleep(0.05)
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):      # group already gone (macOS: EPERM for a zombie leader)
        pass


def public_jobs() -> list[dict]:
    return [{"id": k, "title": v["title"], "about": v["about"], "command": " ".join(
        ["python" if i == 0 else a for i, a in enumerate(v["cmd"])])} for k, v in JOBS.items()]
